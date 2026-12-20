/** Render every alternate soundtrack against the existing v2 H.264 stream.
 * npm run store:music — no browser or external audio files required.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tracks } from './store-arrangements';
import { duration, rate, transitionEffects } from './store-music';

const dir = path.resolve('store/video');
const picture = path.join(dir, 'page-remix-promo-v2.mp4');
const ffmpeg = process.env.FFMPEG || 'ffmpeg';
const raw = ['-f', 'f32le', '-ar', String(rate), '-ac', '2', '-i', 'pipe:0'];

function media(args: string[], input?: Float32Array) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-nostdin', '-nostats', '-y', ...args],
    { input, timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status) throw Error(r.stderr.toString());
  return r.stderr.toString();
}

function measure(source: string | Float32Array) {
  const file = typeof source === 'string';
  const log = media([...(file ? ['-i', source] : raw), '-vn', '-af',
    'loudnorm=print_format=json,silencedetect=n=-56dB:d=0.25', '-f', 'null', '-'], file ? undefined : source);
  const m = JSON.parse(log.slice(log.lastIndexOf('{'), log.lastIndexOf('}') + 1));
  if (file && log.includes('silence_start:')) throw Error('Unexpected silence in ' + source);
  return { lufs: Number(m.input_i), peak: Number(m.input_tp) };
}

// Measure the encoded result too. Compensate for AAC gain and intersample peaks
// while keeping quiet passages intact. Latency compensation preserves sync.
function master(samples: Float32Array, file: string, title: string, video = false) {
  const input = measure(samples);
  let ceiling = -3.1;
  let gain = -14 - input.lufs;
  gain += .13 * Math.max(0, input.peak + gain - ceiling);
  const inputs = video ? ['-i', picture, ...raw, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy'] : raw;
  for (let pass = 0; pass < 8; pass++) {
    const filter = 'volume=' + gain + 'dB,alimiter=limit=' + 10 ** (ceiling / 20) +
      ':attack=5:release=75:level=false:latency=true';
    media([...inputs, '-af', filter, '-c:a', 'aac', '-b:a', '192k', '-ar', String(rate),
      '-metadata', 'title=' + title, '-movflags', '+faststart', file], samples);
    const { lufs, peak } = measure(file);
    console.log(path.basename(file), lufs, 'LUFS', peak, 'dBTP');
    if (Math.abs(lufs + 14) < .05 && peak <= -1) return;
    gain += 1.2 * (-14 - lufs);
    if (peak > -1) {
      ceiling -= peak + 1.4;
      gain += .25 * (peak + 1.4);
    }
  }
  throw Error('Master outside target range: ' + file);
}

if (!fs.existsSync(picture)) throw Error('Place the approved page-remix-promo-v2.mp4 in store/video/ first.');
const effects = transitionEffects();
const excerpt = 4 * rate * 2;
const preview = new Float32Array(tracks.length * excerpt);
for (const [index, track] of tracks.entries()) {
  console.log(track.title, track.bpm, 'BPM');
  const music = track.render();
  if (music.length !== duration * rate * 2) throw Error('Wrong track duration');
  const clip = music.subarray(12 * rate * 2, 16 * rate * 2);
  const level = 10 ** ((-14 - measure(clip).lufs) / 20);
  for (let i = 0; i < excerpt; i++) {
    const edge = Math.min(1, i / (rate * .012), (excerpt - i) / (rate * .16));
    preview[index * excerpt + i] = clip[i] * level * edge;
  }
  master(music, path.join(dir, 'page-remix-music-' + track.id + '.m4a'), track.title);
  const mix = music.map((x, i) => x + effects[i] * track.fx);
  master(mix, path.join(dir, 'page-remix-promo-v2-' + track.id + '.mp4'), 'Page Remix — ' + track.title, true);
}
master(preview, path.join(dir, 'page-remix-music-previews.m4a'), 'Page Remix — score previews');
