/**
 * Runs a mod's http sources. All page access goes through PageOps, which the
 * extension implements by running code inside the user's open tab (so the
 * site's own cookies apply and no credentials are ever stored), and which the
 * tests implement with fixtures.
 */
import { extractRows, rowKey } from './extract';
import { selectAll, selectFirst } from './path';
import { applyRegex, resolveLocal } from './resolve';
import type { HttpSource, Mod, Resolver, Row } from './schema';
import { renderTemplate, renderUrl, templateRefs } from './template';
import { assertAllowedUrl } from './validate';

export interface PageOps {
  origin: string;
  url: string;
  fetchJson(url: string, headers: Record<string, string>): Promise<{ status: number; json?: unknown; error?: string }>;
  readCookies(names: string[]): Promise<Record<string, string>>;
  queryDom(selector: string, attr?: string): Promise<string | null>;
  sleep?(ms: number): Promise<void>;
}

export interface InputRequest {
  name: string;
  label: string;
  placeholder?: string;
}

/** Cookie names a mod refers to, so we read only those. */
export function neededCookies(mod: Mod): string[] {
  const names = new Set<string>();
  const scan = (t: string) => {
    for (const ref of templateRefs(t)) if (ref.startsWith('cookie.')) names.add(ref.slice(7));
  };
  for (const v of Object.values(mod.variables ?? {})) {
    for (const r of Array.isArray(v) ? v : [v]) {
      if (r.from === 'cookie') names.add(r.name);
      if (r.from === 'json') scan(r.url);
    }
  }
  for (const s of Object.values(mod.sources)) {
    if (s.kind !== 'http') continue;
    scan(s.request.url);
    Object.values(s.request.query ?? {}).forEach(scan);
    Object.values(s.request.headers ?? {}).forEach(scan);
  }
  return [...names];
}

export interface RunContext {
  var: Record<string, string>;
  cookie: Record<string, string>;
}

export async function resolveVariables(
  mod: Mod,
  ops: PageOps,
  inputs: Record<string, string>,
): Promise<{ ctx: RunContext; needsInput: InputRequest[]; errors: string[] }> {
  const cookie = await ops.readCookies(neededCookies(mod));
  const ctx: RunContext = { var: {}, cookie };
  const needsInput: InputRequest[] = [];
  const errors: string[] = [];

  for (const [name, spec] of Object.entries(mod.variables ?? {})) {
    const list: Resolver[] = Array.isArray(spec) ? spec : [spec];
    let value: string | null = null;
    for (const r of list) {
      try {
        value = await resolveOne(mod, r, name, ops, ctx, inputs);
      } catch (e) {
        errors.push(`Variable "${name}": ${(e as Error).message}`);
      }
      if (value) break;
    }
    if (value) ctx.var[name] = value;
    else {
      const input = list.find((r) => r.from === 'input');
      if (input && input.from === 'input') needsInput.push({ name, label: input.label, placeholder: input.placeholder });
      else errors.push(`Could not work out "${name}". Are you logged in to ${ops.origin}?`);
    }
  }
  return { ctx, needsInput, errors };
}

async function resolveOne(
  mod: Mod,
  r: Resolver,
  name: string,
  ops: PageOps,
  ctx: RunContext,
  inputs: Record<string, string>,
): Promise<string | null> {
  switch (r.from) {
    case 'input':
      return inputs[name]?.trim() || null;
    case 'cookie': {
      const raw = ctx.cookie[r.name];
      if (!raw) return null;
      return applyRegex(safeDecode(raw), r.regex);
    }
    case 'json': {
      const { text, missing } = renderUrl(r.url, { origin: ops.origin, ...ctx });
      if (missing.length) return null;
      const url = assertAllowedUrl(mod, new URL(text, ops.origin).href, ops.origin);
      const res = await ops.fetchJson(url.href, {});
      if (res.status !== 200 || res.json === undefined) return null;
      const v = selectFirst(res.json, r.path);
      if (v === undefined || v === null || typeof v === 'object') return null;
      return applyRegex(String(v), r.regex);
    }
    case 'dom': {
      const raw = await ops.queryDom(r.selector, r.attr);
      return raw === null ? null : applyRegex(raw.trim(), r.regex);
    }
    default:
      return resolveLocal(r, { url: ops.url });
  }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function nextCursor(json: unknown, spec: NonNullable<HttpSource['paginate']>['cursor']): string | null {
  let v: unknown;
  if (typeof spec === 'string') v = selectFirst(json, spec);
  else {
    const nodes = selectAll(json, spec.path).filter((n) =>
      Object.entries(spec.where ?? {}).every(([p, expected]) => selectFirst(n, p) === expected),
    );
    v = nodes.length ? selectFirst(nodes[0], spec.pick) : undefined;
  }
  if (v === undefined || v === null || v === '' || typeof v === 'object') return null;
  return String(v);
}

export interface RunProgress {
  page: number;
  rows: number;
}

export interface RunResult {
  rows: Row[];
  pages: number;
  /** Why fetching stopped, for display. */
  note: string;
  ok: boolean;
}

const DEFAULTS = { maxPages: 5, maxItems: 2000, delayMs: 1000 };

export async function runHttpSource(
  mod: Mod,
  sourceId: string,
  ops: PageOps,
  ctx: RunContext,
  opts: { onProgress?: (p: RunProgress) => void; signal?: AbortSignal } = {},
): Promise<RunResult> {
  const source = mod.sources[sourceId];
  if (!source || source.kind !== 'http') throw new Error(`"${sourceId}" is not an http source`);
  const limits = { ...DEFAULTS, ...source.limits };
  const sleep = ops.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const rows: Row[] = [];
  const seen = new Set<string>();
  let cursor = '';
  let pages = 0;

  while (true) {
    if (opts.signal?.aborted) return { rows, pages, note: 'Stopped', ok: true };
    const tctx = { origin: ops.origin, ...ctx, cursor };

    const rendered = renderUrl(source.request.url, tctx);
    if (rendered.missing.length) {
      return { rows, pages, note: `Missing value for ${rendered.missing.join(', ')}`, ok: false };
    }
    const url = assertAllowedUrl(mod, new URL(rendered.text, ops.origin).href, ops.origin);
    for (const [k, t] of Object.entries(source.request.query ?? {})) {
      const v = renderTemplate(t, tctx).text;
      if (v !== '') url.searchParams.set(k, v);
    }
    const headers: Record<string, string> = {};
    for (const [h, t] of Object.entries(source.request.headers ?? {})) {
      const v = renderTemplate(t, tctx).text;
      if (v !== '') headers[h] = v;
    }

    const res = await ops.fetchJson(url.href, headers);
    pages++;
    if (res.status !== 200 || res.json === undefined) {
      const why =
        res.status === 401 || res.status === 403
          ? `The site refused the request (${res.status}). Are you logged in?`
          : res.status === 429
            ? 'The site is rate limiting requests. Try again later.'
            : res.error ?? `Request failed with status ${res.status}`;
      return { rows, pages, note: why, ok: rows.length > 0 };
    }

    let added = 0;
    for (const row of extractRows(res.json, source)) {
      const k = rowKey(row, source.key);
      if (source.key && seen.has(k)) continue;
      seen.add(k);
      rows.push(row);
      added++;
      if (rows.length >= limits.maxItems) break;
    }
    opts.onProgress?.({ page: pages, rows: rows.length });

    if (!source.paginate) return { rows, pages, note: 'Done', ok: true };
    if (rows.length >= limits.maxItems) return { rows, pages, note: `Stopped at ${limits.maxItems} items`, ok: true };
    if (pages >= limits.maxPages) return { rows, pages, note: `Stopped after ${pages} pages`, ok: true };
    const next = nextCursor(res.json, source.paginate.cursor);
    if (!next || next === cursor || added === 0) return { rows, pages, note: 'Reached the end', ok: true };
    cursor = next;
    await sleep(limits.delayMs);
  }
}
