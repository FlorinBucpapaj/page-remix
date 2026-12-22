/**
 * Safety + consistency checks for mods. Schema validation (shape) happens in
 * zod; this file checks meaning: references exist, every URL stays on the
 * mod's own sites, no forbidden headers, no dataset cycles.
 *
 * The same rules are enforced again at runtime (assertAllowedUrl), so a mod
 * that slipped past import still cannot reach other sites.
 */
import { modSchema, type Mod, type Patch, type Resolver, type Widget } from './schema';
import { GLOBAL_PATTERN, isGlobal } from './scope';
import { templateRefs } from './template';

export function siteOrigins(mod: Pick<Mod, 'sites'>): string[] {
  return mod.sites.map((s) => s.replace(/\/\*$/, ''));
}

/** Embedded-frame origins the mod changes (hide patches with `inEmbed`); they need site access too. */
export function embedPatchOrigins(mod: Pick<Mod, 'patches' | 'embeds'>): string[] {
  const out = new Set<string>();
  for (const p of Object.values(mod.patches ?? {})) {
    if (p.type === 'hide' && p.inEmbed && (mod.embeds ?? []).includes(p.inEmbed)) out.add(p.inEmbed);
  }
  return [...out];
}

/** Every origin the mod needs site access to. */
export function accessOrigins(mod: Pick<Mod, 'sites' | 'patches' | 'embeds'>): string[] {
  return [...new Set([...siteOrigins(mod), ...embedPatchOrigins(mod)])];
}

export function usesGrant(mod: Mod, pattern: string): boolean {
  return pattern === '<all_urls>' || pattern === GLOBAL_PATTERN ||
    accessOrigins(mod).some(o => o + '/*' === pattern || (pattern === 'https://*/*' && o.startsWith('https://')));
}

const FORBIDDEN_HEADERS =
  /^(cookie2?|set-cookie|host|origin|referer|user-agent|content-length|connection|keep-alive|transfer-encoding|upgrade|te|trailer|expect|accept-encoding|via|date|dnt|proxy-.*|sec-.*)$/i;

export type ParseResult = { ok: true; mod: Mod; warnings: string[] } | { ok: false; errors: string[] };

export function parseMod(input: unknown, opts: CheckOptions = {}): ParseResult {
  const r = modSchema.safeParse(input);
  if (!r.success) {
    return {
      ok: false,
      errors: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
    };
  }
  const { errors, warnings } = checkMod(r.data, opts);
  return errors.length ? { ok: false, errors } : { ok: true, mod: r.data, warnings };
}

export interface CheckOptions {
  /** For add-ons: the installed mod they extend. Without it, references to the base are checked later, at install. */
  base?: Mod;
}

export function checkMod(mod: Mod, opts: CheckOptions = {}): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const origins = siteOrigins(mod);
  const sourceIds = Object.keys(mod.sources);
  const datasetIds = Object.keys(mod.datasets);
  const base = mod.extends ? opts.base : undefined;
  if (opts.base && mod.extends !== opts.base.id) errors.push(`this add-on is for "${mod.extends}", not "${opts.base.id}"`);
  const baseIds = base ? [...Object.keys(base.sources), ...Object.keys(base.datasets)] : [];
  const known = new Set([...sourceIds, ...datasetIds, ...baseIds]);
  const vars = [...Object.keys(base?.variables ?? {}), ...Object.keys(mod.variables ?? {})];
  /** Add-ons checked without their base can't know the base's ids yet. */
  const deferred = !!mod.extends && !base;
  const isKnown = (id: string) => known.has(id) || deferred;

  // A global match grants page access, never a wildcard for network data or links.
  if (isGlobal(mod)) {
    if (mod.sites.length !== 1) errors.push('Use *://*/* alone for a global mod');
    if (Object.values(mod.sources).some(s => s.kind !== 'collected') || Object.keys(mod.variables ?? {}).length)
      errors.push('Global mods support local collectors only. Use exact sites for HTTP, captured sources or variables.');
    if (mod.embeds?.length) errors.push('Global mods cannot declare embeds');
  }
  if (mod.extends === mod.id) errors.push('A mod cannot extend itself');
  if (!mod.view && !mod.patches && !mod.overrides?.length) errors.push('a mod needs a view, patches, or (for add-ons) overrides');
  if (mod.overrides?.length && !mod.extends) errors.push('overrides are only allowed in add-ons (set "extends")');
  if (base) {
    if (base.extends) errors.push('Choose a base mod, not another add-on');
    const baseOrigins = siteOrigins(base);
    for (const o of origins) if (!baseOrigins.includes(o)) errors.push(`add-on site ${o} is not one of ${base.id}'s sites`);
    // sources and datasets share one namespace
    const baseData = { ...base.sources, ...base.datasets };
    for (const [kind, a, b] of [
      ['source', mod.sources, baseData],
      ['dataset', mod.datasets, baseData],
      ['collector', mod.collectors ?? {}, base.collectors ?? {}],
      ['variable', mod.variables ?? {}, base.variables ?? {}],
    ] as const) {
      for (const id of Object.keys(a)) if (Object.hasOwn(b, id)) errors.push(`${kind} "${id}" already exists in ${base.id}; pick another id`);
    }
    const baseWidgets = new Set(widgetIds(base));
    for (const o of mod.overrides ?? []) {
      if (!baseWidgets.has(o.widget)) errors.push(`overrides: ${base.id} has no widget with id "${o.widget}"`);
    }
  }

  for (const id of sourceIds) {
    if (Object.hasOwn(mod.datasets, id)) errors.push(`"${id}" is used as both a source id and a dataset id`);
  }

  const checkRefs = (where: string, t: string, allow: { row?: boolean; cursor?: boolean; vars?: string[] } = {}) => {
    const allowedVars = allow.vars ?? vars;
    for (const ref of templateRefs(t)) {
      const [head, name, ...rest] = ref.split('.');
      if (rest.length) {
        errors.push(`${where}: template reference {{${ref}}} is too deep`);
        continue;
      }
      if (head === 'origin' && !name) continue;
      if (head === 'cursor' && !name && allow.cursor) continue;
      if (head === 'var' && name && allowedVars.includes(name)) continue;
      if (head === 'cookie' && name) continue;
      if (head === 'row' && name && allow.row) continue;
      errors.push(`${where}: unknown template reference {{${ref}}}`);
    }
  };

  const checkUrl = (where: string, url: string, allow: Parameters<typeof checkRefs>[2] = {}) => {
    if (isGlobal(mod) && !where.startsWith('patches.')) {
      errors.push(where + ': report and setup links require exact sites');
      return;
    }
    const ok = url.startsWith('{{origin}}/') || (!isGlobal(mod) && origins.some((o) => url.startsWith(`${o}/`)));
    if (!ok) errors.push(`${where}: URL must start with {{origin}}/ or one of the mod's sites (${origins.join(', ')})`);
    checkRefs(where, url, allow);
  };

  // Variables can use variables declared before them.
  const ownVars = Object.keys(mod.variables ?? {});
  const baseVarCount = vars.length - ownVars.length;
  ownVars.forEach((name, index) => {
    const value = mod.variables![name];
    const list: Resolver[] = Array.isArray(value) ? value : [value];
    for (const r of list) {
      if (r.from === 'json') checkUrl(`variables.${name}.url`, r.url, { vars: vars.slice(0, baseVarCount + index) });
    }
  });

  for (const [id, s] of Object.entries(mod.sources)) {
    const where = `sources.${id}`;
    if (s.kind === 'http') {
      checkUrl(`${where}.request.url`, s.request.url, { cursor: true });
      for (const [k, t] of Object.entries(s.request.query ?? {})) checkRefs(`${where}.request.query.${k}`, t, { cursor: true });
      for (const [h, t] of Object.entries(s.request.headers ?? {})) {
        if (FORBIDDEN_HEADERS.test(h)) errors.push(`${where}: header "${h}" cannot be set by mods`);
        checkRefs(`${where}.request.headers.${h}`, t, { cursor: true });
      }
      if (s.paginate && !JSON.stringify(s.request).includes('{{cursor}}')) {
        warnings.push(`${where}: paginate is set but the request never uses {{cursor}}`);
      }
    }
    if (s.kind === 'http' || s.kind === 'captured') {
      if (s.key && !Object.hasOwn(s.fields, s.key)) errors.push(`${where}: key "${s.key}" is not one of its fields`);
      if (s.kind === 'captured' && !s.key) {
        warnings.push(`${where}: captured sources should set "key" so repeated responses are not counted twice`);
      }
    }
    if (s.kind === 'collected' && !(mod.collectors && Object.hasOwn(mod.collectors, s.collector))) {
      errors.push(`${where}: unknown collector "${s.collector}"`);
    }
  }

  for (const [id, c] of Object.entries(mod.collectors ?? {})) {
    for (const f of c.require ?? []) {
      if (!Object.hasOwn(c.fields, f)) errors.push(`collectors.${id}.require: "${f}" is not one of its fields`);
    }
  }

  const deps = new Map<string, string[]>();
  for (const [id, ds] of Object.entries(mod.datasets)) {
    const froms = Array.isArray(ds.from) ? ds.from : [ds.from];
    const d: string[] = [];
    for (const f of froms) {
      if (!isKnown(f)) errors.push(`datasets.${id}.from: unknown source or dataset "${f}"`);
      else d.push(f);
    }
    for (const op of ds.pipeline ?? []) {
      if (op.op === 'antiJoin') {
        if (!isKnown(op.dataset)) errors.push(`datasets.${id}: antiJoin uses unknown dataset "${op.dataset}"`);
        else d.push(op.dataset);
      }
    }
    deps.set(id, d.filter((x) => Object.hasOwn(mod.datasets, x)));
  }
  // cycle detection
  const state = new Map<string, 1 | 2>();
  const visit = (id: string, trail: string[]): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      errors.push(`datasets form a cycle: ${[...trail, id].join(' -> ')}`);
      return;
    }
    state.set(id, 1);
    for (const d of deps.get(id) ?? []) visit(d, [...trail, id]);
    state.set(id, 2);
  };
  for (const id of deps.keys()) visit(id, []);

  const checkWidget = (where: string, w: Widget) => {
    const refs = w.type === 'kpis' ? w.items.map((i) => i.dataset) : w.type === 'text' ? [] : [w.dataset];
    for (const d of refs) if (!isKnown(d)) errors.push(`${where}: unknown dataset "${d}"`);
    if (w.type === 'bar' && w.link) checkUrl(`${where}.link`, w.link, { row: true });
    if (w.type === 'table') {
      for (const c of w.columns) if (c.link) checkUrl(`${where}.columns.${c.field}.link`, c.link, { row: true });
    }
  };
  mod.view?.sections.forEach((sec, si) =>
    sec.widgets.forEach((w, wi) => checkWidget(`view.sections[${si}].widgets[${wi}]`, w)),
  );
  mod.overrides?.forEach((o, i) => o.with && checkWidget(`overrides[${i}].with`, o.with));
  const ids = widgetIds(mod);
  for (const dup of ids.filter((id, i) => ids.indexOf(id) !== i)) errors.push(`widget id "${dup}" is used twice`);

  // Page patches
  const embedOrigins = mod.embeds ?? [];
  for (const [id, p] of Object.entries(mod.patches ?? {})) {
    const where = `patches.${id}`;
    if (p.type === 'hoverPreview') {
      const url = p.content.url;
      const ok = url.startsWith('{{origin}}/') || (!isGlobal(mod) && [...origins, ...embedOrigins].some((o) => url.startsWith(`${o}/`)));
      if (!ok) {
        errors.push(`${where}.content.url: must start with {{origin}}/, one of the mod's sites, or an origin listed in "embeds"`);
      }
      const params = Object.keys(p.params ?? {});
      for (const ref of templateRefs(url)) {
        const [head, name, ...rest] = ref.split('.');
        if (rest.length) errors.push(`${where}.content.url: template reference {{${ref}}} is too deep`);
        else if ((head === 'origin' || head === 'host') && !name) continue;
        else if (head === 'param' && name && params.includes(name)) continue;
        else errors.push(`${where}.content.url: unknown template reference {{${ref}}}`);
      }
    }
    if (p.type === 'button' && p.action.kind === 'open') checkUrl(`${where}.action.url`, p.action.url, { vars: [] });
    if (p.type === 'hide' && p.inEmbed) {
      if (!embedOrigins.includes(p.inEmbed)) errors.push(`${where}.inEmbed: must be one of the origins listed in "embeds"`);
      if (p.urlRegex) errors.push(`${where}.urlRegex: not supported together with inEmbed`);
    }
  }
  if (Object.values(mod.patches ?? {}).some((p) => p.type === 'script')) {
    warnings.push('this mod runs code: it only runs if the user allows mods that run code and approves this code');
  }
  for (const o of embedOrigins) if (origins.includes(o)) warnings.push(`embeds: ${o} is already one of the mod's sites`);

  (mod.setup ?? []).forEach((step, i) => {
    if (step.url) checkUrl(`setup[${i}].url`, step.url);
  });

  return { errors, warnings };
}

export function widgetIds(mod: Pick<Mod, 'view'>): string[] {
  return (mod.view?.sections ?? []).flatMap((s) => s.widgets.flatMap((w) => (w.id ? [w.id] : [])));
}

/** Runtime gate for every request a mod makes. */
export function assertAllowedUrl(mod: Pick<Mod, 'sites'>, url: string, pageOrigin: string): URL {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error(`Blocked non-HTTPS request to ${u.origin}`);
  if (!siteOrigins(mod).includes(u.origin)) throw new Error(`Blocked request to ${u.origin}: not one of this mod's sites`);
  if (u.origin !== pageOrigin) throw new Error(`Blocked request to ${u.origin}: open a ${u.origin} tab to refresh this data`);
  return u;
}

/** Links rendered in views must stay on the mod's sites (no phishing links in shared mods). */
export function isAllowedLink(mod: Pick<Mod, 'sites'>, url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && siteOrigins(mod).includes(u.origin);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- permission summary

export interface PermissionSummary {
  sites: string[];
  reads: { source: string; label: string; url: string }[];
  observes: { source: string; label: string; pattern: string }[];
  collects: { id: string; label: string; description: string; everySeconds: number }[];
  variables: { name: string; how: string }[];
  changes: { id: string; label: string; what: string }[];
  embeds: string[];
  extends?: string;
}

export function describePatch(p: Patch): string {
  const sel = (x: string | string[]) => (Array.isArray(x) ? x[0] : x);
  switch (p.type) {
    case 'hoverPreview':
      return `shows ${p.content.kind === 'embed' ? 'an embedded page' : 'an image'} from ${safeOrigin(p.content.url)} when you hover ${sel(p.target)}`;
    case 'button':
      return p.action.kind === 'click'
        ? `adds a “${p.text}” button that presses ${sel(p.action.selector)}`
        : `adds a “${p.text}” button that opens ${p.action.url}`;
    case 'hide':
      return p.inEmbed ? `hides ${sel(p.target)} inside ${safeOrigin(p.inEmbed)}` : `hides ${sel(p.target)}`;
    case 'listen':
      return 'adds a Listen button to videos; what is said is turned into text on this computer';
    case 'script': {
      const lines = p.code.split('\n').length;
      return `runs its own JavaScript (${lines} line${lines === 1 ? '' : 's'}${p.world === 'page' ? ", with the page's own scripts" : ''})`;
    }
  }
}

function safeOrigin(url: string): string {
  if (url.startsWith('{{origin}}')) return 'this site';
  try {
    return new URL(url.replace(/\{\{[^}]*\}\}/g, 'x')).host;
  } catch {
    return url;
  }
}

function describeResolver(r: Resolver): string {
  switch (r.from) {
    case 'cookie':
      return `reads the "${r.name}" cookie`;
    case 'json':
      return `reads ${r.url}`;
    case 'url':
      return 'reads the current page address';
    case 'dom':
      return `reads the page element ${r.selector}`;
    case 'value':
      return 'fixed value';
    case 'input':
      return `asks you (“${r.label}”)`;
  }
}

export function summarizePermissions(mod: Mod): PermissionSummary {
  const reads: PermissionSummary['reads'] = [];
  const observes: PermissionSummary['observes'] = [];
  for (const [id, s] of Object.entries(mod.sources)) {
    if (s.kind === 'http') reads.push({ source: id, label: s.label ?? id, url: s.request.url });
    if (s.kind === 'captured') observes.push({ source: id, label: s.label ?? id, pattern: s.match.urlRegex });
  }
  return {
    sites: siteOrigins(mod),
    reads,
    observes,
    collects: Object.entries(mod.collectors ?? {}).map(([id, c]) => ({
      id,
      label: c.label,
      description: c.description,
      everySeconds: c.everySeconds,
    })),
    variables: Object.entries(mod.variables ?? {}).map(([name, v]) => ({
      name,
      how: (Array.isArray(v) ? v : [v]).map(describeResolver).join(', or '),
    })),
    changes: Object.entries(mod.patches ?? {}).map(([id, p]) => ({ id, label: p.label, what: describePatch(p) })),
    embeds: mod.embeds ?? [],
    extends: mod.extends,
  };
}
