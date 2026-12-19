/**
 * Mods that run code: pure helpers for `script` patches.
 *
 * A script runs only when all of these hold:
 *  - the user turned on "Allow mods that run code" in Settings,
 *  - the browser's own "Allow User Scripts" switch is on for the extension
 *    (scripts are registered with chrome.userScripts; the extension never evals),
 *  - the mod is enabled and has site access,
 *  - the mod's code is exactly what the user approved (its `codeHash`), so a
 *    change that skipped the review never runs.
 */
import type { Mod, ScriptPatch } from './schema';
import { siteOrigins } from './validate';

export function scriptPatches(mod: Pick<Mod, 'patches'>): [string, ScriptPatch][] {
  return Object.entries(mod.patches ?? {}).filter((e): e is [string, ScriptPatch] => e[1].type === 'script');
}

export const runsCode = (mod: Pick<Mod, 'patches'>) => scriptPatches(mod).length > 0;

/** Everything that decides what code runs where. Approval covers exactly this. */
export function codeSignature(mod: Pick<Mod, 'id' | 'sites' | 'patches'>): string {
  const scripts = scriptPatches(mod)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, p]) => [id, p.code, p.world ?? 'isolated', p.runAt ?? 'idle', p.urlRegex ?? '']);
  if (!scripts.length) return '';
  return JSON.stringify({ mod: mod.id, sites: [...siteOrigins(mod)].sort(), scripts });
}

/** SHA-256 of the code signature, hex. Empty when the mod runs no code. */
export async function codeHash(mod: Pick<Mod, 'id' | 'sites' | 'patches'>): Promise<string> {
  const sig = codeSignature(mod);
  if (!sig) return '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sig));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface ScriptChange {
  id: string;
  label: string;
  status: 'added' | 'removed' | 'changed' | 'same';
  before?: string;
  after?: string;
  /** where or how it runs changed (sites, page/isolated, timing, urlRegex) */
  settingsChanged?: boolean;
}

/** Script patches compared between the installed version and a new one. */
export function scriptChanges(before: Pick<Mod, 'patches'> | undefined, after: Pick<Mod, 'patches'>): ScriptChange[] {
  const old = new Map(before ? scriptPatches(before) : []);
  const out: ScriptChange[] = [];
  for (const [id, p] of scriptPatches(after)) {
    const o = old.get(id);
    old.delete(id);
    if (!o) {
      out.push({ id, label: p.label, status: 'added', after: p.code });
      continue;
    }
    const settingsChanged =
      (o.world ?? 'isolated') !== (p.world ?? 'isolated') || (o.runAt ?? 'idle') !== (p.runAt ?? 'idle') || (o.urlRegex ?? '') !== (p.urlRegex ?? '');
    out.push({ id, label: p.label, status: o.code === p.code && !settingsChanged ? 'same' : 'changed', before: o.code, after: p.code, settingsChanged });
  }
  for (const [id, o] of old) out.push({ id, label: o.label, status: 'removed', before: o.code });
  return out;
}

export interface DiffLine {
  op: ' ' | '+' | '-';
  text: string;
}

/** Line diff (longest common subsequence). Very large inputs fall back to "all removed, all added". */
export function lineDiff(a: string, b: string): DiffLine[] {
  const x = a.split('\n');
  const y = b.split('\n');
  // trim the common head and tail first: updates usually change a few lines
  let head = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const xs = x.slice(head, x.length - tail);
  const ys = y.slice(head, y.length - tail);
  const pre = x.slice(0, head).map((text): DiffLine => ({ op: ' ', text }));
  const post = x.slice(x.length - tail).map((text): DiffLine => ({ op: ' ', text }));
  if (xs.length * ys.length > 4_000_000) {
    return [...pre, ...xs.map((text): DiffLine => ({ op: '-', text })), ...ys.map((text): DiffLine => ({ op: '+', text })), ...post];
  }
  const n = xs.length;
  const m = ys.length;
  const w = m + 1;
  const len = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i * w + j] = xs[i] === ys[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    }
  }
  const mid: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (xs[i] === ys[j]) (mid.push({ op: ' ', text: xs[i] }), i++, j++);
    else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) mid.push({ op: '-', text: xs[i++] });
    else mid.push({ op: '+', text: ys[j++] });
  }
  while (i < n) mid.push({ op: '-', text: xs[i++] });
  while (j < m) mid.push({ op: '+', text: ys[j++] });
  return [...pre, ...mid, ...post];
}

/** Keeps changed lines plus `context` lines around them; gaps become a single "…" line. */
export function diffHunks(lines: DiffLine[], context = 3): (DiffLine | { op: 'gap'; count: number })[] {
  const keep = new Array(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.op === ' ') return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
  });
  const out: (DiffLine | { op: 'gap'; count: number })[] = [];
  let skipped = 0;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (skipped) out.push({ op: 'gap', count: skipped });
      skipped = 0;
      out.push(l);
    } else skipped++;
  });
  if (skipped) out.push({ op: 'gap', count: skipped });
  return out;
}

/** Id of a registered user script (chrome.userScripts ids may not start with "_"). */
export const userScriptId = (modId: string, patchId: string) => `sm-us-${modId}--${patchId}`;
export const USER_SCRIPT_PREFIX = 'sm-us-';

/**
 * The code that gets registered: the mod's code in a function, run only on
 * pages its urlRegex allows, with errors labelled so the console says which
 * mod failed. `sitemod` gives the script its own ids.
 */
export function wrapScript(mod: Pick<Mod, 'id' | 'name'>, patchId: string, p: ScriptPatch): string {
  const info = JSON.stringify({ mod: mod.id, patch: patchId, label: p.label });
  const tag = JSON.stringify(`[Page Remix] ${mod.name} / ${p.label}:`);
  const gate = p.urlRegex ? `if (!new RegExp(${JSON.stringify(p.urlRegex)}).test(location.href)) return;\n` : '';
  return `(() => {\n${gate}const sitemod = Object.freeze(${info});\ntry {\n${p.code}\n} catch (e) { console.error(${tag}, e); }\n})();\n//# sourceURL=sitemod://${encodeURIComponent(mod.id)}/${encodeURIComponent(patchId)}.js\n`;
}

export const lineCount = (code: string) => code.split('\n').length;
