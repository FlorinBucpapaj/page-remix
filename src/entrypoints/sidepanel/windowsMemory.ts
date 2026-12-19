import type { Browser } from 'wxt/browser';

const MiB = 1024 * 1024;
const sizes = [3 * MiB, 0, 5 * MiB, 0];

/** Dedicated port, independent of Ask AI. No saved PID or user selection. */
export function watchWindowsMemory(
  connect: () => Browser.runtime.Port,
  publish: (bytes: number | null) => void,
  delay: number,
) {
  let port: Browser.runtime.Port | undefined;
  let buffer: ArrayBuffer | undefined;
  let step = 0;
  let verified = false;
  let stopped = false;
  let timer = setTimeout(start, delay);

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    buffer?.resize(0);
    buffer = undefined;
    port?.disconnect();
    publish(null);
  }

  function request(type: 'memoryStart' | 'memoryNext') {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(stop, type === 'memoryStart' ? 10000 : 2500);
    try { port?.postMessage({ type }); } catch { stop(); }
  }

  function start() {
    try {
      if (typeof ArrayBuffer.prototype.resize !== 'function') return stop();
      port = connect();
      port.onDisconnect.addListener(stop);
      port.onMessage.addListener(message => {
        if (stopped) return;
        const { type, bytes } = message ?? {};
        if (type === 'memoryProbe' && !verified && step < sizes.length * 2 && bytes === sizes[step % sizes.length]) {
          try {
            // Commit and decommit pages synchronously. Only the fixed local
            // sequence is allowed, including at most one retry.
            buffer ??= new ArrayBuffer(0, { maxByteLength: 5 * MiB });
            buffer.resize(bytes);
            new Uint8Array(buffer).fill(1);
            step++;
            request('memoryNext');
          } catch { stop(); }
          return;
        }
        if (type !== 'memory' || !step || step % sizes.length || !Number.isSafeInteger(bytes) || bytes <= 0) {
          return stop();
        }
        buffer = undefined;
        verified = true;
        clearTimeout(timer);
        publish(bytes);
        timer = setTimeout(() => request('memoryNext'), 2000);
      });
      request('memoryStart');
    } catch { stop(); }
  }
  return stop;
}
