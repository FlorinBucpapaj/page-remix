import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JS module of the companion
import { downloadSize, downloadSpeech, removeSpeechDownloads, SPEECH_FILES } from '../companion/speech-download.mjs';
// @ts-expect-error plain JS module of the companion
import { SPEECH_MODEL } from '../companion/speech.mjs';
import { setupSpeechDownload, SPEECH_DOWNLOAD_KEY } from '@/lib/speechDownload';

const small = randomBytes(2000);
const big = randomBytes(400_000);
let dir: string;
let server: http.Server;
let base: string;
let asked: { url: string; range?: string }[];
/** how the server answers for the big file */
let mode: 'normal' | 'cut' | 'no-range' | 'wrong' | 'hang' | 'missing';

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'speech-download-'));
  asked = [];
  mode = 'normal';
  server = http.createServer((q, r) => {
    asked.push({ url: q.url!, range: q.headers.range });
    const isBig = q.url === '/big';
    const body = isBig && mode === 'wrong' ? randomBytes(big.length) : isBig ? big : small;
    if (isBig && mode === 'missing') return r.writeHead(404).end();
    const from = mode === 'no-range' ? 0 : Number(/bytes=(\d+)-/.exec(q.headers.range ?? '')?.[1] ?? 0);
    r.writeHead(from ? 206 : 200, { 'content-length': body.length - from });
    if (isBig && mode === 'cut') return void r.write(body.subarray(from, from + 100_000), () => setTimeout(() => r.destroy(), 20));
    if (isBig && mode === 'hang') return void r.write(body.subarray(from, from + 100_000));
    r.end(body.subarray(from));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const files = () => [
  { name: 'small.gguf', url: `${base}/small`, size: small.length, sha256: sha(small) },
  { name: 'big.gguf', url: `${base}/big`, size: big.length, sha256: sha(big) },
];
const get = (more = {}) => downloadSpeech({ dir, files: files(), signal: new AbortController().signal, ...more });

describe('downloading the speech model', () => {
  it('fetches every file, reports progress and leaves nothing else behind', async () => {
    const seen: number[] = [];
    await get({ onProgress: (n: number, total: number) => (seen.push(n), expect(total).toBe(small.length + big.length)) });
    expect(readFileSync(path.join(dir, 'big.gguf')).equals(big)).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(['big.gguf', 'small.gguf']);
    expect(seen.at(-1)).toBe(small.length + big.length);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it('continues where an interrupted download stopped', async () => {
    mode = 'cut';
    await expect(get()).rejects.toThrow(/interrupted/);
    expect(existsSync(path.join(dir, 'big.gguf'))).toBe(false);
    mode = 'normal';
    asked = [];
    await get();
    expect(asked).toEqual([{ url: '/big', range: 'bytes=100000-' }]);
    expect(readFileSync(path.join(dir, 'big.gguf')).equals(big)).toBe(true);
  });

  it('starts over when the server cannot continue', async () => {
    writeFileSync(path.join(dir, 'big.gguf.part'), big.subarray(0, 5000));
    mode = 'no-range';
    await get();
    expect(readFileSync(path.join(dir, 'big.gguf')).equals(big)).toBe(true);
  });

  it('never keeps a file whose checksum is wrong', async () => {
    mode = 'wrong';
    await expect(get()).rejects.toThrow(/damaged/);
    expect(readdirSync(dir)).toEqual(['small.gguf']);
  });

  it('says so when the server refuses or stops responding', async () => {
    mode = 'missing';
    await expect(get()).rejects.toThrow(/error 404/);
    mode = 'hang';
    await expect(get({ stallMs: 200 })).rejects.toThrow(/stopped responding/);
    expect(existsSync(path.join(dir, 'big.gguf.part'))).toBe(true);
  });

  it('can be stopped, and keeps what it has', async () => {
    mode = 'hang';
    const stop = new AbortController();
    const p = get({ signal: stop.signal });
    await vi.waitFor(() => expect(existsSync(path.join(dir, 'big.gguf.part'))).toBe(true));
    stop.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(readdirSync(dir).sort()).toEqual(['big.gguf.part', 'small.gguf']);
  });

  it('runs once at a time, but not behind a companion that died', async () => {
    const lock = path.join(dir, 'download.lock');
    writeFileSync(lock, JSON.stringify({ pid: process.pid }));
    await expect(get()).rejects.toThrow(/another browser/);
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(lock, old, old);
    await get();
    expect(existsSync(lock)).toBe(false);
  });

  it('knows the real files, and removes only those on uninstall', () => {
    expect(SPEECH_FILES.map((f: { name: string }) => f.name)).toEqual([SPEECH_MODEL.vad, SPEECH_MODEL.file]);
    for (const f of SPEECH_FILES) {
      expect(f.url).toMatch(/^https:\/\/huggingface\.co\/.+\/resolve\/[0-9a-f]{40}\//);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(downloadSize()).toBeGreaterThan(700e6);
    writeFileSync(path.join(dir, SPEECH_MODEL.file), 'x');
    writeFileSync(path.join(dir, `${SPEECH_MODEL.file}.part`), 'x');
    writeFileSync(path.join(dir, 'mine.txt'), 'x');
    removeSpeechDownloads(dir);
    expect(readdirSync(dir)).toEqual(['mine.txt']);
  });
});

const fake = vi.hoisted(() => ({ connectNative: vi.fn(), store: {} as Record<string, any>, lastError: undefined as { message: string } | undefined }));
vi.mock('wxt/browser', () => ({
  browser: {
    runtime: { connectNative: fake.connectNative, get lastError() { return fake.lastError; } },
    storage: {
      session: {
        get: async (k: string) => ({ [k]: fake.store[k] }),
        set: async (o: object) => void Object.assign(fake.store, o),
        remove: async (k: string) => void delete fake.store[k],
      },
    },
  },
}));

describe('the background side', () => {
  const native = () => {
    const on: Record<string, (m?: unknown) => void> = {};
    const p = { onMessage: { addListener: (f: any) => (on.message = f) }, onDisconnect: { addListener: (f: any) => (on.gone = f) }, postMessage: vi.fn(), disconnect: vi.fn() };
    fake.connectNative.mockReturnValue(p);
    return { p, on };
  };
  const state = () => fake.store[SPEECH_DOWNLOAD_KEY];
  beforeEach(() => {
    for (const k of Object.keys(fake.store)) delete fake.store[k];
    fake.connectNative.mockReset();
  });

  it('keeps the progress, starts once, and lets the companion go at the end', async () => {
    const { p, on } = native();
    const d = setupSpeechDownload();
    d.start();
    d.start();
    expect(fake.connectNative).toHaveBeenCalledTimes(1);
    on.message({ type: 'speechDownload', event: 'progress', received: 5, total: 10 });
    await vi.waitFor(() => expect(state()).toEqual({ state: 'downloading', received: 5, total: 10 }));
    on.message({ type: 'speechDownload', event: 'done' });
    await vi.waitFor(() => expect(state()).toEqual({ state: 'done' }));
    expect(p.disconnect).toHaveBeenCalled();
  });

  it('explains an old companion and a lost one', async () => {
    let { on } = native();
    const d = setupSpeechDownload();
    d.start();
    on.message({ type: 'error', message: 'Unknown message' });
    await vi.waitFor(() => expect(state()?.message).toMatch(/Update/));
    ({ on } = native());
    d.start();
    on.gone();
    await vi.waitFor(() => expect(state()?.message).toMatch(/interrupted/));
  });

  it('does not show a download that was cut off as still running', async () => {
    fake.store[SPEECH_DOWNLOAD_KEY] = { state: 'downloading', received: 1, total: 2 };
    setupSpeechDownload();
    await vi.waitFor(() => expect(state().state).toBe('error'));
  });
});
