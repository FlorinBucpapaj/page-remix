/**
 * Voice input, background side. One recording at a time, for whichever text
 * box asked (a page's text field or Ask AI):
 *
 *   client ──'voice' port──▶ background ──native port──▶ companion (local speech model)
 *                                │
 *                                └──'voice-offscreen' port──▶ offscreen recorder (microphone)
 *
 * The offscreen document records with the extension's own microphone
 * permission, so you allow the microphone once instead of on every site.
 */
import { browser, type Browser } from 'wxt/browser';
import { connectCompanion } from '@/lib/companion';
import {
  VOICE_OFFSCREEN_PORT,
  VOICE_PORT,
  type VoiceError,
  type VoiceEvent,
  type VoicePhase,
  type VoiceRequest,
} from './protocol';

type Port = Browser.runtime.Port;

interface Session {
  id: string;
  client: Port;
  phase: VoicePhase;
  micOn: boolean;
  stopping: boolean;
}

const OFFSCREEN_URL = 'voice-offscreen.html';
/** the companion (and its loaded model) is let go after this long unused */
const NATIVE_IDLE_MS = 10 * 60_000;
const OFFSCREEN_IDLE_MS = 2 * 60_000;

export function setupVoice() {
  let session: Session | null = null;
  let native: Port | null = null;
  let nativeTimer: ReturnType<typeof setTimeout> | undefined;
  let offscreen: Port | null = null;
  let opening: Promise<Port> | null = null;
  let offscreenWaiter: ((p: Port) => void) | null = null;
  let offscreenTimer: ReturnType<typeof setTimeout> | undefined;

  const post = (s: Session, ev: VoiceEvent) => {
    try {
      s.client.postMessage(ev);
    } catch {
      /* client went away */
    }
  };
  const setPhase = (s: Session, phase: VoicePhase, error?: VoiceError) => {
    s.phase = phase;
    post(s, { type: 'phase', phase, ...(error ? { error } : {}) });
  };

  // ------------------------------------------------------------ companion
  function ensureNative(): Port {
    clearTimeout(nativeTimer);
    if (native) return native;
    const p = connectCompanion();
    native = p;
    p.onMessage.addListener((m: any) => {
      if (m?.type === 'error' && session && m.id === session.id) {
        // an older companion answers "Unknown message"
        fail(session, { code: m.message === 'Unknown message' ? 'companion-old' : 'failed', message: String(m.message) });
        return;
      }
      if (m?.type !== 'speech' || !session || m.id !== session.id) return;
      const s = session;
      if (m.event === 'preview') post(s, { type: 'preview', committed: String(m.committed ?? ''), tentative: String(m.tentative ?? '') });
      else if (m.event === 'final') {
        post(s, { type: 'final', text: String(m.text ?? ''), heard: !!m.heard });
        end(s);
      } else if (m.event === 'error') fail(s, { code: m.code === 'model' || m.code === 'engine' ? m.code : 'failed', message: String(m.message ?? '') });
    });
    p.onDisconnect.addListener(() => {
      const err = browser.runtime.lastError?.message ?? '';
      if (native !== p) return;
      native = null;
      if (session) fail(session, { code: 'companion', message: err || 'The companion app closed.' });
    });
    return p;
  }
  function toNative(msg: Record<string, unknown>) {
    try {
      ensureNative().postMessage(msg);
    } catch (e) {
      native?.disconnect();
      native = null;
      if (session) fail(session, { code: 'companion', message: String((e as Error)?.message ?? e) });
    }
  }
  function idleNative() {
    clearTimeout(nativeTimer);
    nativeTimer = setTimeout(() => {
      if (session) return;
      native?.disconnect();
      native = null;
    }, NATIVE_IDLE_MS);
  }

  // ------------------------------------------------------------ recorder
  function ensureOffscreen(): Promise<Port> {
    clearTimeout(offscreenTimer);
    if (offscreen) return Promise.resolve(offscreen);
    // A replacement session can arrive while Chrome is still creating the document.
    return (opening ??= openRecorder().finally(() => { opening = null; }));
  }
  async function openRecorder(): Promise<Port> {
    const existing = await browser.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT' as Browser.runtime.ContextType] });
    if (offscreen) return offscreen;
    if (existing.length) await browser.offscreen.closeDocument().catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ready = new Promise<Port>((resolve, reject) => {
      offscreenWaiter = resolve;
      timer = setTimeout(() => reject(new Error('The recorder did not start.')), 8000);
    });
    try {
      const create = browser.offscreen.createDocument({
        url: OFFSCREEN_URL,
        reasons: ['USER_MEDIA' as Browser.offscreen.Reason],
        justification: 'Records your voice while you use voice input, so it can be turned into text on this computer.',
      });
      const [port] = await Promise.all([ready, create]);
      return port;
    } finally {
      clearTimeout(timer);
      offscreenWaiter = null;
    }
  }
  async function toRecorder(s: Session, type: 'start' | 'stop' | 'cancel') {
    try {
      const p = type === 'start' ? await ensureOffscreen() : offscreen;
      if (type === 'start' && session !== s) return;
      if (!p || p !== offscreen) {
        if (type === 'cancel') return;
        throw new Error('The recorder stopped.');
      }
      p.postMessage({ type, id: s.id });
    } catch (e) {
      if (session === s && type !== 'cancel') fail(s, { code: 'mic-failed', message: String((e as Error)?.message ?? e) });
    }
  }
  function idleOffscreen() {
    clearTimeout(offscreenTimer);
    offscreenTimer = setTimeout(() => {
      if (session) return;
      offscreen = null;
      void browser.offscreen.closeDocument().catch(() => {});
    }, OFFSCREEN_IDLE_MS);
  }
  function onRecorder(m: any) {
    const s = session;
    if (!s || m.id !== s.id) return;
    if (m.type === 'started') {
      s.micOn = true;
      if (s.phase === 'starting') setPhase(s, 'recording');
    } else if (m.type === 'failed') fail(s, { code: m.code, message: m.message });
    else if (m.type === 'audio') toNative({ type: 'speechAudio', id: s.id, pcm: m.pcm });
    else if (m.type === 'level') post(s, { type: 'level', v: Number(m.v) || 0 });
    else if (m.type === 'mic') post(s, { type: 'mic', silent: !!m.silent, device: String(m.device ?? '') });
    else if (m.type === 'stopped' && s.stopping) toNative({ type: 'speechStop', id: s.id });
  }

  // ------------------------------------------------------------ session
  function end(s: Session) {
    if (session !== s) return;
    session = null;
    setPhase(s, 'idle');
    idleNative();
    idleOffscreen();
  }
  function fail(s: Session, error: VoiceError) {
    if (session !== s) return;
    session = null;
    void toRecorder(s, 'cancel');
    if (native) toNative({ type: 'speechCancel', id: s.id });
    setPhase(s, 'error', error);
    idleNative();
    idleOffscreen();
  }
  function cancel(s: Session) {
    if (session !== s) return;
    void toRecorder(s, 'cancel');
    toNative({ type: 'speechCancel', id: s.id });
    end(s);
  }
  function start(client: Port) {
    if (session) cancel(session);
    const s: Session = { id: crypto.randomUUID(), client, phase: 'starting', micOn: false, stopping: false };
    session = s;
    setPhase(s, 'starting');
    toNative({ type: 'speechStart', id: s.id });
    if (session === s) void toRecorder(s, 'start');
  }
  function stop(s: Session) {
    if (session !== s || s.stopping) return;
    if (!s.micOn) return cancel(s);
    s.stopping = true;
    setPhase(s, 'transcribing');
    void toRecorder(s, 'stop');
  }

  browser.runtime.onConnect.addListener((port) => {
    if (port.sender?.id !== browser.runtime.id) return;
    if (port.name === VOICE_OFFSCREEN_PORT) {
      if (port.sender.url !== browser.runtime.getURL('/voice-offscreen.html') || offscreen) {
        port.disconnect();
        return;
      }
      offscreen = port;
      port.onMessage.addListener((m) => { if (offscreen === port) onRecorder(m); });
      port.onDisconnect.addListener(() => {
        void browser.runtime.lastError; // expected when the recorder closes
        if (offscreen !== port) return;
        offscreen = null;
        if (session) fail(session, { code: 'mic-failed', message: 'The recorder stopped.' });
      });
      offscreenWaiter?.(port);
      offscreenWaiter = null;
      return;
    }
    if (port.name !== VOICE_PORT) return;
    port.onMessage.addListener((m: VoiceRequest) => {
      if (m.type === 'start') start(port);
      else if (m.type === 'setup') void browser.tabs.create({ url: browser.runtime.getURL('/voice-setup.html') });
      else if (session?.client === port) {
        if (m.type === 'stop') stop(session);
        else if (m.type === 'cancel') cancel(session);
      }
    });
    port.onDisconnect.addListener(() => {
      // A page that goes into the back/forward cache or closes ends its port with an error; that's expected.
      void browser.runtime.lastError;
      if (session?.client === port) cancel(session);
    });
  });
}
