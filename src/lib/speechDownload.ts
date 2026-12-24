/**
 * Getting the speech model for voice input and Live fact-check. The companion
 * downloads it (companion/speech-download.mjs); the background asks for it and
 * keeps the state, so the download goes on when the side panel closes.
 */
import { browser, type Browser } from 'wxt/browser';
import { connectCompanion } from './companion';

export type SpeechDownload =
  | { state: 'downloading'; received: number; total: number }
  | { state: 'done' }
  | { state: 'error'; message: string };

/** in session storage; missing when nothing was downloaded since the browser started */
export const SPEECH_DOWNLOAD_KEY = 'speechDownload';

const INTERRUPTED = 'The download was interrupted. Try again; it continues where it stopped.';

export function setupSpeechDownload() {
  let port: Browser.runtime.Port | null = null;
  /** one write at a time, so an old one can't land last */
  let writes: Promise<unknown> = Promise.resolve();
  const set = (s: SpeechDownload | null) => {
    writes = writes
      .then(() => (s ? browser.storage.session.set({ [SPEECH_DOWNLOAD_KEY]: s }) : browser.storage.session.remove(SPEECH_DOWNLOAD_KEY)))
      .catch((e) => console.warn('speech download: could not save', e));
  };

  // A download keeps the background running, so one that is still marked as running was cut off.
  writes = browser.storage.session.get(SPEECH_DOWNLOAD_KEY).then((r) => {
    if ((r[SPEECH_DOWNLOAD_KEY] as SpeechDownload | undefined)?.state === 'downloading' && !port)
      return browser.storage.session.set({ [SPEECH_DOWNLOAD_KEY]: { state: 'error', message: INTERRUPTED } satisfies SpeechDownload });
  }).catch(() => {});

  return {
    start() {
      if (port) return;
      const p = connectCompanion();
      port = p;
      set({ state: 'downloading', received: 0, total: 0 });
      const end = (s: SpeechDownload | null) => {
        if (port !== p) return;
        port = null;
        set(s);
        p.disconnect();
      };
      p.onMessage.addListener((m: any) => {
        if (port !== p) return;
        if (m?.type === 'error') return end({ state: 'error', message: m.message === 'Unknown message' ? 'Update the Page Remix companion app to download the speech model.' : String(m.message) });
        if (m?.type !== 'speechDownload') return;
        if (m.event === 'progress') set({ state: 'downloading', received: Number(m.received) || 0, total: Number(m.total) || 0 });
        else if (m.event === 'done') end({ state: 'done' });
        else if (m.event === 'stopped') end(null);
        else if (m.event === 'error') end({ state: 'error', message: String(m.message) });
      });
      p.onDisconnect.addListener(() => {
        void browser.runtime.lastError;
        end({ state: 'error', message: INTERRUPTED });
      });
      p.postMessage({ type: 'speechDownload' });
    },
    cancel() {
      port?.postMessage({ type: 'speechDownloadCancel' });
    },
  };
}
