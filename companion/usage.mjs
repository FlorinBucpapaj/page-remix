// What this host and everything it started use together: for live fact-check that is
// the speech model, a local AI and the Claude or Codex runs. Windows only.
//   -> {type:'usage'}   <- {type:'usage', cpu, memory, gpu, gpuMemory}
//        cpu: percent of one core since the last reading; memory, gpuMemory: bytes;
//        gpu: percent of the busiest engine; gpu and gpuMemory are null without GPU counters
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';

/** Nobody is looking any more: stop measuring. */
const IDLE_MS = 8000;

/** "tree <cpu> <memory> <gpu or -> <gpu memory or ->", or null */
export function readTree(line) {
  const m = /^tree (\d+(?:\.\d+)?) (\d+) (\d+(?:\.\d+)?|-) (\d+|-)$/.exec(line.trim());
  const n = (s) => (s === '-' ? null : Number(s));
  return m && { cpu: Number(m[1]), memory: Number(m[2]), gpu: n(m[3]), gpuMemory: n(m[4]) };
}

export function createUsage(send) {
  let child = null;
  /** an older or missing helper: don't start it again and again */
  let broken = process.platform !== 'win32';
  let waiting = false;
  let timer;
  function stop() {
    clearTimeout(timer);
    const c = child;
    child = null;
    c?.kill();
  }
  function start() {
    const dir = globalThis.__pageRemixPackaged ? path.dirname(process.execPath) : import.meta.dirname;
    const c = spawn(path.join(dir, 'MemoryMonitor.exe'), ['tree', String(process.pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child = c;
    waiting = true;
    const failed = () => {
      if (child !== c) return;
      broken = true;
      stop();
    };
    c.on('error', failed);
    c.on('close', failed);
    c.stdin.on('error', failed);
    createInterface({ input: c.stdout }).on('line', (line) => {
      if (child !== c) return;
      const reading = readTree(line);
      if (!reading) return failed();
      waiting = false;
      send({ type: 'usage', ...reading });
    });
  }
  return {
    stop,
    /** Asks for one reading. The next request must come within a few seconds. */
    read() {
      if (broken) return;
      clearTimeout(timer);
      timer = setTimeout(stop, IDLE_MS);
      timer.unref?.();
      if (!child) start();
      else if (!waiting) {
        waiting = true;
        child.stdin.write('next\n');
      }
    },
  };
}
