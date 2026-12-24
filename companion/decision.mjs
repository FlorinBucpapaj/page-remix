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
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const HOME = process.env.PAGE_REMIX_DECISION_DIR ?? path.join(os.homedir(), '.page-remix', 'decision');
/** Plenty for one batch of sentences. Left alone, the server reserves memory for the longest text the model can read: 7 GB instead of 4. */
const CONTEXT = 8192;
/** The model reads each question with the whole transcript part in one go, so this must hold both. */
const BATCH = 2048;
const START_MS = 60_000;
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

/** The installed model's name (its file name), or null. */
export function decisionModel() {
  const f = files();
  return f && path.basename(f.model, '.gguf');
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** resolves to {child, url, key} once the model is loaded */
let running = null;
let child = null;
let idle;

async function start() {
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
    if (r?.ok) return { child: c, url, key };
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
  const s = await warmDecision();
  const res = await fetch(`${s.url}/v1/systemone`, {
    method: 'POST',
    headers: { authorization: `Bearer ${s.key}`, 'content-type': 'application/json' },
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
  c?.kill();
}
