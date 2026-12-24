/**
 * Voice input for the companion: runs speech-worker.mjs and turns the
 * extension's speech messages into worker requests.
 *
 * Models: Parakeet 0.6B (English) and Silero VAD, downloaded to
 * ~/.page-remix/speech when the user asks (speech-download.mjs), or the ones
 * T3 Code already downloaded for its voice input, with its filler-word cleanup
 * model. Only this speech model is supported for now.
 *
 * Engine: transcribe-cpp and onnxruntime-node, from the repo's node_modules
 * (dev install) or from the "speech" folder the packaged companion unpacks
 * next to itself on install.
 *
 * Protocol (on the same native port as everything else):
 *   -> {type:'speechStart', id}              <- {type:'speech', id, event:'ready', backend}
 *   -> {type:'speechAudio', id, pcm}         <- {type:'speech', id, event:'preview', committed, tentative, heard}
 *        pcm: base64 of 16 kHz mono little-endian Int16 samples
 *   -> {type:'speechStop', id}               <- {type:'speech', id, event:'final', text, heard}
 *   -> {type:'speechCancel', id}
 *   any failure                              <- {type:'speech', id, event:'error', code, message}
 *        code: 'model' (model files missing) | 'engine' (could not run) | 'failed'
 */
import { fork, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadSize, downloadSpeech } from './speech-download.mjs';

const PACKAGED = !!globalThis.__pageRemixPackaged;
// import.meta.url isn't available in the packaged build (and isn't needed there)
const HERE = PACKAGED ? path.dirname(process.execPath) : path.dirname(fileURLToPath(import.meta.url));
/** where node_modules with the speech engines are */
const RUNTIME = PACKAGED ? path.join(HERE, 'speech') : path.join(HERE, '..');
const T3_SPEECH = path.join(process.env.T3CODE_HOME ?? path.join(os.homedir(), '.t3'), 'userdata', 'speech');
export const OWN_SPEECH = path.join(os.homedir(), '.page-remix', 'speech');
const CLEANUP_FILES = ['cleanup_tagger_v3.int8.onnx', 'tokenizer.json', 'runtime.json'];
export const SPEECH_MODEL = {
  name: 'Parakeet 0.6B (English)',
  file: 'parakeet-unified-en-0.6b-Q8_0.gguf',
  vad: 'silero-vad-v6.2-F32.gguf',
};

function modelPaths() {
  const dirs = [process.env.PAGE_REMIX_SPEECH_DIR, OWN_SPEECH, path.join(T3_SPEECH, 'models')].filter(Boolean);
  for (const d of dirs) {
    const model = path.join(d, SPEECH_MODEL.file);
    if (fs.existsSync(model)) {
      const vad = path.join(d, SPEECH_MODEL.vad);
      return { model, vad: fs.existsSync(vad) ? vad : undefined };
    }
  }
  return null;
}

/** The filler-word cleanup model's folder, or undefined (then the extension's word list does it). */
function cleanupDir() {
  const dirs = [process.env.PAGE_REMIX_SPEECH_DIR && path.join(process.env.PAGE_REMIX_SPEECH_DIR, 'cleanup'), path.join(OWN_SPEECH, 'cleanup'), path.join(T3_SPEECH, 'cleanup', 'tagger-3')];
  return dirs.find((d) => d && CLEANUP_FILES.every((f) => fs.existsSync(path.join(d, f))));
}

/** The local claim detector's folder for live fact-check, or undefined. */
export function claimsDir() {
  const dirs = [process.env.PAGE_REMIX_SPEECH_DIR && path.join(process.env.PAGE_REMIX_SPEECH_DIR, 'claims'), path.join(OWN_SPEECH, 'claims')];
  return dirs.find((d) => d && ['claims.int8.onnx', 'tokenizer.json'].every((f) => fs.existsSync(path.join(d, f))));
}

function engineInstalled() {
  return ['transcribe-cpp', 'onnxruntime-node'].every((p) => fs.existsSync(path.join(RUNTIME, 'node_modules', p, 'package.json')));
}

/** For hello: can this computer do voice input? */
export function speechInfo() {
  const cleanup = !!cleanupDir();
  if (!engineInstalled()) return { available: false, reason: 'engine', model: SPEECH_MODEL.name, cleanup };
  if (!modelPaths()) return { available: false, reason: 'model', model: SPEECH_MODEL.name, cleanup, download: downloadSize() };
  return { available: true, model: SPEECH_MODEL.name, cleanup };
}

class Failure extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

let worker = null;
/** resolves once the model is loaded */
let ready = null;
let waiting = null;
let stderrTail = '';
// A hung native call must not block every subsequent recording.
const REQUEST_TIMEOUT_MS = 120_000;

export function request(msg) {
  return new Promise((resolve, reject) => {
    if (!worker) return reject(new Failure('engine', 'The speech engine stopped.'));
    if (waiting) return reject(new Error('The speech engine is busy.'));
    const timer = setTimeout(() => {
      if (waiting === pending) stopWorker(new Failure('engine', 'The speech engine timed out.'));
    }, REQUEST_TIMEOUT_MS);
    const pending = {
      resolve(value) { clearTimeout(timer); resolve(value); },
      reject(error) { clearTimeout(timer); reject(error); },
    };
    waiting = pending;
    const failed = (e) => {
      if (e && waiting === pending) {
        waiting = null;
        pending.reject(new Failure('engine', e.message));
      }
    };
    try {
      worker.send(msg, failed);
    } catch (e) {
      failed(e);
    }
  });
}

export function startWorker() {
  if (ready) return ready;
  const paths = modelPaths();
  if (!engineInstalled())
    return Promise.reject(new Failure('engine', 'The speech engine is missing from this companion. Install the companion again.'));
  if (!paths) return Promise.reject(new Failure('model', 'The speech model isn’t downloaded yet. Get it in Page Remix: Settings → Voice input.'));
  stderrTail = '';
  // stdout must stay closed: the host's stdout is the browser's message channel.
  const opts = { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced', windowsHide: true };
  worker = PACKAGED ? spawn(process.execPath, ['--speech-worker'], opts) : fork(path.join(HERE, 'speech-worker.mjs'), [], opts);
  const child = worker;
  worker.stderr.setEncoding('utf8');
  worker.stderr.on('data', (d) => {
    if (worker === child) stderrTail = (stderrTail + d).slice(-2000);
  });
  worker.on('message', (m) => {
    if (worker !== child) return;
    const w = waiting;
    waiting = null;
    if (!w) return;
    if (m.ok) w.resolve(m);
    else w.reject(new Failure('failed', m.error));
  });
  const failed = (reason) => {
    if (worker !== child) return;
    stopWorker(new Failure('engine', `The speech engine stopped (${reason}). ${stderrTail.trim().split('\n').slice(-2).join(' ')}`.trim()));
  };
  child.on('error', (err) => failed(err.message));
  child.on('exit', (code, signal) => failed(signal ?? code));
  child.on('disconnect', () => failed('disconnected'));
  ready = request({ kind: 'load', runtime: RUNTIME, ...paths, cleanup: cleanupDir() }).catch((e) => {
    stopWorker();
    throw new Failure('engine', `Could not load the speech model: ${e.message}`);
  });
  return ready;
}

export function stopWorker(error = new Failure('engine', 'The speech engine stopped.')) {
  const w = worker;
  worker = null;
  ready = null;
  waiting?.reject(error);
  waiting = null;
  if (w && w.exitCode === null) w.kill('SIGKILL');
}

// ------------------------------------------------------------ getting the model

/** the download that is running, if any */
let download = null;

export async function handleSpeechDownload(msg, send) {
  if (msg.type === 'speechDownloadCancel') return download?.abort();
  if (download) return;
  const mine = (download = new AbortController());
  const tell = (m) => send({ type: 'speechDownload', ...m });
  try {
    await downloadSpeech({ dir: OWN_SPEECH, signal: mine.signal, onProgress: (received, total) => tell({ event: 'progress', received, total }) });
    tell({ event: 'done', speech: speechInfo() });
  } catch (e) {
    tell(mine.signal.aborted ? { event: 'stopped' } : { event: 'error', message: String(e?.message ?? e) });
  } finally {
    download = null;
  }
}

// ------------------------------------------------------------ recordings

/** One recording at a time; every step for it runs in order. */
let current = null;
// IPC has one reply slot. Even a cancelled recording owns it until its last request settles.
let chain = Promise.resolve();
let idleTimer;
const IDLE_MS = 10 * 60_000;

function toFloat(b64) {
  const buf = Buffer.from(b64, 'base64');
  const n = buf.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}

function step(id, send, fn) {
  const rec = current;
  if (!rec || rec.id !== id || rec.finishing) return;
  chain = chain.then(async () => {
    if (rec.cancelled || rec.failed) return;
    try {
      await fn(rec);
    } catch (e) {
      rec.failed = true;
      if (!rec.cancelled) send({ type: 'speech', id, event: 'error', code: e.code ?? 'failed', message: String(e.message ?? e) });
      if (e.code === 'engine') stopWorker();
      else if (worker) await request({ kind: 'reset' }).catch(() => stopWorker());
      if (current === rec) current = null;
    }
  });
}

function keepWarm() {
  clearTimeout(idleTimer);
  // the model stays loaded for a while so the next recording starts at once
  idleTimer = setTimeout(() => {
    if (!current) stopWorker();
  }, IDLE_MS);
  idleTimer.unref?.();
}

export function handleSpeech(msg, send) {
  const id = String(msg.id ?? '');
  switch (msg.type) {
    case 'speechStart': {
      if (current) current.cancelled = true;
      current = { id, cancelled: false, finishing: false };
      keepWarm();
      step(id, send, async (rec) => {
        const info = await startWorker();
        if (rec.cancelled) return;
        await request({ kind: 'begin' });
        if (!rec.cancelled) send({ type: 'speech', id, event: 'ready', backend: info.backend });
      });
      return;
    }
    case 'speechAudio':
      step(id, send, async (rec) => {
        const r = await request({ kind: 'feed', pcm: toFloat(msg.pcm) });
        if (!rec.cancelled && r.changed) send({ type: 'speech', id, event: 'preview', committed: r.committed, tentative: r.tentative, heard: r.heard });
      });
      return;
    case 'speechStop':
      step(id, send, async (rec) => {
        const r = await request({ kind: 'finish' });
        if (rec.cancelled) return;
        send({ type: 'speech', id, event: 'final', text: r.text, heard: r.heard });
        if (current === rec) current = null;
        keepWarm();
      });
      if (current?.id === id) current.finishing = true;
      return;
    case 'speechCancel': {
      const rec = current;
      if (!rec || rec.id !== id) return;
      rec.cancelled = true;
      current = null;
      chain = chain.then(() => (worker && !rec.failed ? request({ kind: 'reset' }).catch(() => stopWorker()) : undefined));
      keepWarm();
      return;
    }
  }
}
