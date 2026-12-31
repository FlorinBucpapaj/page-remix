/**
 * Local decision model for live fact-check: an open model that answers typed
 * yes/no questions with probabilities, like TypeSafe's Jev, but on this
 * computer. It is served by llama.cpp's llama-server, which understands the
 * same /v1/systemone requests.
 *
 * The server runs only while videos are being listened to. It listens on this
 * computer only (127.0.0.1), on a random port, and refuses requests without a
 * random key made for each start.
 *
 * Folder ~/.page-remix/decision: `llama/llama-server.exe` and one `*.gguf`.
 *
 * Models that llama-server can't serve by itself (their own prompt or answer code) can run in a
 * worker of the user's instead. An optional worker.json in the same folder describes it, and is
 * used instead of the GGUF while everything it names is there:
 *   {"name": "…", "command": ["python.exe", "worker.py", …], "cwd": "…", "needs": ["weights.gguf"],
 *    "preferred": true, "claimCutoff": 0.88}
 *     preferred: find claims with it unless the user picked a detector; claimCutoff: see DECISION_CLAIM
 * The worker talks JSON lines and must exit when its input closes:
 *   <- {"event":"ready"}   -> {state, questions}   <- {"event":"result","result":{"answers":{…}}}
 *   <- {"event":"error","message":"…"}   before ready: it could not start; later: this request failed
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const HOME = process.env.PAGE_REMIX_DECISION_DIR ?? path.join(os.homedir(), '.page-remix', 'decision');
/** Plenty for one batch of sentences. Left alone, the server reserves memory for the longest text the model can read: 7 GB instead of 4. */
const CONTEXT = 8192;
/** The model reads each question with the whole transcript part in one go, so this must hold both. */
const BATCH = 2048;
const START_MS = 60_000;
/** A worker may load Python and check its files first. */
const WORKER_START_MS = 180_000;
const ASK_MS = 60_000;
const IDLE_MS = 5 * 60_000;

function files() {
  try {
    const server = path.join(HOME, 'llama', process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
    const model = fs.readdirSync(HOME).find((f) => f.endsWith('.gguf'));
    return model && fs.existsSync(server) ? { server, model: path.join(HOME, model) } : null;
  } catch {
    return null;
  }
}

/** worker.json, or null when there is none, it can't be used or something it names is missing. */
function workerConfig() {
  try {
    const w = JSON.parse(fs.readFileSync(path.join(HOME, 'worker.json'), 'utf8'));
    const texts = (a) => Array.isArray(a) && a.every((s) => typeof s === 'string');
    if (typeof w.name !== 'string' || !w.name || !texts(w.command) || !w.command.length || !texts(w.needs ?? [])) return null;
    const named = [...w.command.filter((a) => path.isAbsolute(a)), ...(w.needs ?? []), ...(w.cwd ? [w.cwd] : [])];
    return named.every((f) => fs.existsSync(f)) ? w : null;
  } catch {
    return null;
  }
}

/** The installed model: {name, preferred, claimCutoff?}, or null. */
export function decisionInfo() {
  const w = workerConfig();
  if (w) {
    const cutoff = w.claimCutoff > 0 && w.claimCutoff < 1 ? { claimCutoff: w.claimCutoff } : {};
    return { name: w.name.slice(0, 80), preferred: w.preferred === true, ...cutoff };
  }
  const f = files();
  return f && { name: path.basename(f.model, '.gguf'), preferred: false };
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** resolves to {ask} once the model is loaded */
let running = null;
let child = null;
let idle;

/** ASCII only: Python reads its input in the Windows code page, not in UTF-8. */
const asciiJson = (v) => JSON.stringify(v).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

function startWorker(w) {
  return new Promise((resolve, reject) => {
    const c = spawn(w.command[0], w.command.slice(1), { cwd: w.cwd || undefined, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    child = c;
    /** the request being answered: {resolve, reject} */
    let asked = null;
    /** answers carry no id, so there is one request at a time */
    let chain = Promise.resolve();
    const gone = (message) => {
      clearTimeout(timer);
      if (child === c) {
        child = null;
        running = null;
      }
      const e = new Error(message.slice(0, 300));
      reject(e);
      asked?.reject(e);
      asked = null;
    };
    const timer = setTimeout(() => {
      gone('The local decision model took too long to start.');
      end(c);
    }, WORKER_START_MS);
    const one = (request) =>
      new Promise((ok, no) => {
        if (child !== c) return no(new Error('The local decision model stopped.'));
        // an answer that comes too late would be taken for the next one's
        const late = setTimeout(() => {
          gone('The local decision model took too long to answer.');
          end(c);
        }, ASK_MS);
        const settle = (fn) => (v) => {
          clearTimeout(late);
          asked = null;
          fn(v);
        };
        asked = { resolve: settle(ok), reject: settle(no) };
        c.stdin.write(`${asciiJson(request)}\n`);
      });
    const ask = (request) => {
      const p = chain.then(() => one(request));
      chain = p.catch(() => {});
      return p;
    };
    let ready = false;
    c.on('error', (e) => gone(`The local decision model did not start. ${e.message}`));
    c.on('exit', () => gone('The local decision model stopped.'));
    c.stdin.on('error', () => {}); // it exited: reported above
    createInterface({ input: c.stdout }).on('line', (line) => {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m?.event === 'ready') {
        ready = true;
        clearTimeout(timer);
        resolve({ ask });
      } else if (m?.event === 'result') asked?.resolve(m.result?.answers);
      else if (m?.event === 'error') {
        const message = String(m.message || 'The local decision model failed.');
        if (ready && !m.fatal) asked?.reject(new Error(message.slice(0, 300)));
        else {
          gone(message);
          end(c);
        }
      }
    });
  });
}

/** Closing its input lets a worker free the graphics card itself; the rest is for one that hangs, and for llama-server. */
function end(c) {
  c?.stdin?.end();
  c?.kill();
}

async function start() {
  const w = workerConfig();
  if (w) return startWorker(w);
  const f = files();
  if (!f) throw new Error('The local decision model isn’t installed. Choose another detector in the mod’s settings.');
  const port = await freePort();
  const key = randomBytes(24).toString('hex');
  const c = spawn(f.server, ['-m', f.model, '--host', '127.0.0.1', '--port', String(port), '-ngl', '99', '-c', String(CONTEXT), '-b', String(BATCH), '-ub', String(BATCH), '--no-webui', '--offline'], {
    // the key goes in the environment: other programs can read command lines
    env: { ...process.env, LLAMA_API_KEY: key },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  child = c;
  let log = '';
  let exited = false;
  c.stderr.setEncoding('utf8').on('data', (d) => (log = (log + d).slice(-4000)));
  const gone = () => {
    exited = true;
    if (child === c) {
      child = null;
      running = null;
    }
  };
  c.on('error', gone);
  c.on('exit', gone);
  const url = `http://127.0.0.1:${port}`;
  const end = Date.now() + START_MS;
  while (!exited && Date.now() < end) {
    const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) }).catch(() => null);
    if (r?.ok) return { ask: (request) => askServer(url, key, request) };
    await new Promise((ok) => setTimeout(ok, 200));
  }
  const why = log.split('\n').filter((l) => /error|failed|memory/i.test(l)).pop() ?? '';
  c.kill();
  throw new Error(`The local decision model did not start. ${why}`.trim().slice(0, 300));
}

/** Loads the model now, so the first sentences don't wait for it. */
export function warmDecision() {
  running ??= start().catch((e) => {
    running = null;
    throw e;
  });
  clearTimeout(idle);
  // the model gives its memory back when no video needs it any more
  idle = setTimeout(stopDecision, IDLE_MS);
  idle.unref?.();
  return running;
}

/** @param request {state, questions}, as for TypeSafe  @returns {Promise<object>} answers by question id */
export async function askDecision(request) {
  return (await warmDecision()).ask(request);
}

async function askServer(url, key, request) {
  const res = await fetch(`${url}/v1/systemone`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(ASK_MS),
  });
  if (!res.ok) throw new Error(`The local decision model answered with an error (${res.status}).`);
  return (await res.json()).answers;
}

export function stopDecision() {
  clearTimeout(idle);
  const c = child;
  child = null;
  running = null;
  end(c);
}
