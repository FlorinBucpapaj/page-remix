/**
 * The agent's network log: JSON responses the tab loads while the AI works
 * in it, kept in the side panel's memory only (never stored, never sent
 * anywhere unless the agent asks for them through a tool).
 *
 * It reuses the Learn recorder. While a reply is running, the tab the agent
 * works in gets the recorder (again after each navigation); afterwards the
 * page keeps it until it navigates, and nothing is added after that.
 */
import { browser, type Browser } from 'wxt/browser';
import type { NetEntry } from '@/core/agentData';
import { isNoise } from '@/core/recording';
import { splitHeaders } from '@/core/redact';
import { capturesFor } from './db';

const MAX_ENTRIES = 400;
const MAX_BYTES = 40_000_000;
const MAX_BODY = 2_000_000;

let seq = 0;
let bytes = 0;
const log: NetEntry[] = [];
/** Tabs that get the recorder after each navigation (while a reply runs). */
const watched = new Set<number>();
/** Tabs we've ever given the recorder this session; their pages may still send responses. */
const known = new Set<number>();
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  browser.runtime.onMessage.addListener((msg: any, sender: Browser.runtime.MessageSender) => {
    // never answer: the background worker handles the same message
    if (msg?.type !== 'rec:entry' || sender.id !== browser.runtime.id) return;
    const tabId = sender.tab?.id;
    if (tabId === undefined || !known.has(tabId)) return;
    add(tabId, sender, msg.entry);
  });
  browser.tabs.onUpdated.addListener((tabId, info) => {
    if (watched.has(tabId) && info.status === 'loading') void injectRecorder(tabId).catch(() => {});
  });
  browser.tabs.onRemoved.addListener((tabId) => {
    watched.delete(tabId);
    known.delete(tabId);
  });
}

function add(tabId: number, sender: Browser.runtime.MessageSender, entry: any) {
  if (typeof entry?.url !== 'string' || typeof entry.responseBody !== 'string' || entry.responseBody.length > MAX_BODY) return;
  if (isNoise(entry.url)) return;
  let origin: string;
  try {
    origin = sender.origin ?? new URL(sender.url!).origin;
  } catch {
    return;
  }
  const { headers, secretHeaders } = splitHeaders(entry.requestHeaders ?? {});
  const requestBody = typeof entry.requestBody === 'string' ? entry.requestBody.slice(0, 20_000) : null;
  const e: NetEntry & { tabId: number } = {
    ref: String(++seq),
    tabId,
    origin,
    pageUrl: sender.url ?? '',
    ts: Number(entry.ts) || Date.now(),
    method: String(entry.method ?? 'GET').toUpperCase(),
    url: entry.url,
    status: Number(entry.status) || 0,
    contentType: String(entry.contentType ?? ''),
    requestHeaders: headers,
    // names only, like the Learn recording; values are never kept
    secretHeaders: Object.fromEntries(Object.keys(secretHeaders).map((k) => [k, ''])),
    requestBody,
    responseBody: entry.responseBody,
  };
  log.push(e);
  bytes += e.responseBody.length + (requestBody?.length ?? 0);
  while (log.length > MAX_ENTRIES || bytes > MAX_BYTES) {
    const old = log.shift()!;
    bytes -= old.responseBody.length + (old.requestBody?.length ?? 0);
  }
}

/** Give a tab the recorder now. Throws when the extension has no access to the site. */
export async function injectRecorder(tabId: number) {
  listen();
  known.add(tabId);
  // the relay first, so it is listening before the recorder posts anything
  await browser.scripting.executeScript({ target: { tabId }, files: ['recorder-bridge.js'], injectImmediately: true } as any);
  await browser.scripting.executeScript({ target: { tabId }, files: ['recorder-main.js'], world: 'MAIN', injectImmediately: true } as any);
}

/** Watch a tab for the length of a reply. Quietly does nothing on sites without access. */
export async function watchTab(tabId: number) {
  listen();
  watched.add(tabId);
  await injectRecorder(tabId).catch(() => {});
}

export function unwatchAll() {
  watched.clear();
}

/**
 * Responses for a site: seen in this tab (newest kept) plus the user's Learn
 * recording. Responses that are in both are listed once.
 */
export async function networkEntries(tabId: number, origin: string): Promise<NetEntry[]> {
  const live = log.filter((e) => (e as NetEntry & { tabId: number }).tabId === tabId && e.origin === origin);
  const seen = new Set(live.map((e) => `${e.method} ${e.url} ${e.ts}`));
  const recorded = (await capturesFor(origin).catch(() => []))
    .filter((c) => !seen.has(`${c.method} ${c.url} ${c.ts}`))
    .map((c): NetEntry => ({ ...c, ref: `r${c.id}` }));
  return [...recorded, ...live].sort((a, b) => a.ts - b.ts);
}
