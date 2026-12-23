/**
 * test_mod: a dry run of a mod in the user's tab, for the AI agent. Nothing is
 * installed or stored. It uses the same code as real reports: the runner for
 * variables and http sources, capture matching for captured sources, dataset
 * evaluation, aggregation for KPIs, and the patch helpers for page changes.
 */
import { fieldFill, mask, sampleRows, type NetEntry } from '@/core/agentData';
import { payloadsFor } from '@/core/capture';
import { composeReport } from '@/core/compose';
import { designHints } from '@/core/designHints';
import { extractRows, rowKey } from '@/core/extract';
import { formatValue } from '@/core/format';
import { selectUnion } from '@/core/path';
import { asList, buttonUrl, previewUrl, urlMatches } from '@/core/patch';
import { resolveLocalList } from '@/core/resolve';
import { resolveVariables, runHttpSource, type PageOps } from '@/core/runner';
import type { Collector, Mod, Patch, Row, Widget } from '@/core/schema';
import { aggregate, evaluateDatasets } from '@/core/transform';
import { matchesOrigin } from '@/core/scope';
import { parseMod } from '@/core/validate';
import { samplesFor } from './db';
import type { InstalledMod } from './storage';

export interface TestEnv {
  tabUrl: string;
  installed: Record<string, InstalledMod>;
  /** Page access through the tab (the site's cookies apply). */
  ops: PageOps;
  /** Runs a self-contained function in the tab. */
  run: <T>(func: (...a: any[]) => T, args: unknown[]) => Promise<T>;
  entries: () => Promise<NetEntry[]>;
}

export interface TestOptions {
  inputs?: Record<string, string>;
  /** Pages per http source (1–3). */
  maxPages?: number;
}

const MAX_OUTPUT = 15_000;

export async function testMod(env: TestEnv, input: unknown, opts: TestOptions = {}): Promise<{ ok: boolean; text: string }> {
  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch (e) {
      return { ok: false, text: `The mod is not valid JSON: ${(e as Error).message}` };
    }
  }
  if (!raw || typeof raw !== 'object') return { ok: false, text: 'Pass the complete mod JSON as "mod".' };
  const extendsId = (raw as { extends?: unknown }).extends;
  const base = typeof extendsId === 'string' ? env.installed[extendsId]?.mod : undefined;
  const parsed = parseMod(raw, { base });
  if (!parsed.ok) {
    return { ok: false, text: `The mod fails validation (the user would see these errors instead of an install button):\n${parsed.errors.map((e) => `- ${e}`).join('\n')}` };
  }
  const mod = parsed.mod;
  const out: string[] = [`"${mod.name}" (${mod.id} v${mod.version}) is valid. Dry run, nothing was installed or saved.`];
  for (const w of parsed.warnings) out.push(`Warning: ${w}`);
  if (mod.extends && !base) out.push(`It extends "${mod.extends}", which the user hasn't installed, so only this add-on's own parts can be tested.`);

  const report = base ? composeReport(base, [mod]) : composeReport(mod, []);
  for (const p of report.problems) out.push(`Can't be combined with ${mod.extends}: ${p.errors.join('; ')}`);
  const m = report.mod;
  const tabOrigin = new URL(env.tabUrl).origin;
  const onSite = matchesOrigin(m, tabOrigin);
  if (!onSite) out.push(`The tab is on ${tabOrigin}, which is not one of the mod's sites, so variables, http sources, collectors and page changes were not checked. Navigate to the site and test again.`);
  // ask for site access up front: the variable resolver would report a missing access as "not resolved"
  else await env.run(() => true, []);

  const rows: Record<string, Row[]> = {};
  await testData(env, m, report.owners, onSite, opts, rows, out);
  if (Object.keys(m.datasets).length || report.sections.length) testReport(m, report.sections, rows, out);
  if (mod.patches && Object.keys(mod.patches).length) {
    out.push('', '## Page changes');
    if (onSite) await testPatches(env, mod, out);
    else out.push('Not checked (not on the site).');
  }

  const hints = designHints(mod);
  if (hints.length) out.push('', '## How it looks in the extension', 'Advice from the design guide. Follow it unless the user wants it differently:', ...hints.map((h) => `- ${h}`));

  const text = out.join('\n');
  return { ok: true, text: text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… (cut)` : text };
}

// ---------------------------------------------------------------- data

async function testData(env: TestEnv, m: Mod, owners: Record<string, string>, onSite: boolean, opts: TestOptions, rows: Record<string, Row[]>, out: string[]) {
  const sources = Object.entries(m.sources);
  for (const [id] of sources) rows[id] = [];
  const http = sources.filter(([, s]) => s.kind === 'http');
  const vars = Object.keys(m.variables ?? {});

  // variables and http sources
  if (onSite && (vars.length || http.length)) {
    const v = await resolveVariables(m, env.ops, opts.inputs ?? {});
    if (vars.length) {
      out.push('', '## Variables');
      for (const name of vars) {
        const value = v.ctx.var[name];
        const ask = v.needsInput.find((n) => n.name === name);
        out.push(
          `- ${name}: ${value ? `resolved (${mask(value)})` : ask ? `would ask the user for "${ask.label}" (pass inputs.${name} to test with a value)` : 'NOT resolved'}`,
        );
      }
      for (const e of v.errors) out.push(`- ${e}`);
    }
    if (http.length) {
      out.push('', '## http sources');
      if (v.needsInput.length || v.errors.length) out.push('Not fetched: the variables above must resolve first.');
      else {
        const maxPages = Math.min(Math.max(Math.round(opts.maxPages ?? 2), 1), 3);
        for (const [id, s] of http) {
          if (s.kind !== 'http') continue;
          const limited: Mod = { ...m, sources: { ...m.sources, [id]: { ...s, limits: { ...s.limits, maxPages: Math.min(s.limits?.maxPages ?? 5, maxPages) } } } };
          const res = await runHttpSource(limited, id, env.ops, v.ctx);
          rows[id] = res.rows;
          out.push(`- ${id}: ${res.rows.length} rows from ${res.pages} page${res.pages === 1 ? '' : 's'} (test limit ${maxPages}): ${res.note}`);
          if (res.rows.length) out.push(`  fields: ${fieldFill(res.rows, Object.keys(s.fields))}`, sampleRows(res.rows));
          else if (res.ok) out.push('  The request worked but "items" found nothing: check the path with fetch_json.');
        }
      }
    }
  }

  // captured sources: matched against the network log
  const captured = sources.filter(([, s]) => s.kind === 'captured');
  if (captured.length) {
    out.push('', '## captured sources (matched against the network log)');
    const entries = await env.entries();
    for (const [id, s] of captured) {
      if (s.kind !== 'captured') continue;
      let matched = 0;
      let firstPayload: unknown;
      const found = new Map<string, Row>();
      for (const e of entries) {
        const payloads = payloadsFor(s, e);
        if (!payloads.length) continue;
        matched++;
        firstPayload ??= payloads[0];
        for (const p of payloads) for (const r of extractRows(p, s)) found.set(rowKey(r, s.key), r);
      }
      rows[id] = [...found.values()];
      const match = `urlRegex ${s.match.urlRegex}${s.match.method ? `, ${s.match.method}` : ''}${s.match.operationName ? `, operation ${s.match.operationName}` : ''}`;
      if (!matched) {
        out.push(`- ${id}: no response in the network log matches (${match}). Open the page that loads this data, or check the regex against network_log.`);
        continue;
      }
      out.push(`- ${id}: ${rows[id].length} rows from ${matched} matching response${matched === 1 ? '' : 's'}`);
      if (rows[id].length) out.push(`  fields: ${fieldFill(rows[id], Object.keys(s.fields))}`, sampleRows(rows[id]));
      else {
        const items = selectUnion(firstPayload, s.items).length;
        out.push(`  "items" selected ${items} value${items === 1 ? '' : 's'} in the first matching response${items ? ', but no row survived "where"/"key" (rows without a key value are dropped)' : ': check the path'}.`);
      }
    }
  }

  // collected sources: what a sample would read on this page right now
  const collectors = Object.entries(m.collectors ?? {});
  if (collectors.length) {
    out.push('', '## Collectors (one sample, read now)');
    const now: Record<string, Row | null> = {};
    for (const [cid, c] of collectors) {
      if (!onSite) {
        out.push(`- ${cid}: not checked (not on the site).`);
        continue;
      }
      now[cid] = await sampleNow(env, cid, c, out);
    }
    for (const [id, s] of sources) {
      if (s.kind !== 'collected') continue;
      const owner = owners[id] ?? m.id;
      const stored = env.installed[owner] ? await samplesFor(owner, s.collector).catch(() => []) : [];
      if (stored.length) {
        rows[id] = stored;
        out.push(`- source ${id}: using the ${stored.length} samples already collected by the installed mod.`);
      } else if (now[s.collector]) {
        rows[id] = [now[s.collector]!];
        out.push(`- source ${id}: no samples collected yet, so the report below uses the one sample above.`);
      }
    }
  }
}

async function sampleNow(env: TestEnv, cid: string, c: Collector, out: string[]): Promise<Row | null> {
  const pairs: [string, string | null][] = [];
  for (const spec of Object.values(c.fields)) {
    for (const r of Array.isArray(spec) ? spec : [spec]) if (r.from === 'dom') pairs.push([r.selector, r.attr ?? null]);
  }
  if (c.when?.selectorExists) pairs.push([c.when.selectorExists, null]);
  const page = await env.run(readPageForCollector, [pairs]);
  const key = (sel: string, attr: string | null | undefined) => `${sel}\u0000${attr ?? ''}`;
  const values = new Map(pairs.map(([s, a], i) => [key(s, a), page.values[i]]));
  const queryDom = (sel: string, attr?: string) => values.get(key(sel, attr ?? null)) ?? null;

  const why: string[] = [];
  if (!new RegExp(c.urlRegex).test(env.tabUrl)) why.push(`urlRegex ${c.urlRegex} doesn't match this page`);
  if (c.when?.visible && !page.visible) why.push('the tab is not visible');
  if (c.when?.videoPlaying && !page.videoPlaying) why.push('no video is playing');
  if (c.when?.mediaPlaying && !page.mediaPlaying) why.push('no video or audio is playing');
  if (c.when?.selectorExists && !queryDom(c.when.selectorExists)) why.push(`"${c.when.selectorExists}" is not on the page`);
  const fields: Row = {};
  for (const [name, spec] of Object.entries(c.fields)) fields[name] = resolveLocalList(spec, { url: env.tabUrl, queryDom });
  const missing = (c.require ?? []).filter((f) => !fields[f]);
  if (missing.length) why.push(`required field${missing.length > 1 ? 's' : ''} ${missing.join(', ')} empty`);

  const shown = Object.entries(fields)
    .map(([k, v]) => `${k}=${v === null ? 'EMPTY' : JSON.stringify(String(v).slice(0, 60))}`)
    .join(', ');
  out.push(`- ${cid}: ${why.length ? `would NOT sample here (${why.join('; ')})` : `would sample every ${c.everySeconds}s`}. Fields now: ${shown}`);
  return why.length ? null : { ...fields, ts: Date.now(), seconds: c.everySeconds };
}

/** In the page: the values a collector's selectors read. Self-contained. */
function readPageForCollector(pairs: [string, string | null][]) {
  const values = pairs.map(([selector, attr]) => {
    let el: Element | null = null;
    try {
      el = document.querySelector(selector);
    } catch {
      return null;
    }
    if (!el) return null;
    if (!attr || attr === 'text') return (el.textContent ?? '').trim() || null;
    return el.getAttribute(attr);
  });
  const playing = [...document.querySelectorAll('video, audio')].filter((x) => {
    const media = x as HTMLMediaElement;
    return !media.paused && !media.ended && media.readyState > 2;
  });
  return { values, mediaPlaying: playing.length > 0, videoPlaying: playing.some(x => x.tagName === 'VIDEO'), visible: document.visibilityState === 'visible' };
}

// ---------------------------------------------------------------- datasets and widgets

function testReport(m: Mod, sections: { title?: string; widgets: Widget[]; fromName: string }[], rows: Record<string, Row[]>, out: string[]) {
  const { datasets, errors } = evaluateDatasets(m, rows);
  if (Object.keys(datasets).length) {
    out.push('', '## Datasets');
    for (const [id, r] of Object.entries(datasets)) out.push(`- ${id}: ${r.length} rows`, ...(r.length ? [sampleRows(r, 2)] : []));
  }
  for (const e of errors) out.push(`Error: ${e}`);
  if (!sections.length) return;

  const data: Record<string, Row[]> = { ...rows, ...datasets };
  const emptyField = (list: Row[], f: string) => list.length > 0 && list.every((r) => r[f] === null || r[f] === undefined || r[f] === '');
  out.push('', '## Report');
  for (const sec of sections) {
    out.push(`${sec.title ?? '(untitled section)'}${sec.fromName !== m.name ? ` (from ${sec.fromName})` : ''}`);
    for (const w of sec.widgets) {
      if (w.type === 'text') continue;
      if (w.type === 'kpis') {
        out.push(`- KPIs: ${w.items.map((k) => `${k.label} = ${formatValue(aggregate(data[k.dataset] ?? [], k.value), k.format ?? 'number')}`).join(' · ')}`);
        continue;
      }
      const list = data[w.dataset] ?? [];
      const head = `- ${w.type} "${w.title}" (${w.dataset}): ${list.length} rows`;
      if (!list.length) {
        out.push(`${head}; the user sees: "${w.empty ?? 'No data yet.'}"`);
        continue;
      }
      const fields = w.type === 'table' ? w.columns.map((c) => c.field) : [w.label, w.value];
      const empty = fields.filter((f) => emptyField(list, f));
      const top =
        w.type === 'table'
          ? ''
          : `; top: ${list
              .slice(0, 3)
              .map((r) => `${formatValue(r[w.label], w.type === 'columns' ? w.labelFormat ?? 'text' : 'text').slice(0, 40)} (${formatValue(r[w.value], w.format ?? 'number')})`)
              .join(', ')}`;
      out.push(`${head}${top}${empty.length ? `. PROBLEM: field${empty.length > 1 ? 's' : ''} ${empty.join(', ')} empty in every row` : ''}`);
    }
  }
}

// ---------------------------------------------------------------- patches

async function testPatches(env: TestEnv, mod: Mod, out: string[]) {
  const page = new URL(env.tabUrl);
  for (const [pid, p] of Object.entries(mod.patches ?? {})) {
    if (p.type === 'script') {
      const urlNote = urlMatches(p, env.tabUrl) ? '' : " Its urlRegex doesn't match this page.";
      out.push(`- ${pid} (script "${p.label}"): ${p.code.split('\n').length} lines of JavaScript, NOT run by this test. It runs only after the user allows mods that run code and approves it. Use a declarative patch instead if one can do the job.${urlNote}`);
      continue;
    }
    if (p.type === 'listen') {
      out.push(`- ${pid} (listen "${p.label}"): built in, nothing to test here. It adds a Listen button to videos and needs the companion app.`);
      continue;
    }
    const groups = selectorGroups(p);
    const counts = await env.run(countSelectorsInPage, [groups.map((g) => asList(g.selectors))]);
    const parts = groups.map((g, i) => {
      const per = counts[i];
      const invalid = asList(g.selectors).filter((_, j) => per[j] < 0);
      const total = per.filter((n) => n > 0).reduce((a, b) => a + b, 0);
      const first = asList(g.selectors).findIndex((_, j) => per[j] > 0);
      const which = asList(g.selectors).length > 1 && first >= 0 ? ` (selector ${first + 1} of ${asList(g.selectors).length} matches first)` : '';
      return `${g.what}: ${total ? `${total} element${total === 1 ? '' : 's'}${which}` : 'NOTHING matches'}${invalid.length ? `, invalid selector ${invalid.join(' | ')}` : ''}`;
    });
    const urlNote = urlMatches(p, env.tabUrl) ? '' : ` Its urlRegex doesn't match this page, so it would not run here.`;
    out.push(`- ${pid} (${p.type} "${p.label}"): ${parts.join('; ')}.${urlNote}`);

    if (p.type === 'hoverPreview') {
      const params = await env.run(readParamsInPage, [asList(p.target), p.params ?? {}]);
      if (params === null) out.push('  No target element to read params from.');
      else {
        const url = previewUrl(mod, p, params, { origin: page.origin, host: page.host });
        const shown = Object.entries(params).map(([k, v]) => `${k}=${v === null ? 'EMPTY' : JSON.stringify(v.slice(0, 60))}`);
        out.push(`  On the first target: ${shown.join(', ') || 'no params'} → ${url ? `preview ${url}` : 'NO preview (a value is missing, or the URL is not on the mod\'s sites or embeds)'}`);
      }
    }
    if (p.type === 'button' && p.action.kind === 'open') {
      const url = buttonUrl(mod, p.action.url, page.origin);
      out.push(`  Opens ${url ?? 'NOTHING (missing value, or not on the mod\'s sites)'}`);
    }
  }
  out.push('Page changes take effect only once the user installs the mod.');
}

function selectorGroups(p: Exclude<Patch, { type: 'script' | 'listen' }>): { what: string; selectors: string | string[] }[] {
  switch (p.type) {
    case 'hide':
      return [{ what: 'hides', selectors: p.target }];
    case 'hoverPreview':
      return [{ what: 'targets', selectors: p.target }, ...(p.mountIn ? [{ what: 'mountIn', selectors: p.mountIn }] : [])];
    case 'button':
      return [
        { what: 'anchor', selectors: p.anchor.selector },
        ...(p.look ? [{ what: 'look.copyFrom', selectors: p.look.copyFrom }] : []),
        ...(p.action.kind === 'click' ? [{ what: 'clicks', selectors: p.action.selector }] : []),
      ];
  }
}

/** In the page: how many elements each selector matches (-1 = invalid). Self-contained. */
function countSelectorsInPage(groups: string[][]) {
  return groups.map((list) =>
    list.map((s) => {
      try {
        return document.querySelectorAll(s).length;
      } catch {
        return -1;
      }
    }),
  );
}

/** In the page: a hover preview's params, read from the first target element. Self-contained. */
function readParamsInPage(targets: string[], params: Record<string, { from: 'attr' | 'text'; attr?: string; selector?: string; regex?: string }>) {
  let el: Element | null = null;
  for (const s of targets) {
    try {
      el = document.querySelector(s);
    } catch {
      /* invalid */
    }
    if (el) break;
  }
  if (!el) return null;
  const out: Record<string, string | null> = {};
  for (const [name, p] of Object.entries(params)) {
    let target: Element | null = el;
    try {
      target = p.selector ? el.querySelector(p.selector) : el;
    } catch {
      target = null;
    }
    const raw = target ? (p.from === 'attr' ? target.getAttribute(p.attr ?? '') : (target.textContent ?? '').trim()) : null;
    let v = raw || null;
    if (v && p.regex) {
      try {
        const m = new RegExp(p.regex).exec(v.slice(0, 4000));
        v = m ? m[1] ?? m[0] : null;
      } catch {
        v = null;
      }
    }
    out[name] = v || null;
  }
  return out;
}
