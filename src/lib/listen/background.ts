/**
 * Live fact-check, background side. Every video that is listened to has its own
 * port and its own session in the companion, so two streams never mix:
 *
 *   video ──'listen' port──▶ background ──one native port──▶ companion (listen.mjs)
 *
 * The companion used here is a separate process from the one voice input uses,
 * so you can dictate while a video is being listened to.
 */
import { browser, type Browser } from 'wxt/browser';
import { connectCompanion } from '@/lib/companion';
import { getPrefs, type ListenPrefs } from '@/lib/storage';
import { recordListenUse, type ListenLoad } from '@/lib/usage';
import { LISTEN_PORT, NOT_ENGLISH, pointsAtScreen, tabKey, type ListenItem, type TabListen, type VideoAbout, type VideoEvent, type VideoRequest } from './protocol';

type Port = Browser.runtime.Port;

interface Session {
  id: string;
  port: Port;
  tabId: number;
  started: boolean;
  about?: VideoAbout;
}

/** small models that are good enough to pick; anything can be chosen in the settings */
export const PICK_DEFAULTS = { claude: 'claude-haiku-5-5', codex: 'gpt-6-luna' } as const;
/** Claude Haiku checks unless changed (DEFAULT_LISTEN.checker): as accurate as Luna on 8 claims, and faster (median 9 s against 14 s) */
export const CHECK_DEFAULTS = PICK_DEFAULTS;

const IDLE_MS = 2 * 60_000;
/** a reading is asked for every 2 seconds while Resource use is visible */
const LOAD_MS = 6000;
const MAX_ITEMS = 100;
const MAX_PICTURES = 40;
/** how long a check waits for the page to hand over its picture */
const PICTURE_MS = 1500;
const HOUR = 60 * 60_000;
const EMPTY: TabListen = { listening: 0, items: [], heard: '', problem: '' };

const sessionOf = (itemId: string) => itemId.slice(0, itemId.lastIndexOf(':'));

export function companionOptions(p: ListenPrefs) {
  const agent = p.detector === 'claude' || p.detector === 'codex' ? p.detector : null;
  return {
    detector: p.detector,
    chosen: p.detectorChosen,
    model: agent ? p.pickModel[agent] ?? PICK_DEFAULTS[agent] : null,
    effort: agent ? 'low' : null,
    everySeconds: p.everySeconds,
    claims: p.claims,
    questions: p.questions,
  };
}

function problemText(code: string, message: string): string {
  if (message === 'Unknown message') return 'Update the Page Remix companion app to use live fact-check.';
  if (code === 'companion') return 'Live fact-check needs the Page Remix companion app. Set it up from Ask AI.';
  return message || 'Listening stopped unexpectedly.';
}

/** `allowed`: may this page use live fact-check (an enabled mod for it, with access)? */
export function setupListen(allowed: (sender: Browser.runtime.MessageSender) => Promise<boolean>) {
  const sessions = new Map<string, Session>();
  /** item id -> its tab, while it's being checked */
  const checking = new Map<string, number>();
  /** item id -> the video that asked about it, when that isn't the session it was found in (it reconnected since) */
  const askedBy = new Map<string, Session>();
  const tabs = new Map<number, TabListen>();
  /** item id -> the video when it was said. In memory only: never stored, and gone with the page. */
  const pictures = new Map<string, string>();
  let native: Port | null = null;
  /** what the companion last said it uses */
  let load: { at: number; reading: ListenLoad } | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let automatic: number[] = [];

  // ------------------------------------------------------------ what each tab heard
  /** One change at a time, so two videos in a tab can't overwrite each other's items. */
  let writes = Promise.resolve();
  function update(tabId: number, change: (t: TabListen) => void) {
    writes = writes
      .then(async () => {
        let t = tabs.get(tabId);
        if (!t) {
          const key = tabKey(tabId);
          t = structuredClone(((await browser.storage.session.get(key))[key] as TabListen | undefined) ?? EMPTY);
          // checks that a stopped background left behind
          t.items = t.items.map((i) => (i.state === 'checking' && !checking.has(i.id) ? { ...i, state: 'failed', error: 'The check was interrupted.' } : i));
          tabs.set(tabId, t);
        }
        change(t);
        t.listening = [...sessions.values()].filter((s) => s.tabId === tabId && s.started).length;
        t.items = t.items.slice(-MAX_ITEMS);
        await browser.storage.session.set({ [tabKey(tabId)]: t });
      })
      .catch((e) => console.warn('listen: could not save', e));
    return writes;
  }
  browser.tabs.onRemoved.addListener((tabId) => {
    writes = writes.then(async () => {
      tabs.delete(tabId);
      await browser.storage.session.remove(tabKey(tabId));
    }).catch(() => {});
  });

  const post = (s: Session, ev: VideoEvent) => {
    try {
      s.port.postMessage(ev);
    } catch {
      /* the page went away */
    }
  };
  /** Changes an item, saves it and shows it on the video it came from. */
  async function setItem(tabId: number, id: string, change: Partial<ListenItem>): Promise<ListenItem | undefined> {
    let item: ListenItem | undefined;
    await update(tabId, (t) => {
      const i = t.items.findIndex((x) => x.id === id);
      if (i >= 0) item = t.items[i] = { ...t.items[i], ...change };
    });
    const s = askedBy.get(id) ?? sessions.get(sessionOf(id));
    if (item && s) post(s, { type: 'item', item });
    return item;
  }

  // ------------------------------------------------------------ companion
  function ensureNative(): Port {
    clearTimeout(idle);
    if (native) return native;
    const p = connectCompanion();
    native = p;
    p.onMessage.addListener((m: any) => void onCompanion(m).catch((e) => console.warn('listen', e)));
    p.onDisconnect.addListener(() => {
      void browser.runtime.lastError;
      if (native !== p) return;
      native = null;
      load = null;
      for (const s of [...sessions.values()]) if (s.started) fail(s, problemText('companion', ''));
      for (const [id, tabId] of checking) void setItem(tabId, id, { state: 'failed', error: problemText('companion', '') });
      checking.clear();
    });
    return p;
  }
  function toNative(msg: Record<string, unknown>) {
    try {
      ensureNative().postMessage(msg);
    } catch (e) {
      console.warn('listen: companion', e);
    }
  }
  function letGo() {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (checking.size || [...sessions.values()].some((s) => s.started)) return;
      native?.disconnect();
      native = null;
      load = null;
    }, IDLE_MS);
  }

  async function onCompanion(m: any) {
    if (m?.type === 'usage') {
      load = { at: Date.now(), reading: { cpu: Number(m.cpu) || 0, memory: Number(m.memory) || 0, gpu: m.gpu ?? null, gpuMemory: m.gpuMemory ?? null } };
      return;
    }
    if (m?.type === 'listenUse') return void recordListenUse(String(m.agent), String(m.purpose), m.input, m.output);
    if (m?.type === 'listenAnswer') {
      const tabId = checking.get(m.id);
      if (tabId === undefined) return;
      checking.delete(m.id);
      letGo();
      await setItem(tabId, m.id, m.ok
        ? { state: 'done', verdict: m.verdict, answer: String(m.answer), source: String(m.source ?? ''), error: undefined }
        : { state: 'failed', error: String(m.message) });
      return;
    }
    const s = sessions.get(m?.id);
    if (m?.type === 'error') {
      if (s) fail(s, problemText('failed', String(m.message)));
      else if (checking.has(m.id)) await onCompanion({ type: 'listenAnswer', id: m.id, ok: false, message: problemText('failed', String(m.message)) });
      return;
    }
    if (m?.type !== 'listen' || !s) return;
    if (m.event === 'ready') post(s, { type: 'ready' });
    else if (m.event === 'heard') void update(s.tabId, (t) => (t.heard = `${t.heard} ${m.text}`.slice(-400)));
    else if (m.event === 'language') setProblem(s, m.english ? '' : NOT_ENGLISH);
    else if (m.event === 'problem') setProblem(s, String(m.message));
    else if (m.event === 'error') fail(s, problemText(m.code, String(m.message)));
    else if (m.event === 'items') {
      const { listen } = await getPrefs();
      for (const raw of m.items as ListenItem[]) {
        const item: ListenItem = { id: raw.id, kind: raw.kind, text: raw.text, said: raw.said, context: raw.context, about: s.about, at: Date.now(), state: 'new' };
        const auto = (item.kind === 'question' ? listen.autoAnswer : listen.autoCheck) && mayAutomate(listen.autoPerHour);
        if (auto) item.state = 'checking';
        await update(s.tabId, (t) => void t.items.push(item));
        post(s, { type: 'item', item, ago: Number((raw as { ago?: number }).ago) || 0 });
        if (auto) void send(item, s.tabId, listen);
      }
    }
  }
  function setProblem(s: Session, message: string) {
    post(s, { type: 'problem', message });
    void update(s.tabId, (t) => (t.problem = message));
  }

  // ------------------------------------------------------------ checking
  function mayAutomate(perHour: number) {
    const now = Date.now();
    automatic = automatic.filter((t) => now - t < HOUR);
    if (automatic.length >= perHour) return false;
    automatic.push(now);
    return true;
  }
  async function pictureOf(item: ListenItem, p: ListenPrefs): Promise<string | undefined> {
    if (p.picture === 'never' || (p.picture === 'pointing' && !pointsAtScreen(item))) return;
    for (const end = Date.now() + PICTURE_MS; !pictures.has(item.id) && Date.now() < end && sessions.has(sessionOf(item.id)); )
      await new Promise((ok) => setTimeout(ok, 50));
    return pictures.get(item.id);
  }
  async function send(item: ListenItem, tabId: number, p: ListenPrefs) {
    checking.set(item.id, tabId);
    const picture = await pictureOf(item, p);
    const { agent, model, effort } = p.checker;
    toNative({
      type: 'listenCheck', id: item.id, kind: item.kind, text: item.text, said: item.said, context: item.context, about: item.about, picture,
      agent, model: model ?? CHECK_DEFAULTS[agent], effort: effort ?? 'low', web: p.web,
    });
  }
  async function check(tabId: number, id: string, from?: Session) {
    if (from && from.id !== sessionOf(id)) askedBy.set(id, from);
    if (checking.has(id)) return;
    const { listen } = await getPrefs();
    const item = await setItem(tabId, id, { state: 'checking', error: undefined });
    if (!item) {
      askedBy.delete(id);
      if (from) post(from, { type: 'gone', id });
    } else if (!checking.has(id)) await send(item, tabId, listen);
  }

  // ------------------------------------------------------------ videos
  function stop(s: Session) {
    if (!s.started) return;
    s.started = false;
    toNative({ type: 'listenStop', id: s.id });
    void update(s.tabId, (t) => (t.problem = ''));
    letGo();
  }
  function fail(s: Session, message: string) {
    if (s.started) stop(s);
    post(s, { type: 'stopped', message });
    void update(s.tabId, (t) => (t.problem = message));
  }
  async function start(s: Session) {
    if (s.started) return;
    if (!(await allowed(s.port.sender!))) return post(s, { type: 'stopped', message: 'Live fact-check is off for this page.' });
    const { listen } = await getPrefs();
    if (sessions.get(s.id) !== s || s.started) return;
    s.started = true;
    toNative({ type: 'listenStart', id: s.id, options: companionOptions(listen) });
    void update(s.tabId, (t) => (t.problem = ''));
  }

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== LISTEN_PORT) return;
    const tabId = port.sender?.tab?.id;
    if (port.sender?.id !== browser.runtime.id || tabId === undefined) return port.disconnect();
    const s: Session = { id: crypto.randomUUID(), port, tabId, started: false };
    sessions.set(s.id, s);
    port.onMessage.addListener((m: VideoRequest) => {
      if (m.type === 'start') void start(s);
      else if (m.type === 'stop') stop(s);
      else if (m.type === 'audio') {
        if (s.started) toNative({ type: 'listenAudio', id: s.id, pcm: m.pcm, flush: m.flush });
      } else if (m.type === 'about') s.about = m.about;
      else if (typeof m.id === 'string') {
        // items are looked up in this tab only
        if (m.type === 'check') void check(tabId, m.id, s);
        else if (m.type === 'picture') {
          if (sessionOf(m.id) !== s.id) return;
          pictures.set(m.id, m.jpeg);
          if (pictures.size > MAX_PICTURES) pictures.delete(pictures.keys().next().value!);
        } else if (m.type === 'dismiss') void setItem(tabId, m.id, { state: 'dismissed' });
      }
    });
    port.onDisconnect.addListener(() => {
      void browser.runtime.lastError; // a closing page ends its port with an error
      stop(s);
      sessions.delete(s.id);
      for (const [id, from] of askedBy) if (from === s) askedBy.delete(id);
      for (const id of [...pictures.keys()]) if (sessionOf(id) === s.id) pictures.delete(id);
      void update(tabId, () => {});
    });
  });

  return {
    /** Settings changed: videos being listened to follow at once. */
    async settingsChanged() {
      const { listen } = await getPrefs();
      for (const s of sessions.values()) if (s.started) toNative({ type: 'listenOptions', id: s.id, options: companionOptions(listen) });
    },
    /** The mod was turned off, or access was taken away. */
    async recheck() {
      for (const s of [...sessions.values()]) if (s.started && !(await allowed(s.port.sender!))) fail(s, 'Live fact-check was turned off for this page.');
    },
    /** For Resource use: videos listened to and what the companion uses for them, or null when it isn't running. */
    usage(): { videos: number; load: ListenLoad | null } | null {
      if (!native) return null;
      try {
        native.postMessage({ type: 'usage' }); // not toNative: being looked at must not keep the companion running
      } catch {
        /* it just closed */
      }
      return { videos: [...sessions.values()].filter((s) => s.started).length, load: load && Date.now() - load.at < LOAD_MS ? load.reading : null };
    },
    /** from the side panel */
    check: (tabId: number, id: string) => check(tabId, id),
    async clear(tabId: number) {
      await update(tabId, (t) => {
        t.items = t.items.filter((i) => i.state === 'checking');
        t.heard = '';
      });
    },
  };
}
