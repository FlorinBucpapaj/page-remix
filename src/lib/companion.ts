/**
 * Connecting to the Page Remix companion app (a native messaging host).
 *
 * Companions from before the Page Remix name registered as
 * `dev.sitemods.companion`. If the new name isn't installed, the old one is
 * tried, so an older companion keeps working until it's reinstalled.
 */
import { browser, type Browser } from 'wxt/browser';

export const COMPANION_HOST = 'dev.pageremix.companion';
export const LEGACY_COMPANION_HOST = 'dev.sitemods.companion';
export const COMPANION_URL = 'https://github.com/FlorinBucpapaj/page-remix/releases/latest';
export const LINUX_COMPANION = 'PageRemixCompanion-linux-x64.tar.gz';

/** Which ready-made companion fits the browser's computer, or null. */
export function companionOs(ua: string): 'windows' | 'linux' | null {
  if (ua.includes('Windows NT')) return 'windows';
  return /Linux x86_64/.test(ua) ? 'linux' : null;
}

type Port = Browser.runtime.Port;
type MessageFn = (m: any, port: Port) => void;
type DisconnectFn = (port: Port) => void;

/**
 * Like `browser.runtime.connectNative(COMPANION_HOST)`, with the fallback.
 * Messages posted before the companion answers are sent again to the old name
 * if the new one turns out to be missing. In onDisconnect listeners,
 * `browser.runtime.lastError` describes the final failure as usual.
 */
export function connectCompanion(): Port {
  const messageFns = new Set<MessageFn>();
  const disconnectFns = new Set<DisconnectFn>();
  /** sent before anything came back: replayed on a fallback */
  let pending: unknown[] | null = [];
  let real: Port;
  let closed = false;

  const wrapper = {
    name: COMPANION_HOST,
    postMessage(m: unknown) {
      if (closed) throw new Error('Attempting to use a disconnected port object');
      real.postMessage(m);
      // Never replay a partial conversation. The first reply normally clears this immediately.
      if (pending && pending.length >= 500) pending = null;
      pending?.push(structuredClone(m));
    },
    disconnect() {
      closed = true;
      pending = null;
      real.disconnect();
    },
    onMessage: {
      addListener: (fn: MessageFn) => void messageFns.add(fn),
      removeListener: (fn: MessageFn) => void messageFns.delete(fn),
      hasListener: (fn: MessageFn) => messageFns.has(fn),
    },
    onDisconnect: {
      addListener: (fn: DisconnectFn) => void disconnectFns.add(fn),
      removeListener: (fn: DisconnectFn) => void disconnectFns.delete(fn),
      hasListener: (fn: DisconnectFn) => disconnectFns.has(fn),
    },
  } as unknown as Port;

  const open = (name: string, fallback: boolean) => {
    const p = browser.runtime.connectNative(name);
    real = p;
    p.onMessage.addListener((m: unknown) => {
      if (closed || p !== real) return;
      pending = null;
      for (const fn of messageFns) fn(m, wrapper);
    });
    p.onDisconnect.addListener(() => {
      const err = browser.runtime.lastError?.message ?? '';
      if (closed || p !== real) return;
      if (fallback && pending && /not found/i.test(err)) {
        const replay = pending;
        pending = null;
        try {
          open(LEGACY_COMPANION_HOST, false);
          for (const m of replay) real.postMessage(m);
          return;
        } catch {
          real.disconnect();
        }
      }
      pending = null;
      closed = true;
      for (const fn of disconnectFns) fn(wrapper);
    });
  };
  // Recheck the current name each time: installing an update removes the old registration.
  open(COMPANION_HOST, true);
  return wrapper;
}
