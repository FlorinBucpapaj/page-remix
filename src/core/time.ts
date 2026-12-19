/** Accepts epoch seconds, epoch milliseconds, numeric strings or date strings. */
export function toDate(v: unknown): Date | null {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  let n: number;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v)) n = Number(v);
  else if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : new Date(t);
  } else return null;
  // Below 1e11 it is almost certainly seconds (1e11 s is the year 5138).
  const ms = n < 1e11 ? n * 1000 : n;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function monthKey(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
export function dateKey(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** Monday = 1 ... Sunday = 7 */
export function weekdayNum(d: Date) {
  return ((d.getDay() + 6) % 7) + 1;
}
