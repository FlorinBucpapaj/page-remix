/**
 * Downloads the speech model for voice input and Live fact-check, when the
 * user asks for it in the extension. The files come from Hugging Face, at
 * fixed versions, and are only used if their SHA-256 matches.
 *
 * An interrupted download continues where it stopped: a file is `<name>.part`
 * until it is complete and checked.
 *
 * Models: Parakeet Unified English 0.6B by NVIDIA (CC BY 4.0) and Silero VAD
 * (MIT), both converted for transcribe.cpp by handy-computer.
 *
 * Protocol:
 *   -> {type:'speechDownload'}         <- {type:'speechDownload', event:'progress', received, total}
 *                                      <- {type:'speechDownload', event:'done', speech}
 *                                      <- {type:'speechDownload', event:'stopped'} or {…, event:'error', message}
 *   -> {type:'speechDownloadCancel'}
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const HF = 'https://huggingface.co/handy-computer';
/** The speech model comes last: once it is there, everything is. */
export const SPEECH_FILES = [
  {
    name: 'silero-vad-v6.2-F32.gguf',
    url: `${HF}/silero-vad-v6.2-gguf/resolve/97bbd75179f535e4708bccdf61e9278b8b60dfc7/silero-vad-v6.2-F32.gguf`,
    size: 1241056,
    sha256: '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6',
  },
  {
    name: 'parakeet-unified-en-0.6b-Q8_0.gguf',
    url: `${HF}/parakeet-unified-en-0.6b-gguf/resolve/7e948f21b7bdbac698d3318db9d350f1096f3b6c/parakeet-unified-en-0.6b-Q8_0.gguf`,
    size: 731357568,
    sha256: '4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795',
  },
];
export const downloadSize = (files = SPEECH_FILES) => files.reduce((n, f) => n + f.size, 0);

const LOCK = 'download.lock';
const LOCK_STALE_MS = 2 * 60_000;
const PROGRESS_MS = 300;
/** no data for this long: give up (the part is kept) */
const STALL_MS = 60_000;
const SPARE_BYTES = 200 * 1024 * 1024;

const sizeOf = (file) => {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
};

/** Two browsers can each run a companion; only one of them may write the files. */
function takeLock(dir) {
  const file = path.join(dir, LOCK);
  try {
    const { pid } = JSON.parse(fs.readFileSync(file, 'utf8'));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch (e) {
      alive = e.code === 'EPERM';
    }
    if (alive && Date.now() - fs.statSync(file).mtimeMs < LOCK_STALE_MS) throw new Error('The speech model is already being downloaded in another browser.');
    fs.rmSync(file, { force: true });
  } catch (e) {
    if (/already being downloaded/.test(e.message)) throw e;
    fs.rmSync(file, { force: true }); // missing or unreadable
  }
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid }), { flag: 'wx' });
  return {
    touch: () => fs.utimesSync(file, new Date(), new Date()),
    release: () => fs.rmSync(file, { force: true }),
  };
}

async function hashOf(file, signal) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
  return hash;
}

function plain(e) {
  if (e.code === 'ENOSPC') return new Error('There isn’t enough free disk space for the speech model.');
  if (e instanceof TypeError || ['ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'UND_ERR_SOCKET'].includes(e.code ?? e.cause?.code)) {
    return new Error('The download was interrupted. Check your connection and try again; it continues where it stopped.');
  }
  return e;
}

async function fetchFile(f, dir, { signal, doFetch, stallMs, onBytes }) {
  const file = path.join(dir, f.name);
  const part = `${file}.part`;
  let have = sizeOf(part);
  if (have > f.size) {
    fs.rmSync(part, { force: true });
    have = 0;
  }
  let hash = have ? await hashOf(part, signal) : createHash('sha256');
  if (have < f.size) {
    const stall = new AbortController();
    let timer;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stall.abort(new Error('The download stopped responding. Try again; it continues where it stopped.')), stallMs);
    };
    alive();
    let out;
    try {
      const res = await doFetch(f.url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: AbortSignal.any([signal, stall.signal]) });
      if (!res.ok || !res.body) throw new Error(`The speech model could not be downloaded (error ${res.status}). Try again later.`);
      if (have && res.status !== 206) {
        // the server sends the whole file again
        have = 0;
        hash = createHash('sha256');
      }
      out = fs.openSync(part, have ? 'a' : 'w');
      onBytes(have);
      for await (const chunk of res.body) {
        alive();
        have += chunk.length;
        if (have > f.size) break;
        hash.update(chunk);
        fs.writeSync(out, chunk);
        onBytes(have);
      }
    } catch (e) {
      throw stall.signal.aborted && !signal.aborted ? stall.signal.reason : e;
    } finally {
      clearTimeout(timer);
      if (out !== undefined) fs.closeSync(out);
    }
  }
  if (have < f.size) throw new Error('The download was interrupted. Try again; it continues where it stopped.');
  if (have > f.size || hash.digest('hex') !== f.sha256) {
    fs.rmSync(part, { force: true });
    throw new Error('The downloaded speech model is damaged, so it was deleted. Try again.');
  }
  fs.renameSync(part, file);
}

/** Resolves when all files are in `dir`. Rejects with a message for the user, or with an AbortError after `signal`. */
export async function downloadSpeech({ dir, signal, onProgress = () => {}, files = SPEECH_FILES, doFetch = fetch, stallMs = STALL_MS }) {
  fs.mkdirSync(dir, { recursive: true });
  const lock = takeLock(dir);
  try {
    const total = downloadSize(files);
    const missing = files.filter((f) => sizeOf(path.join(dir, f.name)) !== f.size);
    const need = missing.reduce((n, f) => n + f.size - Math.min(f.size, sizeOf(path.join(dir, `${f.name}.part`))), 0);
    const disk = fs.statfsSync(dir);
    if (need && disk.bavail * disk.bsize < need + SPARE_BYTES) throw new Error(`The speech model needs ${Math.ceil((need + SPARE_BYTES) / 1e6)} MB of free disk space.`);
    let before = total - missing.reduce((n, f) => n + f.size, 0);
    let last = 0;
    for (const f of missing) {
      await fetchFile(f, dir, {
        signal, doFetch, stallMs,
        onBytes(n) {
          if (Date.now() - last < PROGRESS_MS) return;
          last = Date.now();
          lock.touch();
          onProgress(before + n, total);
        },
      });
      before += f.size;
    }
    onProgress(total, total);
  } catch (e) {
    throw signal.aborted ? signal.reason : plain(e);
  } finally {
    lock.release();
  }
}

/** Uninstall: deletes what downloadSpeech wrote, and nothing else in the folder. */
export function removeSpeechDownloads(dir) {
  for (const f of SPEECH_FILES) for (const name of [f.name, `${f.name}.part`]) fs.rmSync(path.join(dir, name), { force: true });
  fs.rmSync(path.join(dir, LOCK), { force: true });
  try {
    fs.rmdirSync(dir); // only when empty
  } catch {}
}
