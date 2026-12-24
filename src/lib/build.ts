/**
 * Which kind of update is waiting on disk (unpacked builds)?
 *
 * Extension pages always load their files from disk, so when only the side
 * panel's own files changed, reloading the panel page is enough and the
 * sidebar stays open. The background worker, content scripts and manifest
 * only change with runtime.reload(), which makes the browser close the
 * sidebar (and it can't be reopened without a new click).
 *
 * The fingerprint covers everything that needs runtime.reload(). The
 * background stores the fingerprint of what it loaded; the panel compares it
 * with what is on disk now.
 */
import { browser } from 'wxt/browser';

const RUNTIME_FILES = ['background.js', 'patcher.js', 'collector.js', 'recorder-main.js', 'recorder-bridge.js', 'listen.js'];

async function read(path: string): Promise<string> {
  try {
    const res = await fetch(browser.runtime.getURL(`/${path}` as '/sidepanel.html'), { cache: 'no-store' });
    return res.ok ? await res.text() : '';
  } catch {
    return '';
  }
}

export async function runtimeFingerprint(): Promise<string> {
  const manifest = JSON.parse((await read('manifest.json')) || '{}') as Record<string, unknown>;
  // changes on every build, and doesn't affect behaviour
  delete manifest.version_name;
  const parts = [JSON.stringify(manifest), ...(await Promise.all(RUNTIME_FILES.map(read)))];
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\n\u0000\n')));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Fingerprint of the code the background loaded (set once per extension start). */
export async function loadedFingerprint(): Promise<string | null> {
  const r = await browser.storage.session.get('loadedFingerprint');
  return (r.loadedFingerprint as string | undefined) ?? null;
}

export async function rememberLoadedFingerprint() {
  // Set once: storage.session is cleared by runtime.reload(), so this
  // describes the code loaded at extension start, even across worker restarts.
  if (await loadedFingerprint()) return;
  await browser.storage.session.set({ loadedFingerprint: await runtimeFingerprint() });
}
