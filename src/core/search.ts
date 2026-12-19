/**
 * Search for mods: "does something like this already exist?"
 *
 * A small BM25 keyword index over each mod's name, description, tags, sites
 * and the words in its report and page changes. It runs offline in the
 * extension and in the registry's CI. Mods are structured data, so this
 * catches most needs at registry sizes of a few thousand mods; semantic
 * (embedding) search can be layered on later without changing callers.
 */
import type { Mod } from './schema';
import { GLOBAL_ORIGIN } from './scope';
import { siteOrigins } from './validate';

export interface SearchDoc {
  id: string;
  name: string;
  description: string;
  tags: string[];
  sites: string[];
  /** Words from widget titles, source labels and page changes. */
  text: string;
}

export function modSearchDoc(mod: Mod): SearchDoc {
  const words: string[] = [];
  for (const sec of mod.view?.sections ?? []) {
    if (sec.title) words.push(sec.title);
    for (const w of sec.widgets) {
      if (w.type === 'kpis') words.push(...w.items.map((i) => i.label));
      else if (w.type === 'text') words.push(w.text);
      else words.push(w.title);
    }
  }
  for (const s of Object.values(mod.sources)) if (s.label) words.push(s.label);
  for (const c of Object.values(mod.collectors ?? {})) words.push(c.label);
  for (const p of Object.values(mod.patches ?? {})) words.push(p.label, p.type === 'button' ? p.text : '');
  return {
    id: mod.id,
    name: mod.name,
    description: mod.description,
    tags: mod.tags ?? [],
    sites: siteOrigins(mod),
    text: words.join(' '),
  };
}

const STOP = new Set(
  'a an and are as at be by for from how i in is it me my of on or show shows that the this to what when where which who with you your'.split(' '),
);

/** Very light stemming, so "channels"/"channel" and "watching"/"watch" meet. */
function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('es') && !w.endsWith('ses')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function tokenize(s: string): string[] {
  return (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP.has(w)).map(stem);
}

const hostWords = (origin: string) => {
  if (origin === GLOBAL_ORIGIN) return 'global all websites';
  const host = origin.replace(/^https:\/\//, '');
  const parts = host.split('.').filter((p) => !['www', 'com', 'tv', 'org', 'net', 'old', 'm'].includes(p));
  return [host, ...parts].join(' ');
};

const FIELDS: { get: (d: SearchDoc) => string; weight: number }[] = [
  { get: (d) => d.name, weight: 3 },
  { get: (d) => d.tags.join(' '), weight: 2.5 },
  { get: (d) => d.sites.map(hostWords).join(' '), weight: 2 },
  { get: (d) => d.description, weight: 1.5 },
  { get: (d) => d.text, weight: 1 },
];

export interface SearchHit<T extends SearchDoc = SearchDoc> {
  doc: T;
  score: number;
}

export function searchMods<T extends SearchDoc>(docs: T[], query: string, opts: { origin?: string | null } = {}): SearchHit<T>[] {
  const q = [...new Set(tokenize(query))];
  const pool = opts.origin ? docs.filter((d) => d.sites.includes(opts.origin!) || (d.sites.includes(GLOBAL_ORIGIN) && /^https?:/.test(opts.origin!))) : docs;
  if (!q.length) return pool.map((doc) => ({ doc, score: 0 }));

  // weighted term frequencies per doc
  const tfs = pool.map((d) => {
    const tf = new Map<string, number>();
    let len = 0;
    for (const f of FIELDS) {
      for (const t of tokenize(f.get(d))) {
        tf.set(t, (tf.get(t) ?? 0) + f.weight);
        len += f.weight;
      }
    }
    return { tf, len };
  });
  const avgLen = tfs.reduce((a, b) => a + b.len, 0) / Math.max(1, tfs.length);
  const N = pool.length;
  const k1 = 1.2;
  const b = 0.75;

  const hits: SearchHit<T>[] = [];
  pool.forEach((doc, i) => {
    const { tf, len } = tfs[i];
    let score = 0;
    q.forEach((term, qi) => {
      // the last word may still be being typed: allow prefix matches
      const prefix = qi === q.length - 1 && term.length >= 2;
      let f = tf.get(term) ?? 0;
      if (!f && prefix) for (const [t, v] of tf) if (t.startsWith(term)) f = Math.max(f, v * 0.7);
      if (!f) return;
      const df = tfs.filter((x) => x.tf.has(term) || (prefix && [...x.tf.keys()].some((t) => t.startsWith(term)))).length;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      score += (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * len) / avgLen));
    });
    if (score > 0) hits.push({ doc, score });
  });
  return hits.sort((x, y) => y.score - x.score);
}

/** 0..1: how alike two mods are (for "this may already exist" warnings). */
export function similarity(a: SearchDoc, b: SearchDoc): number {
  if (!a.sites.includes(GLOBAL_ORIGIN) && !b.sites.includes(GLOBAL_ORIGIN) && !a.sites.some((s) => b.sites.includes(s))) return 0;
  const words = (d: SearchDoc) => new Set(tokenize(`${d.name} ${d.description} ${d.tags.join(' ')} ${d.text}`));
  const A = words(a);
  const B = words(b);
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / Math.max(1, A.size + B.size - inter);
}
