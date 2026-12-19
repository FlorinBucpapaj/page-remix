import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Browser } from 'wxt/browser';
import { watchWindowsMemory } from '../src/entrypoints/sidepanel/windowsMemory';
import { memoryMeter } from '../src/entrypoints/sidepanel/processUsage';

function session(delay = 0) {
  vi.useFakeTimers();
  const messages = vi.fn();
  const disconnects = vi.fn();
  const postMessage = vi.fn();
  const disconnect = vi.fn();
  const connect = vi.fn(() => ({
    onMessage: { addListener: messages },
    onDisconnect: { addListener: disconnects },
    postMessage, disconnect,
  }) as unknown as Browser.runtime.Port);
  const publish = vi.fn();
  const stop = watchWindowsMemory(connect, publish, delay);
  vi.advanceTimersByTime(0);
  const send = (type: string, bytes?: number) => messages.mock.calls[0][0]({ type, bytes });
  const probe = () => [3,0,5,0].forEach(n => send('memoryProbe', n * 1048576));
  return { stop, connect, publish, send, probe, postMessage, disconnect, closed: () => disconnects.mock.calls[0][0]() };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('automatic Windows memory', () => {
  it('prefers Chrome, then the companion, then only the reported heap', () => {
    expect(memoryMeter(80, 7, 60)).toMatchObject({ source:'chrome', bytes:80 });
    expect(memoryMeter(null, 7, 60)).toMatchObject({ source:'windows', bytes:60 });
    expect(memoryMeter(null, 7, null)).toMatchObject({ source:'heap', bytes:7 });
  });

  it('cancels startup when the Chrome feed arrives', () => {
    const s = session(3500);
    s.stop();
    vi.advanceTimersByTime(5000);
    expect(s.connect).not.toHaveBeenCalled();
  });

  it('allows one retry, reads after release, polls the same port, and expires stalled readings', () => {
    const s = session();
    expect(s.postMessage).toHaveBeenCalledWith({ type:'memoryStart' });
    s.probe();
    s.probe();
    expect(s.publish).not.toHaveBeenCalled();
    s.send('memory', 60_000_000);
    expect(s.publish).toHaveBeenLastCalledWith(60_000_000);
    vi.advanceTimersByTime(2000);
    expect(s.postMessage).toHaveBeenCalledTimes(10);
    expect(s.postMessage).toHaveBeenLastCalledWith({ type:'memoryNext' });
    s.send('memory', 64_000_000);
    expect(s.publish).toHaveBeenLastCalledWith(64_000_000);
    vi.advanceTimersByTime(4500);
    expect(s.publish).toHaveBeenLastCalledWith(null);
    expect(s.connect).toHaveBeenCalledOnce();
    expect(s.disconnect).toHaveBeenCalledOnce();
    s.send('memory', 80_000_000);
    expect(s.publish).toHaveBeenLastCalledWith(null);
  });

  it('releases the temporary buffer on disconnect during matching', () => {
    const s = session();
    const resize = vi.spyOn(ArrayBuffer.prototype, 'resize');
    s.send('memoryProbe', 3145728);
    s.closed();
    expect(resize).toHaveBeenLastCalledWith(0);
    expect(s.publish).toHaveBeenCalledWith(null);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['error', 'memoryUnavailable', 'memory', 'memoryProbe'])('rejects unexpected %s responses', type => {
    const s = session();
    s.send(type, 200_000_000);
    expect(s.disconnect).toHaveBeenCalledOnce();
    expect(s.publish).toHaveBeenCalledWith(null);
    expect(s.postMessage).toHaveBeenCalledOnce();
  });

  it('handles an unavailable host without retrying continuously', () => {
    const s = session();
    s.closed();
    vi.advanceTimersByTime(60000);
    expect(s.connect).toHaveBeenCalledOnce();
    expect(s.publish).toHaveBeenCalledWith(null);
  });
});
