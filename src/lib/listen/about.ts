/** What a page says about its video, and small pictures of it, so a check knows who and what is meant. */
import type { VideoAbout } from './protocol';

const text = (selector: string) => document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/**
 * Players tell the browser what they play (for the media keys), also after the site
 * switched to another video. The page's title is the fallback.
 */
export function aboutVideo(): VideoAbout {
  const playing = navigator.mediaSession?.metadata;
  const cut = (s: string, n: number) => s.slice(0, n);
  const youtube = /(^|\.)youtube\.com$/.test(location.hostname);
  return {
    title: cut(playing?.title || document.title, 200),
    channel: cut(playing?.artist || '', 100),
    topic: /(^|\.)twitch\.tv$/.test(location.hostname) ? cut(text('[data-a-target="stream-game-link"]'), 100) : '',
    site: location.hostname.replace(/^www\./, ''),
    published: youtube ? (text('ytd-watch-info-text tp-yt-paper-tooltip').match(/\b[A-Z][a-z]{2} \d{1,2}, \d{4}\b/)?.[0] ?? '') : '',
  };
}

const WIDTH = 1024;
const EVERY_MS = 3000;
/** as far back as a detector may be behind */
const KEEP_MS = 130_000;

/** Keeps small pictures of the last two minutes, because an item only arrives some time after it was said. */
export class VideoPictures {
  private shots: { at: number; jpeg: Blob }[] = [];
  private last = 0;
  private broken = false;

  constructor(private readonly video: HTMLVideoElement) {}

  /** Call about once a second while listening. */
  async take() {
    const { videoWidth: w, videoHeight: h, readyState } = this.video;
    const at = Date.now();
    if (this.broken || !w || readyState < HTMLMediaElement.HAVE_CURRENT_DATA || at - this.last < EVERY_MS - 100) return;
    this.last = at;
    try {
      const scale = Math.min(1, WIDTH / w);
      const canvas = new OffscreenCanvas(Math.round(w * scale), Math.round(h * scale));
      canvas.getContext('2d')!.drawImage(this.video, 0, 0, canvas.width, canvas.height);
      const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 });
      this.shots = [...this.shots.filter((s) => at - s.at < KEEP_MS), { at, jpeg }];
    } catch {
      this.broken = true; // the browser doesn't let this video be read
    }
  }

  /** The video as it was at that time, as base64 JPEG. */
  async at(time: number): Promise<string | null> {
    const shot = this.shots.findLast((s) => s.at <= time) ?? this.shots[0];
    if (!shot) return null;
    const bytes = new Uint8Array(await shot.jpeg.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  clear() {
    this.shots = [];
    this.last = 0;
  }
}
