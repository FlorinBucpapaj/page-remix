/**
 * Text views of network data for the AI agent's tools (network_log,
 * fetch_json, test_mod). Everything here is redacted the same way as a Learn
 * export: secret header values are never kept, tokens and emails are
 * replaced, long strings and arrays are cut.
 */
import { graphqlOperations } from './capture';
import { selectAll } from './path';
import { endpointKind, endpointPattern, isNoise, type CaptureEntry } from './recording';
import { redactJson, redactUrl } from './redact';
import type { Primitive, Row } from './schema';

/** A response the agent can look at. `ref` is "12" (seen live in the tab) or "r345" (Learn recording). */
export type NetEntry = CaptureEntry & { ref: string };

export const isRecorded = (e: NetEntry) => e.ref.startsWith('r');

function parse(s: string | null): unknown {
  if (s === null || s === '') return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

const cut = (s: string, max: number, hint = '') => (s.length > max ? `${s.slice(0, max)}\n… (${(s.length - max).toLocaleString()} more characters cut${hint})` : s);

/** Redacted, pretty JSON, optionally of what a mod path selects inside it. */
export function formatJson(value: unknown, opts: { path?: string; maxChars?: number; maxArray?: number } = {}): string {
  const { path, maxChars = 8000, maxArray = 10 } = opts;
  const red = (v: unknown) => redactJson(v, { maxArray, maxString: 300 });
  if (path) {
    let matches: unknown[];
    try {
      matches = selectAll(value, path);
    } catch (e) {
      return `Invalid path "${path}": ${(e as Error).message}`;
    }
    if (!matches.length) return `Path "${path}" matched nothing. Top level: ${shape(value)}.`;
    const shown = matches.slice(0, maxArray);
    const head = `Path "${path}" matched ${matches.length} value${matches.length === 1 ? '' : 's'}${matches.length > shown.length ? ` (first ${shown.length} shown)` : ''}:\n`;
    return cut(head + JSON.stringify(red(shown), null, 1), maxChars, '; use a narrower path');
  }
  return cut(JSON.stringify(red(value), null, 1), maxChars, '; pass path to look inside');
}

/** One line describing the top of a JSON value, e.g. "object {data, kind}" or "array of 25". */
export function shape(v: unknown): string {
  if (Array.isArray(v)) return `array of ${v.length}`;
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    return `object {${keys.slice(0, 8).join(', ')}${keys.length > 8 ? `, … ${keys.length - 8} more` : ''}}`;
  }
  return v === undefined ? 'not JSON' : typeof v;
}

function endpointKey(e: CaptureEntry): { key: string; host: string } | null {
  try {
    const p = endpointPattern(e.url);
    const ops = graphqlOperations(e.requestBody);
    return { key: `${e.method} ${p.host}${p.pattern}${ops.length ? ` ${ops.join(',')}` : ''}`, host: p.host };
  } catch {
    return null;
  }
}

/** Endpoints in the log, newest first, with the refs of their latest responses. */
export function networkOverview(site: string, entries: NetEntry[], opts: { filter?: string; limit?: number } = {}): string {
  const { limit = 40 } = opts;
  const filter = opts.filter?.trim().toLowerCase();
  const groups = new Map<string, { list: NetEntry[]; host: string }>();
  let live = 0;
  let recorded = 0;
  for (const e of entries) {
    if (isNoise(e.url)) continue;
    if (isRecorded(e)) recorded++;
    else live++;
    const k = endpointKey(e);
    if (!k) continue;
    if (filter && !k.key.toLowerCase().includes(filter) && !e.url.toLowerCase().includes(filter)) continue;
    const g = groups.get(k.key) ?? { list: [], host: k.host };
    g.list.push(e);
    groups.set(k.key, g);
  }
  const head = `${live} JSON response${live === 1 ? '' : 's'} seen in the tab while you work, ${recorded} from the user's Learn recording.`;
  if (!groups.size) {
    return `${head}\n${
      filter
        ? `Nothing matches "${opts.filter}".`
        : 'Nothing yet. Responses are seen from the moment you started working in this tab: reload the page or open the pages whose data you need, then look again.'
    }`;
  }
  const sorted = [...groups.entries()]
    .map(([key, g]) => ({ key, ...g, list: g.list.sort((a, b) => b.ts - a.ts) }))
    .sort((a, b) => b.list[0].ts - a.list[0].ts);
  const lines = sorted.slice(0, limit).map(({ key, list, host }) => {
    const last = list[0];
    const kind = endpointKind(site, last.method, host, last.requestBody);
    const statuses = [...new Set(list.map((e) => e.status))].join('/');
    return `- ${key} · ${kind} · ${list.length}× · status ${statuses} · ${shape(parse(last.responseBody))} · entries ${list
      .slice(0, 4)
      .map((e) => e.ref)
      .join(', ')}`;
  });
  const more = sorted.length > limit ? `\n(${sorted.length - limit} more endpoints; pass filter to narrow)` : '';
  return `${head} Endpoints, most recent first ({id} stands for ids that vary; "data" endpoints load information, "action" ones are things the user did):\n${lines.join('\n')}${more}\nPass entry (e.g. "${sorted[0].list[0].ref}") to see a response.`;
}

/** One response in detail, redacted. */
export function networkEntryDetail(site: string, e: NetEntry, opts: { path?: string; maxChars?: number } = {}): string {
  const k = endpointKey(e);
  const kind = k ? endpointKind(site, e.method, k.host, e.requestBody) : 'data';
  const headers = {
    ...e.requestHeaders,
    ...Object.fromEntries(Object.keys(e.secretHeaders).map((h) => [h, '<secret: required by the site>'])),
  };
  const body = parse(e.requestBody);
  let page = e.pageUrl;
  try {
    page = new URL(e.pageUrl).pathname;
  } catch {
    /* keep */
  }
  const lines = [
    `Entry ${e.ref} (${isRecorded(e) ? "from the user's Learn recording" : 'seen in the tab'}, ${kind}) on page ${page}`,
    `${e.method} ${redactUrl(e.url)}`,
    `Status ${e.status} · ${e.contentType}`,
    `Request headers: ${Object.keys(headers).length ? JSON.stringify(headers) : '(none recorded)'}`,
  ];
  if (e.requestBody) {
    lines.push(`Request body: ${body === undefined ? cut(e.requestBody, 400) : JSON.stringify(redactJson(body, { maxArray: 5, maxString: 300 }))}`);
  }
  const json = parse(e.responseBody);
  lines.push(
    `Response (${e.responseBody.length.toLocaleString()} characters):`,
    json === undefined ? cut(e.responseBody, 400) : formatJson(json, { path: opts.path, maxChars: opts.maxChars }),
  );
  return lines.join('\n');
}

// ---------------------------------------------------------------- rows (test_mod)

/** Hide most of a resolved value: enough to see it worked, not who the user is. */
export function mask(v: string): string {
  return v.length <= 4 ? '…' : `${v.slice(0, 2)}… (${v.length} characters)`;
}

/** How often each field has a value, e.g. "title 100%, score 0% (always empty)". */
export function fieldFill(rows: Row[], fields: string[]): string {
  if (!rows.length) return '';
  return fields
    .map((f) => {
      const n = rows.filter((r) => r[f] !== null && r[f] !== undefined && r[f] !== '').length;
      const pct = Math.round((n / rows.length) * 100);
      return `${f} ${pct}%${n === 0 ? ' (always empty: check its path)' : ''}`;
    })
    .join(', ');
}

/** A few rows, compact and redacted. */
export function sampleRows(rows: Row[], n = 3): string {
  if (!rows.length) return '';
  const short = (v: Primitive) => (typeof v === 'string' && v.length > 60 ? `${v.slice(0, 60)}…` : v);
  return rows
    .slice(0, n)
    .map((r) => `    ${JSON.stringify(redactJson(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, short(v)])), { maxString: 60 }))}`)
    .join('\n');
}
