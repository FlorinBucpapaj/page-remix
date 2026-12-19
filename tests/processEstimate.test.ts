import { afterEach, describe, expect, it, vi } from 'vitest';
import { BusyWindow } from '../src/entrypoints/sidepanel/panelTiming';
import { estimateCPU, supportsEstimate } from '../src/entrypoints/sidepanel/processEstimate';

afterEach(() => vi.unstubAllGlobals());

describe('process estimates', () => {
  it('uses the calibration only on Windows Chromium', () => {
    expect(supportsEstimate('Windows NT 10.0 Chrome/158.0')).toBe(true);
    expect(supportsEstimate('Windows NT 10.0 Firefox/155')).toBe(false);
    expect(supportsEstimate('Linux Chrome/158.0')).toBe(false);
  });

  it('leaves missing readings empty, including the first CPU sample', () => {
    expect(estimateCPU(null, null, 0, 1000)).toBeNull();
    expect(estimateCPU(0, 0, 1, 0)).toBeNull();
  });

  it('scales polling and rendering costs by elapsed time and preserves changing workload', () => {
    expect(estimateCPU(1, 0.5, 3, 2000)).toBeCloseTo(1.95);
    expect(estimateCPU(10, 0.5, 3, 4000)).toBeCloseTo(10.725);
    expect(estimateCPU(99, 3, 40, 1000)).toBe(103);
  });

  it('bounds delayed paint events and removes time already attributed to scripts', () => {
    const spans = new BusyWindow(10);
    spans.addPaint(1, 14);
    spans.add(12, 21);
    spans.addPaint(19, 200);
    spans.addPaint(20, 24);
    expect(spans.read(220)).toBe(9);
    expect(spans.lastPaintMs).toBe(16);
    spans.read(230);
    expect(spans.lastPaintMs).toBe(0);
  });

  it('schedules at most one probe per frame and cancels it on stop', () => {
    const request = vi.fn(() => 45);
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', request);
    vi.stubGlobal('cancelAnimationFrame', cancel);
    const spans = new BusyWindow(0);
    spans.paint();
    expect(request).not.toHaveBeenCalled();
    spans.samplePaint = true;
    spans.paint();
    spans.paint();
    expect(request).toHaveBeenCalledOnce();
    spans.stop();
    expect(cancel).toHaveBeenCalledWith(45);
  });
});
