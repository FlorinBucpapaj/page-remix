import type { Primitive, ValueFormat } from './schema';
import { toDate } from './time';

export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h >= 100) return `${h.toLocaleString()}h`;
  if (h > 0) return m ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

export function formatValue(v: Primitive | undefined, format: ValueFormat = 'text'): string {
  if (v === null || v === undefined || v === '') return '–';
  switch (format) {
    case 'number': {
      const n = Number(v);
      if (Number.isNaN(n)) return String(v);
      return n.toLocaleString(undefined, { maximumFractionDigits: Number.isInteger(n) ? 0 : 1 });
    }
    case 'duration':
      return formatDuration(Number(v));
    case 'percent':
      return `${Math.round(Number(v) * 100)}%`;
    case 'date':
    case 'datetime': {
      // "YYYY-MM-DD" keys are local calendar days; don't let Date.parse treat them as UTC.
      const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
      if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).toLocaleDateString();
      const d = toDate(v);
      if (!d) return String(v);
      return format === 'date' ? d.toLocaleDateString() : d.toLocaleString();
    }
    case 'month': {
      const m = /^(\d{4})-(\d{2})$/.exec(String(v));
      if (!m) return String(v);
      return new Date(Number(m[1]), Number(m[2]) - 1, 1).toLocaleDateString(undefined, {
        month: 'short',
        year: 'numeric',
      });
    }
    default:
      return typeof v === 'number' ? v.toLocaleString() : String(v);
  }
}
