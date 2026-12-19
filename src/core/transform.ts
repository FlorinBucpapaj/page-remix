import type { Agg, Mod, Op, Primitive, Row } from './schema';
import { dateKey, monthKey, toDate, WEEKDAYS, weekdayNum } from './time';

export interface EvalOptions {
  now?: number;
}

type Getter = (id: string) => Row[];

function num(v: Primitive): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  return null;
}

function compare(a: Primitive, b: Primitive): number {
  const an = a === null || a === undefined;
  const bn = b === null || b === undefined;
  if (an || bn) return an && bn ? 0 : an ? 1 : -1; // nulls last
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

export function aggregate(rows: Row[], agg: Agg): Primitive {
  if (agg.fn === 'count') return rows.length;
  const values = rows.map((r) => r[agg.field]).filter((v) => v !== null && v !== undefined);
  switch (agg.fn) {
    case 'first':
      return values.length ? values[0] : null;
    case 'countDistinct':
      return new Set(values.map((v) => String(v))).size;
    case 'sum':
    case 'avg': {
      const nums = values.map(num).filter((n): n is number => n !== null);
      const sum = nums.reduce((a, b) => a + b, 0);
      if (agg.fn === 'sum') return sum;
      return nums.length ? sum / nums.length : null;
    }
    case 'min':
    case 'max': {
      if (!values.length) return null;
      const sorted = [...values].sort(compare);
      return agg.fn === 'min' ? sorted[0] : sorted[sorted.length - 1];
    }
  }
}

type Where = Extract<Op, { op: 'filter' }>['where'];

function matches(row: Row, where: Where): boolean {
  const conds = Array.isArray(where) ? where : [where];
  return conds.every((c) => {
    const v = row[c.field] ?? null;
    if (c.exists !== undefined && (v !== null && v !== '' && v !== false) !== c.exists) return false;
    if (c.eq !== undefined && v !== c.eq) return false;
    if (c.ne !== undefined && v === c.ne) return false;
    if (c.in !== undefined && !c.in.includes(v)) return false;
    if (c.contains !== undefined && !String(v ?? '').toLowerCase().includes(c.contains.toLowerCase())) return false;
    const n = num(v);
    if (c.gt !== undefined && !(n !== null && n > c.gt)) return false;
    if (c.gte !== undefined && !(n !== null && n >= c.gte)) return false;
    if (c.lt !== undefined && !(n !== null && n < c.lt)) return false;
    if (c.lte !== undefined && !(n !== null && n <= c.lte)) return false;
    return true;
  });
}

function derive(fn: Extract<Op, { op: 'derive' }>['fn'], v: Primitive, now: number): Primitive {
  switch (fn) {
    case 'lower':
      return v === null ? null : String(v).toLowerCase();
    case 'upper':
      return v === null ? null : String(v).toUpperCase();
    case 'length':
      return v === null ? 0 : String(v).length;
    case 'bool':
      return v !== null && v !== '' && v !== false && v !== 0;
  }
  const d = toDate(v);
  if (!d) return null;
  switch (fn) {
    case 'month':
      return monthKey(d);
    case 'date':
      return dateKey(d);
    case 'year':
      return String(d.getFullYear());
    case 'weekday':
      return WEEKDAYS[weekdayNum(d) - 1];
    case 'weekdayNum':
      return weekdayNum(d);
    case 'hour':
      return d.getHours();
    case 'ageDays':
      return Math.floor((now - d.getTime()) / 86_400_000);
  }
}

export function applyOp(rows: Row[], op: Op, get: Getter, now: number): Row[] {
  switch (op.op) {
    case 'filter':
      return rows.filter((r) => matches(r, op.where));
    case 'derive':
      return rows.map((r) => ({ ...r, [op.field]: derive(op.fn, r[op.of] ?? null, now) }));
    case 'groupBy': {
      const by = Array.isArray(op.by) ? op.by : [op.by];
      const groups = new Map<string, Row[]>();
      for (const r of rows) {
        const k = JSON.stringify(by.map((f) => r[f] ?? null));
        let g = groups.get(k);
        if (!g) groups.set(k, (g = []));
        g.push(r);
      }
      const out: Row[] = [];
      for (const g of groups.values()) {
        const row: Row = {};
        for (const f of by) row[f] = g[0][f] ?? null;
        for (const [name, agg] of Object.entries(op.agg)) row[name] = aggregate(g, agg);
        out.push(row);
      }
      return out;
    }
    case 'sort': {
      const dir = op.dir === 'desc' ? -1 : 1;
      return rows
        .map((r, i) => [r, i] as const)
        .sort((a, b) => {
          const c = compare(a[0][op.by] ?? null, b[0][op.by] ?? null);
          // keep nulls last in both directions; stable otherwise
          const aNull = a[0][op.by] === null || a[0][op.by] === undefined;
          const bNull = b[0][op.by] === null || b[0][op.by] === undefined;
          if (aNull !== bNull) return aNull ? 1 : -1;
          return c * dir || a[1] - b[1];
        })
        .map(([r]) => r);
    }
    case 'limit':
      return rows.slice(0, op.n);
    case 'antiJoin': {
      const other = new Set(get(op.dataset).map((r) => String(r[op.otherOn ?? op.on] ?? '')));
      return rows.filter((r) => !other.has(String(r[op.on] ?? '')));
    }
    case 'select':
      return rows.map((r) => Object.fromEntries(op.fields.map((f) => [f, r[f] ?? null])));
    case 'dedupe': {
      const seen = new Set<string>();
      return rows.filter((r) => {
        const k = String(r[op.by] ?? '');
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
  }
}

/**
 * Evaluate every dataset of a mod from raw source rows.
 * Datasets may build on other datasets; cycles are reported as errors.
 */
export function evaluateDatasets(
  mod: Pick<Mod, 'datasets'>,
  sourceRows: Record<string, Row[]>,
  opts: EvalOptions = {},
): { datasets: Record<string, Row[]>; errors: string[] } {
  const now = opts.now ?? Date.now();
  const done: Record<string, Row[]> = {};
  const errors: string[] = [];
  const visiting = new Set<string>();

  const get: Getter = (id) => {
    if (Object.hasOwn(done, id)) return done[id];
    if (Object.hasOwn(sourceRows, id) && !Object.hasOwn(mod.datasets, id)) return sourceRows[id];
    const ds = mod.datasets[id];
    if (!ds) {
      errors.push(`Unknown source or dataset "${id}"`);
      return [];
    }
    if (visiting.has(id)) {
      errors.push(`Dataset "${id}" depends on itself`);
      return [];
    }
    visiting.add(id);
    const froms = Array.isArray(ds.from) ? ds.from : [ds.from];
    let rows: Row[] =
      froms.length === 1 ? get(froms[0]) : froms.flatMap((f) => get(f).map((r) => ({ ...r, _source: f })));
    for (const op of ds.pipeline ?? []) {
      try {
        rows = applyOp(rows, op, get, now);
      } catch (e) {
        errors.push(`Dataset "${id}", ${op.op}: ${(e as Error).message}`);
      }
    }
    visiting.delete(id);
    done[id] = rows;
    return rows;
  };

  for (const id of Object.keys(mod.datasets)) get(id);
  return { datasets: done, errors };
}
