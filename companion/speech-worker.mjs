#!/usr/bin/env node
/**
 * Voice input: a child process of the companion that runs the local speech
 * model (Parakeet via transcribe-cpp, with Silero VAD to skip silence).
 * Native inference runs here, not in the host, so a crash or a slow model
 * never blocks Ask AI, and killing this process frees the model's memory.
 *
 * The packaged companion runs this as `PageRemixCompanion.exe --speech-worker`
 * and loads the engines from the runtime folder it unpacked on install.
 *
 * IPC (one request at a time; every request gets one {ok, ...} reply):
 *   {kind:'load', runtime, model, vad?, cleanup?}   <- {ok, backend, streaming, vad, cleanup}
 *        runtime: the folder whose node_modules hold transcribe-cpp (and onnxruntime-node)
 *        cleanup: the filler-word model's folder (see cleanup.mjs)
 *   {kind:'begin'}                     <- {ok}
 *   {kind:'feed', pcm: Float32Array}   <- {ok, committed, tentative, heard}
 *   {kind:'finish'}                    <- {ok, text, raw, heard}   text: cleaned up, raw: as heard
 *   {kind:'reset'}                     <- {ok}
 * Live fact-check listens to several videos at once. The model takes one job at a
 * time, so each video is cut into phrases at pauses, and phrases are transcribed in turn:
 *   {kind:'phraseOpen', sid}               <- {ok}
 *   {kind:'phraseFeed', sid, pcm, flush?}  <- {ok, phrases: [text]}   flush: finish the current phrase now
 *   {kind:'phraseClose', sid}              <- {ok}
 *   {kind:'claims', dir, texts}            <- {ok, chances: [0..1]}   the local claim detector (claims.mjs), loaded on first use
 * Audio is 16 kHz mono float32.
 */
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { loadClaims } from './claims.mjs';
import { loadCleanup } from './cleanup.mjs';

const FRAME = 512; // Silero frame: 32 ms at 16 kHz
const START_FRAMES = 2; // 64 ms of speech starts an utterance
const PRE_ROLL = 14; // ~450 ms kept from before speech started
const HANGOVER = 52; // ~1.65 s of silence kept after speech (streaming models need the context)
// Silero's probability above which a frame counts as speech, both to start and to
// keep going. 0.3 as in T3 Code: higher values drop quiet speech.
const SPEECH_P = 0.3;

let runtime;
let speech;
let model;
let cleanup;
let vadModel;
let vad;
let threads;
let lowLatency;
let session;
let stream;
/** videos being listened to, by id */
const videos = new Map();
/** per recording */
let gate;
let heard = false;

/**
 * Silence gate: VAD scores each 512-sample frame; only speech (plus a short
 * pre-roll and hangover) reaches the model. `pending` holds frames not yet
 * decided (waiting for a score or kept as pre-roll).
 */
function newGate(enabled) {
  return { enabled, pending: [], pre: [], onset: 0, speaking: false, quiet: 0, tail: new Float32Array(0) };
}

function frames(g, pcm) {
  // split into whole frames; keep the remainder for the next chunk
  const all = new Float32Array(g.tail.length + pcm.length);
  all.set(g.tail);
  all.set(pcm, g.tail.length);
  const n = Math.floor(all.length / FRAME);
  g.tail = all.slice(n * FRAME);
  const out = [];
  for (let i = 0; i < n; i++) out.push(all.subarray(i * FRAME, (i + 1) * FRAME));
  return out;
}

/** Decides scored frames: returns the audio to send to the model now. */
function pass(g, probs) {
  const send = [];
  for (const p of probs) {
    const f = g.pending.shift();
    if (!f) break;
    if (!g.speaking) {
      g.onset = p > SPEECH_P ? g.onset + 1 : 0;
      g.pre.push(f);
      if (g.onset >= START_FRAMES) {
        g.speaking = true;
        heard = true;
        g.quiet = 0;
        send.push(...g.pre.splice(-PRE_ROLL - START_FRAMES));
        g.pre = [];
      } else if (g.pre.length > PRE_ROLL + START_FRAMES) g.pre.shift();
    } else {
      send.push(f);
      g.quiet = p > SPEECH_P ? 0 : g.quiet + 1;
      if (g.quiet >= HANGOVER) {
        g.speaking = false;
        g.onset = 0;
        g.pre = [];
      }
    }
  }
  return send;
}

function join(chunks) {
  const len = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Float32Array(len);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

function resetAsr() {
  try {
    stream?.reset();
  } catch {}
  try {
    session?.dispose();
  } catch {}
  gate = stream = session = undefined;
}

async function load(msg) {
  runtime = msg.runtime;
  // the engines live in a runtime folder (the repo, or the packaged companion's install folder)
  const req = createRequire(path.join(msg.runtime, 'package.json'));
  speech = req(path.join(msg.runtime, 'node_modules', 'transcribe-cpp', 'dist', 'index.js'));
  const { TranscribeModel } = speech;
  try {
    model = await TranscribeModel.load(msg.model, { backend: 'auto' });
  } catch {
    // a GPU driver problem shouldn't stop voice input: try the CPU
    model = await TranscribeModel.load(msg.model, { backend: 'cpu' });
  }
  const n = os.availableParallelism();
  threads = { nThreads: Math.min(n, Math.max(2, Math.floor(n / 2))) };
  // Same choice as T3 Code: a smaller window finalizes sooner but costs several times
  // the compute, which only a dedicated GPU absorbs.
  const buffered = { kind: 'parakeet_buffered', chunkMs: 560, rightMs: 560 };
  lowLatency = model.device?.deviceType === 'gpu' && model.capabilities.supportsStreaming && model.accepts?.(buffered) ? buffered : undefined;
  if (msg.vad) {
    try {
      vadModel = await TranscribeModel.load(msg.vad, { backend: 'cpu' });
      vad = vadModel.createVadSession({ nThreads: 1 });
    } catch (e) {
      console.warn('Silero VAD unavailable; sending all audio to the model.', e?.message ?? e);
      vad = vadModel = undefined;
    }
  }
  if (msg.cleanup) {
    try {
      cleanup = await loadCleanup(msg.cleanup, req(path.join(msg.runtime, 'node_modules', 'onnxruntime-node')));
    } catch (e) {
      console.warn('Cleanup model unavailable; filler words are removed by the extension only.', e?.message ?? e);
      cleanup = undefined;
    }
  }
  return { backend: model.backend, streaming: model.capabilities.supportsStreaming, vad: !!vad, cleanup: !!cleanup };
}

async function begin() {
  resetAsr();
  heard = !vad; // without VAD we can't tell silence apart
  gate = newGate(!!vad);
  if (vad) await vad.streamReset();
  session = model.createSession(threads);
  stream = await session.stream(lowLatency ? { family: lowLatency } : {});
  return {};
}

async function toModel(chunks) {
  let changed = false;
  for (const pcm of chunks) {
    if (!pcm.length) continue;
    const u = await stream.feed(pcm);
    changed ||= u.committedChanged || u.tentativeChanged;
  }
  return changed;
}

async function feed(pcm) {
  if (!stream) throw new Error('No recording in progress.');
  let send;
  if (gate.enabled) {
    const fr = frames(gate, pcm);
    gate.pending.push(...fr);
    if (!fr.length) return { changed: false };
    const r = await vad.streamFeed(join(fr));
    send = pass(gate, r.probs);
  } else send = [pcm];
  if (!send.length || !(await toModel([join(send)]))) return { changed: false };
  return { changed: true, committed: stream.text.committed, tentative: stream.text.tentative, heard };
}

async function finish() {
  if (!stream) throw new Error('No recording in progress.');
  if (gate.enabled) {
    let send = [];
    if (gate.tail.length) {
      // the last partial frame, padded with silence
      const last = new Float32Array(FRAME);
      last.set(gate.tail);
      gate.tail = new Float32Array(0);
      gate.pending.push(last);
      send = pass(gate, (await vad.streamFeed(last)).probs);
    }
    send = send.concat(pass(gate, (await vad.streamFlush()).probs));
    // speech that was just starting when you stopped still counts
    if (!gate.speaking && gate.onset > 0 && gate.pre?.length) {
      heard = true;
      send = send.concat(gate.pre);
    }
    await toModel([join(send)]);
  }
  let raw = '';
  if (heard) {
    await stream.finalize();
    raw = stream.text.full.trim();
  }
  resetAsr();
  let text = raw;
  if (raw && cleanup) {
    try {
      text = await cleanup.clean(raw);
    } catch (e) {
      console.warn('Cleanup failed; keeping the transcript as heard.', e?.message ?? e);
    }
  }
  return { text, raw, heard };
}

// ------------------------------------------------------------ phrases (live fact-check)

const SECOND = 16000 / FRAME; // frames per second
const PHRASE_PRE = 8; // ~250 ms kept from before speech
const PHRASE_PAUSE = Math.round(0.5 * SECOND); // a pause this long ends a phrase
const LONG_PHRASE = 3.5 * SECOND; // from here on a short pause is enough
const LONG_PAUSE = Math.round(0.3 * SECOND);
const MAX_PHRASE = 20 * SECOND; // no pause at all: cut at the quietest recent moment
const MIN_SPEECH = 6; // under ~200 ms of speech is a click or a cough

async function phraseOpen(sid) {
  phraseClose(sid);
  if (!vadModel) throw new Error('The speech detection model is missing.');
  const v = vadModel.createVadSession({ nThreads: 1 });
  await v.streamReset();
  videos.set(sid, { vad: v, tail: new Float32Array(0), unscored: [], frames: [], probs: [], speaking: false, quiet: 0 });
  return {};
}

function phraseClose(sid) {
  const s = videos.get(sid);
  videos.delete(sid);
  try {
    s?.vad.dispose();
  } catch {}
  return {};
}

/** Takes the next scored frame; returns the audio of a phrase when one just ended. */
function phraseStep(s, frame, p) {
  s.frames.push(frame);
  s.probs.push(p);
  if (!s.speaking) {
    if (p > SPEECH_P) {
      s.speaking = true;
      s.quiet = 0;
    } else if (s.frames.length > PHRASE_PRE) {
      s.frames.shift();
      s.probs.shift();
    }
    return null;
  }
  s.quiet = p > SPEECH_P ? 0 : s.quiet + 1;
  const n = s.frames.length;
  if (s.quiet >= PHRASE_PAUSE || (n >= LONG_PHRASE && s.quiet >= LONG_PAUSE)) return phraseCut(s, n);
  if (n < MAX_PHRASE) return null;
  let at = n - 1;
  for (let i = n - 2 * SECOND; i < n; i++) if (s.probs[Math.floor(i)] < s.probs[at]) at = Math.floor(i);
  return phraseCut(s, at + 1, true);
}

function phraseCut(s, at, more = false) {
  const spoken = s.probs.slice(0, at).filter((p) => p > SPEECH_P).length;
  const audio = s.frames.splice(0, at);
  s.probs.splice(0, at);
  s.speaking = more;
  s.quiet = 0;
  return spoken >= MIN_SPEECH ? join(audio) : null;
}

async function phraseFeed({ sid, pcm, flush }) {
  const s = videos.get(sid);
  if (!s) throw new Error('Not listening to this video.');
  const done = [];
  const whole = frames(s, pcm);
  if (whole.length) {
    s.unscored.push(...whole);
    for (const p of (await s.vad.streamFeed(join(whole))).probs) {
      const f = s.unscored.shift();
      const phrase = f && phraseStep(s, f, p);
      if (phrase) done.push(phrase);
    }
  }
  if (flush && s.speaking) {
    const phrase = phraseCut(s, s.frames.length);
    if (phrase) done.push(phrase);
  }
  const phrases = [];
  for (const audio of done) {
    const once = model.createSession(threads);
    try {
      const text = (await once.run(audio)).text.trim();
      if (text) phrases.push(text);
    } finally {
      once.dispose();
    }
  }
  return { phrases };
}

let claims;
async function claimChances({ dir, texts }) {
  claims ??= loadClaims(dir, createRequire(path.join(runtime, 'package.json'))(path.join(runtime, 'node_modules', 'onnxruntime-node')));
  try {
    return { chances: await (await claims)(texts) };
  } catch (e) {
    claims = undefined;
    throw e;
  }
}

export function startSpeechWorker() {
  process.on('message', async (msg) => {
    try {
      let r;
      if (msg.kind === 'load') r = await load(msg);
      else if (msg.kind === 'begin') r = await begin();
      else if (msg.kind === 'feed') r = await feed(msg.pcm);
      else if (msg.kind === 'finish') r = await finish();
      else if (msg.kind === 'phraseOpen') r = await phraseOpen(msg.sid);
      else if (msg.kind === 'phraseFeed') r = await phraseFeed(msg);
      else if (msg.kind === 'phraseClose') r = phraseClose(msg.sid);
      else if (msg.kind === 'claims') r = await claimChances(msg);
      else if (msg.kind === 'reset') {
        resetAsr();
        r = {};
      } else throw new Error(`Unknown request ${msg.kind}`);
      process.send({ ok: true, ...r });
    } catch (e) {
      process.send({ ok: false, error: String(e?.message ?? e), name: e?.constructor?.name });
    }
  });
  // Tearing down while native inference runs can crash, so leave without it (as T3 Code does).
  process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
}

// Run directly (dev). The packaged companion calls startSpeechWorker itself.
if (!globalThis.__pageRemixPackaged) startSpeechWorker();
