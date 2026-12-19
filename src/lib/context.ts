/**
 * Content scripts outlive the extension: when it's disabled, reloaded or
 * updated, scripts already in open tabs keep running, but every extension API
 * call then throws "Extension context invalidated" synchronously (a
 * `.catch()` on the promise doesn't see it). Use these instead of calling
 * `browser.runtime` directly from content scripts.
 */
import { browser } from 'wxt/browser';

/** false once the extension behind this content script is gone */
export function extensionAlive(): boolean {
  try {
    return !!browser.runtime?.id;
  } catch {
    return false;
  }
}

/** runtime.sendMessage that resolves to undefined instead of throwing or rejecting */
export function sendToExtension<T = unknown>(message: unknown): Promise<T | undefined> {
  if (!extensionAlive()) return Promise.resolve(undefined);
  try {
    return (browser.runtime.sendMessage(message) as Promise<T>).catch(() => undefined);
  } catch {
    return Promise.resolve(undefined);
  }
}
