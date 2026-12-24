/**
 * Live resource use for Settings and the sidebar meters. See src/lib/usage.ts
 * for what can and can't be measured, and how.
 */
import { GLOBAL_PATTERN, GLOBAL_ORIGIN } from '@/core/scope';
import { connectCompanion } from '@/lib/companion';
import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { observePanel } from './panelTiming';
import { estimateCPU, supportsEstimate } from './processEstimate';
import { processAPI, watchProcess, type ProcessUsage } from './processUsage';
import { watchWindowsMemory } from './windowsMemory';
import type { Prefs } from '@/lib/storage';
import { db } from '@/lib/db';
import { getTraffic, jsHeapBytes, type ListenLoad, type PageUsage, type ScriptUsage, type Traffic } from '@/lib/usage';

export interface PageRow {
  tabId: number;
  title: string;
  origin: string;
  /** tracked time as a percentage of elapsed time since the last reading, null on the first one */
  cpu: number | null;
  scripts: (ScriptUsage & { cpu: number | null })[];
  nodes: number;
}

export interface LiveUsage {
  at: number;
  windowsBytes: number | null;
  process: ProcessUsage | null;
  estimatedCPU: number | null;
  memory: { sidebar: number | null; background: number | null; total: number | null };
  cpu: { total: number | null; sidebar: number | null; background: number | null; pages: PageRow[] };
  /** bytes on disk: the extension's database and storage.local */
  storage: number | null;
  traffic: Traffic | null;
  /** live fact-check in the companion: null when it isn't running, load null when it can't be measured */
  listen: { videos: number; load: ListenLoad | null } | null;
}

const SAMPLE_MS = 2000;
/** longest wait for any one answer (a tab, the background, storage) */
const CALL_MS = 1200;

/** The promise's value, or null if it fails or takes longer than `ms`. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(null);
      },
    );
  });
}

/** Origins where our content scripts are registered (only those tabs are asked). */
async function scriptOrigins(): Promise<Set<string>> {
  const out = new Set<string>();
  for (const s of await browser.scripting.getRegisteredContentScripts().catch(() => [])) {
    for (const m of s.matches ?? []) {
      const o = /^(https?:\/\/[^/]+)/.exec(m)?.[1];
      if (o) out.add(o);
      if (m === GLOBAL_PATTERN) out.add(GLOBAL_ORIGIN);
    }
  }
  return out;
}

async function storageBytes(): Promise<number | null> {
  let total = 0;
  let known = false;
  try {
    const est = await navigator.storage?.estimate?.();
    if (est?.usage != null) {
      total += est.usage;
      known = true;
    }
  } catch { /* not available */ }
  try {
    const local = browser.storage.local as unknown as { getBytesInUse?: (keys: null) => Promise<number> };
    if (local.getBytesInUse) {
      total += await local.getBytesInUse(null);
      known = true;
    }
  } catch { /* not available */ }
  return known ? total : null;
}

/**
 * Read only visible meters every two seconds. Activity needs two readings.
 * Keep the existing CPU preference key so previously pinned meters survive.
 */
export function useLiveUsage(expanded: boolean, meters: Prefs['meters']): LiveUsage | null {
  const [usage, setUsage] = useState<Omit<LiveUsage, 'windowsBytes'> | null>(null);
  const [windowsBytes, setWindowsBytes] = useState<number | null>(null);
  const [visible, setVisible] = useState(document.visibilityState === 'visible');
  const cpu = expanded || meters.cpu;
  const memory = expanded || meters.memory;
  const storageEnabled = expanded || meters.storage;
  const data = expanded || meters.data;
  const needsWindows = visible && memory && usage?.process?.memory == null;
  useEffect(() => {
    if (!needsWindows || !navigator.userAgent.includes('Windows NT')) return;
    // Give an available Chrome feed time to deliver its first event.
    return watchWindowsMemory(() => {
      const port = connectCompanion();
      port.onDisconnect.addListener(() => { void browser.runtime.lastError; });
      return port;
    }, setWindowsBytes, processAPI()?.onUpdatedWithMemory ? 3500 : 0);
  }, [needsWindows]);
  useEffect(() => {
    const change = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, []);

  useEffect(() => {
    if (!visible || !(cpu || memory || storageEnabled || data)) {
      setUsage(null);
      return;
    }
    const calibrated = supportsEstimate(navigator.userAgent);
    const panel = cpu ? observePanel(calibrated) : null;
    let process: ReturnType<typeof watchProcess> = null;
    const connect = () => {
      process?.stop();
      // Render each Chrome event, including spikes between the slower tab polls.
      process = watchProcess(processAPI(), browser.runtime.getURL('/background.js'), memory, reading => {
        if (panel) panel.samplePaint = calibrated && reading?.cpu == null;
        setUsage(value => value && { ...value, process: reading });
      });
    };
    const added = (change: { permissions?: string[] }) => {
      if (change.permissions?.includes('processes')) connect();
    };
    const removed = (change: { permissions?: string[] }) => {
      if (!change.permissions?.includes('processes')) return;
      process?.stop();
      process = null;
      if (panel) panel.samplePaint = calibrated;
      setUsage(value => value && { ...value, process: null });
    };
    if (cpu || memory) {
      connect();
      browser.permissions.onAdded.addListener(added);
      browser.permissions.onRemoved.addListener(removed);
    }
    let sidebarBusy = 0;
    let lastRead = 0;
    const prev = new Map<string, { busy: number; now: number }>();
    let live = true;
    const share = (key: string, busy: number, now: number): number | null => {
      const p = prev.get(key);
      prev.set(key, { busy, now });
      if (!p || now <= p.now || busy < p.busy) return null;
      return Math.min(100, ((busy - p.busy) / (now - p.now)) * 100);
    };

    let running = false;
    const sample = async () => {
      // a slow reading must not pile up behind the next one
      if (running || document.visibilityState !== 'visible') return;
      running = true;
      try {
        await read();
      } catch (e) {
        console.warn('Resource use: reading failed', e);
      } finally {
        running = false;
      }
    };

    const read = async () => {
      const seen = new Set<string>();
      const track = (key: string, busy: number, now: number) => {
        seen.add(key);
        return share(key, busy, now);
      };

      const now = performance.now();
      const elapsed = now - lastRead;
      lastRead = now;
      sidebarBusy += panel?.read(now) ?? 0;
      const sidebarCpu = cpu ? track('sidebar', sidebarBusy, now) : null;
      // Every call has its own time limit: a sleeping tab or a busy background
      // must not hold up the whole reading.
      const bgRaw = !cpu && !memory ? null : (await withTimeout(browser.runtime.sendMessage({ type: 'usage:bg' }), CALL_MS)) as
        | { now?: unknown; timeOrigin?: number; busyMs?: unknown; heap?: unknown; listen?: LiveUsage['listen'] }
        | null;
      // an older background (before an extension restart) answers with an error instead
      const bg =
        bgRaw && typeof bgRaw.busyMs === 'number' && typeof bgRaw.now === 'number'
          ? { timeOrigin: bgRaw.timeOrigin, now: bgRaw.now, busyMs: bgRaw.busyMs, heap: typeof bgRaw.heap === 'number' ? bgRaw.heap : null }
          : null;
      const bgCpu = cpu && bg ? track(`background:${bg.timeOrigin}`, bg.busyMs, bg.now) : null;

      const origins = !cpu ? new Set<string>() : (await withTimeout(scriptOrigins(), CALL_MS)) ?? new Set<string>();
      const allTabs = !cpu ? [] : (await withTimeout(browser.tabs.query({}), CALL_MS)) ?? [];
      const tabs = allTabs.filter((t) => {
        if (t.id === undefined || !t.url || !/^https?:/.test(t.url)) return false;
        // sleeping tabs can't answer (and their scripts aren't running)
        if (t.discarded || (t as { frozen?: boolean }).frozen) return false;
        return origins.has(GLOBAL_ORIGIN) || origins.has(new URL(t.url).origin) || t.active;
      });
      const pages: PageRow[] = [];
      await Promise.all(
        tabs.map(async (t) => {
          const r = (await withTimeout(browser.tabs.sendMessage(t.id!, { type: 'usage:ping' }, { frameId: 0 }), CALL_MS)) as PageUsage | null;
          if (!r?.scripts?.length || typeof r.now !== 'number') return;
          const scripts = r.scripts.map((s) => ({ ...s, cpu: track(`${t.id}:${r.timeOrigin}:${s.name}`, s.busyMs, r.now) }));
          const known = scripts.filter((s) => s.cpu != null);
          pages.push({
            tabId: t.id!,
            title: t.title ?? '',
            origin: new URL(t.url!).origin,
            cpu: known.length ? known.reduce((a, s) => a + s.cpu!, 0) : null,
            scripts,
            nodes: r.nodes,
          });
        }),
      );
      // forget tabs that closed
      for (const k of prev.keys()) if (!seen.has(k)) prev.delete(k);
      pages.sort((a, b) => (b.cpu ?? 0) - (a.cpu ?? 0) || a.origin.localeCompare(b.origin));

      const parts = [sidebarCpu, bgCpu, ...pages.map((p) => p.cpu)].filter((x): x is number => x != null);
      const sidebarHeap = memory ? jsHeapBytes() : null;
      const bgHeap = memory ? bg?.heap ?? null : null;
      const [storage, traffic] = await Promise.all([
        storageEnabled ? withTimeout(storageBytes(), CALL_MS) : null,
        data ? withTimeout(getTraffic(), CALL_MS) : null,
      ]);
      if (!live) return;
      const direct = process?.read() ?? null;
      if (panel) panel.samplePaint = calibrated && direct?.cpu == null;
      setUsage({
        at: Date.now(),
        process: direct,
        estimatedCPU: calibrated ? estimateCPU(sidebarCpu, bgCpu, panel?.paintMs ?? 0, elapsed) : null,
        memory: {
          sidebar: sidebarHeap,
          background: bgHeap,
          total: sidebarHeap == null && bgHeap == null ? null : (sidebarHeap ?? 0) + (bgHeap ?? 0),
        },
        cpu: { total: parts.length ? parts.reduce((a, b) => a + b, 0) : null, sidebar: sidebarCpu, background: bgCpu, pages },
        storage,
        traffic,
        listen: bgRaw?.listen ?? null,
      });
    };

    void sample();
    const timer = window.setInterval(() => void sample(), SAMPLE_MS);
    return () => {
      live = false;
      clearInterval(timer);
      panel?.stop();
      process?.stop();
      browser.permissions.onAdded.removeListener(added);
      browser.permissions.onRemoved.removeListener(removed);
    };
  }, [visible, cpu, memory, storageEnabled, data]);

  return usage && { ...usage, windowsBytes: needsWindows ? windowsBytes : null };
}

// ---------------------------------------------------------------- storage breakdown (on demand)

export interface StorageBreakdown {
  recordings: { count: number; bytes: number };
  modData: { count: number; bytes: number };
  chats: { count: number; bytes: number };
  settings: number | null;
  /** what the browser says the database takes on disk (includes overhead) */
  database: number | null;
}

/** Counts every record, so it's only run when Settings asks for it. */
export async function storageBreakdown(): Promise<StorageBreakdown> {
  const d = await db();
  const encoder = new TextEncoder();
  const size = (v: unknown) => {
    try {
      return encoder.encode(JSON.stringify(v)).byteLength;
    } catch {
      return 0;
    }
  };
  const recordings = { count: 0, bytes: 0 };
  for (let c = await d.transaction('captures').store.openCursor(); c; c = await c.continue()) {
    recordings.count++;
    recordings.bytes += size(c.value);
  }
  const modData = { count: 0, bytes: 0 };
  for (const store of ['items', 'samples', 'cache'] as const) {
    for (let c = await d.transaction(store).store.openCursor(); c; c = await c.continue()) {
      modData.count++;
      modData.bytes += size(c.value);
    }
  }
  const chats = { count: 0, bytes: 0 };
  for (let c = await d.transaction('chats').store.openCursor(); c; c = await c.continue()) {
    chats.count++;
    chats.bytes += size(c.value);
  }
  let settings: number | null = null;
  try {
    const local = browser.storage.local as unknown as { getBytesInUse?: (keys: null) => Promise<number> };
    if (local.getBytesInUse) settings = await local.getBytesInUse(null);
  } catch { /* not available */ }
  let database: number | null = null;
  try {
    database = (await navigator.storage?.estimate?.())?.usage ?? null;
  } catch { /* not available */ }
  return { recordings, modData, chats, settings, database };
}

export async function clearAllModData() {
  const d = await db();
  for (const store of ['items', 'samples', 'cache'] as const) await d.clear(store);
}

export async function clearAllRecordings() {
  await (await db()).clear('captures');
}

// ---------------------------------------------------------------- install size

type FsEntry = { isFile: boolean; isDirectory: boolean; name: string };
type FsFile = FsEntry & { file(ok: (f: File) => void, err: (e: unknown) => void): void };
type FsDir = FsEntry & { createReader(): { readEntries(ok: (e: FsEntry[]) => void, err: (e: unknown) => void): void } };

async function walk(dir: FsDir): Promise<{ files: number; bytes: number }> {
  const reader = dir.createReader();
  const entries: FsEntry[] = [];
  // readEntries returns batches until an empty one
  for (;;) {
    const batch = await new Promise<FsEntry[]>((ok, err) => reader.readEntries(ok, err));
    if (!batch.length) break;
    entries.push(...batch);
  }
  let files = 0;
  let bytes = 0;
  for (const e of entries) {
    if (e.isDirectory) {
      const sub = await walk(e as FsDir);
      files += sub.files;
      bytes += sub.bytes;
    } else if (e.isFile) {
      const f = await new Promise<File>((ok, err) => (e as FsFile).file(ok, err));
      files++;
      bytes += f.size;
    }
  }
  return { files, bytes };
}

/** Size of the extension's files. Uses the package directory where the browser offers it, else fetches the known files. */
export async function installSize(): Promise<{ files: number; bytes: number }> {
  const rt = (globalThis as unknown as { chrome?: { runtime?: { getPackageDirectoryEntry?: (cb: (d: FsDir) => void) => void } } }).chrome?.runtime;
  if (rt?.getPackageDirectoryEntry) {
    try {
      const root = await new Promise<FsDir>((ok, err) => {
        const t = setTimeout(() => err(new Error('timeout')), 3000);
        rt.getPackageDirectoryEntry!((d) => {
          clearTimeout(t);
          ok(d);
        });
      });
      return await walk(root);
    } catch { /* fall back */ }
  }
  const manifest = browser.runtime.getManifest() as unknown as Record<string, unknown>;
  const paths = new Set<string>(['manifest.json', 'background.js', 'patcher.js', 'collector.js', 'recorder-main.js', 'recorder-bridge.js', 'sidepanel.html']);
  for (const p of Object.values((manifest.icons as Record<string, string>) ?? {})) paths.add(p.replace(/^\//, ''));
  try {
    const html = await (await fetch(browser.runtime.getURL('/sidepanel.html'))).text();
    for (const m of html.matchAll(/(?:src|href)="\/?([^"]+\.(?:js|css))"/g)) paths.add(m[1]);
  } catch { /* ignore */ }
  let files = 0;
  let bytes = 0;
  await Promise.all(
    [...paths].map(async (p) => {
      try {
        const res = await fetch(browser.runtime.getURL(`/${p}` as '/sidepanel.html'));
        if (!res.ok) return;
        files++;
        bytes += (await res.blob()).size;
      } catch { /* missing file */ }
    }),
  );
  return { files, bytes };
}
