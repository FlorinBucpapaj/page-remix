/**
 * Tiny JSON path language used by mods.
 *
 *   data.children[*].data     key access, [*] = every element, [0] = index
 *   *.name                    * = every value of an object/array
 *   **.entries[*].content     ** = the next key, found at any depth
 */

type Seg = { t: 'key'; k: string } | { t: 'idx'; i: number } | { t: 'all' } | { t: 'deep'; k: string };

const cache = new Map<string, Seg[]>();

export function parsePath(path: string): Seg[] {
  const hit = cache.get(path);
  if (hit) return hit;
  const segs: Seg[] = [];
  const parts = path.split('.');
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p];
    if (part === '') throw new Error(`Empty segment in path "${path}"`);
    if (part === '**') {
      const next = parts[p + 1];
      const m = next && /^([^[\]*]+)((?:\[(?:\*|\d+)\])*)$/.exec(next);
      if (!m) throw new Error(`"**" must be followed by a key in path "${path}"`);
      segs.push({ t: 'deep', k: m[1] });
      pushBrackets(segs, m[2]);
      p++;
      continue;
    }
    if (part === '*') {
      segs.push({ t: 'all' });
      continue;
    }
    const m = /^([^[\]]*)((?:\[(?:\*|\d+)\])*)$/.exec(part);
    if (!m) throw new Error(`Bad segment "${part}" in path "${path}"`);
    if (m[1]) segs.push({ t: 'key', k: m[1] });
    pushBrackets(segs, m[2]);
  }
  cache.set(path, segs);
  return segs;
}

function pushBrackets(segs: Seg[], brackets: string) {
  for (const b of brackets.matchAll(/\[(\*|\d+)\]/g)) {
    segs.push(b[1] === '*' ? { t: 'all' } : { t: 'idx', i: Number(b[1]) });
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object';
}

function collectDeep(node: unknown, key: string, out: unknown[], depth: number) {
  if (depth > 80 || !isObj(node)) return;
  if (Array.isArray(node)) {
    for (const v of node) collectDeep(v, key, out, depth + 1);
    return;
  }
  if (Object.hasOwn(node, key)) out.push(node[key]);
  for (const k of Object.keys(node)) collectDeep(node[k], key, out, depth + 1);
}

/** All values matched by a path. */
export function selectAll(root: unknown, path: string): unknown[] {
  let cur: unknown[] = [root];
  for (const seg of parsePath(path)) {
    const next: unknown[] = [];
    for (const node of cur) {
      if (seg.t === 'deep') {
        collectDeep(node, seg.k, next, 0);
        continue;
      }
      if (!isObj(node)) continue;
      if (seg.t === 'key') {
        if (!Array.isArray(node) && Object.hasOwn(node, seg.k)) next.push(node[seg.k]);
      } else if (seg.t === 'idx') {
        if (Array.isArray(node) && seg.i < node.length) next.push(node[seg.i]);
      } else {
        const values = Array.isArray(node) ? node : Object.values(node);
        for (const v of values) next.push(v);
      }
    }
    cur = next;
  }
  return cur;
}

/** First non-empty value across one or more paths (tried in order). */
export function selectFirst(root: unknown, paths: string | string[]): unknown {
  for (const p of Array.isArray(paths) ? paths : [paths]) {
    for (const v of selectAll(root, p)) {
      if (v !== undefined && v !== null && v !== '') return v;
    }
  }
  return undefined;
}

/** Union of all values across one or more paths (same object never returned twice). */
export function selectUnion(root: unknown, paths: string | string[]): unknown[] {
  const seen = new Set<unknown>();
  const out: unknown[] = [];
  for (const p of Array.isArray(paths) ? paths : [paths]) {
    for (const v of selectAll(root, p)) {
      if (v === undefined || v === null) continue;
      if (isObj(v)) {
        if (seen.has(v)) continue;
        seen.add(v);
      }
      out.push(v);
    }
  }
  return out;
}
