import { describe, expect, it } from 'vitest';
import {
  arrowHead,
  arrowHeadLength,
  emptyHistory,
  fitInBox,
  fitOutputSize,
  historyReducer,
  isMeaningful,
  splitDataUrl,
  strokeWidthFor,
  toImageCoords,
  type Stroke,
} from '../src/entrypoints/sidepanel/ImageTools';

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('toImageCoords', () => {
  const rect = { left: 100, top: 50, width: 400, height: 200 };
  const natural = { width: 2000, height: 1000 };

  it('maps screen points to natural image pixels', () => {
    expect(toImageCoords({ x: 100, y: 50 }, rect, natural)).toEqual({ x: 0, y: 0 });
    expect(toImageCoords({ x: 300, y: 150 }, rect, natural)).toEqual({ x: 1000, y: 500 });
    expect(toImageCoords({ x: 500, y: 250 }, rect, natural)).toEqual({ x: 2000, y: 1000 });
  });

  it('clamps points outside the image', () => {
    expect(toImageCoords({ x: 0, y: 999 }, rect, natural)).toEqual({ x: 0, y: 1000 });
  });

  it('handles a zero-size display rect', () => {
    expect(toImageCoords({ x: 5, y: 5 }, { left: 0, top: 0, width: 0, height: 0 }, natural)).toEqual({ x: 0, y: 0 });
  });
});

describe('arrowHead', () => {
  it('puts both wings behind the tip, symmetric about the shaft', () => {
    const [a, b] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 4);
    expect(a.x).toBeLessThan(100);
    expect(b.x).toBeLessThan(100);
    expect(a.x).toBeCloseTo(b.x);
    expect(a.y).toBeCloseTo(-b.y);
    expect(dist(a, { x: 100, y: 0 })).toBeCloseTo(arrowHeadLength(4));
  });

  it('scales with the stroke width', () => {
    const to = { x: 0, y: 100 };
    const thin = arrowHead({ x: 0, y: 0 }, to, 3);
    const thick = arrowHead({ x: 0, y: 0 }, to, 12);
    expect(dist(thick[0], to)).toBeGreaterThan(dist(thin[0], to));
    expect(dist(thick[0], to)).toBeCloseTo(48);
  });

  it('has a minimum size for hairlines', () => {
    expect(arrowHeadLength(0.5)).toBe(8);
  });

  it('returns the tip twice for a zero-length arrow', () => {
    expect(arrowHead({ x: 5, y: 5 }, { x: 5, y: 5 }, 4)).toEqual([
      { x: 5, y: 5 },
      { x: 5, y: 5 },
    ]);
  });
});

describe('fitOutputSize', () => {
  it('keeps images within the limit as is', () => {
    expect(fitOutputSize(1920, 1080)).toEqual({ width: 1920, height: 1080, scale: 1 });
    expect(fitOutputSize(2000, 500)).toEqual({ width: 2000, height: 500, scale: 1 });
  });

  it('scales the longest side down to the limit', () => {
    expect(fitOutputSize(4000, 3000)).toEqual({ width: 2000, height: 1500, scale: 0.5 });
    const tall = fitOutputSize(1170, 2532);
    expect(tall.height).toBe(2000);
    expect(tall.width).toBe(Math.round(1170 * (2000 / 2532)));
  });

  it('honours a custom limit and never returns a zero side', () => {
    expect(fitOutputSize(1000, 1, 100)).toEqual({ width: 100, height: 1, scale: 0.1 });
  });
});

describe('fitInBox', () => {
  it('fits large images and never upscales small ones', () => {
    expect(fitInBox({ width: 2000, height: 1000 }, { width: 400, height: 400 })).toEqual({ width: 400, height: 200, scale: 0.2 });
    expect(fitInBox({ width: 100, height: 50 }, { width: 400, height: 400 })).toEqual({ width: 100, height: 50, scale: 1 });
  });

  it('is zero before anything is measured', () => {
    expect(fitInBox({ width: 100, height: 50 }, { width: 0, height: 0 }).scale).toBe(0);
  });
});

describe('strokeWidthFor', () => {
  it('makes the highlighter wide and leaves other tools at the base width', () => {
    expect(strokeWidthFor('pen', 3)).toBe(3);
    expect(strokeWidthFor('arrow', 3)).toBe(3);
    expect(strokeWidthFor('rect', 3)).toBe(3);
    expect(strokeWidthFor('highlighter', 3)).toBeGreaterThan(3 * 3);
  });
});

describe('historyReducer', () => {
  const s = (n: number): Stroke => ({ tool: 'pen', color: 'red', width: 2, points: [{ x: n, y: n }] });

  it('adds, undoes and redoes strokes', () => {
    let h = historyReducer(emptyHistory, { type: 'add', stroke: s(1) });
    h = historyReducer(h, { type: 'add', stroke: s(2) });
    expect(h.present).toEqual([s(1), s(2)]);
    h = historyReducer(h, { type: 'undo' });
    expect(h.present).toEqual([s(1)]);
    h = historyReducer(h, { type: 'redo' });
    expect(h.present).toEqual([s(1), s(2)]);
  });

  it('drops the redo stack on a new stroke', () => {
    let h = historyReducer(emptyHistory, { type: 'add', stroke: s(1) });
    h = historyReducer(h, { type: 'undo' });
    h = historyReducer(h, { type: 'add', stroke: s(3) });
    expect(h.future).toEqual([]);
    expect(historyReducer(h, { type: 'redo' })).toBe(h);
  });

  it('makes clear undoable and ignores no-ops', () => {
    expect(historyReducer(emptyHistory, { type: 'clear' })).toBe(emptyHistory);
    expect(historyReducer(emptyHistory, { type: 'undo' })).toBe(emptyHistory);
    let h = historyReducer(emptyHistory, { type: 'add', stroke: s(1) });
    h = historyReducer(h, { type: 'clear' });
    expect(h.present).toEqual([]);
    h = historyReducer(h, { type: 'undo' });
    expect(h.present).toEqual([s(1)]);
  });
});

describe('isMeaningful', () => {
  const p = (x: number, y: number) => ({ x, y });
  it('keeps any pen dot but drops tiny arrows and rectangles', () => {
    expect(isMeaningful({ tool: 'pen', color: 'r', width: 2, points: [p(0, 0)] }, 4)).toBe(true);
    expect(isMeaningful({ tool: 'arrow', color: 'r', width: 2, points: [p(0, 0), p(2, 2)] }, 4)).toBe(false);
    expect(isMeaningful({ tool: 'arrow', color: 'r', width: 2, points: [p(0, 0), p(10, 0)] }, 4)).toBe(true);
    expect(isMeaningful({ tool: 'rect', color: 'r', width: 2, points: [p(0, 0), p(50, 2)] }, 4)).toBe(false);
    expect(isMeaningful({ tool: 'rect', color: 'r', width: 2, points: [p(0, 0), p(50, 20)] }, 4)).toBe(true);
  });
});

describe('splitDataUrl', () => {
  it('splits a base64 data URL', () => {
    expect(splitDataUrl('data:image/png;base64,iVBORw0K')).toEqual({ mime: 'image/png', data: 'iVBORw0K' });
  });
  it('returns empty parts for other strings', () => {
    expect(splitDataUrl('https://example.com/a.png')).toEqual({ mime: '', data: '' });
  });
});
