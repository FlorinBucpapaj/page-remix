import { GLOBAL_ORIGIN } from '@/core/scope';

export function timeAgo(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Save a JSON file (works from extension pages). */
export function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function hostOf(origin: string) {
  if (origin === GLOBAL_ORIGIN) return 'All websites';
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** 8s, 1m 04s, 1h 02m */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** Where you are while browsing earlier prompts with the arrow keys; null = not browsing. */
export type HistoryNav = { index: number; draft: string } | null;

/**
 * Up/down through earlier prompts (oldest first in `history`), like a shell.
 * Up starts from an empty box; down past the newest brings your draft back.
 * Returns null when the key should do its normal thing.
 */
export function historyStep(
  history: string[],
  nav: HistoryNav,
  input: string,
  dir: 'up' | 'down',
): { nav: HistoryNav; input: string } | null {
  if (!history.length) return null;
  if (dir === 'up') {
    if (!nav && input.trim()) return null;
    const index = (nav ? nav.index : history.length) - 1;
    if (index < 0) return null;
    return { nav: { index, draft: nav ? nav.draft : input }, input: history[index] };
  }
  if (!nav) return null;
  const index = nav.index + 1;
  if (index >= history.length) return { nav: null, input: nav.draft };
  return { nav: { index, draft: nav.draft }, input: history[index] };
}
