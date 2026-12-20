// One hidden sampler per visible meter. The extension never supplies a PID,
// command, or script. Only the confirmed renderer's reading leaves the host.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';

export function startMemory(send) {
  if (process.platform !== 'win32') throw Error('Windows is required.');
  const dir = globalThis.__pageRemixPackaged ? path.dirname(process.execPath) : import.meta.dirname;
  const child = spawn(path.join(dir, 'MemoryMonitor.exe'), [String(process.ppid)], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  let stopped = false;
  let waiting = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    child.kill();
  }
  function failed() {
    if (stopped) return;
    stop();
    send({ type: 'memoryUnavailable' });
  }
  child.on('error', failed);
  child.on('close', failed);
  child.stdin.on('error', failed);
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    if (stopped) return;
    const match = /^(probe )?(\d+)$/.exec(line);
    if (!match) return failed();
    waiting = true;
    send({ type: match[1] ? 'memoryProbe' : 'memory', bytes: Number(match[2]) });
  });
  return {
    stop,
    next() {
      if (stopped || !waiting) return;
      waiting = false;
      child.stdin.write('next\n');
    },
  };
}
