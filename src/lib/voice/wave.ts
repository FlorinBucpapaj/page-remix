/**
 * The recording waveform: thin rounded bars, newest on the right, tallest in
 * the middle and fading toward both ends (the look of T3 Code's voice pill).
 * Draws in the canvas's CSS `color`.
 */

/** Loudness (RMS) to bar height, 0..1. */
export function levelToHeight(rms: number): number {
  return Math.min(1, Math.max(0, rms) * 2.5) ** 0.75;
}

export function drawWave(canvas: HTMLCanvasElement, history: number[], reducedMotion = false) {
  const ctx = canvas.getContext('2d');
  const win = canvas.ownerDocument.defaultView;
  if (!ctx || !win) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const dpr = win.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = win.getComputedStyle(canvas).color;
  const bars = 2 * Math.floor(w / 8) + 1;
  const bw = dpr < 2 ? 2 : 2.15;
  const latest = levelToHeight(history[history.length - 1] ?? 0);
  for (let i = 0; i < bars; i++) {
    const v = reducedMotion ? 0.4 : levelToHeight(history[history.length - bars + i] ?? 0);
    const t = bars > 1 ? i / (bars - 1) : 1;
    const centre = Math.max(0, 1 - Math.abs(2 * t - 1));
    const bh = reducedMotion ? 7 : 2 + (h - 3) * v * (0.33 + 0.67 * Math.sqrt(centre));
    ctx.globalAlpha = 0.28 + 0.72 * (reducedMotion ? latest : v);
    const x = Math.round(t * (w - bw) * dpr) / dpr;
    ctx.beginPath();
    ctx.roundRect(x, (h - bh) / 2, bw, bh, bw / 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}
