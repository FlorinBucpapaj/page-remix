/** Record real, logged-out Edge states, then choreograph the edit on a 30 Hz clock.
 * Run npm run build:e2e first. Review changing third-party content before publishing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium, type BrowserContext, type Locator, type Page } from 'playwright';
import { duration, score } from './store-music';
import { launchFilm } from './store-launch';

declare const chrome: any;
const out = path.resolve('store/video');
const ext = path.resolve('.output/chrome-mv3-e2e');
const ffmpeg = process.env.FFMPEG || 'ffmpeg';
const cache = process.env.PROMO_CACHE;
const fps = 30;
const v2 = process.argv.includes('--v2');
const seconds = 54;
type Point = { x: number; y: number };
export type Takes = { images: Record<string, string>; targets: Record<string, Point> };
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function record(ctx: BrowserContext): Promise<Takes> {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
  const site = ctx.pages()[0] ?? await ctx.newPage();
  const images: Takes['images'] = {};
  const targets: Takes['targets'] = {};
  let panel: Page;

  async function snap(name: string, page: Page, target?: Locator) {
    if (target) await target.scrollIntoViewIfNeeded();
    await sleep(500);
    if (target) {
      const box = await target.boundingBox();
      if (!box || box.y < 0 || box.y + box.height > 740) throw Error('Check framing for ' + name);
      targets[name] = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }
    const data = await page.screenshot({ animations: 'disabled' });
    if (cache) fs.writeFileSync(path.join(cache, name + '.png'), data);
    images[name] = 'data:image/png;base64,' + data.toString('base64');
    console.log('Captured', name, targets[name] ?? '');
  }

  async function open(url: string) {
    await site.goto(url, { waitUntil: 'domcontentloaded' });
    const tabId = await sw.evaluate(async href =>
      (await chrome.tabs.query({})).find((tab: any) => tab.url === href)?.id, site.url());
    if (!tabId) throw Error('No tab for ' + site.url());
    const popup = 'chrome-extension://' + new URL(sw.url()).host + '/sidepanel.html?tabId=' + tabId;
    const opening = ctx.waitForEvent('page', p => p.url().startsWith(popup));
    await sw.evaluate(url => chrome.windows.create({ url, type: 'popup', width: 420, height: 850 }), popup);
    panel = await opening;
    await panel.setViewportSize({ width: 400, height: 740 });
    await panel.waitForSelector('.tabs');
  }

  async function install(name: string, film = false) {
    const gallery = panel.getByRole('tab', { name: 'Gallery' });
    const filter = panel.getByRole('button', { name: 'This site', exact: true });
    const mod = panel.locator('.mod-card').filter({ hasText: name }).first();
    const button = panel.getByRole('button', { name: 'Install', exact: true });
    const refresh = panel.getByRole('button', { name: 'Refresh', exact: true });
    if (film) await snap('start', panel, gallery);
    await gallery.click();
    if (film) await snap('gallery', panel, filter);
    await filter.click();
    if (film) await snap('choose', panel, mod);
    await mod.click();
    if (film) await snap('install', panel, button);
    await button.click();
    await panel.getByText(/Installed “/).waitFor();
    if (film) await snap('refresh', panel, refresh);
    await Promise.all([site.waitForEvent('domcontentloaded'), refresh.click()]);
    await panel.getByRole('tab', { name: 'This site' }).click();
    await panel.locator('.mod-open').first().waitFor();
  }

  await open('https://www.youtube.com/results?search_query=red+panda');
  const reject = site.getByRole('button', { name: /reject all/i }).first();
  if (await reject.isVisible()) await reject.click();
  const shelf = site.locator('grid-shelf-view-model:has(ytm-shorts-lockup-view-model), ytd-reel-shelf-renderer').first();
  await shelf.waitFor();
  async function results() {
    await site.locator('ytd-video-renderer img[src]').first().waitFor();
    await sleep(4000);
    await site.mouse.move(5, 5);
  }
  await results();
  const y = (await shelf.boundingBox())!.y;
  const scroll = Math.max(0, y - 126);
  const position = () => site.evaluate(top => scrollTo(0, top), scroll);
  await position();
  targets.shelf = { x: 90, y: (await shelf.boundingBox())!.y };
  await snap('before', site);
  await install('hide Shorts and end-screen cards', true);
  await results();
  await shelf.waitFor({ state: 'hidden' });
  await position();
  await snap('after', site);
  const toggle = panel!.getByRole('switch', { name: /hide Shorts/i });
  await snap('enabled', panel!, toggle);
  await toggle.click();
  await panel!.getByRole('button', { name: 'Dismiss' }).click();
  await snap('paused', panel!, toggle);
  await toggle.click();
  await panel!.locator('.mod-switch[aria-checked="true"]').waitFor();
  await panel!.close();

  // Archived, reproducible discussion. Keep the first few comments in view.
  await open('https://news.ycombinator.com/front?day=2024-04-08');
  await install('skip paywalls');
  await snap('hnPanel', panel!);
  const link = site.locator('tr.athing').filter({ hasText: 'PumpkinOS' })
    .locator('xpath=following-sibling::tr[1]').getByRole('link', { name: /comments/ });
  await snap('news', site, link);
  await link.hover();
  await site.locator('[data-sitemod-patch][style*="fixed"]').waitFor();
  // The iframe is in a closed shadow root.
  await sleep(4200);
  await site.locator('[data-sitemod-patch][style*="fixed"]').waitFor();
  await snap('peek', site);
  await panel!.close();

  const wiki = 'https://en.wikipedia.org/wiki/';
  await open(wiki + 'Red_panda');
  await install('Wikipedia: what you read');
  await site.bringToFront();
  for (const [article, duration] of [['Red_panda', 65], ['Himalayas', 34], ['Bamboo', 18]] as const) {
    if (!site.url().endsWith(article)) await site.goto(wiki + article, { waitUntil: 'domcontentloaded' });
    await site.waitForSelector('body.ns-0 #firstHeading');
    await sleep(3200);
    await snap(article, site);
    await sleep(duration * 1000 - 3200);
  }
  const report = panel!.locator('.mod-open').filter({ hasText: 'Wikipedia' });
  await snap('wikiPanel', panel!, report);
  await report.click();
  await panel!.getByText('Red panda', { exact: true }).first().waitFor();
  await snap('report', panel!);
  await panel!.close();
  if (v2) {
    for (const [name, url, mod] of [
      ['code', 'https://github.com/nodejs/node', 'repos you spend time in'],
      ['shop', 'https://www.amazon.com/s?k=red+panda+plush', 'hide sponsored results'],
    ]) {
      await open(url);
      await install(mod);
      await sleep(3600);
      await snap(name, site);
      await snap(name + 'Panel', panel!);
      await panel!.close();
    }
  }
  if (cache) fs.writeFileSync(path.join(cache, 'takes.json'), JSON.stringify({ images, targets }));
  return { images, targets };
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  if (cache) fs.mkdirSync(cache, { recursive: true });
  if (process.argv.includes('--final')) return finishPrismRun();
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'msedge', headless: true, locale: 'en-US', reducedMotion: 'reduce',
    viewport: { width: 1000, height: 740 }, deviceScaleFactor: 1.5,
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext, '--mute-audio'],
  });
  try {
    ctx.setDefaultTimeout(25000);
    const takes: Takes = cache && process.env.PROMO_REUSE
      ? JSON.parse(fs.readFileSync(path.join(cache, 'takes.json'), 'utf8'))
      : await record(ctx);
    if (v2) {
      const mix = path.join(cache || out, 'page-remix-mix.m4a');
      try {
        score(ffmpeg, path.join(out, 'page-remix-music.m4a'), mix);
        await encode(await launchFilm(await ctx.newPage(), takes), duration, mix);
      } finally {
        fs.rmSync(mix, { force: true });
      }
    } else await render(await ctx.newPage(), takes);
  } finally {
    await ctx.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });


// Work in logical pixels. Only the last canvas pass scales to full HD.
async function render(page: Page, takes: Takes) {
  takes.images.logo = 'data:image/svg+xml;base64,' + fs.readFileSync('site/logo.svg').toString('base64');
  // tsx preserves local function names with this helper, including inside evaluate.
  await page.evaluate('globalThis.__name = f => f');
  const frame = await page.evaluateHandle(async ({ images, targets, seconds }) => {
    const shots: Record<string, HTMLImageElement> = {};
    await Promise.all(Object.entries(images).map(async ([key, url]) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      shots[key] = img;
    }));
    const canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    const g = canvas.getContext('2d', { alpha: false })!;
    const purple = '#554bd3', mint = '#17c5ad', gold = '#ffbc42', white = '#fff';
    const W = 1440, H = 810, band = 94;
    g.scale(4 / 3, 4 / 3);
    g.imageSmoothingQuality = 'high';
    const rect = (x: number, y: number, w: number, h: number, r: number, fill: string) => {
      g.fillStyle = fill;
      g.beginPath();
      g.roundRect(x, y, w, h, r);
      g.fill();
    };
    const label = (text: string, x: number, y: number, size: number, color = white, weight = 600) => {
      g.font = weight + ' ' + size + 'px "Segoe UI", sans-serif';
      g.fillStyle = color;
      g.textBaseline = 'middle';
      g.fillText(text, x, y);
    };
    const captions: [number, string][] = [
      [0, 'Looking for videos, but getting Shorts?'],
      [3.5, 'Open Page Remix and head to the Gallery.'],
      [7.4, 'Choose a mod for the site you’re on.'],
      [10.9, 'One click to install. Refresh to apply.'],
      [15.8, 'Hide Shorts from YouTube search results.'],
      [20, 'Turn any mod off and back on.'],
      [25, 'On Hacker News, hover over a comment count.'],
      [29, 'Read the discussion without leaving the list.'],
      [33, 'How much time do you spend on Wikipedia?'],
      [38, 'See your reading time, article by article.'],
    ];
    return (t: number, poster: boolean) => {
      const ease = (start: number, duration: number) => {
        const p = Math.max(0, Math.min(1, (t - start) / duration));
        return p * p * (3 - 2 * p);
      };
      // Interpolate keyframes on the same clock for the camera and pointer.
      function track(keys: number[][]) {
        let [time, x, y, z] = keys[0];
        for (const [end, a, b, c] of keys.slice(1)) {
          if (t < end) {
            const u = ease(time, end - time);
            return [x + (a - x) * u, y + (b - y) * u, z + (c - z) * u];
          }
          [time, x, y, z] = [end, a, b, c];
        }
        return [x, y, z];
      }
      const ring = (x: number, y: number, radius: number, color: string, width: number) => {
        g.beginPath();
        g.arc(x, y, radius, 0, Math.PI * 2);
        g.lineWidth = width;
        g.strokeStyle = color;
        g.stroke();
      };
      function pointer(x: number, y: number, alpha: number, clicks: number[] = []) {
        g.save();
        g.translate(x, y);
        g.globalAlpha = alpha;
        for (const click of clicks) {
          const u = ease(click - .1, .55);
          if (u > 0 && u < 1) {
            g.globalAlpha = alpha * (1 - u);
            ring(0, 0, 12 + 41 * u, purple, 5);
            g.globalAlpha = alpha;
          }
        }
        g.fillStyle = '#1c193c';
        g.strokeStyle = white;
        g.lineWidth = 2.6;
        g.lineJoin = 'round';
        g.shadowColor = '#110f3055';
        g.shadowBlur = 5;
        const arrow = new Path2D('M0 0 L4 33 L12 25 L19 39 L26 35 L19 22 L31 21 Z');
        g.stroke(arrow);
        g.fill(arrow);
        g.restore();
      }
      // Brand ribbons enter from outside the safe area and keep the cards moving.
      function card() {
        const end = t >= 48;
        const start = end ? 48 : 43;
        rect(0, 0, W, H, 0, purple);
        for (const side of [0, 1]) {
          g.save();
          if (side) { g.translate(W, H); g.rotate(Math.PI); }
          g.translate(0, 18 * Math.sin((t - 43) * .86 + side));
          g.lineCap = 'round';
          for (const [i, color] of [mint, '#ff723c', gold].entries()) {
            g.lineWidth = i === 2 ? 15 : 35;
            g.strokeStyle = color;
            g.beginPath();
            g.moveTo(-70, 310 - i * 60);
            g.bezierCurveTo(195, 290 - 88 * i, 100 + i * 135, -50, 440 + i * 20, -62);
            g.stroke();
          }
          g.restore();
        }
        g.save();
        g.textAlign = 'center';
        if (!end) {
          const u = ease(start, .65);
          g.translate(720, 233 + 35 * (1 - u));
          g.globalAlpha = .45 + .55 * u;
          g.lineWidth = 9;
          g.strokeStyle = white;
          g.stroke(new Path2D('M-29 0 V-21 A29 29 0 0 1 29 -21 V0'));
          rect(-48, -4, 96, 73, 16, white);
          g.strokeStyle = '#00796b';
          g.lineCap = 'round';
          g.stroke(new Path2D('M-17 31 L-4 44 L19 19'));
          label('No account. No tracking.', 0, 173, 76, white, 700);
          g.globalAlpha = ease(44, .55);
          label('Your data stays in your browser.', 0, 268 + 24 * (1 - g.globalAlpha), 48);
        } else {
          const enter = ease(start, .55);
          g.translate(720, 30 * (1 - enter));
          rect(-76, 91, 152, 152, 34, white);
          g.drawImage(shots.logo, -63, 104, 126, 126);
          label('Page Remix', 0, 319, 92, white, 700);
          label('Mods for the sites you use.', 0, 416, 46);
          label('Your data stays in your browser.', 0, 475, 46);
          g.globalAlpha = ease(48.35, .55);
          rect(-273, 561, 546, 83, 42, white);
          label('Free on the Chrome Web Store', 0, 601, 32, purple, 700);
          label('https://florinbucpapaj.github.io/page-remix/', 0, 695, 30);
        }
        g.restore();
      }
      function shot(name: string, x = 0, width = 1000) {
        g.drawImage(shots[name], x, 0, width, 740);
      }
      function sidebar(name: string) {
        g.save();
        g.shadowColor = '#15113b44';
        g.shadowBlur = 28;
        g.shadowOffsetX = -6;
        shot(name, 1000, 400);
        g.restore();
      }
      // Camera coordinates are the top-left corner of the crop and its scale.
      const camera = (x: number, y: number, scale: number) => {
        g.scale(scale, scale);
        g.translate(-Math.min(x, 1400 - W / scale), -Math.min(y, 740 - (H - band) / scale));
      };
      function youtube() {
        const [x, y, z] = track([
          [0, 0, 0, 1.44], [3.3, 10, 0, 1.47], [4.45, 0, 0, 1.03],
          [5.7, 500, 0, 1.6], [7.25, 500, 0, 1.6], [9, 500, 275, 1.6],
          [12.15, 500, 275, 1.6], [13.7, 455, 0, 1.52],
          [14.25, 455, 0, 1.52], [15.42, 0, 0, 1.03], [16.55, 0, 0, 1.03],
          [17.95, 0, 0, 1.44], [19.55, 12, 0, 1.48], [21, 580, 54, 1.76],
          [23.95, 580, 54, 1.76], [24.95, 0, 0, 1.03],
        ]);
        camera(x, y, z);
        shot(t < 15.5 ? 'before' : 'after');
        g.globalAlpha = .28 * (ease(4.45, .85) - ease(14.25, 1.1) + ease(19.8, 1) - ease(24, .8));
        rect(0, 0, 1000, 740, 0, '#19163e');
        g.globalAlpha = 1;
        const name = t < 5.75 ? 'start' : t < 7.4 ? 'gallery' : t < 9.95 ? 'choose'
          : t < 13.08 ? 'install' : t < 15.5 ? 'refresh' : t >= 21.8 && t < 23.55 ? 'paused' : 'enabled';
        sidebar(name);
        if (t < 3.5 || (t >= 8.7 && t < 10)) {
          const shelf = t < 3.5;
          const top = shelf ? targets.shelf.y : targets.choose.y - 77;
          g.save();
          g.globalAlpha = shelf ? ease(.45, .45) * (1 - ease(2.75, .55)) : ease(8.7, .35) * (1 - ease(9.6, .35));
          g.strokeStyle = purple;
          g.lineWidth = 3;
          g.beginPath();
          g.roundRect(shelf ? 86 : 1013, top, shelf ? 903 : 374, shelf ? 355 : 154, 14);
          g.stroke();
          g.restore();
        }
        const key = (at: number, name: string) => [at, 1000 + targets[name].x, targets[name].y];
        const [px, py] = track([
          [4.2, 890, 332], key(5.47, 'start'), key(6.22, 'start'), key(7.12, 'gallery'),
          key(7.6, 'gallery'), key(9.17, 'choose'), key(10.38, 'choose'), key(11.62, 'install'),
          key(12.39, 'install'), key(14.23, 'refresh'), key(15.6, 'refresh'),
          [20.2, 935, 198], key(21.47, 'enabled'), key(21.91, 'enabled'),
          [22.42, 1320, 324], [22.85, 1320, 324], key(23.43, 'enabled'), key(23.8, 'enabled'),
        ]);
        pointer(px, py, ease(4.1, .4) * (1 - ease(15.45, .32)) + ease(20.45, .38) * (1 - ease(23.8, .4)),
          [5.75, 7.4, 9.95, 12.25, 15.5, 21.8, 23.55]);
      }
      function news() {
        const link = targets.news;
        const [x, y, z] = track([
          [25, 0, 0, 1.03], [26, 0, 0, 1.03], [27.6, 74, 70, 1.76],
          [28.45, 74, 70, 1.76], [29.65, 224, 147, 1.84], [32.98, 282, 183, 1.98],
        ]);
        camera(x, y, z);
        shot(t < 28.5 ? 'news' : 'peek');
        sidebar('hnPanel');
        g.globalAlpha = ease(26.5, .5) * (1 - ease(28.45, .32));
        rect(link.x - 38, link.y + 7, 76, 2, 1, purple);
        g.globalAlpha = 1;
        const u = ease(26.35, 1.47);
        pointer(link.x + 375 * (1 - u), link.y + 144 * (1 - u), ease(25.9, .55) * (1 - ease(28.5, .5)));
      }
      function wiki() {
        const [x, y, z] = track([
          [33, 0, 0, 1.44], [36.3, 20, 0, 1.48],
          [37.5, 0, 0, 1.03], [38.68, 0, 0, 1.03],
          [39.95, 535, 54, 1.67], [41.45, 615, 197, 1.84], [43, 625, 208, 1.86],
        ]);
        camera(x, y, z);
        shot(t < 34.6 ? 'Red_panda' : t < 36.2 ? 'Himalayas' : 'Bamboo');
        sidebar(t < 38.8 ? 'wikiPanel' : 'report');
        const u = ease(37.18, 1.25);
        pointer(1000 + targets.wikiPanel.x - 320 * (1 - u), targets.wikiPanel.y + 102 * (1 - u),
          ease(37.12, .35) * (1 - ease(38.82, .27)), [38.8]);
      }
      if (t >= 43) card();
      else {
        g.save();
        g.translate(0, band);
        if (t < 25) youtube();
        else if (t < 33) news();
        else wiki();
        g.restore();
        rect(0, 0, W, band, 0, purple);
        rect(36, 18, 56, 56, 13, white);
        g.drawImage(shots.logo, 40, 22, 48, 48);
        label('Page Remix', 108, 45, 32, white, 700);
        rect(309, 24, 2, 44, 1, '#ffffff66');
        const [at, text] = captions.filter(([time]) => time <= t).at(-1)!;
        label(text, 345, 44 + (at ? 10 * (1 - ease(at, .24)) : 0), 38);
        if (!poster) rect(0, band - 5, W * t / 43, 5, 0, gold);
      }
      return poster ? canvas.toDataURL() : canvas.toDataURL('image/jpeg', .97);
    };
  }, { ...takes, seconds });
  const draw = async (time: number, poster = false) => {
    const url = await frame.evaluate((paint, args) => paint(args.time, args.poster), { time, poster });
    return Buffer.from(url.split(',')[1], 'base64');
  };
  await encode(draw, seconds);
}

type Draw = (t: number, poster?: boolean) => Promise<Buffer>;

async function encode(draw: Draw, length: number, mix?: string) {
  const suffix = mix ? '-v2' : '';
  fs.writeFileSync(path.join(out, 'page-remix-poster' + suffix + '.png'), await draw(mix ? 3.36 : 16.25, true));
  await encodeFrames(draw, path.join(out, 'page-remix-promo' + suffix + '.mp4'), 0, fps * length, mix);
}

async function encodeFrames(draw: Draw, file: string, start: number, end: number, mix?: string) {
  const encoder = spawn(ffmpeg, [
    '-nostdin', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps),
    '-c:v', 'mjpeg', '-i', 'pipe:0', ...(mix ? ['-i', mix, '-c:a', 'copy'] : ['-an']),
    '-vf', 'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p',
    '-c:v', 'libx264', '-threads', '6', '-preset', 'fast', '-crf', '17',
    '-colorspace', 'bt709', '-color_trc', 'bt709', '-color_primaries', 'bt709',
    '-movflags', '+faststart', file,
  ], { stdio: ['pipe', 'ignore', 'inherit'] });
  const done = once(encoder, 'close');
  try {
    for (let i = start; i < end; i++) {
      const data = await draw(i / fps);
      if (!encoder.stdin.write(data)) await once(encoder.stdin, 'drain');
      if (i % (fps * 5) === 0) console.log('Encoded through', i / fps, 's');
    }
  } finally {
    encoder.stdin.end();
  }
  if ((await done)[0] !== 0) throw Error('FFmpeg failed');
}

/** Replace only the last closed GOP of the approved Prism Run cut. No site
 * captures or music synthesis are needed. Preserve the original AAC packets. */
async function finishPrismRun() {
  const source = path.join(out, 'page-remix-promo-v2-pop.mp4');
  const final = path.join(out, 'page-remix-promo-final.mp4');
  const probe = process.env.FFPROBE || path.join(path.dirname(ffmpeg), 'ffprobe');
  const options = { timeout: 60_000, windowsHide: true };
  const packets: { pts_time: string; flags: string }[] = JSON.parse(execFileSync(probe, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,flags', '-of', 'json', source,
  ], options).toString()).packets;
  // Keyframe placement depends on the encoder. The old URL starts at 42.93s.
  const split = packets.findLastIndex(p => p.flags.includes('K') && +p.pts_time <= 42.93);
  if (packets.length !== fps * duration || split < 41.75 * fps ||
      Math.round(+packets[split].pts_time * fps) !== split) {
    throw Error('Expected the 48-second Prism Run cut with a keyframe at the start of the end card.');
  }
  const github = 'data:image/svg+xml;base64,' +
    fs.readFileSync(path.join(out, 'GitHub_Invertocat_White_Clearspace.svg')).toString('base64');
  const dir = fs.mkdtempSync(path.join(cache || os.tmpdir(), 'page-remix-end-'));
  const run = (...args: string[]) => execFileSync(ffmpeg,
    ['-nostdin', '-v', 'error', '-y', ...args], { ...options, cwd: dir });
  try {
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    try {
      const draw = await launchFilm(await browser.newPage(), { images: { github }, targets: {} });
      await encodeFrames(draw, path.join(dir, 'end.mp4'), split, packets.length);
    } finally {
      await browser.close();
    }
    run('-i', source, '-map', '0:v:0', '-frames:v', String(split), '-c:v', 'copy', 'intro.mp4');
    fs.writeFileSync(path.join(dir, 'join.txt'), 'file intro.mp4\nfile end.mp4\n');
    // Both parts use the same encoder settings. Disable H.264 bitstream
    // conversion to keep every packet before the splice byte-for-byte intact.
    run('-f', 'concat', '-auto_convert', '0', '-i', 'join.txt', '-i', source,
      '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', final);
    run('-ss', '46', '-i', final, '-frames:v', '1', path.join(out, 'page-remix-poster-final.png'));
    console.log('Preserved', split, 'frames and rendered', packets.length - split, 'end-card frames.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
