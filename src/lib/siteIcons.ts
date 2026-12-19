/**
 * Site icons (favicons) for the sites you chat about, saved on this device.
 *
 * An icon is saved when a tab of that site is open and shows one: from the
 * tab's own data: URL, or from the browser's favicon cache (the `favicon`
 * permission's `/_favicon/` endpoint), so no request goes to the site.
 * Only sites with saved chats get an icon, so this never becomes a browsing log.
 */
import { browser } from 'wxt/browser';
import { chatSites } from './chats';

const KEY = 'siteIcons';
type IconMap = Record<string, { src: string; ts: number }>;

export async function getSiteIcons(): Promise<IconMap> {
  return ((await browser.storage.local.get(KEY))[KEY] as IconMap | undefined) ?? {};
}

async function toDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || 'image/png'};base64,${btoa(bin)}`;
}

/** The icon a tab shows, as a data: URL, or null when it has none we can read. */
export async function readIcon(pageUrl: string, favIconUrl: string): Promise<string | null> {
  if (favIconUrl.startsWith('data:image/')) return favIconUrl.length < 200_000 ? favIconUrl : null;
  if (!/^https?:/.test(favIconUrl)) return null;
  try {
    const url = new URL(browser.runtime.getURL('/_favicon/' as never));
    url.searchParams.set('pageUrl', pageUrl);
    url.searchParams.set('size', '32');
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return blob.size && blob.size < 200_000 ? await toDataUrl(blob) : null;
  } catch {
    return null;
  }
}

/**
 * Saves the icon of an open tab for its site. With `onlyKnown`, only for sites
 * that have saved chats (used by the background worker for every tab).
 */
export async function saveSiteIcon(tab: { url?: string; favIconUrl?: string }, { onlyKnown = false } = {}) {
  if (!tab.url || !tab.favIconUrl || !/^https?:/.test(tab.url)) return;
  const origin = new URL(tab.url).origin;
  const icons = await getSiteIcons();
  const have = icons[origin];
  if (have && Date.now() - have.ts < 24 * 3600e3) return; // fresh enough
  if (onlyKnown && !have && !(await chatSites()).includes(origin)) return;
  const src = await readIcon(tab.url, tab.favIconUrl);
  if (!src) return;
  const latest = await getSiteIcons();
  // keep only sites that still have chats
  const keep = new Set([...(await chatSites()), origin]);
  const next: IconMap = {};
  for (const [o, v] of Object.entries(latest)) if (keep.has(o)) next[o] = v;
  next[origin] = { src, ts: Date.now() };
  await browser.storage.local.set({ [KEY]: next });
}

/** Saves the icon of the given tab right away (e.g. when a chat starts there). */
export async function saveSiteIconForTab(tabId: number) {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  if (tab) await saveSiteIcon(tab);
}
