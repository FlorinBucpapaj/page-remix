import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fork = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ fork, spawn: vi.fn() }));
vi.mock('node:fs', () => ({ default: { existsSync: () => true } }));

function child() {
  return Object.assign(new EventEmitter(), {
    stderr: Object.assign(new EventEmitter(), { setEncoding: vi.fn() }),
    send: vi.fn(), kill: vi.fn(), exitCode: null,
  });
}

let handleSpeech, stopWorker, worker, send;
const message = (type, id = 'a') => handleSpeech({ type, id, pcm: 'AAA=' }, send);
const tick = () => vi.advanceTimersByTimeAsync(0);
async function reply(result = {}) {
  worker.emit('message', { ok: true, ...result });
  await tick();
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  ({ handleSpeech, stopWorker } = await import('../companion/speech.mjs'));
  worker = child();
  fork.mockReturnValue(worker);
  send = vi.fn();
});
afterEach(() => {
  stopWorker();
  vi.useRealTimers();
});

it('drains a cancelled feed and reset before starting its replacement', async () => {
  message('speechStart');
  await tick();
  await reply(); // load
  await reply(); // begin
  message('speechAudio');
  await tick();
  message('speechCancel');
  message('speechStart', 'b');
  message('speechStop', 'b');
  message('speechStop', 'b');
  await tick();
  expect(worker.send.mock.calls.map(([m]) => m.kind)).toEqual(['load', 'begin', 'feed']);
  await reply({ changed: true, committed: 'stale' });
  await reply(); // reset
  await reply(); // begin
  await reply({ text: 'new' });
  expect(worker.send.mock.calls.map(([m]) => m.kind)).toEqual(['load', 'begin', 'feed', 'reset', 'begin', 'finish']);
  expect(send.mock.calls.map(([m]) => [m.id, m.event])).toEqual([['a', 'ready'], ['b', 'ready'], ['b', 'final']]);
});

it('recovers from a worker error and ignores delayed messages from the old process', async () => {
  message('speechStart');
  await tick();
  const old = worker;
  old.emit('error', new Error('spawn failed'));
  await tick();
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: 'a', event: 'error', code: 'engine' }));
  worker = child();
  fork.mockReturnValue(worker);
  message('speechStart', 'b');
  await tick();
  old.emit('message', { ok: true });
  old.emit('exit', 1);
  await tick();
  expect(worker.send).toHaveBeenCalledTimes(1);
  await reply();
  await reply();
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b', event: 'ready' }));
});

it('releases a stalled worker instead of hanging the queue', async () => {
  message('speechStart');
  await vi.advanceTimersByTimeAsync(120_001);
  expect(worker.kill).toHaveBeenCalledWith('SIGKILL');
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ event: 'error', code: 'engine' }));
});
