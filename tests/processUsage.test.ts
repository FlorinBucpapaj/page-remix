import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryMeter, ownProcess, watchProcess } from '../src/entrypoints/sidepanel/processUsage';

const worker = 'chrome-extension://remix/background.js';
const row = {
  type: 'extension', cpu: 0.38, privateMemory: 61_440_000,
  tasks: [{ title: 'Service Worker: ' + worker }, { title: 'Extension: Page Remix' }],
};
const twitch = { type: 'renderer', cpu: 42, privateMemory: 600_000_000, tasks: [{title: 'Twitch'}] };

afterEach(() => { vi.restoreAllMocks(); });
describe('Chrome Task Manager readings', () => {
  it('shows the selected memory scope without adding an allowance or double counting the heap', () => {
    expect(memoryMeter(42_700_800, 5_619_906)).toMatchObject({ label: 'Private RAM', bytes: 42_700_800 });
    expect(memoryMeter(null, 5_619_906)).toMatchObject({ label: 'JS heap', bytes: 5_619_906 });
    expect(memoryMeter(null, null).bytes).toBeNull();
  });
  it('identifies our extension by worker URL even with localized labels and ignores Twitch and lookalikes', () => {
    const rows = {
      1: twitch, 2: { ...row, tasks: [{ title: 'Extension: Page Remix' }] },
      3: { ...row, tasks: [{ title: 'Hintergrund: ' + worker }] },
    };
    expect(ownProcess(rows, worker)).toEqual({cpu:0.38, memory:61_440_000});
    expect(ownProcess({...rows, 4:row}, worker)).toBeNull();
    expect(ownProcess({1:{ ...twitch, tasks:row.tasks }}, worker)).toBeNull();
  });

  it('allows multi-core usage and zero, falling back independently on missing or invalid fields', () => {
    expect(ownProcess({1:{...row, cpu:130, privateMemory:-1}}, worker)).toEqual({cpu:130, memory:null});
    expect(ownProcess({1:{...row, cpu:0}}, worker)?.cpu).toBe(0);
    expect(ownProcess({1:{...row, cpu:NaN}}, worker)).toEqual({cpu:null, memory:row.privateMemory});
  });

  it('stops using stale measurements and releases the listener when hidden', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    const feed = { addListener:vi.fn(), removeListener:vi.fn() };
    const publish = vi.fn();
    const monitor = watchProcess({onUpdatedWithMemory:feed},worker,true,publish)!;
    const receive = feed.addListener.mock.calls[0][0];
    expect(monitor.read()).toBeNull();
    receive({1:row});
    expect(publish).toHaveBeenCalledWith({cpu:0.38, memory:61_440_000});
    expect(monitor.read()?.memory).toBe(row.privateMemory);
    clock.mockReturnValue(4000);
    expect(monitor.read()).toBeNull();
    receive({1:row});
    receive({2:twitch});
    expect(monitor.read()).toBeNull();
    monitor.stop();
    publish.mockClear();
    receive({1:row});
    expect(publish).not.toHaveBeenCalled();
    expect(feed.removeListener).toHaveBeenCalledWith(receive);
  });

  it('uses the lighter CPU feed for CPU alone and tolerates unavailable or revoked access', () => {
    const cpu = { addListener:vi.fn(), removeListener:vi.fn() };
    const memory = { addListener:vi.fn(), removeListener:vi.fn() };
    watchProcess({onUpdated:cpu,onUpdatedWithMemory:memory},worker,false,vi.fn())?.stop();
    expect(cpu.addListener).toHaveBeenCalledOnce();
    expect(memory.addListener).not.toHaveBeenCalled();
    expect(watchProcess(undefined,worker,true,vi.fn())).toBeNull();
    cpu.addListener.mockImplementation(()=>{throw Error('revoked');});
    expect(watchProcess({onUpdated:cpu},worker,false,vi.fn())).toBeNull();
  });
});
