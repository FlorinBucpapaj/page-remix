import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BusyWindow, installPanelTimers, observePanel, timePanel } from '../src/entrypoints/sidepanel/panelTiming';
import { countedFetch, pageFetchJson } from '../src/lib/page';
import { formatCount, getTraffic, recordListenUse, recordTraffic, resetTraffic } from '../src/lib/usage';
import { plus } from '../src/entrypoints/sidepanel/processUsage';

const store = vi.hoisted(() => ({} as Record<string, unknown>));
vi.mock('wxt/browser', () => ({
  browser: {
    storage: { local: {
      get: async () => structuredClone(store),
      set: async (v: object) => { Object.assign(store, structuredClone(v)); },
    } },
    scripting: {
      executeScript: async ({ func, args }: { func: (...args: unknown[]) => unknown; args: unknown[] }) =>
        [{ result: await func(...args) }],
    },
  },
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete store.usageTraffic;
});

describe('live fact-check', () => {
  it('counts AI calls per login and purpose, next to older counters, until reset', async () => {
    await recordTraffic('mods', 10);
    await Promise.all([recordListenUse('claude', 'find', 1000, 20), recordListenUse('claude', 'find', 500, 5), recordListenUse('claude', 'check', null, null), recordListenUse('codex', 'check', 9, 1)]);
    const t = await getTraffic();
    expect(t.mods).toEqual({ requests: 1, bytes: 10 });
    expect(t.listen).toEqual({
      'claude:find': { calls: 2, input: 1500, output: 25, unknown: 0 },
      'claude:check': { calls: 1, input: 0, output: 0, unknown: 1 },
      'codex:check': { calls: 1, input: 9, output: 1, unknown: 0 },
    });
    await resetTraffic();
    expect((await getTraffic()).listen).toBeUndefined();
  });

  it('adds the companion only to a known reading', () => {
    expect(plus(5, 30)).toBe(35);
    expect(plus(5, undefined)).toBe(5);
    expect(plus(null, 30)).toBeNull();
    expect([999, 1500, 26_400, 1_250_000].map(formatCount)).toEqual(['999', '1.5k', '26k', '1.3M']);
  });
});

describe('script activity', () => {
  it('merges nested, overlapping and delayed observer entries in the sample window', () => {
    const spans = new BusyWindow(100);
    spans.add(108, 173);
    spans.add(123, 135);
    spans.add(99, 115);
    spans.add(180, 190);
    expect(spans.read(200)).toBe(83);
    spans.add(180, 190);
    spans.add(195, 205);
    expect(spans.read(300)).toBe(5);
    expect(spans.read(400)).toBe(0);
  });

  it('keeps native timer IDs, arguments and receiver, measuring only while active', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('PerformanceObserver', undefined);
    const native = vi.fn(() => 31);
    const panel = { setTimeout: native, setInterval: native } as unknown as Window;
    installPanelTimers(panel);
    const callback = vi.fn(function (this: Window, n: number) {
      expect(this).toBe(panel);
      now += n;
    });
    expect(panel.setInterval(callback, 100, 10)).toBe(31);
    const [handler, delay, value] = native.mock.calls[0] as unknown as [Function, number, number];
    expect(delay).toBe(100);
    const meter = observePanel();
    try {
      handler.call(panel, value);
      await Promise.resolve();
      const pending = timePanel(async () => { now += 2; await Promise.resolve(); now += 500; });
      await pending;
      expect(meter.read(now)).toBe(12);
    } finally {
      meter.stop();
    }
    handler.call(panel, value);
    expect(callback).toHaveBeenCalledTimes(2);
    expect(meter.read(now)).toBe(0);
  });

  it('counts immediately queued work without including the delay until a later task', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('PerformanceObserver', undefined);
    let run!: () => Promise<void>;
    const panel = { setTimeout: (cb: typeof run) => { run = cb; return 1; } } as unknown as Window;
    installPanelTimers(panel);
    const meter = observePanel();
    try {
      let resume!: () => void;
      const later = new Promise<void>(resolve => { resume = resolve; });
      panel.setTimeout(async () => {
        now += 2;
        await Promise.resolve();
        now += 8;
        await later;
      });
      const pending = run();
      await Promise.resolve();
      now += 500;
      resume();
      await pending;
      expect(meter.read(now)).toBe(10);
    } finally {
      meter.stop();
    }
  });
});

describe('fetched data', () => {
  it('counts decompressed bytes for Unicode JSON and HTTP error bodies', async () => {
    vi.stubGlobal('location', new URL('https://example.org'));
    const json = JSON.stringify({ a: '\u00e9\ud83d\udc31' });
    const compressed = gzipSync(json);
    const stream = new Response(compressed).body!.pipeThrough(new DecompressionStream('gzip'));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(stream))
      .mockResolvedValueOnce(new Response('error', { status: 500 })));
    expect(await pageFetchJson('/', {})).toEqual({ status: 200, json: JSON.parse(json), bytes: 14 });
    expect(await pageFetchJson('/', {})).toMatchObject({ status: 500, bytes: 5 });
  });

  it('excludes blocked and failed fetches but includes an empty response', async () => {
    vi.stubGlobal('location', new URL('https://example.org'));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(new Response(null)));
    await countedFetch(1, 'https://elsewhere.example/', {}, 'mods');
    await countedFetch(1, '/', {}, 'mods');
    await countedFetch(1, '/', {}, 'mods');
    await recordTraffic('ai', 45);
    expect((await getTraffic()).mods).toEqual({ requests: 1, bytes: 0 });
  });

  it('preserves historical estimates, and orders concurrent writes around a reset', async () => {
    store.usageTraffic = { since: 1, ai: { requests: 1, bytes: 1 }, mods: { requests: 0, bytes: 0 } };
    await recordTraffic('ai', 50);
    expect((await getTraffic()).bodyBytes).toBeUndefined();
    expect((await getTraffic()).ai.bytes).toBe(51);
    await Promise.all([recordTraffic('ai', 100), resetTraffic(), recordTraffic('mods', 23), recordTraffic('mods', 20)]);
    expect(await getTraffic()).toMatchObject({
      bodyBytes: true, ai: { requests: 0, bytes: 0 }, mods: { requests: 2, bytes: 43 },
    });
  });
});
