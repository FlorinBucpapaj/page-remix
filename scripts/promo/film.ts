/** Render the promo. npx tsx scripts/promo/film.ts [--stills 0,2,4.5] [--scale 2] [--audio file] [--out file]
 * [--chunks 0,1,5] renders only those four-beat segments; --join skips rendering. */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium, type Browser } from 'playwright';
import { takes } from './browser';

const arg = (name: string, fallback = '') => { const i = process.argv.indexOf('--' + name); return i < 0 ? fallback : process.argv[i + 1]; };
const FPS = 60, BEAT = 32, BEATS = 136;
const scale = Number(arg('scale', '1'));
const ffmpeg = process.env.FFMPEG || 'ffmpeg';
const names = fs.readdirSync(takes).filter(f => /^(youtube|github|hn|wiki|report|twitch)-(panel-)?(off|on|site|tall)\.png$|^voice-(twitch|amazon)\.png$|^ask-(empty|proposal|review|done|run-\d+)\.png$|^type-\d+\.png$/.test(f)).map(f => f.slice(0, -4));

async function open(browser: Browser) {
  const page = await browser.newPage();
  page.on('pageerror', e => console.error('page:', e.message));
  await page.route('http://promo.test/**', route => {
    const p = decodeURIComponent(new URL(route.request().url()).pathname);
    if (p === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
    return route.fulfill({ path: p === '/font.woff2' ? 'store/video/fonts/bricolage-grotesque.woff2' : p === '/logos.json' ? 'scripts/promo/logos.json' : path.join(takes, p.replace('/takes/', '')) });
  });
  await page.goto('http://promo.test/');
  await page.addScriptTag({ path: 'scripts/promo/film.js' });
  await page.evaluate(async o => { (globalThis as any).draw = await (globalThis as any).makeFilm(o); }, { scale, takes: names });
  return async (frame: number, format = 'image/jpeg') => Buffer.from(await page.evaluate(async ([b, f]) => {
    const canvas: HTMLCanvasElement = await (globalThis as any).draw(b);
    const blob = await new Promise<Blob>(done => canvas.toBlob(x => done(x!), f, .96));
    return new Promise<string>(done => { const r = new FileReader(); r.onload = () => done((r.result as string).split(',')[1]); r.readAsDataURL(blob); });
  }, [frame / BEAT, format] as const), 'base64');
}

const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const stills = arg('stills');
  if (stills) {
    const list = stills.split(','), n = Math.min(4, list.length);
    const dir = arg('out', path.join(takes, 'stills'));
    fs.mkdirSync(dir, { recursive: true });
    await Promise.all(Array.from({ length: n }, async (_, k) => {
      const draw = await open(browser);
      for (let i = k; i < list.length; i += n) fs.writeFileSync(path.join(dir, String(i).padStart(3, '0') + '.jpg'), await draw(Number(list[i]) * BEAT));
    }));
  } else {
    // Workers render separate, closed segments; ffmpeg joins them without re-encoding.
    const total = BEATS * BEAT, n = Number(arg('workers', '6')), dir = path.join(takes, 'segments');
    fs.mkdirSync(dir, { recursive: true });
    const only = arg('chunks');
    const chunks = process.argv.includes('--join') ? [] : only ? only.split(',').map(Number) : Array.from({ length: BEATS / 4 }, (_, i) => i);
    await Promise.all(Array.from({ length: Math.min(n, chunks.length) }, async () => {
      const draw = await open(browser);
      for (let c = chunks.shift(); c !== undefined; c = chunks.shift()) {
        const enc = spawn(ffmpeg, ['-nostdin', '-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', 'pipe:0',
          '-vf', 'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p', '-c:v', 'libx264', '-threads', '3', '-preset', 'medium', '-crf', scale > 1 ? '19' : '16',
          '-colorspace', 'bt709', '-color_trc', 'bt709', '-color_primaries', 'bt709', path.join(dir, String(c).padStart(2, '0') + '.mp4')], { stdio: ['pipe', 'inherit', 'inherit'] });
        const closed = once(enc, 'close');
        for (let f = c * total / (BEATS / 4); f < (c + 1) * total / (BEATS / 4); f++) if (!enc.stdin.write(await draw(f))) await once(enc.stdin, 'drain');
        enc.stdin.end();
        if ((await closed)[0]) throw Error('ffmpeg failed on segment ' + c);
        console.log('segment', c, 'done');
      }
    }));
    if (!only) {
    fs.writeFileSync(path.join(dir, 'list.txt'), Array.from({ length: BEATS / 4 }, (_, i) => `file ${String(i).padStart(2, '0')}.mp4`).join('\n'));
    const audio = arg('audio');
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-y', '-f', 'concat', '-i', path.join(dir, 'list.txt'), ...(audio ? ['-i', audio, '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-b:a', '256k', '-shortest'] : []),
      '-c:v', 'copy', '-movflags', '+faststart', arg('out', 'store/video/page-remix-demo.mp4')]);
    }
  }
} finally {
  await browser.close();
}
