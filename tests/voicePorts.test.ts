import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COMPANION_HOST, connectCompanion, LEGACY_COMPANION_HOST } from '@/lib/companion';
import { setupVoice } from '@/lib/voice/background';

const runtime = vi.hoisted(() => ({
  id: 'test',
  getURL: (path: string) => 'chrome-extension://test' + path,
  getContexts: vi.fn(async () => []),
  connectNative: vi.fn(),
  onConnect: { addListener: vi.fn() },
  lastError: undefined as { message: string } | undefined,
}));
const offscreen = vi.hoisted(() => ({ createDocument: vi.fn(async () => {}), closeDocument: vi.fn(async () => {}) }));
vi.mock('wxt/browser', () => ({ browser: { runtime, offscreen } }));

function port(name = 'voice') {
  const onMessage = { addListener: vi.fn() };
  const onDisconnect = { addListener: vi.fn() };
  return {
    name, onMessage, onDisconnect,
    sender: { id: runtime.id, url: runtime.getURL('/voice-offscreen.html') },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    receive: (msg: unknown) => onMessage.addListener.mock.calls[0][0](msg),
    drop(message = '') {
      runtime.lastError = { message };
      onDisconnect.addListener.mock.calls[0][0]();
      runtime.lastError = undefined;
    },
  };
}

const connect = (p: ReturnType<typeof port>) => runtime.onConnect.addListener.mock.calls[0][0](p);
let host: ReturnType<typeof port>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  host = port('native');
  runtime.connectNative.mockReturnValue(host);
});
afterEach(() => { vi.useRealTimers(); });

describe('voice routing', () => {
  it('never starts the microphone after stop during document creation', async () => {
    setupVoice();
    const client = port();
    connect(client);
    client.receive({ type: 'start' });
    client.receive({ type: 'stop' });
    await vi.advanceTimersByTimeAsync(0);
    const recorder = port('voice-offscreen');
    connect(recorder);
    await vi.advanceTimersByTimeAsync(0);
    expect(recorder.postMessage).not.toHaveBeenCalled();
    expect(client.postMessage).toHaveBeenLastCalledWith({ type: 'phase', phase: 'idle' });
  });

  it('shares startup and drops stale audio, errors and stop acknowledgements', async () => {
    setupVoice();
    const first = port(), next = port(), recorder = port('voice-offscreen');
    connect(first);
    connect(next);
    first.receive({ type: 'start' });
    next.receive({ type: 'start' });
    await vi.advanceTimersByTimeAsync(0);
    expect(offscreen.createDocument).toHaveBeenCalledTimes(1);
    connect(recorder);
    await vi.advanceTimersByTimeAsync(0);
    const old = host.postMessage.mock.calls[0][0].id;
    const id = host.postMessage.mock.calls[2][0].id;
    expect(recorder.postMessage.mock.calls).toEqual([[{ type: 'start', id }]]);
    recorder.receive({ type: 'started', id });
    next.receive({ type: 'stop' });
    host.postMessage.mockClear();
    for (const type of ['failed', 'audio', 'stopped']) recorder.receive({ type, id: old });
    recorder.receive({ type: 'audio', id, pcm: 'last' });
    recorder.receive({ type: 'stopped', id });
    expect(host.postMessage.mock.calls).toEqual([
      [{ type: 'speechAudio', id, pcm: 'last' }],
      [{ type: 'speechStop', id }],
    ]);
  });

  it('cancels the other side when a port disappears', async () => {
    setupVoice();
    const client = port(), recorder = port('voice-offscreen');
    connect(recorder);
    connect(client);
    client.receive({ type: 'start' });
    await vi.advanceTimersByTimeAsync(0);
    host.drop('Host exited');
    expect(recorder.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'cancel' }));
    expect(client.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'error' }));
    const next = port();
    host = port('native');
    runtime.connectNative.mockReturnValue(host);
    connect(next);
    next.receive({ type: 'start' });
    await vi.advanceTimersByTimeAsync(0);
    recorder.drop();
    expect(host.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'speechCancel' }));
    expect(next.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'error' }));
  });
});

describe('companion fallback', () => {
  it('replays a snapshot once and exposes the final lastError synchronously', () => {
    const legacy = port('legacy');
    runtime.connectNative.mockReturnValueOnce(host).mockReturnValueOnce(legacy);
    const p = connectCompanion();
    const errors: string[] = [];
    p.onDisconnect.addListener(() => errors.push(runtime.lastError!.message));
    const msg = { type: 'hello' };
    p.postMessage(msg);
    msg.type = 'changed';
    host.drop('Specified native messaging host not found.');
    expect(legacy.postMessage.mock.calls).toEqual([[{ type: 'hello' }]]);
    legacy.receive({ type: 'hello' });
    legacy.drop('Host exited');
    expect(errors).toEqual(['Host exited']);
    connectCompanion();
    expect(runtime.connectNative.mock.calls).toEqual([[COMPANION_HOST], [LEGACY_COMPANION_HOST], [COMPANION_HOST]]);
  });

  it('never replays an answered or truncated conversation', () => {
    const p = connectCompanion();
    p.postMessage({ type: 'hello' });
    host.receive({ type: 'hello' });
    host.drop('not found');
    const other = port();
    runtime.connectNative.mockReturnValue(other);
    const q = connectCompanion();
    for (let i = 0; i <= 500; i++) q.postMessage({ i });
    other.drop('not found');
    expect(runtime.connectNative).toHaveBeenCalledTimes(2);
  });
});
