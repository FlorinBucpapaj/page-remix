import { selectFirst, selectUnion } from './path';
import type { ExtractSpec, Primitive, Row } from './schema';

function toPrimitive(v: unknown): Primitive {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return v.length > 2000 ? v.slice(0, 2000) : v;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  // Objects/arrays are reduced to "present" so mods can test for them (e.g. promoted posts).
  return true;
}

/** Pull rows out of a JSON response according to a source's items/fields/where spec. */
export function extractRows(json: unknown, spec: ExtractSpec): Row[] {
  const candidates: unknown[] = [];
  for (const v of selectUnion(json, spec.items)) {
    if (Array.isArray(v)) for (const el of v) candidates.push(el);
    else candidates.push(v);
  }

  const rows: Row[] = [];
  const seen = new Set<Primitive>();
  for (const item of candidates) {
    if (item === null || typeof item !== 'object') continue;
    if (spec.where) {
      let ok = true;
      for (const [p, expected] of Object.entries(spec.where)) {
        if (selectFirst(item, p) !== expected) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
    }
    const row: Row = {};
    for (const [field, p] of Object.entries(spec.fields)) row[field] = toPrimitive(selectFirst(item, p));
    if (spec.key) {
      const k = row[spec.key];
      if (k === null || seen.has(k)) continue;
      seen.add(k);
    }
    rows.push(row);
  }
  return rows;
}

/** Stable key for storing a row: the configured key field, or the row contents. */
export function rowKey(row: Row, keyField?: string): string {
  if (keyField && row[keyField] !== null && row[keyField] !== undefined) return String(row[keyField]);
  return JSON.stringify(row);
}
