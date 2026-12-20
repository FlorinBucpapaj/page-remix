/**
 * Downloads the public mod library (see core/library.ts). Plain GET requests
 * to LIBRARY_BASE without cookies or a referrer; GitHub Pages allows any
 * origin (CORS), so no host permission is needed. Nothing is ever sent.
 * The index is cached for a day; Refresh fetches it again.
 */
import { browser } from 'wxt/browser';
import { LIBRARY_BASE, LIBRARY_INDEX_URL, libraryFileUrl, parseLibraryIndex, type LibraryEntry } from '@/core/library';

const CACHE_KEY = 'libraryIndex';
export const LIBRARY_MAX_AGE = 24 * 60 * 60 * 1000;
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const MAX_MOD_BYTES = 512 * 1024;
const TIMEOUT = 15_000;

export interface LibraryState {
  entries: LibraryEntry[];
  /** when the index was downloaded; 0 = never */
  fetchedAt: number;
  error?: string;
}

async function getJson(url: string, maxBytes: number, fresh: boolean): Promise<unknown> {
  if (!url.startsWith(LIBRARY_BASE)) throw new Error('Not a library address');
  const res = await fetch(url, {
    method: 'GET',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    // "no-cache" still uses the browser cache, after checking with GitHub that it's current
    cache: fresh ? 'no-cache' : 'default',
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const text = await res.text();
  if (text.length > maxBytes) throw new Error('The download is too large');
  return JSON.parse(text);
}

async function readCache(): Promise<LibraryState | null> {
  const { [CACHE_KEY]: c } = (await browser.storage.local.get(CACHE_KEY)) as { [CACHE_KEY]?: { fetchedAt?: unknown; mods?: unknown } };
  if (!c || typeof c.fetchedAt !== 'number') return null;
  try {
    return { entries: parseLibraryIndex({ format: 'sitemod-registry/1', mods: c.mods }).entries, fetchedAt: c.fetchedAt };
  } catch {
    return null;
  }
}

/** The library index: the cached copy when it's under a day old, else a fresh download (the cache on failure). */
export async function loadLibrary(opts: { force?: boolean } = {}): Promise<LibraryState> {
  const cached = await readCache();
  if (!opts.force && cached && Date.now() - cached.fetchedAt < LIBRARY_MAX_AGE) return cached;
  try {
    const { entries } = parseLibraryIndex(await getJson(LIBRARY_INDEX_URL, MAX_INDEX_BYTES, !!opts.force));
    const state = { entries, fetchedAt: Date.now() };
    await browser.storage.local.set({ [CACHE_KEY]: { fetchedAt: state.fetchedAt, mods: entries } });
    return state;
  } catch (e) {
    const msg = (e as Error).name === 'TimeoutError' ? 'GitHub took too long to answer' : (e as Error).message;
    return { ...(cached ?? { entries: [], fetchedAt: 0 }), error: msg };
  }
}

/** The cached index only (no network), e.g. to know which ids the library already has. */
export const cachedLibrary = async () => (await readCache())?.entries ?? [];

/** Downloads one mod's file. Verify it with verifyLibraryMod before use. */
export const fetchLibraryMod = (entry: LibraryEntry) => getJson(libraryFileUrl(entry), MAX_MOD_BYTES, true);
