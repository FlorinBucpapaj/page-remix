/**
 * Voice input, client side: start a recording for a text box and get the
 * phases, loudness, live text and final text back. Used by the on-page mic
 * button and by Ask AI.
 */
import { browser, type Browser } from 'wxt/browser';
import { VOICE_PORT, type VoiceError, type VoiceEvent, type VoicePhase } from './protocol';

export interface VoiceHandlers {
  phase(phase: VoicePhase, error?: VoiceError): void;
  level?(v: number): void;
  preview?(committed: string, tentative: string): void;
  /** the microphone is silent (true) or sends sound again (false) */
  mic?(silent: boolean, device: string): void;
  final(text: string, heard: boolean): void;
}

export interface VoiceControl {
  stop(): void;
  cancel(): void;
}

/** Number of loudness readings kept for the waveform (about 4 s). */
export const LEVEL_HISTORY = 128;

export function startVoice(h: VoiceHandlers): VoiceControl {
  let port: Browser.runtime.Port | null = null;
  let done = false;
  const finish = () => {
    done = true;
    try {
      port?.disconnect();
    } catch {}
    port = null;
  };
  try {
    port = browser.runtime.connect({ name: VOICE_PORT });
  } catch {
    // the extension was reloaded under this page
    queueMicrotask(() => h.phase('error', { code: 'failed', message: 'Page Remix was updated. Reload this page to use voice input.' }));
    return { stop() {}, cancel() {} };
  }
  port.onMessage.addListener((ev: VoiceEvent) => {
    if (done) return;
    if (ev.type === 'level') h.level?.(ev.v);
    else if (ev.type === 'preview') h.preview?.(ev.committed, ev.tentative);
    else if (ev.type === 'mic') h.mic?.(ev.silent, ev.device);
    else if (ev.type === 'final') h.final(ev.text, ev.heard);
    else if (ev.type === 'phase') {
      if (ev.phase === 'idle' || ev.phase === 'error') finish();
      h.phase(ev.phase, ev.error);
    }
  });
  port.onDisconnect.addListener(() => {
    void browser.runtime.lastError; // read, so the browser doesn't report it as unchecked
    if (done) return;
    done = true;
    h.phase('error', { code: 'failed', message: 'Voice input stopped unexpectedly.' });
  });
  port.postMessage({ type: 'start' });
  const send = (type: 'stop' | 'cancel') => {
    if (done || !port) return;
    try {
      port.postMessage({ type });
    } catch {}
    if (type === 'cancel') {
      finish();
      h.phase('idle');
    }
  };
  return { stop: () => send('stop'), cancel: () => send('cancel') };
}

/** Opens the tab that asks for the microphone. */
export function openMicSetup() {
  try {
    const p = browser.runtime.connect({ name: VOICE_PORT });
    p.postMessage({ type: 'setup' });
    setTimeout(() => p.disconnect(), 1000);
  } catch {}
}
