/**
 * Image overlays for the Ask AI chat: a Lightbox viewer and an Annotator for
 * drawing on a screenshot before it is sent. Both are self-contained
 * full-panel dialogs; the parent decides when to mount them.
 */
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement, type RefObject, type SVGProps } from 'react';
import { IconCheck, IconPencil, IconTrash, IconX } from './icons';
import './imagetools.css';

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

export interface Pt {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Rect extends Size {
  left: number;
  top: number;
}

export type Tool = 'pen' | 'arrow' | 'rect' | 'highlighter';

export interface Stroke {
  tool: Tool;
  color: string;
  /** line width in image pixels */
  width: number;
  /** image pixel coordinates; arrow and rect use [start, end] */
  points: Pt[];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Maps a client (screen) point over the displayed image to natural image pixels, clamped to the image. */
export function toImageCoords(client: Pt, display: Rect, natural: Size): Pt {
  if (display.width <= 0 || display.height <= 0) return { x: 0, y: 0 };
  return {
    x: clamp(((client.x - display.left) * natural.width) / display.width, 0, natural.width),
    y: clamp(((client.y - display.top) * natural.height) / display.height, 0, natural.height),
  };
}

/** Length of an arrowhead for a given stroke width (grows with the width). */
export const arrowHeadLength = (width: number) => Math.max(8, width * 4);

/**
 * The two wing points of an arrowhead whose tip is at `to`. The head is
 * `arrowHeadLength(width)` long and opens 28 degrees each side. A zero-length
 * arrow returns the tip twice.
 */
export function arrowHead(from: Pt, to: Pt, width: number): [Pt, Pt] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return [{ ...to }, { ...to }];
  const angle = Math.atan2(dy, dx);
  const len = arrowHeadLength(width);
  const spread = (28 * Math.PI) / 180;
  const wing = (a: number): Pt => ({ x: to.x - len * Math.cos(a), y: to.y - len * Math.sin(a) });
  return [wing(angle - spread), wing(angle + spread)];
}

/** Output size whose longest side is at most `max` (never upscales). */
export function fitOutputSize(w: number, h: number, max = 2000): Size & { scale: number } {
  const longest = Math.max(w, h);
  const scale = longest > max ? max / longest : 1;
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)), scale };
}

/** Size of an image of `natural` size fitted inside `box` (never upscales). */
export function fitInBox(natural: Size, box: Size): Size & { scale: number } {
  if (natural.width <= 0 || natural.height <= 0 || box.width <= 0 || box.height <= 0) return { width: 0, height: 0, scale: 0 };
  const scale = Math.min(1, box.width / natural.width, box.height / natural.height);
  return { width: Math.max(1, Math.round(natural.width * scale)), height: Math.max(1, Math.round(natural.height * scale)), scale };
}

/** Line width for a tool, given the base width; the highlighter is wide. */
export function strokeWidthFor(tool: Tool, base: number): number {
  return tool === 'highlighter' ? base * 5 : base;
}

/** Undo history for the annotator; `clear` is undoable too. */
export interface History {
  past: Stroke[][];
  present: Stroke[];
  future: Stroke[][];
}
export type HistoryAction = { type: 'add'; stroke: Stroke } | { type: 'undo' } | { type: 'redo' } | { type: 'clear' };
export const emptyHistory: History = { past: [], present: [], future: [] };

export function historyReducer(h: History, a: HistoryAction): History {
  switch (a.type) {
    case 'add':
      return { past: [...h.past, h.present], present: [...h.present, a.stroke], future: [] };
    case 'clear':
      return h.present.length ? { past: [...h.past, h.present], present: [], future: [] } : h;
    case 'undo':
      return h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h;
    case 'redo':
      return h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h;
  }
}

/** True when a finished stroke is big enough to keep (avoids accidental taps for arrows/rects). */
export function isMeaningful(s: Stroke, minSize: number): boolean {
  if (s.tool === 'pen' || s.tool === 'highlighter') return s.points.length > 0;
  const [a, b] = s.points;
  if (!a || !b) return false;
  if (s.tool === 'arrow') return Math.hypot(b.x - a.x, b.y - a.y) >= minSize;
  return Math.abs(b.x - a.x) >= minSize && Math.abs(b.y - a.y) >= minSize;
}

/** Splits a data: URL into mime and base64 payload. */
export function splitDataUrl(url: string): { mime: string; data: string } {
  const m = /^data:([^;,]+)(?:;[^,]*)?,/.exec(url);
  return { mime: m?.[1] ?? '', data: m ? url.slice(m[0].length) : '' };
}

// ---------------------------------------------------------------------------
// Canvas rendering (not unit-tested)
// ---------------------------------------------------------------------------

export const HIGHLIGHT_ALPHA = 0.4;

/** Draws strokes (in image coordinates) on a context already scaled from image space. */
export function drawStrokes(ctx: CanvasRenderingContext2D, strokes: readonly Stroke[]) {
  for (const s of strokes) drawStroke(ctx, s);
}

function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke) {
  const pts = s.points;
  if (!pts.length) return;
  ctx.save();
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = s.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (s.tool === 'highlighter') ctx.globalAlpha = HIGHLIGHT_ALPHA;

  if (s.tool === 'pen' || s.tool === 'highlighter') {
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, s.width / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // quadratic curves through midpoints give a smooth line from raw samples
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2;
        const my = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
  } else if (s.tool === 'rect' && pts.length >= 2) {
    const [a, b] = pts;
    ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  } else if (s.tool === 'arrow' && pts.length >= 2) {
    const [from, to] = pts;
    const [w1, w2] = arrowHead(from, to, s.width);
    // end the shaft at the base of the head so the round cap doesn't poke through the tip
    const base = { x: (w1.x + w2.x) / 2, y: (w1.y + w2.y) / 2 };
    const shaftLen = Math.hypot(to.x - from.x, to.y - from.y);
    const end = shaftLen > arrowHeadLength(s.width) ? base : from;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(w1.x, w1.y);
    ctx.lineTo(w2.x, w2.y);
    ctx.closePath();
    ctx.lineWidth = Math.max(1, s.width / 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Shared modal behaviour
// ---------------------------------------------------------------------------

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Focuses `initial` (or the root) on mount and restores the previous focus on unmount. */
function useModalFocus(root: RefObject<HTMLElement | null>, initial?: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (initial?.current ?? root.current)?.focus({ preventScroll: true });
    return () => {
      if (prev && prev.isConnected) prev.focus({ preventScroll: true });
    };
    // mount/unmount only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** Keeps Tab focus inside the dialog. */
function trapTab(e: ReactKeyboardEvent<HTMLElement>) {
  if (e.key !== 'Tab') return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
  if (!items.length) {
    e.preventDefault();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || active === e.currentTarget)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

// ---------------------------------------------------------------------------
// Icons (local; stroke follows currentColor)
// ---------------------------------------------------------------------------

type IP = SVGProps<SVGSVGElement>;
const svg = (p: IP) => ({
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  ...p,
});
const IconArrowTool = (p: IP) => (
  <svg {...svg(p)}><path d="M5 19 19 5M10 5h9v9" /></svg>
);
const IconRect = (p: IP) => (
  <svg {...svg(p)}><rect x="4" y="5" width="16" height="14" rx="1.5" /></svg>
);
const IconHighlighter = (p: IP) => (
  <svg {...svg(p)}><path d="m9 11-5 5v3h6l5-5M9 11l4-7 7 7-7 4zM14 20h6" /></svg>
);
const IconUndo = (p: IP) => (
  <svg {...svg(p)}><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg>
);
const IconRedo = (p: IP) => (
  <svg {...svg(p)}><path d="m15 14 5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></svg>
);
const IconExternal = (p: IP) => (
  <svg {...svg(p)}><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
);
const IconZoom = ({ out, ...p }: IP & { out?: boolean }) => (
  <svg {...svg(p)}><circle cx="11" cy="11" r="7" /><path d={out ? 'm20 20-3.5-3.5M8 11h6' : 'm20 20-3.5-3.5M8 11h6M11 8v6'} /></svg>
);

// ---------------------------------------------------------------------------
// Lightbox
// ---------------------------------------------------------------------------

export interface LightboxProps {
  src: string;
  alt?: string;
  onClose: () => void;
  /** When given, a "Draw on it" button is shown; the parent should close the lightbox and open the Annotator. */
  onDraw?: () => void;
}

export function Lightbox({ src, alt, onClose, onDraw }: LightboxProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [actual, setActual] = useState(false);
  const [canZoom, setCanZoom] = useState(false);
  /** where to keep the clicked point after switching to actual size */
  const anchor = useRef<{ fx: number; fy: number; cx: number; cy: number } | null>(null);
  const pan = useRef<{ id: number; x: number; y: number; sl: number; st: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const [panning, setPanning] = useState(false);

  useModalFocus(rootRef, closeRef);

  // Can the image be shown larger than its fitted size?
  const measure = useCallback(() => {
    const img = imgRef.current;
    const stage = stageRef.current;
    if (!img || !stage || !img.naturalWidth) return;
    const box = { width: stage.clientWidth - 24, height: stage.clientHeight - 24 };
    setCanZoom(img.naturalWidth > box.width + 1 || img.naturalHeight > box.height + 1);
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      measure();
    });
    ro.observe(stage);
    return () => {
      ro.disconnect();
    };
  }, [measure]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const img = imgRef.current;
    const a = anchor.current;
    anchor.current = null;
    if (!stage || !img) return;
    if (actual && a) {
      const sr = stage.getBoundingClientRect();
      stage.scrollLeft = a.fx * img.offsetWidth + img.offsetLeft - (a.cx - sr.left);
      stage.scrollTop = a.fy * img.offsetHeight + img.offsetTop - (a.cy - sr.top);
    } else {
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
    }
  }, [actual]);

  const toggle = (cx?: number, cy?: number) => {
    if (!canZoom && !actual) return;
    const img = imgRef.current;
    if (!actual && img && cx !== undefined && cy !== undefined) {
      const r = img.getBoundingClientRect();
      anchor.current = { fx: (cx - r.left) / r.width, fy: (cy - r.top) / r.height, cx, cy };
    }
    setActual((v) => !v);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    trapTab(e);
    e.stopPropagation();
  };

  // drag-to-pan at actual size (mouse/pen; touch scrolls natively)
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    if (!actual || e.pointerType === 'touch' || e.button !== 0) return;
    const stage = stageRef.current!;
    pan.current = { id: e.pointerId, x: e.clientX, y: e.clientY, sl: stage.scrollLeft, st: stage.scrollTop, moved: false };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = pan.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (!p.moved && Math.hypot(dx, dy) > 4) {
      p.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      setPanning(true);
    }
    if (p.moved) {
      const stage = stageRef.current!;
      stage.scrollLeft = p.sl - dx;
      stage.scrollTop = p.st - dy;
    }
  };
  const endPan = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = pan.current;
    if (!p || p.id !== e.pointerId) return;
    dragged.current = p.moved;
    pan.current = null;
    setPanning(false);
  };

  const openable = !/^data:/i.test(src);

  return (
    <div
      ref={rootRef}
      className={`lightbox${actual ? ' actual' : ''}${panning ? ' panning' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={alt ? `Image: ${alt}` : 'Image preview'}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <div className="lightbox-bar">
        <span className="lightbox-title" title={alt}>{alt}</span>
        {(canZoom || actual) && (
          <button type="button" className="it-btn" aria-label={actual ? 'Fit to panel' : 'Actual size'} title={actual ? 'Fit to panel' : 'Actual size'} aria-pressed={actual} onClick={() => toggle()}>
            <IconZoom out={actual} />
          </button>
        )}
        {onDraw && (
          <button type="button" className="it-btn labelled" onClick={onDraw}>
            <IconPencil size={15} /> <span>Draw on it</span>
          </button>
        )}
        {openable && (
          <a className="it-btn" href={src} target="_blank" rel="noopener noreferrer" aria-label="Open in new tab" title="Open in new tab">
            <IconExternal />
          </a>
        )}
        <button ref={closeRef} type="button" className="it-btn" aria-label="Close" title="Close (Esc)" onClick={onClose}>
          <IconX />
        </button>
      </div>
      <div
        ref={stageRef}
        className="lightbox-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onClick={(e) => {
          if (e.target === e.currentTarget && !dragged.current) onClose();
        }}
      >
        <img
          ref={imgRef}
          src={src}
          alt={alt ?? ''}
          draggable={false}
          className={canZoom || actual ? 'zoomable' : undefined}
          onLoad={measure}
          onClick={(e) => {
            if (!dragged.current) toggle(e.clientX, e.clientY);
          }}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Annotator
// ---------------------------------------------------------------------------

export interface AnnotatorResult {
  mime: 'image/png';
  /** base64 without the data: prefix */
  data: string;
  /** data:image/png;base64,... */
  url: string;
}

export interface AnnotatorProps {
  src: string;
  onDone: (result: AnnotatorResult) => void;
  onCancel: () => void;
}

export const ANNOTATOR_COLORS = [
  { name: 'Red', value: '#ef4444' },
  { name: 'Yellow', value: '#facc15' },
  { name: 'Blue', value: '#3b82f6' },
  { name: 'Green', value: '#22c55e' },
  { name: 'White', value: '#ffffff' },
  { name: 'Black', value: '#111111' },
] as const;

const TOOLS: { id: Tool; label: string; key: string; Icon: (p: IP) => ReactElement }[] = [
  { id: 'pen', label: 'Pen', key: 'p', Icon: (p) => <IconPencil {...p} /> },
  { id: 'arrow', label: 'Arrow', key: 'a', Icon: IconArrowTool },
  { id: 'rect', label: 'Rectangle', key: 'r', Icon: IconRect },
  { id: 'highlighter', label: 'Highlighter', key: 'h', Icon: IconHighlighter },
];

/** Base line width in screen pixels at the displayed size. */
const BASE_SCREEN_WIDTH = 3;
/** Longest side of the exported PNG. */
export const MAX_OUTPUT_SIDE = 2000;

export function Annotator({ src, onDone, onCancel }: AnnotatorProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [tool, setTool] = useState<Tool>('pen');
  const [penColor, setPenColor] = useState<string>(ANNOTATOR_COLORS[0].value);
  const [hlColor, setHlColor] = useState<string>(ANNOTATOR_COLORS[1].value);
  const [history, dispatch] = useReducer(historyReducer, emptyHistory);
  const [natural, setNatural] = useState<Size | null>(null);
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });
  const [error, setError] = useState('');

  const draft = useRef<{ id: number; stroke: Stroke } | null>(null);
  const frame = useRef(0);
  const color = tool === 'highlighter' ? hlColor : penColor;
  const disp = natural ? fitInBox(natural, box) : { width: 0, height: 0, scale: 0 };

  useModalFocus(rootRef);

  // track the space available for the image
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const update = () => {
      setBox({ width: Math.max(0, stage.clientWidth - 24), height: Math.max(0, stage.clientHeight - 24) });
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(stage);
    return () => {
      ro.disconnect();
    };
  }, []);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !natural || !disp.width) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const k = canvas.width / natural.width;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    drawStrokes(ctx, history.present);
    if (draft.current) drawStrokes(ctx, [draft.current.stroke]);
  }, [natural, disp.width, history.present]);

  // size the canvas backing store to the displayed size × devicePixelRatio
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !disp.width) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(disp.width * dpr);
    const h = Math.round(disp.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    redraw();
  }, [disp.width, disp.height, redraw]);

  useEffect(() => {
    return () => {
      cancelAnimationFrame(frame.current);
    };
  }, []);

  const scheduleRedraw = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      redraw();
    });
  };

  const pointAt = (e: { clientX: number; clientY: number }): Pt => {
    const r = canvasRef.current!.getBoundingClientRect();
    return toImageCoords({ x: e.clientX, y: e.clientY }, r, natural!);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!natural || !disp.scale || draft.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = pointAt(e);
    const width = strokeWidthFor(tool, BASE_SCREEN_WIDTH) / disp.scale;
    const points = tool === 'pen' || tool === 'highlighter' ? [p] : [p, { ...p }];
    draft.current = { id: e.pointerId, stroke: { tool, color, width, points } };
    scheduleRedraw();
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = draft.current;
    if (!d || d.id !== e.pointerId) return;
    const s = d.stroke;
    if (s.tool === 'pen' || s.tool === 'highlighter') {
      const events = typeof e.nativeEvent.getCoalescedEvents === 'function' ? e.nativeEvent.getCoalescedEvents() : [];
      const minStep = 1 / (disp.scale || 1); // about one screen pixel
      for (const ev of events.length ? events : [e]) {
        const p = pointAt(ev);
        const last = s.points[s.points.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) >= minStep) s.points.push(p);
      }
    } else {
      s.points[1] = pointAt(e);
    }
    scheduleRedraw();
  };

  const endStroke = (e: ReactPointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const d = draft.current;
    if (!d || d.id !== e.pointerId) return;
    draft.current = null;
    if (commit && isMeaningful(d.stroke, 4 / (disp.scale || 1))) dispatch({ type: 'add', stroke: d.stroke });
    else scheduleRedraw();
  };

  const pickColor = (value: string) => {
    if (tool === 'highlighter') setHlColor(value);
    else setPenColor(value);
  };

  const done = () => {
    const img = imgRef.current;
    if (!img || !natural) return;
    try {
      const out = fitOutputSize(natural.width, natural.height, MAX_OUTPUT_SIDE);
      const canvas = document.createElement('canvas');
      canvas.width = out.width;
      canvas.height = out.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas is not available.');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, out.width, out.height);
      const k = out.width / natural.width;
      ctx.setTransform(k, 0, 0, k, 0, 0);
      drawStrokes(ctx, history.present);
      const url = canvas.toDataURL('image/png');
      onDone({ mime: 'image/png', data: splitDataUrl(url).data, url });
    } catch (err) {
      // e.g. a cross-origin image taints the canvas
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    let handled = true;
    if (e.key === 'Escape') {
      if (draft.current) {
        draft.current = null;
        scheduleRedraw();
      } else onCancel();
    } else if (mod && key === 'z' && !e.shiftKey) dispatch({ type: 'undo' });
    else if (mod && ((key === 'z' && e.shiftKey) || key === 'y')) dispatch({ type: 'redo' });
    else if (mod && key === 'enter') done();
    else if (!mod && !e.altKey && TOOLS.some((t) => t.key === key) && !(e.target instanceof HTMLInputElement)) setTool(TOOLS.find((t) => t.key === key)!.id);
    else handled = false;
    if (handled) e.preventDefault();
    else trapTab(e);
    e.stopPropagation();
  };

  return (
    <div ref={rootRef} className="annotator" role="dialog" aria-modal="true" aria-label="Draw on image" tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="annotator-bar" role="toolbar" aria-label="Drawing tools">
        <div className="annotator-group">
          {TOOLS.map(({ id, label, key, Icon }) => (
            <button key={id} type="button" className="it-btn" aria-label={label} title={`${label} (${key.toUpperCase()})`} aria-pressed={tool === id} onClick={() => setTool(id)}>
              <Icon />
            </button>
          ))}
        </div>
        <span className="annotator-sep" aria-hidden="true" />
        <div className="annotator-group" role="group" aria-label="Color">
          {ANNOTATOR_COLORS.map((c) => (
            <button
              key={c.value}
              type="button"
              className="annotator-swatch"
              aria-label={c.name}
              title={c.name}
              aria-pressed={color === c.value}
              style={{ ['--swatch' as string]: c.value }}
              onClick={() => pickColor(c.value)}
            />
          ))}
        </div>
      </div>

      <div ref={stageRef} className="annotator-stage">
        <div className="annotator-frame" style={{ width: disp.width || undefined, height: disp.height || undefined }}>
          <img
            ref={imgRef}
            src={src}
            alt=""
            draggable={false}
            onLoad={(e) => {
              const im = e.currentTarget;
              setNatural({ width: im.naturalWidth, height: im.naturalHeight });
            }}
            onError={() => {
              setError('Could not load the image.');
            }}
          />
          <canvas
            ref={canvasRef}
            className={`tool-${tool}`}
            aria-hidden="true"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(e) => {
              endStroke(e, true);
            }}
            onPointerCancel={(e) => {
              endStroke(e, false);
            }}
            onLostPointerCapture={(e) => {
              endStroke(e, true);
            }}
          />
        </div>
      </div>

      <div className="annotator-actions">
        <button type="button" className="it-btn" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!history.past.length} onClick={() => dispatch({ type: 'undo' })}>
          <IconUndo />
        </button>
        <button type="button" className="it-btn" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!history.future.length} onClick={() => dispatch({ type: 'redo' })}>
          <IconRedo />
        </button>
        <button type="button" className="it-btn" aria-label="Clear drawing" title="Clear" disabled={!history.present.length} onClick={() => dispatch({ type: 'clear' })}>
          <IconTrash />
        </button>
        {error && (
          <span className="annotator-error" role="alert">
            {error}
          </span>
        )}
        <span className="annotator-spacer" />
        <button type="button" className="annotator-text-btn" title="Cancel (Esc)" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="annotator-text-btn primary" title="Done (Ctrl+Enter)" disabled={!natural} onClick={done}>
          <IconCheck size={15} /> Done
        </button>
      </div>
    </div>
  );
}
