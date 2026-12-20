/**
 * Offscreen recorder for voice input. It holds the microphone only while you
 * record, and sends the audio to the background, which passes it to the
 * companion's local speech model. Nothing is saved.
 *
 * Port 'voice-offscreen' (all messages carry the recording id):
 *   <- {type:'start'} / {type:'stop'} (sends the last audio, then 'stopped') / {type:'cancel'}
 *   -> {type:'started', device} | {type:'failed', code, message} | {type:'audio', pcm} | {type:'level', v} | {type:'stopped'}
 *      | {type:'mic', silent, device}: the microphone has sent only silence for a while (silent: true), or sound again
 * pcm is base64 of 16 kHz mono Int16 little-endian samples.
 */
import { browser } from 'wxt/browser';

const port = browser.runtime.connect({ name: 'voice-offscreen' });
interface Recording {
  id: string;
  stream?: MediaStream;
  ctx?: AudioContext;
  node?: AudioWorkletNode;
  timer?: ReturnType<typeof setTimeout>;
  stopping?: boolean;
}
let rec: Recording | null = null;

function release(r: Recording) {
  if (rec === r) rec = null;
  clearTimeout(r.timer);
  r.stream?.getTracks().forEach((t) => t.stop());
  if (r.node) r.node.port.onmessage = null;
  if (r.ctx) void r.ctx.close().catch(() => {});
}

function fail(r: Recording, message: string, code = 'mic-failed') {
  if (rec !== r) return;
  release(r);
  port.postMessage({ id: r.id, type: 'failed', code, message });
}

/** Below this loudness (RMS) for SILENT_MS, the microphone is probably muted or a silent virtual device. */
const SILENT_RMS = 0.0005;
const SILENT_MS = 2000;

function toBase64(f: Float32Array): string {
  const bytes = new Uint8Array(f.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function start(r: Recording) {
  const { id } = r;
  let stream: MediaStream;
  try {
    const audio = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    try {
      // The computer's default microphone. Without a device id the browser uses its own
      // ranking, which can put a silent virtual microphone (e.g. DroidCam) first.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: 'default' } } });
    } catch (e) {
      const name = (e as DOMException)?.name;
      if (name !== 'OverconstrainedError' && name !== 'NotFoundError') throw e;
      if (rec !== r) return;
      stream = await navigator.mediaDevices.getUserMedia({ audio });
    }
  } catch (e) {
    const name = (e as DOMException)?.name;
    const code = name === 'NotAllowedError' || name === 'SecurityError' ? 'mic-permission' : name === 'NotFoundError' ? 'no-mic' : 'mic-failed';
    fail(r, String((e as Error)?.message ?? e), code);
    return;
  }
  // getUserMedia can resolve after cancellation, replacement or port loss.
  if (rec !== r) return stream.getTracks().forEach((t) => t.stop());
  r.stream = stream;
  const track = stream.getAudioTracks()[0];
  track.onended = () => fail(r, 'The microphone disconnected.');
  try {
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ sampleRate: 16000 });
    } catch {
      ctx = new AudioContext(); // the worklet resamples
    }
    r.ctx = ctx;
    await ctx.audioWorklet.addModule(browser.runtime.getURL('/voice-worklet.js'));
    if (rec !== r) return;
    const device = track.label.replace(/^Default - /, '') || 'the microphone';
    let heard = false;
    let warned = false;
    const node = r.node = new AudioWorkletNode(ctx, 'voice-recorder');
    node.onprocessorerror = () => fail(r, 'The audio recorder stopped.');
    node.port.onmessage = (e) => {
      if (rec !== r) return;
      const d = e.data;
      if (d.pcm) port.postMessage({ id, type: 'audio', pcm: toBase64(d.pcm) });
      else if (typeof d.level === 'number') {
        port.postMessage({ id, type: 'level', v: d.level });
        if (!heard && d.rms > SILENT_RMS) {
          heard = true;
          clearTimeout(r.timer);
          if (warned) port.postMessage({ id, type: 'mic', silent: false, device });
        }
      }
    };
    ctx.createMediaStreamSource(stream).connect(node);
    await ctx.resume();
    if (rec !== r) return;
    r.timer = setTimeout(() => {
      if (rec === r && !heard) {
        warned = true;
        port.postMessage({ id, type: 'mic', silent: true, device });
      }
    }, SILENT_MS);
    port.postMessage({ id, type: 'started', device });
  } catch (e) {
    fail(r, String((e as Error)?.message ?? e));
  }
}

async function stop(r: Recording) {
  if (r.stopping) return;
  r.stopping = true;
  clearTimeout(r.timer);
  r.stream?.getTracks().forEach((t) => t.stop());
  const channel = r.node?.port;
  if (channel) {
    await new Promise<void>((resolve) => {
      const prev = channel.onmessage;
      const timer = setTimeout(resolve, 500);
      channel.onmessage = (e) => {
        if (e.data?.flushed) {
          clearTimeout(timer);
          resolve();
        } else prev?.call(channel, e);
      };
      channel.postMessage('flush');
    });
  }
  if (rec !== r) return;
  release(r);
  port.postMessage({ id: r.id, type: 'stopped' });
}

// the background restarted: let go of the microphone; it opens a new recorder when needed
port.onDisconnect.addListener(() => {
  void browser.runtime.lastError;
  if (rec) release(rec);
  window.close();
});

port.onMessage.addListener((msg: { type: string; id: string }) => {
  if (msg.type === 'start') {
    if (rec) release(rec);
    rec = { id: msg.id };
    void start(rec);
  } else if (rec && rec.id === msg.id) {
    if (msg.type === 'stop') void stop(rec);
    else if (msg.type === 'cancel') release(rec);
  }
});
