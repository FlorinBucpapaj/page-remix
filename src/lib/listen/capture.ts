/**
 * Reads the sound of one video without changing how it plays (also when it's
 * muted), as 16 kHz mono in half-second pieces.
 *
 * `captureStream` + `MediaStreamTrackProcessor` needs no permission prompt, no
 * audio graph and no script in the page, so a site's security policy and its
 * autoplay rules don't matter. Protected (DRM) videos and videos loaded from
 * another site without permission can't be read; the browser refuses those.
 */

export const RATE = 16000;
const CHUNK = RATE / 2;
/** A playing video always delivers sound, even if it's silent. Without any for this long, the capture is dead. */
const STALL_MS = 2500;
/** tries in a row before the user is told */
const DEAF_AFTER = 3;

/** Averages each stretch of input that becomes one output sample, across all channels. */
export class Downsampler {
  private pos = 0;
  private sum = 0;
  private n = 0;
  constructor(private readonly rate: number) {}

  push(planes: Float32Array[], emit: (v: number) => void) {
    const step = this.rate / RATE;
    const len = planes[0]?.length ?? 0;
    for (let i = 0; i < len; i++) {
      let v = 0;
      for (const p of planes) v += p[i];
      this.sum += v / planes.length;
      this.n++;
      this.pos++;
      if (this.pos >= step) {
        this.pos -= step;
        emit(this.sum / this.n);
        this.sum = 0;
        this.n = 0;
      }
    }
  }
}

export function toBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

interface SoundFrame {
  numberOfFrames: number;
  numberOfChannels: number;
  sampleRate: number;
  copyTo(to: Float32Array, o: { planeIndex: number; format: 'f32-planar' }): void;
  close(): void;
}

export function captureError(e: unknown): string {
  const name = (e as DOMException)?.name;
  if (name === 'SecurityError') return "This site doesn't let extensions hear this video.";
  if (name === 'NotSupportedError') return "This video is copy-protected, so the browser doesn't let extensions hear it.";
  return String((e as Error)?.message ?? e);
}

export class VideoSound {
  private track: MediaStreamTrack | null = null;
  private reader: ReadableStreamDefaultReader<SoundFrame> | null = null;
  private buf = new Float32Array(CHUNK);
  private n = 0;
  private lastSound = 0;
  private stalls = 0;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly onSound: (pcm: string, flush: boolean) => void,
    private readonly onError: (message: string) => void,
    /** times the work, for Resource use */
    private readonly time: <T>(fn: () => T) => T = (fn) => fn(),
  ) {}

  /** Starts, or starts again after the site swapped the video. Does nothing while it's running. */
  start() {
    if (this.track?.readyState === 'live') return;
    this.release();
    this.lastSound = Date.now();
    try {
      const Processor = (window as unknown as { MediaStreamTrackProcessor?: new (o: { track: MediaStreamTrack }) => { readable: ReadableStream<SoundFrame> } }).MediaStreamTrackProcessor;
      const capture = (this.video as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream;
      if (!Processor || !capture) throw new Error("This browser can't read the sound of a video. Update Chrome or Edge.");
      const stream = capture.call(this.video);
      for (const t of stream.getVideoTracks()) t.stop();
      const track = stream.getAudioTracks()[0];
      if (!track) return; // no sound yet: tried again when the video plays on
      this.track = track;
      this.reader = new Processor({ track }).readable.getReader();
      void this.read(this.reader);
    } catch (e) {
      this.onError(captureError(e));
    }
  }

  /**
   * The site loads something else into the same player (an ad ends, the next video).
   * The browser leaves the old track "live" but never sends sound through it again.
   */
  swapped() {
    this.flush();
    this.release();
  }

  /** Call about once a second. Reconnects when a playing video stopped delivering sound; false when that doesn't help. */
  check(): boolean {
    const v = this.video;
    if (v.paused || v.ended || v.seeking || v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) this.lastSound = Date.now();
    else if (Date.now() - this.lastSound > STALL_MS) {
      this.stalls++;
      this.swapped();
      this.start();
    }
    return this.stalls < DEAF_AFTER;
  }

  private async read(reader: ReadableStreamDefaultReader<SoundFrame>) {
    let down: Downsampler | null = null;
    let rate = 0;
    let planes: Float32Array[] = [];
    try {
      while (this.reader === reader) {
        const { value: f, done } = await reader.read();
        if (done || !f) break;
        this.time(() => {
          try {
            if (f.sampleRate !== rate) down = new Downsampler((rate = f.sampleRate));
            if (planes.length !== f.numberOfChannels || planes[0].length !== f.numberOfFrames)
              planes = Array.from({ length: f.numberOfChannels }, () => new Float32Array(f.numberOfFrames));
            planes.forEach((p, planeIndex) => f.copyTo(p, { planeIndex, format: 'f32-planar' }));
          } finally {
            f.close();
          }
          if (this.reader !== reader) return;
          this.lastSound = Date.now();
          this.stalls = 0;
          down!.push(planes, (v) => {
            this.buf[this.n++] = v;
            if (this.n === CHUNK) this.send(false);
          });
        });
      }
    } catch (e) {
      if (this.reader === reader) this.onError(captureError(e));
    }
    if (this.reader === reader) this.release();
  }

  private send(flush: boolean) {
    this.onSound(toBase64(this.buf.subarray(0, this.n)), flush);
    this.n = 0;
  }

  /** The video paused or jumped: what was being said ends here. */
  flush() {
    if (this.track) this.send(true);
  }

  private release() {
    const r = this.reader;
    this.reader = null;
    void r?.cancel().catch(() => {});
    this.track?.stop();
    this.track = null;
    this.n = 0;
  }

  stop() {
    this.release();
    this.stalls = 0;
  }
}
