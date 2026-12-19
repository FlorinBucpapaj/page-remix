/**
 * Local data store (IndexedDB, shared by the background worker and the side panel).
 * Nothing in here ever leaves the device.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { rowKey } from '@/core/extract';
import type { CaptureEntry } from '@/core/recording';
import type { Row } from '@/core/schema';
import type { SavedChat } from './chats';

export interface ItemRecord {
  modId: string;
  sourceId: string;
  key: string;
  ts: number;
  row: Row;
}
export interface SampleRecord {
  id?: number;
  modId: string;
  collectorId: string;
  ts: number;
  seconds: number;
  fields: Record<string, string | null>;
}
export interface CacheRecord {
  modId: string;
  sourceId: string;
  fetchedAt: number;
  rows: Row[];
  pages: number;
  note: string;
  ok: boolean;
}

interface SiteModsDB extends DBSchema {
  captures: { key: number; value: CaptureEntry; indexes: { byOrigin: string; byTs: number } };
  items: { key: [string, string, string]; value: ItemRecord; indexes: { bySource: [string, string]; byMod: string } };
  samples: { key: number; value: SampleRecord; indexes: { byCollector: [string, string]; byMod: string } };
  cache: { key: [string, string]; value: CacheRecord; indexes: { byMod: string } };
  chats: { key: string; value: SavedChat; indexes: { byUpdated: number } };
}

let dbPromise: Promise<IDBPDatabase<SiteModsDB>> | null = null;

export function db() {
  dbPromise ??= openDB<SiteModsDB>('sitemods', 2, {
    upgrade(d, oldVersion) {
      if (oldVersion < 2) d.createObjectStore('chats', { keyPath: 'id' }).createIndex('byUpdated', 'updatedAt');
      if (oldVersion >= 1) return;
      const captures = d.createObjectStore('captures', { keyPath: 'id', autoIncrement: true });
      captures.createIndex('byOrigin', 'origin');
      captures.createIndex('byTs', 'ts');
      const items = d.createObjectStore('items', { keyPath: ['modId', 'sourceId', 'key'] });
      items.createIndex('bySource', ['modId', 'sourceId']);
      items.createIndex('byMod', 'modId');
      const samples = d.createObjectStore('samples', { keyPath: 'id', autoIncrement: true });
      samples.createIndex('byCollector', ['modId', 'collectorId']);
      samples.createIndex('byMod', 'modId');
      const cache = d.createObjectStore('cache', { keyPath: ['modId', 'sourceId'] });
      cache.createIndex('byMod', 'modId');
    },
    // A newer build (e.g. the side panel after an update) wants to upgrade: let it.
    blocking() {
      const old = dbPromise;
      dbPromise = null;
      void old?.then((d) => d.close());
    },
  });
  return dbPromise;
}

// ---------------------------------------------------------------- captures (learning mode)

export async function addCapture(c: CaptureEntry) {
  await (await db()).add('captures', c);
}
export async function capturesFor(origin: string): Promise<CaptureEntry[]> {
  return (await db()).getAllFromIndex('captures', 'byOrigin', origin);
}
export async function countCaptures(origin: string): Promise<number> {
  return (await db()).countFromIndex('captures', 'byOrigin', origin);
}
export async function clearCaptures(origin: string) {
  const d = await db();
  const tx = d.transaction('captures', 'readwrite');
  for await (const cursor of tx.store.index('byOrigin').iterate(origin)) await cursor.delete();
  await tx.done;
}
/** Number of responses and total bytes recorded for a site. */
export async function captureStats(origin: string): Promise<{ count: number; bytes: number }> {
  let count = 0;
  let bytes = 0;
  const tx = (await db()).transaction('captures');
  for await (const cursor of tx.store.index('byOrigin').iterate(origin)) {
    count++;
    bytes += cursor.value.responseBody.length + (cursor.value.requestBody?.length ?? 0);
  }
  return { count, bytes };
}
/** Every site with saved recordings, and how many responses each has (keys only). */
export async function recordedSites(): Promise<{ origin: string; count: number }[]> {
  const counts = new Map<string, number>();
  const tx = (await db()).transaction('captures');
  let cursor = await tx.store.index('byOrigin').openKeyCursor();
  while (cursor) {
    const o = String(cursor.key);
    counts.set(o, (counts.get(o) ?? 0) + 1);
    cursor = await cursor.continue();
  }
  return [...counts].map(([origin, count]) => ({ origin, count }));
}
/** Rows (captured sources) and samples (collectors) a mod has stored. */
export async function modDataCounts(modId: string): Promise<{ rows: number; samples: number }> {
  const d = await db();
  const [rows, samples] = await Promise.all([d.countFromIndex('items', 'byMod', modId), d.countFromIndex('samples', 'byMod', modId)]);
  return { rows, samples };
}
export async function pruneCaptures(olderThanMs: number) {
  const d = await db();
  const tx = d.transaction('captures', 'readwrite');
  for await (const cursor of tx.store.index('byTs').iterate(IDBKeyRange.upperBound(Date.now() - olderThanMs))) {
    await cursor.delete();
  }
  await tx.done;
}

// ---------------------------------------------------------------- items (captured sources)

export async function upsertItems(modId: string, sourceId: string, rows: Row[], keyField?: string) {
  const d = await db();
  const tx = d.transaction('items', 'readwrite');
  const now = Date.now();
  for (const row of rows) await tx.store.put({ modId, sourceId, key: rowKey(row, keyField), ts: now, row });
  await tx.done;
}
export async function itemsFor(modId: string, sourceId: string): Promise<Row[]> {
  const recs = await (await db()).getAllFromIndex('items', 'bySource', [modId, sourceId]);
  return recs.map((r) => r.row);
}

// ---------------------------------------------------------------- samples (collectors)

export async function addSample(s: SampleRecord) {
  await (await db()).add('samples', s);
}
export async function samplesFor(modId: string, collectorId: string): Promise<Row[]> {
  const recs = await (await db()).getAllFromIndex('samples', 'byCollector', [modId, collectorId]);
  return recs.map((r) => ({ ...r.fields, ts: r.ts, seconds: r.seconds }));
}

// ---------------------------------------------------------------- cache (http sources)

export async function setCache(rec: CacheRecord) {
  await (await db()).put('cache', rec);
}
export async function getCache(modId: string, sourceId: string): Promise<CacheRecord | undefined> {
  return (await db()).get('cache', [modId, sourceId]);
}

export async function clearModData(modId: string) {
  const d = await db();
  for (const store of ['items', 'samples', 'cache'] as const) {
    const tx = d.transaction(store, 'readwrite');
    for await (const cursor of tx.store.index('byMod').iterate(modId)) await cursor.delete();
    await tx.done;
  }
}

// ---------------------------------------------------------------- change notifications

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sitemods-data') : null;
export function notifyDataChanged(modId: string) {
  channel?.postMessage({ modId });
}
export function onDataChanged(cb: (modId: string) => void): () => void {
  if (!channel) return () => {};
  const bc = new BroadcastChannel('sitemods-data');
  bc.onmessage = (e) => cb(e.data?.modId);
  return () => bc.close();
}
