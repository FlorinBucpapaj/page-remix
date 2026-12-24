/**
 * "Ask AI": chat with the AI agent you're logged in to on this computer
 * (Codex with your ChatGPT plan, or Claude Code), through the companion app.
 *
 * The agent can see and act in your tab through browser tools (see
 * lib/agentTools.ts); in "Ask first" mode every action waits for your OK.
 * It can also propose mods; the extension validates them and shows the usual
 * install preview. Nothing is installed without the user's click.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { browser, type Browser } from 'wxt/browser';
import { buildChatPrompt, buildFixMessage, modsInReply, transcriptOf } from '@/core/learn';
import { describeReset, parseUsageLimit } from '@/core/usageLimit';
import { summarizeCaptures } from '@/core/recording';
import type { Mod } from '@/core/schema';
import { matchesOrigin } from '@/core/scope';
import { parseMod } from '@/core/validate';
import {
  ASK_USER,
  describeCall,
  isCaptureDenied,
  parsePlan,
  parseQuestion,
  runTool,
  SCREENSHOT_ACCESS,
  toolKind,
  toolsForMode,
  UPDATE_PLAN,
  steerNote,
  withSteer,
  type Question,
  type ToolContext,
  type ToolMode,
  type ToolResult,
} from '@/lib/agentTools';
import { APP_TOOL_NAMES } from '@/lib/appTools';
import {
  chatTitle,
  deleteChat,
  getChat,
  groupChats,
  listChats,
  migrateLegacyChats,
  onChatsChanged,
  saveChat,
  setChatTitle,
  type ChatMod,
  type ChatMsg,
  type Part,
  type PlanPart,
  type PlanStep,
  type SavedChat,
  type ToolPart,
} from '@/lib/chats';
import { capturesFor, countCaptures } from '@/lib/db';
import { prepareImage, toDataUrl, type ImageData } from '@/lib/images';
import { unwatchAll, watchTab } from '@/lib/netWatch';
import { readPageOutline, readSiteSession } from '@/lib/page';
import { getSiteIcons, saveSiteIcon, saveSiteIconForTab } from '@/lib/siteIcons';
import { starterMods } from '@/lib/starters';
import type { InstalledMod } from '@/lib/storage';
import designDoc from '../../../docs/mod-design.md?raw';
import formatDoc from '../../../docs/mod-format.md?raw';
import { usePrefs, type ActiveTab } from './hooks';
import {
  AgentMark,
  IconAlert,
  IconArrowDown,
  IconArrowUp,
  IconCamera,
  IconCheck,
  IconChevronDown,
  IconCompose,
  IconCopy,
  IconCursor,
  IconEye,
  IconGlobe,
  IconHelp,
  IconHistory,
  IconLayers,
  IconPaperclip,
  IconPencil,
  IconPlus,
  IconPuzzle,
  IconStop,
  IconTrash,
  IconX,
  subscriptionName,
} from './icons';
import { FindBar, useFindShortcut } from './FindBar';
import { Annotator, Lightbox, type AnnotatorResult } from './ImageTools';
import { InstallPreview } from './InstallPreview';
import { Markdown } from './Markdown';
import { useSlashMenu, type SlashCommand } from './SlashMenu';
import { useDictation } from './Dictation';
import { COMPANION_URL, companionOs, connectCompanion, LINUX_COMPANION } from '@/lib/companion';
import { DEFAULT_PREFS, ModelPicker, ModeMenu, resolvePick, type Agent, type AiPrefs, type Pick } from './ModelPicker';
import { useEndpointChoice } from './panels';
import { formatDuration, historyStep, hostOf, timeAgo, type HistoryNav } from './util';

const MAX_ATTACHMENTS = 6;
/** opens an image in the full-panel viewer (sent images, screenshots in steps) */
const ViewImage = createContext<(src: string, alt?: string) => void>(() => {});

interface Attachment {
  id: string;
  im: ImageData;
  url: string;
  name: string;
}
interface Busy {
  id: string;
  origin: string;
  status: string;
  parts: Part[];
  /** when the reply started (Date.now()), for the elapsed timer */
  startedAt: number;
}
/** a message typed while the agent works; sent when it's done */
interface Queued {
  id: string;
  text: string;
  attachments: Attachment[];
  /**
   * "Send now": handed to the agent with its next tool result, while it
   * works. If the reply ends first, it's sent right after as usual.
   */
  steer?: boolean;
}
type Approval =
  | { kind: 'act'; label: string; host: string }
  | { kind: 'access'; origin: string };

// ---------------------------------------------------------------- companion connection

type Incoming = {
  type: string;
  id?: string;
  text?: string;
  sessionId?: string | null;
  message?: string;
  agents?: Agent[];
  version?: number;
  callId?: string;
  name?: string;
  args?: Record<string, any>;
  steps?: unknown[];
};

function useCompanion() {
  const port = useRef<Browser.runtime.Port | null>(null);
  const handlers = useRef(new Map<string, (m: Incoming) => void>());
  const [state, setState] = useState<{ status: 'connecting' | 'ready' | 'missing'; error?: string; agents: Agent[]; version: number }>({
    status: 'connecting',
    agents: [],
    version: 0,
  });

  const connect = useCallback(() => {
    setState({ status: 'connecting', agents: [], version: 0 });
    let p: Browser.runtime.Port;
    try {
      p = connectCompanion();
    } catch (e) {
      setState({ status: 'missing', error: String(e), agents: [], version: 0 });
      return;
    }
    port.current = p;
    p.onMessage.addListener((m: Incoming) => {
      if (m.type === 'hello') setState({ status: 'ready', agents: m.agents ?? [], version: m.version ?? 1 });
      else if (m.id) handlers.current.get(m.id)?.(m);
    });
    p.onDisconnect.addListener(() => {
      const error = browser.runtime.lastError?.message;
      port.current = null;
      for (const h of handlers.current.values()) h({ type: 'error', message: 'The companion app closed.' });
      handlers.current.clear();
      setState((s) => ({ status: 'missing', error, agents: s.agents, version: s.version }));
    });
    p.postMessage({ type: 'hello' });
  }, []);

  useEffect(() => {
    connect();
    return () => port.current?.disconnect();
  }, [connect]);

  const request = useCallback((msg: Record<string, unknown>, onMessage: (m: Incoming) => void) => {
    const id = crypto.randomUUID();
    handlers.current.set(id, (m) => {
      onMessage(m);
      if (m.type === 'done' || m.type === 'error') handlers.current.delete(id);
    });
    port.current?.postMessage({ ...msg, id });
    return id;
  }, []);
  const post = useCallback((msg: Record<string, unknown>) => port.current?.postMessage(msg), []);
  const cancel = useCallback((id: string) => port.current?.postMessage({ type: 'cancel', id }), []);

  return { ...state, connect, request, post, cancel };
}

function useAiPrefs(): [AiPrefs, (p: AiPrefs) => void] {
  const [prefs, setPrefs] = useState<AiPrefs>(DEFAULT_PREFS);
  useEffect(() => {
    void browser.storage.local.get('aiPrefs').then((r) => r.aiPrefs && setPrefs({ ...DEFAULT_PREFS, ...(r.aiPrefs as AiPrefs) }));
  }, []);
  const save = useCallback((p: AiPrefs) => {
    setPrefs(p);
    void browser.storage.local.set({ aiPrefs: p });
  }, []);
  return [prefs, save];
}

/** The 20 most recent saved chats, kept up to date across panels. */
function useRecentChats() {
  const [chats, setChats] = useState<SavedChat[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => void listChats().then((c) => live && setChats(c));
    void migrateLegacyChats().catch(() => {}).finally(load);
    const off = onChatsChanged(load);
    return () => {
      live = false;
      off();
    };
  }, []);
  return chats;
}

/**
 * The mod a chat is about: the last mod the AI proposed in it. An add-on is
 * filed under the mod it extends.
 */
function chatModFrom(messages: ChatMsg[], installed: Record<string, InstalledMod>): ChatMod | undefined {
  const proposed: { id: string; name: string; extends?: string }[] = [];
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    for (const raw of modsInReply(m.text) as Record<string, unknown>[]) {
      if (typeof raw.id !== 'string') continue;
      proposed.push({
        id: raw.id,
        name: typeof raw.name === 'string' && raw.name ? raw.name : raw.id,
        ...(typeof raw.extends === 'string' ? { extends: raw.extends } : {}),
      });
    }
  }
  const last = proposed[proposed.length - 1];
  if (!last) return undefined;
  if (!last.extends) return { id: last.id, name: last.name };
  const baseName =
    installed[last.extends]?.mod.name ??
    starterMods.find((s) => s.id === last.extends)?.name ??
    proposed.find((p) => p.id === last.extends)?.name ??
    last.extends;
  return { id: last.id, name: last.name, base: { id: last.extends, name: baseName } };
}

type SiteIcons = Record<string, { src: string }>;

/** Saved site icons, kept up to date. */
function useSiteIcons(): SiteIcons {
  const [icons, setIcons] = useState<SiteIcons>({});
  useEffect(() => {
    const load = () => void getSiteIcons().then(setIcons);
    load();
    const changed = (c: Record<string, unknown>, area: string) => area === 'local' && 'siteIcons' in c && load();
    browser.storage.onChanged.addListener(changed);
    return () => browser.storage.onChanged.removeListener(changed);
  }, []);
  return icons;
}

function SiteIcon({ origin, icons, size = 14 }: { origin: string; icons: SiteIcons; size?: number }) {
  const src = icons[origin]?.src;
  return src ? <img className="site-icon" src={src} width={size} height={size} alt="" /> : <IconGlobe size={size} className="site-icon" />;
}

/**
 * Keeps the panel's scroll area (<main>) at the bottom while new content
 * arrives, but only if you were already at the bottom (`stick`). Returns a
 * ref for the chat's root element, whose size changes signal new content.
 */
function useScrollFollow(
  scroller: React.MutableRefObject<HTMLElement | null>,
  stick: React.MutableRefObject<boolean>,
  follow: React.MutableRefObject<boolean>,
  onAtEnd: (atEnd: boolean) => void,
) {
  const cleanup = useRef<(() => void) | null>(null);
  const report = useRef(onAtEnd);
  report.current = onAtEnd;
  return useCallback((el: HTMLDivElement | null) => {
    cleanup.current?.();
    cleanup.current = null;
    const main = el?.closest('main');
    if (!el || !main) return;
    scroller.current = main;
    const onScroll = () => {
      const atEnd = main.scrollHeight - main.scrollTop - main.clientHeight < 40;
      if (follow.current) stick.current = atEnd;
      report.current(atEnd);
    };
    const ro = new ResizeObserver(() => {
      if (follow.current && stick.current) main.scrollTop = main.scrollHeight;
    });
    ro.observe(el);
    main.addEventListener('scroll', onScroll, { passive: true });
    cleanup.current = () => {
      ro.disconnect();
      main.removeEventListener('scroll', onScroll);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * Who writes chat titles: Claude Haiku (low effort) if you have Claude Code,
 * otherwise the newest GPT Luna (low) your ChatGPT plan offers; null means
 * the first message is the title.
 */
function titleModel(agents: Agent[]): { agent: string; model: string; effort: string | null } | null {
  const usable = (id: string) => agents.find((a) => a.id === id && a.available && a.loggedIn !== false);
  const haiku = usable('claude')?.models?.find((m) => /haiku/i.test(m.id));
  if (haiku) return { agent: 'claude', model: haiku.id, effort: 'low' };
  const luna = usable('codex')?.models?.find((m) => /luna/i.test(m.id));
  if (luna) return { agent: 'codex', model: luna.id, effort: luna.efforts.includes('low') ? 'low' : (luna.efforts[0] ?? null) };
  return null;
}

function titlePrompt(site: string, text: string) {
  return `Write a title for a chat, 2 to 6 words, in the language of the message. Reply with the title only: no quotes, no ending punctuation.

The chat is about the website ${site}. Its first message:
${text.slice(0, 2000)}`;
}

/** The model's reply as a one-line title, or null if it isn't usable. */
function cleanTitle(raw: string): string | null {
  const line = raw.trim().split('\n')[0].replace(/^title:\s*/i, '').replace(/^["'`*]+|["'`*.!]+$/g, '').trim();
  return line && line.length <= 80 ? line : null;
}

// ---------------------------------------------------------------- panel

export function ChatPanel({
  active,
  installed,
  onOpen,
}: {
  active: ActiveTab | null;
  installed: Record<string, InstalledMod>;
  onOpen: (id: string) => void;
}) {
  const companion = useCompanion();
  const [prefs, setPrefs] = useAiPrefs();
  const [appPrefs] = usePrefs();
  /** the chat on screen; null = a new chat that isn't saved yet */
  const [chat, setChat] = useState<SavedChat | null>(null);
  const [showRecent, setShowRecent] = useState(false);
  const recent = useRecentChats();
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [notice, setNotice] = useState<{ text: string; action?: { label: string; run: () => void } } | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [useRecording, setUseRecording] = useState(true);
  const [usePage, setUsePage] = useState(true);
  const [recordingCount, setRecordingCount] = useState(0);
  const [preview, setPreview] = useState<{ mod: Mod; warnings: string[] } | null>(null);
  const [queued, setQueued] = useState<Queued[]>([]);
  /** the queue waits after Stop or an error, until you resume it */
  const [queuePaused, setQueuePaused] = useState(false);
  /** the queue as tool results see it (they run outside React's render) */
  const queuedRef = useRef<Queued[]>([]);
  queuedRef.current = queued;
  /** a question the agent asked with ask_user, waiting for the user */
  const [question, setQuestion] = useState<Question | null>(null);
  const replyToQuestion = useRef<((a: string | null) => void) | null>(null);
  /** the usage-limit error you dismissed (its timestamp) */
  const [limitDismissed, setLimitDismissed] = useState(0);
  const answer = useRef<((v: 'allow' | 'always' | 'deny') => void) | null>(null);
  const allowAll = useRef(false);
  const toolCtx = useRef<ToolContext>({ tabId: -1, labels: new Map() });

  // The site the agent works on: the tab's, or, while it works, the one it started on.
  const activeOrigin = active?.origin ?? null;
  const origin = busy?.origin ?? activeOrigin;
  const { include } = useEndpointChoice(origin);
  const messages = chat?.messages ?? [];

  useEffect(() => {
    setRecordingCount(0);
    if (origin) void countCaptures(origin).then(setRecordingCount);
  }, [origin]);

  // Switching to another site shows the chat you last had open there (or its newest one).
  // Not while the agent works, and not when the agent itself navigates away.
  const shownId = useRef<string | null>(null);
  const lastPerSite = useRef(new Map<string, string | null>());
  const seenOrigin = useRef<string | null>(null);
  const ready = recent !== null; // older chats are migrated by then
  useEffect(() => {
    if (!ready || activeOrigin === seenOrigin.current) return;
    seenOrigin.current = activeOrigin;
    if (busy || !activeOrigin) return;
    const site = activeOrigin;
    const remembered = lastPerSite.current.get(site);
    if (remembered === null) return show(null);
    void (remembered ? getChat(remembered) : listChats().then((l) => l.find((c) => c.origin === site))).then(
      (c) => seenOrigin.current === site && show(c ?? null),
    );
  }, [activeOrigin, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  function show(c: SavedChat | null) {
    if (shownId.current !== (c?.id ?? null)) {
      allowAll.current = false;
      // queued messages belong to the chat they were typed in
      setQueued([]);
      setQueuePaused(false);
    }
    shownId.current = c?.id ?? null;
    setChat(c);
    const site = c?.origin ?? activeOrigin;
    if (site) lastPerSite.current.set(site, c?.id ?? null);
  }

  // AI-written titles, applied to every later save of that chat
  const aiTitles = useRef(new Map<string, string>());
  const saveFor = useCallback((next: SavedChat) => {
    const title = aiTitles.current.get(next.id);
    if (title) next = { ...next, title };
    if (shownId.current === next.id) setChat(next);
    void saveChat(next);
  }, []);

  const writeTitle = (c: SavedChat, text: string) => {
    const tm = titleModel(companion.agents);
    if (!tm) return;
    let reply = '';
    companion.request({ type: 'chat', ...tm, prompt: titlePrompt(hostOf(c.origin), text) }, (m) => {
      if (m.type === 'delta') reply += m.text ?? '';
      if (m.type !== 'done') return;
      const title = cleanTitle(reply || m.text || '');
      if (!title) return;
      aiTitles.current.set(c.id, title);
      setChat((cur) => (cur?.id === c.id ? { ...cur, title } : cur));
      void setChatTitle(c.id, title);
    });
  };

  // Keep the open chat in sync when another window's panel continues it.
  useEffect(() => {
    if (!recent || !chat || busy) return;
    const fresh = recent.find((c) => c.id === chat.id);
    if (fresh && fresh.updatedAt > chat.updatedAt) setChat(fresh);
  }, [recent]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scrolling: follow new content while you're at the bottom; stay put if you scrolled up.
  // Opening the tab or another chat starts at the bottom; the recent list starts at the top.
  const stick = useRef(true);
  const follow = useRef(true);
  follow.current = !showRecent;
  const scroller = useRef<HTMLElement | null>(null);
  const [atEnd, setAtEnd] = useState(true);
  const rootRef = useScrollFollow(scroller, stick, follow, setAtEnd);
  const scrollToEnd = () => {
    stick.current = true;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' });
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    stick.current = !showRecent;
    if (el) el.scrollTop = showRecent ? 0 : el.scrollHeight;
  }, [chat?.id, showRecent]);

  const siteIcons = useSiteIcons();
  useEffect(() => {
    // refresh the icon of a site you chat about when its tab is open
    if (active && activeOrigin) void browser.tabs.get(active.tabId).then((t) => saveSiteIcon(t, { onlyKnown: true })).catch(() => {});
  }, [activeOrigin]); // eslint-disable-line react-hooks/exhaustive-deps

  const agents = companion.agents;
  const pick = resolvePick(agents, prefs);
  const agent = agents.find((a) => a.id === pick?.agent);
  const mode: ToolMode = companion.version >= 2 ? prefs.mode : 'off';
  const siteMods = Object.values(installed).filter((im) => origin && matchesOrigin(im.mod, origin));

  // "Continue with <other agent>" after a usage limit: resend once the switch has rendered
  const resendOnSwitch = useRef<{ agent: string; text: string } | null>(null);
  useEffect(() => {
    const r = resendOnSwitch.current;
    if (!r || agent?.id !== r.agent || busy) return;
    resendOnSwitch.current = null;
    void send(r.text);
  }, [agent?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const setPick = (p: Pick) => setPrefs({ ...prefs, agent: p.agent, picks: { ...prefs.picks, [p.agent]: { model: p.model, effort: p.effort, fast: p.fast } } });
  const setMode = (m: ToolMode) => setPrefs({ ...prefs, mode: m });

  // ------------------------------------------------------------ attachments

  const addFiles = async (files: Iterable<File | Blob>) => {
    const list = [...files].filter((f) => f.type.startsWith('image/'));
    if (!list.length) return;
    const room = MAX_ATTACHMENTS - attachments.length;
    if (room <= 0) return setNotice({ text: `Up to ${MAX_ATTACHMENTS} images per message.` });
    const added: Attachment[] = [];
    for (const f of list.slice(0, room)) {
      try {
        const im = await prepareImage(f);
        added.push({ id: crypto.randomUUID(), im, url: toDataUrl(im), name: (f as File).name || 'image' });
      } catch {
        setNotice({ text: "That image couldn't be read." });
      }
    }
    setAttachments((a) => [...a, ...added].slice(0, MAX_ATTACHMENTS));
  };

  // Images: a full-panel viewer, and drawing on an attachment before it's sent
  const [viewing, setViewing] = useState<{ src: string; alt?: string; attId?: string } | null>(null);
  const [drawing, setDrawing] = useState<string | null>(null);
  const drawingAtt = drawing ? attachments.find((a) => a.id === drawing) : undefined;
  const viewImage = useCallback((src: string, alt?: string) => setViewing({ src, alt }), []);
  // the messages list: what "Find in chat" searches
  // (a state setter as the ref, so FindBar sees the element change)
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const [find, setFind] = useState({ open: false, key: 0 });
  const openFind = () => setFind((f) => ({ open: true, key: f.key + 1 }));
  useFindShortcut(openFind);
  const finishDrawing = async (id: string, r: AnnotatorResult) => {
    setDrawing(null);
    // same size rules as any attachment (the editor always returns a PNG)
    const bytes = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
    const im = await prepareImage(new Blob([bytes], { type: r.mime })).catch(() => ({ mime: r.mime, data: r.data }) as ImageData);
    setAttachments((list) => list.map((a) => (a.id === id ? { ...a, im, url: toDataUrl(im) } : a)));
  };

  const captureTab = async (allowNow = false) => {
    if (!active) return;
    setNotice(null);
    // asked from the notice's button: that click lets us ask Chrome
    if (allowNow && !(await browser.permissions.request({ origins: [SCREENSHOT_ACCESS] }).catch(() => false))) return;
    const tab = await browser.tabs.get(active.tabId);
    try {
      const url = await browser.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      await addFiles([await (await fetch(url)).blob()]);
    } catch (e) {
      if (isCaptureDenied(e) && !allowNow) {
        setNotice({
          text: 'Chrome only lets extensions take screenshots with its "all sites" permission. This also grants site access for installed mods.',
          action: { label: 'Allow screenshots', run: () => void captureTab(true) },
        });
      } else setNotice({ text: "Couldn't capture this tab. Browser pages (like the new tab page) can't be captured." });
    }
  };

  // ------------------------------------------------------------ sending

  /** First message of a session; `earlier` is the chat so far when switching agents mid-chat. */
  async function buildContextPrompt(text: string, earlier: ChatMsg[] = []) {
    const recording =
      useRecording && recordingCount ? summarizeCaptures(origin!, await capturesFor(origin!), { include }) : null;
    const page = usePage && active ? await readPageOutline(active.tabId) : null;
    const example = starterMods.find((m) => m.id === 'twitch-watch-insights') ?? starterMods[0];
    return buildChatPrompt(
      {
        site: origin!,
        agentName: agent!.name,
        formatDoc,
        designDoc,
        exampleMod: JSON.stringify(example),
        recording,
        page,
        installed: siteMods.map((im) => im.mod),
        available: starterMods
          .filter((m) => matchesOrigin(m, origin!))
          .map((m) => ({ id: m.id, name: m.name, description: m.description })),
        tools: mode === 'off' ? 'none' : mode === 'read' ? 'read' : 'act',
        askUser: companion.version >= 2,
        scriptsAllowed: appPrefs.allowScripts,
        otherSiteMods: Object.keys(installed).length - siteMods.length,
        ...(earlier.length ? { earlier: transcriptOf(earlier) } : {}),
      },
      text,
    );
  }

  const ask = (a: Approval) =>
    new Promise<'allow' | 'always' | 'deny'>((resolve) => {
      answer.current = (v) => {
        answer.current = null;
        setApproval(null);
        resolve(v);
      };
      setApproval(a);
    });

  /** Sends a message: what's in the composer, or (fromQueue) a queued one. */
  async function send(raw: string, atts: Attachment[] = attachments, fromQueue = false) {
    const text = raw.trim() || (atts.length ? 'Here is an image.' : '');
    if (!text || !agent || !pick || busy) return;
    if (!origin || !active) return setNotice({ text: 'Open a website to continue this chat.' });
    const now = Date.now();
    const base: SavedChat = chat ?? { id: crypto.randomUUID(), origin, title: '', agent: null, sessionId: null, messages: [], createdAt: now, updatedAt: now };
    const sent = [...base.messages, { role: 'user' as const, text, ts: now, ...(atts.length ? { images: atts.map((a) => a.url) } : {}) }];
    const started: SavedChat = {
      ...base,
      title: base.messages.length && base.title ? base.title : chatTitle(sent),
      agent: agent.id,
      sessionId: base.agent === agent.id ? base.sessionId : null,
      messages: sent,
      updatedAt: now,
    };
    const images = atts.map((a) => a.im);
    if (!chat) show(started);
    saveFor(started);
    if (!base.messages.length) writeTitle(started, text);
    void saveSiteIconForTab(active.tabId).catch(() => {});
    if (!fromQueue) {
      setInput('');
      setAttachments([]);
    }
    setNotice(null);
    setBusy({ id: '', origin, status: 'Preparing…', parts: [], startedAt: now });
    const runMode = mode;
    toolCtx.current = {
      tabId: active.tabId,
      labels: new Map(),
      installed,
      ai: {
        companion: companion.version,
        agents: agents.map((a) => ({ name: a.name, available: a.available, loggedIn: a.loggedIn, version: a.version })),
        current: `${agent.name}${pick.model ? ` ${pick.model}` : ''}${pick.effort ? `, effort ${pick.effort}` : ''}${pick.fast ? ', Fast' : ''}`,
        mode: runMode,
      },
    };
    // the network log sees responses from now on (only while a reply runs, and only with site access)
    if (runMode !== 'off') void watchTab(active.tabId);

    const context = started.sessionId ? text : await buildContextPrompt(text, base.messages);
    const session = usePage ? await readSiteSession(active.tabId, origin) : null;
    /** proves a "Send now" message in a tool result is the user's (new every turn; pages never see it) */
    const steerKey = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
    const toolNote = {
      off: 'none',
      read: 'read only (no clicking, typing or navigating)',
      ask: 'read and act; the panel asks the user to confirm each action for you, so call the tools directly',
      auto: 'read and act',
    }[runMode];
    const prompt = `${context}

[Side panel] Current tab: ${active.url}.${session ? ` Session on ${origin} appears ${session}; a missing control does not prove the user is signed out. Never request credentials.` : ''} Browser tools this turn: ${toolNote}.${canSteer ? ` ${steerNote(steerKey)}` : ''}`;

    // Text and steps as they arrive; mirrored into state for rendering.
    const parts: Part[] = [];
    let streamed = '';
    const flush = (status?: string) => setBusy((b) => b && { ...b, parts: parts.slice(), ...(status !== undefined ? { status } : {}) });
    const addText = (t: string) => {
      streamed += t;
      const last = parts[parts.length - 1];
      if (last?.type === 'text') parts[parts.length - 1] = { ...last, text: last.text + t };
      else parts.push({ type: 'text', text: t.replace(/^\n+/, '') });
      flush('');
    };
    const setStep = (id: string, patch: Partial<ToolPart>) => {
      const i = parts.findIndex((p) => p.type === 'tool' && p.id === id);
      if (i >= 0) parts[i] = { ...(parts[i] as ToolPart), ...patch };
      flush();
    };

    // one checklist per reply, kept where the agent first posted it
    const setPlan = (steps: PlanStep[]) => {
      const i = parts.findIndex((p) => p.type === 'plan');
      if (i >= 0) parts[i] = { type: 'plan', steps };
      else parts.push({ type: 'plan', steps });
      flush();
    };

    // The chat so far. "Send now" messages split the reply: what the agent did
    // until then, your message, then the rest of the reply.
    let history = started.messages;
    let segmentStart = now;
    /** Hands "Send now" messages to the agent with this tool result, and shows them in the chat. */
    const deliverSteer = (result: ToolResult): ToolResult => {
      const pending = queuedRef.current.filter((q) => q.steer);
      if (!pending.length) return result;
      const ids = new Set(pending.map((q) => q.id));
      queuedRef.current = queuedRef.current.filter((q) => !ids.has(q.id));
      setQueued((list) => list.filter((q) => !ids.has(q.id)));
      const ts = Date.now();
      const sofar: ChatMsg[] = parts.length
        ? [{ role: 'assistant', text: streamed, ts, ms: ts - segmentStart, ...(parts.some((p) => p.type !== 'text') ? { parts: parts.slice() } : {}) }]
        : [];
      const mine: ChatMsg[] = pending.map((q) => ({ role: 'user', text: q.text || 'Here is an image.', ts, ...(q.attachments.length ? { images: q.attachments.map((a) => a.url) } : {}) }));
      history = [...history, ...sofar, ...mine];
      parts.length = 0;
      streamed = '';
      segmentStart = ts;
      saveFor({ ...started, messages: history, updatedAt: ts });
      flush(`${agent.name} is reading your message…`);
      return withSteer(result, pending.map((q) => ({ text: q.text, images: q.attachments.map((a) => a.im) })), steerKey);
    };

    let queue = Promise.resolve();
    const onTool = async (m: Incoming) => {
      const name = m.name ?? '';
      const args = m.args ?? {};
      const callId = m.callId!;
      const respond = (result: ToolResult) => companion.post({ type: 'toolResult', callId, result: deliverSteer(result) });
      const ctx = toolCtx.current;

      if (name === ASK_USER) {
        const q = parseQuestion(args);
        parts.push({ type: 'tool', id: callId, name, label: describeCall(name, args, ctx.labels), status: 'waiting' });
        if (!q) {
          setStep(callId, { status: 'error', note: 'no question' });
          return respond({ content: [{ type: 'text', text: 'ask_user needs a "question".' }], isError: true });
        }
        flush(`${agent.name} is waiting for your answer…`);
        const reply = await askQuestion(q);
        if (reply === null) {
          setStep(callId, { status: 'denied', note: 'skipped' });
          return respond({ content: [{ type: 'text', text: 'The user skipped this question. Continue with your best judgment, or ask differently.' }] });
        }
        setStep(callId, { status: 'ok', note: reply });
        setBusy((b) => b && { ...b, status: 'Thinking…' });
        return respond({ content: [{ type: 'text', text: `The user answered: ${reply}` }] });
      }

      if (name === UPDATE_PLAN) {
        const steps = parsePlan(args);
        if (!steps) return respond({ content: [{ type: 'text', text: 'update_plan needs "steps": [{step, status}].' }], isError: true });
        setPlan(steps);
        return respond({ content: [{ type: 'text', text: 'Plan updated.' }] });
      }

      parts.push({ type: 'tool', id: callId, name, label: describeCall(name, args, ctx.labels), status: 'running' });
      flush(agent.name + ' is using the browser…');

      if (toolKind(name) === 'act' && runMode !== 'auto' && !allowAll.current) {
        if (runMode !== 'ask') {
          setStep(callId, { status: 'denied', note: 'not allowed in this mode' });
          return respond({ content: [{ type: 'text', text: 'Not allowed: the user chose read-only mode.' }], isError: true });
        }
        setStep(callId, { status: 'waiting' });
        const tab = await browser.tabs.get(ctx.tabId).catch(() => null);
        const decision = await ask({ kind: 'act', label: describeCall(name, args, ctx.labels), host: tab?.url ? hostOf(new URL(tab.url).origin) : '' });
        if (decision === 'deny') {
          setStep(callId, { status: 'denied' });
          return respond({ content: [{ type: 'text', text: 'The user declined this action. Ask them what to do instead.' }], isError: true });
        }
        if (decision === 'always') allowAll.current = true;
        setStep(callId, { status: 'running' });
      }

      let out = await runTool(ctx, name, args);
      if ('needsAccess' in out) {
        setStep(callId, { status: 'waiting' });
        const ok = (await ask({ kind: 'access', origin: out.needsAccess })) !== 'deny';
        if (!ok) {
          const shots = out.needsAccess === SCREENSHOT_ACCESS;
          setStep(callId, { status: 'denied', note: shots ? 'screenshots not allowed' : `no access to ${hostOf(out.needsAccess)}` });
          return respond({
            content: [{ type: 'text', text: shots ? 'The user did not allow screenshots. Use page_snapshot or read_text instead.' : `The user did not give Page Remix access to ${out.needsAccess}.` }],
            isError: true,
          });
        }
        setStep(callId, { status: 'running' });
        out = await runTool(ctx, name, args);
      }
      if ('needsAccess' in out) {
        setStep(callId, { status: 'error', note: 'no access' });
        return respond({ content: [{ type: 'text', text: `Page Remix has no access to ${out.needsAccess}.` }], isError: true });
      }
      const firstText = out.result.content.find((c) => c.type === 'text');
      setStep(callId, {
        status: out.result.isError ? 'error' : 'ok',
        ...(out.result.isError && firstText?.type === 'text' ? { note: firstText.text.slice(0, 160) } : {}),
        ...(out.thumbnail ? { thumb: out.thumbnail } : {}),
      });
      respond(out.result);
    };

    const finish = (next: SavedChat) => {
      answer.current?.('deny');
      replyToQuestion.current?.(null);
      unwatchAll();
      saveFor({ ...next, updatedAt: Date.now(), mod: chatModFrom(next.messages, installed) ?? next.mod });
      // "Send now" messages the agent never got (no tool call came): they go next, as a normal message
      setQueued((list) => (list.some((q) => q.steer) ? list.map((q) => (q.steer ? { ...q, steer: false } : q)) : list));
      setBusy(null);
    };

    const id = companion.request(
      {
        type: 'chat',
        agent: agent.id,
        prompt,
        sessionId: started.sessionId,
        ...(pick.model ? { model: pick.model } : {}),
        ...(pick.effort ? { effort: pick.effort } : {}),
        ...(pick.fast ? { fast: true } : {}),
        ...(images.length ? { images } : {}),
        // ask_user is offered in every mode; browser tools depend on the mode
        ...(companion.version >= 2 ? { tools: toolsForMode(runMode) } : {}),
      },
      (m) => {
        if (m.type === 'status') setBusy((b) => b && { ...b, status: m.text ?? '' });
        else if (m.type === 'delta') addText(m.text ?? '');
        else if (m.type === 'tool') queue = queue.then(() => onTool(m)).catch(() => {});
        else if (m.type === 'plan') {
          // Codex's built-in plan
          const steps = parsePlan({ items: m.steps });
          if (steps) setPlan(steps);
        }
        else if (m.type === 'done') {
          // after a "Send now" split, m.text may repeat what's already shown above it
          const split = history !== started.messages;
          const final = streamed || (split ? '' : m.text) || '';
          finish({
            ...started,
            sessionId: m.sessionId ?? started.sessionId,
            messages: [
              ...history,
              ...(split && !final && !parts.length
                ? []
                : [{ role: 'assistant' as const, text: final, ts: Date.now(), ms: Date.now() - segmentStart, ...(parts.some((p) => p.type !== 'text') ? { parts } : {}) }]),
            ],
          });
        } else if (m.type === 'error') {
          const msgs: ChatMsg[] = [...history];
          if (parts.length) msgs.push({ role: 'assistant', text: streamed, ts: Date.now(), ms: Date.now() - segmentStart, parts });
          msgs.push({ role: 'error', text: m.message ?? 'Something went wrong.', ts: Date.now() });
          // don't send queued messages into a failing or stopped chat
          setQueuePaused(true);
          finish({ ...started, messages: msgs });
        }
      },
    );
    setBusy((b) => b && { ...b, id, status: `Asking ${agent.name}…` });
  }

  const askQuestion = (q: Question) =>
    new Promise<string | null>((resolve) => {
      replyToQuestion.current = (a) => {
        replyToQuestion.current = null;
        setQuestion(null);
        resolve(a);
      };
      setQuestion(q);
    });

  const stop = () => {
    answer.current?.('deny');
    replyToQuestion.current?.(null);
    if (busy?.id) companion.cancel(busy.id);
  };

  // ------------------------------------------------------------ queue

  /** Enter while the agent works: keep the message and send it when the agent is done. */
  const enqueue = (steer = false) => {
    const text = input.trim();
    // while the agent waits on a question, the box answers it
    if (question && text) {
      replyToQuestion.current?.(text);
      setInput('');
      return;
    }
    if (!text && !attachments.length) return;
    const item: Queued = { id: crypto.randomUUID(), text, attachments, ...(steer ? { steer: true } : {}) };
    setQueued((q) => (steer ? [...q.filter((x) => x.steer), item, ...q.filter((x) => !x.steer)] : [...q, item]));
    setInput('');
    setAttachments([]);
  };
  /** The agent gets messages mid-reply only through tool results, so this needs the panel's tools (companion v2). */
  const canSteer = companion.version >= 2;
  /** "Send now" on a queued message: the agent gets it at its next step instead of after the reply. */
  const sendNow = (id: string) => {
    const q = queued.find((x) => x.id === id);
    if (!q) return;
    if (question && q.text) {
      // it's waiting on your answer: this message is the answer
      setQueued((list) => list.filter((x) => x.id !== id));
      replyToQuestion.current?.(q.text);
      return;
    }
    const rest = queued.filter((x) => x.id !== id);
    if (!busy) {
      setQueued([q, ...rest]);
      setQueuePaused(false);
      return;
    }
    setQueued([...rest.filter((x) => x.steer), { ...q, steer: true }, ...rest.filter((x) => !x.steer)]);
  };
  /** Moves a queued message back into the composer (in front of any draft). */
  const editQueued = (id: string) => {
    const q = queued.find((x) => x.id === id);
    if (!q) return;
    setQueued((list) => list.filter((x) => x.id !== id));
    setInput(input.trim() ? `${q.text}\n\n${input}` : q.text);
    setAttachments((a) => [...q.attachments, ...a].slice(0, MAX_ATTACHMENTS));
  };
  // Send the next queued message once the agent is done (one at a time).
  useEffect(() => {
    if (busy || approval || queuePaused || !queued.length) return;
    if (!origin || !active || !agent) return setQueuePaused(true);
    const [next, ...rest] = queued;
    setQueued(rest);
    void send(next.text, next.attachments, true);
  }, [busy, queued, queuePaused]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ render

  const newChat = () => {
    setShowRecent(false);
    setNotice(null);
    show(null);
  };
  const titleSite = chat?.origin ?? activeOrigin;
  const topBar = (
    <div className="chat-sticky">
      <div className="chat-top">
        <button
          type="button"
          className={`top-btn${showRecent ? ' on' : ''}`}
          aria-pressed={showRecent}
          disabled={!!busy}
          title={busy ? 'Available when the AI is done' : 'Recent chats'}
          onClick={() => setShowRecent((v) => !v)}
        >
          <IconHistory size={15} />
          <span>Recent chats</span>
        </button>
        <span className="grow" />
        <button type="button" className="top-btn" disabled={!!busy || (!chat && !showRecent)} title={busy ? 'Available when the AI is done' : 'New chat'} onClick={newChat}>
          <IconCompose size={15} />
          <span>New chat</span>
        </button>
      </div>
      <h2 className="chat-title" title={showRecent ? undefined : chat?.title}>
        {showRecent ? (
          <span>Recent chats</span>
        ) : (
          <>
            {titleSite && <SiteIcon origin={titleSite} icons={siteIcons} />}
            <span className="chat-title-text">{chat ? chat.title : 'New chat'}</span>
          </>
        )}
      </h2>
      {!showRecent && (
        <FindBar
          root={listEl}
          open={find.open}
          focusKey={find.key}
          version={`${chat?.id}:${messages.length}:${busy ? busy.parts.reduce((n, p) => n + (p.type === 'text' ? p.text.length : 1), 0) : 0}`}
          onClose={() => setFind((f) => ({ ...f, open: false }))}
        />
      )}
    </div>
  );

  if (showRecent) {
    return (
      <div className="chat" ref={rootRef}>
        {topBar}
        <RecentChats
          chats={recent ?? []}
          openId={chat?.id ?? null}
          activeOrigin={activeOrigin}
          icons={siteIcons}
          onOpen={(c) => {
            setShowRecent(false);
            setNotice(null);
            show(c);
          }}
          onDelete={(c) => {
            if (chat?.id === c.id) show(null);
            void deleteChat(c.id);
          }}
        />
      </div>
    );
  }

  if (!origin && !chat) {
    return (
      <div className="chat" ref={rootRef}>
        {topBar}
        <p className="muted">Open a website to chat about it or let the AI work in it.</p>
      </div>
    );
  }

  if (preview) {
    return (
      <InstallPreview
        mod={preview.mod}
        from="ai"
        warnings={preview.warnings}
        existing={installed[preview.mod.id]}
        onCancel={() => setPreview(null)}
        onDone={(id) => (setPreview(null), onOpen(id))}
      />
    );
  }

  if (companion.status === 'connecting') return <div className="chat" ref={rootRef}>{topBar}<p className="muted">Connecting to the companion app…</p></div>;
  if (companion.status === 'missing') return <div className="chat" ref={rootRef}>{topBar}<CompanionSetup error={companion.error} onRetry={companion.connect} /></div>;
  if (!pick || !agent) {
    return (
      <div className="chat" ref={rootRef}>
        {topBar}
        <div className="card">
          <p>
            The companion app is running, but it found no AI agent. Install and log in to <strong>Codex</strong> (
            <code>npm i -g @openai/codex</code>, then <code>codex login</code>) or <strong>Claude Code</strong>.
          </p>
          <button onClick={companion.connect}>Check again</button>
        </div>
      </div>
    );
  }

  const canSend = !!(input.trim() || attachments.length);
  const elsewhere = chat && origin && chat.origin !== origin && !busy;

  const lastMsg = messages[messages.length - 1];
  const lastUser = messages.findLast((m) => m.role === 'user');
  const lastReply = messages.findLast((m) => m.role === 'assistant' && m.text.trim());
  const limit =
    !busy && lastMsg?.role === 'error' && lastMsg.ts !== limitDismissed && chat?.agent === agent.id ? parseUsageLimit(lastMsg.text) : null;
  const continueWith = (id: string) => {
    if (lastUser) resendOnSwitch.current = { agent: id, text: lastUser.text };
    setPrefs({ ...prefs, agent: id });
  };

  const whenIdle = busy ? 'Available when the AI is done' : undefined;
  const modeCmd = (m: ToolMode, name: string, description: string, aliases?: string[]): SlashCommand => ({
    name,
    aliases,
    description,
    disabled: companion.version < 2 ? 'Needs the updated companion' : whenIdle ?? (mode === m ? 'Already in this mode' : undefined),
    run: () => setMode(m),
  });
  const commands: SlashCommand[] = [
    { name: 'new', aliases: ['clear'], description: 'Start a new chat', icon: <IconCompose size={14} />, disabled: whenIdle ?? (chat ? undefined : 'This is a new chat'), run: newChat },
    { name: 'recent', aliases: ['history', 'chats'], description: 'Show recent chats', icon: <IconHistory size={14} />, disabled: whenIdle, run: () => setShowRecent(true) },
    { name: 'screenshot', aliases: ['capture'], description: 'Attach a screenshot of this tab', icon: <IconCamera size={14} />, run: () => void captureTab(false) },
    {
      name: 'model',
      description: 'Choose the model and reasoning',
      icon: <AgentMark agent={agent.id} size={14} />,
      disabled: whenIdle,
      // the picker owns its open state; its trigger is the way in
      run: () => requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.picker-trigger')?.click()),
    },
    modeCmd('ask', 'ask', 'Ask before each action in your tab'),
    modeCmd('auto', 'auto', 'Act in your tab without asking'),
    modeCmd('read', 'read', 'Read only: look, never change', ['readonly']),
    modeCmd('off', 'chat', 'Chat only: no access to your tab', ['off']),
    {
      name: 'retry',
      aliases: ['again'],
      description: 'Send your last message again',
      disabled: whenIdle ?? (lastUser ? undefined : 'Nothing to send again yet'),
      run: () => lastUser && void send(lastUser.text),
    },
    {
      name: 'copy',
      description: 'Copy the last reply',
      icon: <IconCopy size={14} />,
      disabled: lastReply ? undefined : 'No reply yet',
      run: () => lastReply && void navigator.clipboard.writeText(lastReply.text).then(() => setNotice({ text: 'Copied the last reply.' }), () => {}),
    },
    { name: 'find', aliases: ['search'], description: 'Find in this chat (Ctrl+F)', disabled: messages.length ? undefined : 'Nothing to search yet', run: openFind },
    { name: 'stop', description: `Stop ${agent.name}`, icon: <IconStop size={12} />, disabled: busy ? undefined : 'Nothing is running', run: stop },
  ];

  return (
    <div className="chat" ref={rootRef}>
      {topBar}
      {elsewhere && (
        <p className="chat-elsewhere small muted">
          This chat started on {hostOf(chat.origin)}. {agent.name} works in your current tab ({hostOf(origin)}).{' '}
          <button className="link small" onClick={() => void browser.tabs.update(active!.tabId, { url: chat.origin })}>
            Go to {hostOf(chat.origin)}
          </button>
        </p>
      )}
      {companion.version < 2 && (
        <p className="warn small">This companion version can't use browser tools or attachments. Close and reopen the panel to start the updated one.</p>
      )}

      {messages.length === 0 && !busy && origin && (
        <div className="chat-empty">
          <h2>What should we do on {hostOf(origin)}?</h2>
          <p className="muted small">
            {mode === 'off' || mode === 'read'
              ? 'Ask about the page, or for a report or a page change.'
              : `${agent.name} can work in this tab for you${mode === 'ask' ? ', asking before each action' : ''}, or build a report or page change.`}
          </p>
          <div className="suggestions">
            {suggestionsFor(origin, mode).map((ex) => (
              <button key={ex} type="button" className="suggestion" onClick={() => setInput(ex)}>
                {ex}
              </button>
            ))}
          </div>
        </div>
      )}

      <ViewImage.Provider value={viewImage}>
      <div className="messages" aria-live="polite" ref={setListEl}>
        {messages.map((m, i) => (
          <Message
            key={i}
            msg={m}
            installed={installed}
            onPreview={(mod, warnings) => setPreview({ mod, warnings })}
            onFix={(errors) => void send(buildFixMessage(errors))}
          />
        ))}
        {busy && (
          <div className="msg assistant pending">
            <Parts parts={busy.parts} live />
            <p className="status-line muted small">
              <span className="spinner" aria-hidden="true" />
              <span>
                <PlanProgress parts={busy.parts} />
                {busy.status || 'Writing…'}
              </span>
              <span className="elapsed" aria-label="Time so far">
                <Elapsed since={busy.startedAt} />
              </span>
            </p>
          </div>
        )}
        {approval && <ApprovalCard approval={approval} agentName={agent.name} onAnswer={(v) => answer.current?.(v)} />}
        {question && <QuestionCard key={question.question} q={question} agentName={agent.name} onAnswer={(a) => replyToQuestion.current?.(a)} />}
      </div>
      </ViewImage.Provider>

      <Composer
        chatId={chat?.id ?? null}
        input={input}
        setInput={setInput}
        attachments={attachments}
        onRemove={(id) => setAttachments((a) => a.filter((x) => x.id !== id))}
        onView={(a) => setViewing({ src: a.url, alt: a.name, attId: a.id })}
        onDraw={setDrawing}
        onFiles={(f) => void addFiles(f)}
        onCapture={() => void captureTab(false)}
        canSend={canSend}
        busy={!!busy}
        onSend={() => void send(input)}
        onQueue={() => enqueue()}
        onSteer={canSteer ? () => enqueue(true) : null}
        onStop={stop}
        agentName={agent.name}
        answering={!!question}
        commands={commands}
        banner={
          limit ? (
            <LimitBanner
              agentName={agent.name}
              reset={describeReset(limit)}
              others={agents.filter((a) => a.id !== agent.id)}
              onContinue={continueWith}
              onRetry={lastUser && (!limit.resetAt || limit.resetAt <= Date.now()) ? () => void send(lastUser.text) : null}
              onDismiss={() => setLimitDismissed(lastMsg.ts)}
            />
          ) : null
        }
        history={messages.filter((m) => m.role === 'user').map((m) => m.text)}
        queue={
          queued.length ? (
            <QueuedList
              items={queued}
              paused={queuePaused}
              busy={!!busy}
              agentName={agent.name}
              onEdit={editQueued}
              onSendNow={canSteer || !busy ? sendNow : null}
              onRemove={(id) => setQueued((q) => q.filter((x) => x.id !== id))}
              onResume={() => setQueuePaused(false)}
            />
          ) : null
        }
        context={
          chat?.sessionId ? null : (
            <ContextMenu
              page={usePage}
              setPage={setUsePage}
              recording={useRecording && recordingCount > 0}
              setRecording={setUseRecording}
              recordingCount={recordingCount}
            />
          )
        }
        picker={<ModelPicker agents={agents} prefs={prefs} mode={mode} disabled={!!busy} onPick={setPick} onMode={setMode} />}
        onScrollEnd={atEnd ? null : scrollToEnd}
      />
      {notice && (
        <div className="warn small row-tight notice">
          <span>{notice.text}</span>
          <span className="notice-actions">
            {notice.action && (
              <button className="primary" onClick={notice.action.run}>
                {notice.action.label}
              </button>
            )}
            <button className="link" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </span>
        </div>
      )}
      <div className="composer-under">
        <span className="muted small">
          <span title={`${agent.name} with ${agent.plan}, running on this computer`}>{agent.name}, on this computer.</span>{' '}
          {chat?.sessionId
            ? ''
            : `Shares the site address, your mods for it${usePage ? ', a page outline' : ''}${useRecording && recordingCount ? ', your redacted recording' : ''}.`}
        </span>
        <ModeMenu mode={mode} onChange={setMode} disabled={!!busy || companion.version < 2} />
      </div>
      {viewing && (
        <Lightbox
          src={viewing.src}
          alt={viewing.alt}
          onClose={() => setViewing(null)}
          onDraw={viewing.attId ? () => (setDrawing(viewing.attId!), setViewing(null)) : undefined}
        />
      )}
      {drawingAtt && <Annotator src={drawingAtt.url} onCancel={() => setDrawing(null)} onDone={(r) => void finishDrawing(drawingAtt.id, r)} />}
    </div>
  );
}

function suggestionsFor(origin: string, mode: ToolMode): string[] {
  const acts = mode === 'ask' || mode === 'auto';
  if (/twitch\.tv$/.test(hostOf(origin))) {
    return [
      acts ? 'Find the most-watched live stream in Just Chatting and open it' : 'What is on this page right now?',
      'Show a video preview when I hover a channel in the sidebar',
      'Which categories do I watch most on weekends?',
    ];
  }
  return [
    acts ? 'Look through this page and open the most interesting link' : 'Summarize what this page is about',
    'Hide the distracting parts of this page',
    'Build a report from the data on this site',
  ];
}

// ---------------------------------------------------------------- recent chats

function RecentChats({
  chats,
  openId,
  activeOrigin,
  icons,
  onOpen,
  onDelete,
}: {
  chats: SavedChat[];
  openId: string | null;
  activeOrigin: string | null;
  icons: SiteIcons;
  onOpen: (c: SavedChat) => void;
  onDelete: (c: SavedChat) => void;
}) {
  const [{ keepChats }] = usePrefs();
  if (!chats.length) {
    return (
      <div className="chat-empty">
        <h2>No chats yet</h2>
        <p className="muted small">Your {keepChats} most recent chats are saved here, on this device only.</p>
      </div>
    );
  }
  // the current site first, then by the newest chat
  const groups = groupChats(chats).sort((a, b) => Number(b.origin === activeOrigin) - Number(a.origin === activeOrigin));
  const row = (c: SavedChat) => <RecentRow key={c.id} chat={c} open={c.id === openId} onOpen={() => onOpen(c)} onDelete={() => onDelete(c)} />;
  return (
    <div className="recent">
      {groups.map((site) => (
        <section key={site.origin} className="recent-site" aria-label={hostOf(site.origin)}>
          <h4 className="recent-head">
            <SiteIcon origin={site.origin} icons={icons} />
            <span>{hostOf(site.origin)}</span>
            {site.origin === activeOrigin && <span className="recent-tag">this site</span>}
          </h4>
          {site.chats.map(row)}
          {site.mods.map((m) => (
            <div key={m.mod.id} className="recent-group">
              <p className="recent-label" title={m.mod.id}>
                <IconPuzzle size={12} />
                <span>{m.mod.name}</span>
              </p>
              {m.chats.map(row)}
              {m.addons.map((a) => (
                <div key={a.mod.id} className="recent-group">
                  <p className="recent-label" title={a.mod.id}>
                    <IconLayers size={12} />
                    <span>{a.mod.name}</span>
                    <span className="recent-tag">add-on</span>
                  </p>
                  {a.chats.map(row)}
                </div>
              ))}
            </div>
          ))}
        </section>
      ))}
      <p className="muted small recent-foot">The {keepChats} most recent chats are kept, on this device only. Change this in Settings.</p>
    </div>
  );
}

function RecentRow({ chat, open, onOpen, onDelete }: { chat: SavedChat; open: boolean; onOpen: () => void; onDelete: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const sub = subscriptionName(chat.agent);
  return (
    <div className={`recent-row${open ? ' open' : ''}`}>
      <button type="button" className="recent-open" onClick={onOpen} title={`${chat.title}\nAnswered with your ${sub} subscription`}>
        <span className={`recent-mark ${chat.agent ?? 'none'}`} role="img" aria-label={sub}>
          {chat.agent ? <AgentMark agent={chat.agent} size={14} /> : <IconGlobe size={14} />}
        </span>
        <span className="recent-title">{chat.title}</span>
        <span className="recent-time muted small">{timeAgo(chat.updatedAt)}</span>
      </button>
      {confirm ? (
        <span className="recent-confirm small">
          <button type="button" className="link danger" onClick={onDelete}>
            Delete
          </button>
          <button type="button" className="link" onClick={() => setConfirm(false)}>
            Keep
          </button>
        </span>
      ) : (
        <button type="button" className="icon-btn recent-delete" aria-label={`Delete "${chat.title}"`} title="Delete chat" onClick={() => setConfirm(true)}>
          <IconTrash size={13} />
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- composer

function Composer({
  chatId,
  input,
  setInput,
  attachments,
  onRemove,
  onView,
  onDraw,
  onFiles,
  onCapture,
  canSend,
  busy,
  onSend,
  onQueue,
  onSteer,
  onStop,
  agentName,
  answering,
  commands,
  banner,
  history,
  queue,
  context,
  picker,
  onScrollEnd,
}: {
  chatId: string | null;
  input: string;
  setInput: (s: string) => void;
  attachments: Attachment[];
  onRemove: (id: string) => void;
  onView: (a: Attachment) => void;
  onDraw: (id: string) => void;
  onFiles: (f: File[]) => void;
  onCapture: () => void;
  canSend: boolean;
  busy: boolean;
  onSend: () => void;
  /** Enter while the agent works */
  onQueue: () => void;
  /** Ctrl+Enter while the agent works: send now (at its next step); null when the companion can't */
  onSteer: (() => void) | null;
  onStop: () => void;
  agentName: string;
  /** the agent asked a question: Enter answers it */
  answering: boolean;
  /** the "/" menu */
  commands: SlashCommand[];
  /** a notice pinned to the top of the composer (e.g. usage limit) */
  banner: React.ReactNode;
  /** your earlier prompts in this chat, oldest first (↑ / ↓ in an empty box) */
  history: string[];
  /** queued messages, shown above the text box */
  queue: React.ReactNode;
  context: React.ReactNode;
  picker: React.ReactNode;
  /** shown when you've scrolled up: jumps back to the newest message */
  onScrollEnd: (() => void) | null;
}) {
  const file = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const [drag, setDrag] = useState(false);
  const nav = useRef<HistoryNav>(null);
  const slash = useSlashMenu({ input, setInput, commands });
  const dictation = useDictation({ input, setInput, area, chatId, onSend: () => submit() });

  useEffect(() => {
    const t = area.current;
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight, 220)}px`;
  }, [input]);

  // a sent or cleared box stops history browsing
  useEffect(() => {
    if (!input) nav.current = null;
  }, [input]);

  /** ↑ on the first line / ↓ on the last line walks through earlier prompts. */
  const browseHistory = (e: React.KeyboardEvent<HTMLTextAreaElement>, dir: 'up' | 'down') => {
    const t = e.currentTarget;
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || t.selectionStart !== t.selectionEnd) return;
    const onEdge = dir === 'up' ? !t.value.slice(0, t.selectionStart).includes('\n') : !t.value.slice(t.selectionEnd).includes('\n');
    if (!onEdge) return;
    const step = historyStep(history, nav.current, input, dir);
    if (!step) return;
    e.preventDefault();
    nav.current = step.nav;
    setInput(step.input);
    requestAnimationFrame(() => {
      const end = area.current?.value.length ?? 0;
      area.current?.setSelectionRange(end, end);
    });
  };

  const submit = (now = false) => {
    if (!canSend || dictation.active) return;
    if (busy) (now && onSteer && !answering ? onSteer : onQueue)();
    else onSend();
  };

  return (
    <form
      className={`composer${drag ? ' drag' : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onDragOver={(e) => {
        if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) {
          e.preventDefault();
          setDrag(true);
        }
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        onFiles([...e.dataTransfer.files]);
      }}
    >
      {onScrollEnd && (
        <button type="button" className="scroll-end" onClick={onScrollEnd} aria-label="Scroll to the newest message" title="Scroll to the newest message">
          <IconArrowDown size={14} />
          {busy && <span className="spinner" aria-hidden="true" />}
        </button>
      )}
      {slash.menu}
      {banner}
      {dictation.status}
      {dictation.bar}
      {queue}
      {attachments.length > 0 && (
        <div className="attachments">
          {attachments.map((a) => (
            <div key={a.id} className="attachment">
              <button type="button" className="attachment-view" aria-label={`View ${a.name}`} title="View" onClick={() => onView(a)}>
                <img src={a.url} alt={a.name} />
              </button>
              <button type="button" className="attachment-draw" aria-label={`Draw on ${a.name}`} title="Draw on it" onClick={() => onDraw(a.id)}>
                <IconPencil size={10} />
              </button>
              <button type="button" className="attachment-x" aria-label={`Remove ${a.name}`} onClick={() => onRemove(a.id)}>
                <IconX size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={area}
        value={input}
        rows={2}
        placeholder={
          answering
            ? 'Type your answer, or pick one above…'
            : busy
              ? onSteer
                ? `Queue a message (Ctrl+Enter sends it now)…`
                : `Queue a message for when ${agentName} is done…`
              : 'Ask anything, type / for commands…'
        }
        {...slash.textareaProps}
        onChange={(e) => {
          nav.current = null;
          setInput(e.target.value);
        }}
        onPaste={(e) => {
          const files = [...e.clipboardData.items].filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile()!).filter(Boolean);
          if (files.length) {
            e.preventDefault();
            onFiles(files);
          }
        }}
        onKeyDown={(e) => {
          if (dictation.onKeyDown(e)) return;
          if (slash.onKeyDown(e)) return;
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submit(e.ctrlKey || e.metaKey);
          } else if (e.key === 'ArrowUp') browseHistory(e, 'up');
          else if (e.key === 'ArrowDown') browseHistory(e, 'down');
        }}
        aria-label="Message"
      />
      <div className="composer-bar">
        <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => (onFiles([...(e.target.files ?? [])]), (e.target.value = ''))} />
        <button type="button" className="icon-btn" title="Attach images (or paste / drop them)" aria-label="Attach images" onClick={() => file.current?.click()}>
          <IconPaperclip />
        </button>
        <button type="button" className="icon-btn" title="Attach a screenshot of this tab" aria-label="Attach a screenshot of this tab" onClick={onCapture}>
          <IconCamera />
        </button>
        {context}
        <span className="grow" />
        {picker}
        {dictation.control}
        {busy ? (
          <>
            {canSend && !dictation.active && (
              <button
                type="submit"
                className="send-btn queue"
                aria-label={answering ? 'Send answer' : 'Queue message'}
                title={
                  answering
                    ? 'Send as your answer (Enter)'
                    : `Queue (Enter): sends when ${agentName} is done${onSteer ? `. Ctrl+Enter sends it now, at ${agentName}'s next step` : ''}`
                }
              >
                <IconArrowUp size={16} />
              </button>
            )}
            <button type="button" className="send-btn stop" aria-label="Stop" title="Stop" onClick={onStop}>
              <IconStop size={14} />
            </button>
          </>
        ) : (
          <button type="submit" className="send-btn" aria-label="Send" title="Send (Enter)" disabled={!canSend || dictation.active}>
            <IconArrowUp size={16} />
          </button>
        )}
      </div>
    </form>
  );
}

function ContextMenu({
  page,
  setPage,
  recording,
  setRecording,
  recordingCount,
}: {
  page: boolean;
  setPage: (v: boolean) => void;
  recording: boolean;
  setRecording: (v: boolean) => void;
  recordingCount: number;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);
  const n = (page ? 1 : 0) + (recording ? 1 : 0);
  return (
    <div className="mode-menu" ref={ref}>
      <button type="button" className="icon-btn with-count" title="What to share at the start" aria-label="Context to share" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <IconPlus />
        {n > 0 && <span className="count">{n}</span>}
      </button>
      {open && (
        <div className="menu up align-start" role="menu">
          <p className="menu-title muted small">Shared with the first message</p>
          <label className="menu-item">
            <input type="checkbox" checked={page} onChange={(e) => setPage(e.target.checked)} />
            <span className="menu-text">
              <span>Page outline and sign-in status</span>
              <span className="muted small">Structure only, no form values</span>
            </span>
          </label>
          <label className="menu-item">
            <input type="checkbox" checked={recording} disabled={!recordingCount} onChange={(e) => setRecording(e.target.checked)} />
            <span className="menu-text">
              <span>Recording</span>
              <span className="muted small">{recordingCount ? 'The ticked endpoints, redacted' : 'None yet; record in the Learn tab'}</span>
            </span>
          </label>
        </div>
      )}
    </div>
  );
}

function ApprovalCard({ approval, agentName, onAnswer }: { approval: Approval; agentName: string; onAnswer: (v: 'allow' | 'always' | 'deny') => void }) {
  if (approval.kind === 'access' && approval.origin === SCREENSHOT_ACCESS) {
    return (
      <div className="approval card" role="alertdialog" aria-label="Allow screenshots?">
        <p className="approval-title">
          <IconCamera size={14} /> {agentName} wants to take a screenshot
        </p>
        <p className="small muted">
          Chrome only lets extensions take screenshots with its "all sites" permission. This also grants site access for installed mods. Without it, the AI reads the page as text instead.
        </p>
        <div className="row">
          <button
            className="primary"
            autoFocus
            onClick={async () => {
              const ok = await browser.permissions.request({ origins: [SCREENSHOT_ACCESS] }).catch(() => false);
              onAnswer(ok ? 'allow' : 'deny');
            }}
          >
            Allow screenshots
          </button>
          <button onClick={() => onAnswer('deny')}>Not now</button>
        </div>
      </div>
    );
  }
  if (approval.kind === 'access') {
    return (
      <div className="approval card" role="alertdialog" aria-label="Site access needed">
        <p className="approval-title">
          <IconGlobe size={14} /> {agentName} needs access to <strong>{hostOf(approval.origin)}</strong>
        </p>
        <p className="small muted">Page Remix asks Chrome for access to this site only. You can remove it later in the extension's settings.</p>
        <div className="row">
          <button
            className="primary"
            autoFocus
            onClick={async () => {
              const ok = await browser.permissions.request({ origins: [`${approval.origin}/*`] }).catch(() => false);
              onAnswer(ok ? 'allow' : 'deny');
            }}
          >
            Allow access
          </button>
          <button onClick={() => onAnswer('deny')}>Deny</button>
        </div>
      </div>
    );
  }
  return (
    <div className="approval card" role="alertdialog" aria-label="Allow this action?">
      <p className="approval-title">
        <IconCursor size={14} /> {agentName} wants to{approval.host ? ` act on ${approval.host}` : ''}
      </p>
      <p className="approval-action">{approval.label}</p>
      <div className="row">
        <button className="primary" autoFocus onClick={() => onAnswer('allow')}>
          Allow
        </button>
        <button onClick={() => onAnswer('always')} title="Don't ask again in this chat">
          Allow all in this chat
        </button>
        <button onClick={() => onAnswer('deny')}>Deny</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- messages

function Message({
  msg,
  installed,
  onPreview,
  onFix,
}: {
  msg: ChatMsg;
  installed: Record<string, InstalledMod>;
  onPreview: (mod: Mod, warnings: string[]) => void;
  onFix: (errors: string[]) => void;
}) {
  const view = useContext(ViewImage);
  if (msg.role === 'error')
    return (
      <div className="msg error small">
        <IconAlert size={13} /> {msg.text}
      </div>
    );
  if (msg.role === 'user')
    return (
      <div className="msg user">
        {msg.images?.length ? (
          <div className="msg-images">
            {msg.images.map((src, i) => (
              <button key={i} type="button" className="msg-image" aria-label={`View attachment ${i + 1}`} onClick={() => view(src, `Attachment ${i + 1}`)}>
                <img src={src} alt={`Attachment ${i + 1}`} />
              </button>
            ))}
          </div>
        ) : null}
        {msg.text}
      </div>
    );
  const mods = modsInReply(msg.text);
  return (
    <div className="msg assistant">
      {msg.parts ? <Parts parts={msg.parts} hideMods={mods.length > 0} /> : <MessageText text={msg.text} hideMods={mods.length > 0} />}
      {mods.map((m, i) => (
        <ModProposal key={i} raw={m} installed={installed} onPreview={onPreview} onFix={onFix} />
      ))}
      {!!(msg.text.trim() || msg.ms) && (
        <div className="msg-foot muted small">
          {msg.text.trim() && <CopyButton text={msg.text} label="Copy reply" />}
          {msg.ms ? <span title={new Date(msg.ts).toLocaleString()}>Worked for {formatDuration(msg.ms)}</span> : null}
        </div>
      )}
    </div>
  );
}

/** Copies text; shows a check for a moment. */
function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <button
      type="button"
      className="icon-btn mini"
      aria-label={done ? 'Copied' : label}
      title={done ? 'Copied' : label}
      onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true), () => {})}
    >
      {done ? <IconCheck size={13} /> : <IconCopy size={13} />}
    </button>
  );
}

/** Time since `since`, ticking every second. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <>{formatDuration(now - since)}</>;
}

/** A question the agent asked (ask_user) and your answer, in the reply. */
function AskedPart({ part }: { part: ToolPart }) {
  return (
    <div className={`asked ${part.status}`}>
      <div className="asked-q">
        <IconHelp size={13} />
        <span>{part.label.replace(/^Asked: /, '')}</span>
      </div>
      <div className="asked-a small">
        {part.status === 'ok' ? (
          <>
            <span className="muted">You: </span>
            {part.note}
          </>
        ) : part.status === 'waiting' ? (
          <span className="muted">Waiting for your answer…</span>
        ) : (
          <span className="muted">{part.status === 'denied' ? 'Skipped' : "Couldn't ask"}</span>
        )}
      </div>
    </div>
  );
}

/** The agent's question, waiting for you: pick an option, type an answer, or skip. */
function QuestionCard({ q, agentName, onAnswer }: { q: Question; agentName: string; onAnswer: (a: string | null) => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [other, setOther] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  // braces matter: newer Chromium returns a Promise from scrollIntoView, which React would take as a cleanup
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, []);
  // 1–6 pick an option (single choice) when you're not typing somewhere
  useEffect(() => {
    if (q.multiple || !q.options.length) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('textarea, input, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= q.options.length) {
        e.preventDefault();
        onAnswer(q.options[n - 1]);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [q, onAnswer]);

  const answer = q.multiple ? [...picked, other.trim()].filter(Boolean).join(', ') : other.trim();
  return (
    <div className="card question" ref={ref} role="group" aria-label={`Question from ${agentName}`}>
      <p className="question-head muted small">
        <IconHelp size={13} /> {agentName} asks
      </p>
      <p className="question-text">{q.question}</p>
      {q.options.length > 0 && (
        <div className="question-options">
          {q.options.map((o, i) =>
            q.multiple ? (
              <label key={o} className="question-option">
                <input type="checkbox" checked={picked.includes(o)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, o] : p.filter((x) => x !== o)))} />
                <span>{o}</span>
              </label>
            ) : (
              <button key={o} type="button" className="question-option" onClick={() => onAnswer(o)}>
                <span className="question-key" aria-hidden="true">
                  {i + 1}
                </span>
                <span>{o}</span>
              </button>
            ),
          )}
        </div>
      )}
      <form
        className="question-other"
        onSubmit={(e) => {
          e.preventDefault();
          if (answer) onAnswer(answer);
        }}
      >
        <input
          value={other}
          onChange={(e) => setOther(e.target.value)}
          placeholder={q.options.length ? (q.multiple ? 'Anything else? (optional)' : 'Something else…') : 'Your answer…'}
          aria-label="Your answer"
          autoFocus={!q.options.length}
        />
        <button type="submit" className="primary" disabled={!answer}>
          Send
        </button>
        <button type="button" className="link small" onClick={() => onAnswer(null)}>
          Skip
        </button>
      </form>
    </div>
  );
}

/** The agent hit its plan's usage limit: when it resets, and other ways to keep going. */
function LimitBanner({
  agentName,
  reset,
  others,
  onContinue,
  onRetry,
  onDismiss,
}: {
  agentName: string;
  reset: string | null;
  others: Agent[];
  onContinue: (agentId: string) => void;
  onRetry: (() => void) | null;
  onDismiss: () => void;
}) {
  return (
    <div className="limit-banner" role="status">
      <div className="limit-text">
        <IconAlert size={14} />
        <span>
          <strong>{agentName} reached its usage limit.</strong>{' '}
          {reset === 'now' ? 'It should work again now.' : reset ? `It resets ${/^\d/.test(reset) ? 'at ' : ''}${reset}.` : 'Try again later.'}
        </span>
      </div>
      <div className="limit-actions">
        {others.map((a) => (
          <button key={a.id} type="button" className="primary small-btn" onClick={() => onContinue(a.id)} title={`Sends your last message to ${a.name}, with this chat so far`}>
            <AgentMark agent={a.id} size={12} /> Continue with {a.name}
          </button>
        ))}
        {onRetry && (
          <button type="button" className="small-btn" onClick={onRetry}>
            Try again
          </button>
        )}
        <button type="button" className="link small" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

/** Messages waiting to be sent, shown above the composer's text box. */
function QueuedList({
  items,
  paused,
  busy,
  agentName,
  onEdit,
  onSendNow,
  onRemove,
  onResume,
}: {
  items: Queued[];
  paused: boolean;
  busy: boolean;
  agentName: string;
  onEdit: (id: string) => void;
  /** send this one immediately (at the agent's next step while it works); null when it can't */
  onSendNow: ((id: string) => void) | null;
  onRemove: (id: string) => void;
  onResume: () => void;
}) {
  const waiting = items.filter((q) => !q.steer).length;
  return (
    <div className="queued" aria-label="Queued messages">
      <div className="queued-head muted small">
        <span>
          {waiting === items.length
            ? `${items.length === 1 ? '1 queued message' : `${items.length} queued messages`} · ${paused ? 'paused' : `sends when ${agentName} is done`}`
            : waiting
              ? `${items.length - waiting} sending now · ${waiting} queued`
              : `Sending to ${agentName} at its next step…`}
        </span>
        {paused && (
          <button type="button" className="link small" onClick={onResume}>
            {busy ? 'Resume' : 'Send now'}
          </button>
        )}
      </div>
      {items.map((q) => (
        <div key={q.id} className={`queued-item${q.steer ? ' steer' : ''}`}>
          {q.steer && <span className="spinner" aria-hidden="true" />}
          <span className="queued-text" title={q.steer ? `${agentName} gets this at its next step (or right after this reply)` : q.text}>
            {q.text || 'Image'}
          </span>
          {q.attachments.length > 0 && (
            <span className="queued-imgs muted small" title={`${q.attachments.length} image(s)`}>
              <IconPaperclip size={11} />
              {q.attachments.length}
            </span>
          )}
          {!q.steer && onSendNow && (
            <button
              type="button"
              className="queued-now small"
              aria-label="Send now"
              title={busy ? `Send now: ${agentName} reads it at its next step, without waiting for the reply to finish` : 'Send now'}
              onClick={() => onSendNow(q.id)}
            >
              <IconArrowUp size={11} />
              Send now
            </button>
          )}
          <button type="button" className="icon-btn mini" aria-label="Edit queued message" title="Edit" onClick={() => onEdit(q.id)}>
            <IconPencil size={12} />
          </button>
          <button type="button" className="icon-btn mini" aria-label="Remove queued message" title="Remove" onClick={() => onRemove(q.id)}>
            <IconX size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Text and browser steps in order; consecutive steps are grouped. */
function Parts({ parts, live, hideMods }: { parts: Part[]; live?: boolean; hideMods?: boolean }) {
  const groups: (Part | ToolPart[])[] = [];
  for (const p of parts) {
    const last = groups[groups.length - 1];
    if (p.type === 'tool' && p.name === ASK_USER) groups.push(p); // questions stand on their own
    else if (p.type === 'tool') Array.isArray(last) ? last.push(p) : groups.push([p]);
    else groups.push(p);
  }
  return (
    <>
      {groups.map((g, i) =>
        Array.isArray(g) ? (
          <ToolSteps key={i} steps={g} open={live && i === groups.length - 1} />
        ) : g.type === 'tool' ? (
          <AskedPart key={i} part={g} />
        ) : g.type === 'plan' ? (
          <PlanCard key={i} plan={g} live={live} />
        ) : g.type === 'text' ? (
          <MessageText key={i} text={g.text} hideMods={hideMods} streaming={live && i === groups.length - 1} />
        ) : null,
      )}
    </>
  );
}

/** The agent's checklist for a longer task. Open while it works or isn't finished; folded once every step is done. */
function PlanCard({ plan, live }: { plan: PlanPart; live?: boolean }) {
  const done = plan.steps.filter((s) => s.status === 'done').length;
  const total = plan.steps.length;
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const isOpen = expanded ?? (live || done < total);
  return (
    <div className="plan">
      <button type="button" className="plan-head" aria-expanded={isOpen} onClick={() => setExpanded(!isOpen)}>
        <span className="plan-title">Plan</span>
        <span className="plan-meter" aria-hidden="true">
          <span style={{ width: `${(done / total) * 100}%` }} />
        </span>
        <span className="muted small">
          {done} of {total} done
        </span>
        <IconChevronDown size={12} className={isOpen ? 'flip' : ''} />
      </button>
      {isOpen && (
        <ol className="plan-list">
          {plan.steps.map((s, i) => (
            <li key={i} className={`plan-step ${s.status}`} aria-current={s.status === 'active' ? 'step' : undefined}>
              <span className="plan-mark" aria-label={s.status === 'done' ? 'Done' : s.status === 'active' ? 'In progress' : 'To do'}>
                {s.status === 'done' ? <IconCheck size={11} /> : s.status === 'active' && live ? <span className="spinner" /> : null}
              </span>
              <span>{s.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** "Step 2 of 5 · " before the status line while a plan runs. */
function PlanProgress({ parts }: { parts: Part[] }) {
  const plan = parts.find((p): p is PlanPart => p.type === 'plan');
  const at = plan?.steps.findIndex((s) => s.status === 'active') ?? -1;
  if (!plan || at < 0) return null;
  return (
    <span className="plan-progress" title={plan.steps[at].text}>
      Step {at + 1} of {plan.steps.length} ·{' '}
    </span>
  );
}

function ToolSteps({ steps, open }: { steps: ToolPart[]; open?: boolean }) {
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const view = useContext(ViewImage);
  const isOpen = expanded ?? !!open;
  const problems = steps.filter((s) => s.status === 'error' || s.status === 'denied').length;
  return (
    <div className="steps">
      <button type="button" className="steps-head" aria-expanded={isOpen} onClick={() => setExpanded(!isOpen)}>
        <IconGlobe size={13} />
        <span>
          {steps.length === 1 ? steps[0].label : `${steps.length} ${steps.every((s) => APP_TOOL_NAMES.has(s.name) || s.name === ASK_USER) ? '' : 'browser '}steps`}
          {problems ? <span className="muted"> · {problems} didn't work</span> : null}
        </span>
        <IconChevronDown size={12} className={isOpen ? 'flip' : ''} />
      </button>
      {isOpen && (
        <ol className="steps-list">
          {steps.map((s) => (
            <li key={s.id} className={`step ${s.status}`}>
              <span className="step-icon">{toolKind(s.name) === 'act' ? <IconCursor size={12} /> : <IconEye size={12} />}</span>
              <span className="step-body">
                <span>{s.label}</span>
                {s.note && <span className="muted small"> — {s.note}</span>}
                {s.thumb && (
                  <button type="button" className="step-thumb-btn" aria-label="View screenshot" onClick={() => view(s.thumb!, 'Screenshot')}>
                    <img className="step-thumb" src={s.thumb} alt="Screenshot" />
                  </button>
                )}
              </span>
              <span className="step-status" aria-label={s.status}>
                {s.status === 'running' ? <span className="spinner" /> : s.status === 'waiting' ? '…' : s.status === 'ok' ? <IconCheck size={12} /> : s.status === 'denied' ? 'declined' : <IconX size={12} />}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const isModJson = (_lang: string, code: string) => code.includes('"sitemod/1"');

/** A reply's text as Markdown. Mod JSON blocks are hidden when they're shown as proposal cards. */
function MessageText({ text, hideMods, streaming }: { text: string; hideMods?: boolean; streaming?: boolean }) {
  return <Markdown text={text} streaming={streaming} hideCode={hideMods ? isModJson : undefined} />;
}

function ModProposal({
  raw,
  installed,
  onPreview,
  onFix,
}: {
  raw: unknown;
  installed: Record<string, InstalledMod>;
  onPreview: (mod: Mod, warnings: string[]) => void;
  onFix: (errors: string[]) => void;
}) {
  const extendsId = (raw as { extends?: unknown }).extends;
  const base = typeof extendsId === 'string' ? installed[extendsId]?.mod : undefined;
  const r = parseMod(raw, { base });
  if (!r.ok) {
    return (
      <div className="proposal card error">
        <p>
          <strong>The AI's mod has problems</strong>
        </p>
        <ul className="small">
          {r.errors.slice(0, 6).map((e, i) => (
            <li key={i}>{e}</li>
          ))}
        </ul>
        <button onClick={() => onFix(r.errors)}>Ask AI to fix it</button>
      </div>
    );
  }
  const existing = installed[r.mod.id];
  return (
    <div className="proposal card">
      <p>
        <strong>{r.mod.name}</strong> <span className="muted small">v{r.mod.version}</span>
        {r.mod.extends && <span className="muted small"> · add-on for {r.mod.extends}</span>}
      </p>
      <p className="small">{r.mod.description}</p>
      <div className="row">
        <button className="primary" onClick={() => onPreview(r.mod, r.warnings)}>
          {existing ? `Review update (installed v${existing.mod.version})` : 'Review & install'}
        </button>
        <details className="small">
          <summary>JSON</summary>
          <pre className="code">{JSON.stringify(r.mod, null, 2)}</pre>
        </details>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- setup

/** How to get the companion on this computer. */
function CompanionInstall() {
  const releases = (
    <a href={COMPANION_URL} target="_blank" rel="noreferrer">
      releases page
    </a>
  );
  const os = companionOs(navigator.userAgent);
  if (os === 'windows')
    return (
      <>
        Download <strong>PageRemixCompanion.exe</strong> from the {releases} and double-click it (no admin rights needed).
      </>
    );
  if (os === 'linux')
    return (
      <>
        Download <strong>{LINUX_COMPANION}</strong> from the {releases}. In a terminal, in the folder with the download, run{' '}
        <code>tar -xzf {LINUX_COMPANION} &amp;&amp; ./PageRemixCompanion</code> (no root needed). Browsers installed as a Snap or Flatpak may
        not be able to start it.
      </>
    );
  return <>There is no ready-made companion for this system yet, only for Windows and Linux (x64).</>;
}

function CompanionSetup({ error, onRetry }: { error?: string; onRetry: () => void }) {
  return (
    <div className="stack">
      <div className="card">
        <h3>Connect your AI</h3>
        <p>
          Ask AI uses the AI you're already logged in to on this computer: <strong>Codex</strong> (your ChatGPT plan) or{' '}
          <strong>Claude Code</strong>. A small companion app connects them to this panel. It runs only when the panel asks, has no
          network server, and only this extension can start it.
        </p>
        <ol className="small">
          <li>
            <CompanionInstall /> Working from the source code? Run <code>npm run companion:install</code> instead.
          </li>
          <li>
            Make sure you're logged in: <code>codex login</code> (or <code>claude</code>)
          </li>
          <li>Press Check again.</li>
        </ol>
        <button className="primary" onClick={onRetry}>
          Check again
        </button>
        {error && <p className="muted small">Details: {error}</p>}
      </div>
      <p className="muted small">
        No companion? You can still build mods: Learn → Export for AI, then <code>npm run learn</code>.
      </p>
    </div>
  );
}
