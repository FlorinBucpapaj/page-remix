// CPU only. See docs/resource-estimates.md for calibration and limitations.
const POLL_COST_MS = 3;
const RENDER_COST = 2;

export function supportsEstimate(ua: string) {
  return ua.includes('Windows NT') && /Chrome\/\d+/.test(ua);
}

export function estimateCPU(
  sidebar: number | null, background: number | null, paintMs: number, elapsed: number,
) {
  // Content scripts execute in tab renderers. Include only the extension
  // document and worker, plus work missed between their measured callbacks.
  return sidebar == null || elapsed <= 0 ? null
    : Math.min(100, sidebar + (POLL_COST_MS + paintMs * RENDER_COST) * 100 / elapsed) + (background ?? 0);
}
