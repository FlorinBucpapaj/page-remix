/**
 * Resource use of the extension itself (Settings → Resource use, and the
 * optional meters at the bottom of the sidebar).
 *
 * What browsers let an extension measure, and how it's done here:
 *  - Activity: elapsed time in tracked callbacks plus sidebar long tasks.
 *    This misses some work and is not process CPU time.
 *  - Memory: Chrome process readings, automatic Windows private bytes or
 *    browser-reported JS heap. Each scope is labeled separately.
 *  - Storage: the browser's own estimate for the extension's database, plus
 *    storage.local, plus a breakdown counted from the records.
 *  - Data: decompressed response bytes from mods and AI fetches
 *    (counted here, kept in storage.local until reset).
 *  - GPU: not exposed to extensions at all.
 */
import { browser } from 'wxt/browser';

// ---------------------------------------------------------------- meters (content scripts, background)

export interface ScriptUsage {
  name: string;
  /** ms spent in this script's own code since it started */
  busyMs: number;
  /** counters a script wants to show (e.g. previews opened) */
  counts: Record<string, number>;
}

export interface PageUsage {
  timeOrigin: number;
  /** performance.now() in the page when answering */
  now: number;
  scripts: ScriptUsage[];
  /** elements our patches added to the page */
  nodes: number;
}

const REGISTRY = '__sitemodsUsage';
const LISTENER = '__sitemodsUsageListener';

/**
 * Times a content script's own work. All our content scripts in a tab share
 * one isolated world, so they share one registry and one listener that
 * answers the panel's `usage:ping`.
 */
export function meter(name: string) {
  const g = globalThis as unknown as Record<string, unknown>;
  const reg = (g[REGISTRY] ??= {}) as Record<string, ScriptUsage>;
  const u: ScriptUsage = (reg[name] ??= { name, busyMs: 0, counts: {} });
  if (!g[LISTENER] && typeof document !== 'undefined') {
    g[LISTENER] = true;
    browser.runtime.onMessage.addListener((msg: any, _sender: unknown, sendResponse: (r: PageUsage) => void) => {
      if (msg?.type !== 'usage:ping') return false;
      sendResponse({
        now: performance.now(),
        timeOrigin: performance.timeOrigin,
        scripts: Object.values(reg),
        nodes: document.querySelectorAll('[data-sitemod-patch]').length,
      });
      return false;
    });
  }
  return {
    usage: u,
    /** runs fn and adds its (synchronous) time */
    time<T>(fn: () => T): T {
      const t = performance.now();
      try {
        return fn();
      } finally {
        u.busyMs += performance.now() - t;
      }
    },
    add(ms: number) {
      if (ms > 0 && Number.isFinite(ms)) u.busyMs += ms;
    },
    count(key: string, n = 1) {
      u.counts[key] = (u.counts[key] ?? 0) + n;
    },
  };
}

/** Chrome-only, rounded by the browser; null elsewhere. */
export function jsHeapBytes(): number | null {
  const m = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;
  return typeof m?.usedJSHeapSize === 'number' && m.usedJSHeapSize > 0 ? m.usedJSHeapSize : null;
}

// ---------------------------------------------------------------- data used (network)

export type TrafficKind = 'mods' | 'ai';
export interface Traffic {
  since: number;
  /** Older counters used JS string lengths. Keep them until the user resets. */
  bodyBytes?: true;
  mods: { requests: number; bytes: number };
  ai: { requests: number; bytes: number };
}
const TRAFFIC_KEY = 'usageTraffic';
const emptyTraffic = (): Traffic => ({ since: Date.now(), bodyBytes: true, mods: { requests: 0, bytes: 0 }, ai: { requests: 0, bytes: 0 } });

export async function getTraffic(): Promise<Traffic> {
  const r = (await browser.storage.local.get(TRAFFIC_KEY))[TRAFFIC_KEY] as Traffic | undefined;
  return r?.since ? r : emptyTraffic();
}

// Serialize writes and resets across sidebars in different windows.
let trafficChain: Promise<void> = Promise.resolve();
function updateTraffic(write: () => Promise<void>) {
  if (navigator.locks) return navigator.locks.request(TRAFFIC_KEY, write);
  trafficChain = trafficChain.catch(() => {}).then(write);
  return trafficChain;
}

export function recordTraffic(kind: TrafficKind, bytes: number) {
  return updateTraffic(async () => {
    const t = await getTraffic();
    t[kind].requests++;
    t[kind].bytes += bytes;
    await browser.storage.local.set({ [TRAFFIC_KEY]: t });
  }).catch(() => {});
}

export async function resetTraffic() {
  await updateTraffic(() => browser.storage.local.set({ [TRAFFIC_KEY]: emptyTraffic() }));
}

// ---------------------------------------------------------------- formatting

export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n < 1000) return `${Math.round(n)} B`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} KB`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)} MB`;
  return `${(n / 1_000_000_000).toFixed(2)} GB`;
}

export function formatPercent(p: number | null | undefined): string {
  if (p == null || !Number.isFinite(p)) return '—';
  if (p > 0 && p < 0.1) return '<0.1%';
  return `${p.toFixed(p < 10 ? 1 : 0)}%`;
}
