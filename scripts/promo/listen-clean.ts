/** Encode the full-frame take of listen-take.ts --clean, on the video's own clock, with the narration.
 * npx tsx scripts/promo/listen-clean.ts claude [out.mp4] */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const [id = 'claude', out = 'store/video/page-remix-listen-clean.mp4'] = process.argv.slice(2);
const work = path.resolve('test-results/listen'), dir = path.join(work, 'runs', `clean-${id}`), FPS = 30;
const { clock, frames } = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
const { duration } = JSON.parse(fs.readFileSync(path.join(work, 'speech/times.json'), 'utf8'));
const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', 'pipe:0', '-i', path.join(work, 'speech/narration.wav'),
  '-vf', 'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p', '-c:v', 'libx264', '-preset', 'fast', '-crf', '17', '-colorspace', 'bt709', '-color_trc', 'bt709', '-color_primaries', 'bt709',
  '-c:a', 'aac', '-b:a', '256k', '-shortest', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
const closed = once(ff, 'close');
let c = 0, f = 0, last = -1, data = Buffer.alloc(0);
for (let n = 0; n < Math.floor(duration * FPS); n++) {
  const t = n / FPS;
  while (c + 1 < clock.length && clock[c + 1][1] <= t + 1e-3) c++;
  const ms = clock[c][0] + Math.min(Math.max(0, t - clock[c][1]) * 1000, 1000 / FPS);
  while (f + 1 < frames.length && frames[f + 1].ms <= ms + 2) f++;
  if (f !== last) data = fs.readFileSync(path.join(dir, 'cast', frames[(last = f)].file));
  if (!ff.stdin.write(data)) await once(ff.stdin, 'drain');
}
ff.stdin.end();
if ((await closed)[0]) throw Error('ffmpeg failed');
console.log(out);
