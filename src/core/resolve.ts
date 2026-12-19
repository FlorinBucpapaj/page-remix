import type { Resolver } from './schema';

export function applyRegex(value: string, regex?: string): string | null {
  if (!regex) return value;
  // Cap input length so a hostile pattern can't stall the UI on huge strings.
  const m = new RegExp(regex).exec(value.slice(0, 4000));
  if (!m) return null;
  return m[1] ?? m[0];
}

export interface LocalEnv {
  url: string;
  /** Returns the element's text (attr undefined/"text") or attribute value, or null if absent. */
  queryDom?: (selector: string, attr?: string) => string | null;
}

type LocalResolver = Extract<Resolver, { from: 'url' | 'dom' | 'value' }>;

/** Resolvers that only need the current page (used by collectors and the runner). */
export function resolveLocal(r: LocalResolver, env: LocalEnv): string | null {
  let v: string | null = null;
  if (r.from === 'value') return r.value;
  if (r.from === 'url') {
    v = applyRegex(env.url, r.regex);
    if (v !== null && r.exclude?.some((x) => x.toLowerCase() === v!.toLowerCase())) return null;
    return v || null;
  }
  const raw = env.queryDom?.(r.selector, r.attr) ?? null;
  if (raw === null) return null;
  v = applyRegex(raw.trim(), r.regex);
  return v ? v : null;
}

export function resolveLocalList(rs: LocalResolver | LocalResolver[], env: LocalEnv): string | null {
  for (const r of Array.isArray(rs) ? rs : [rs]) {
    const v = resolveLocal(r, env);
    if (v) return v;
  }
  return null;
}
