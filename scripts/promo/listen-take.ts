/** Film Live fact-check for real: the extension, the companion and a detector on one video, one run per detector.
 *
 *   npx tsx scripts/promo/listen-take.ts claude jev local        runs for the comparison, one after another
 *   npx tsx scripts/promo/listen-take.ts claude --clean          one 4K take, with a click on Fact-check
 *
 * --ext <dir>   extension build (default .output/chrome-mv3-e2e, from npm run build:e2e); a copy is used
 * --warm        first let the detector hear a few seconds in another tab, so loading a model isn't filmed
 * --seconds <n> stop after n seconds of video (for a quick try)
 *
 * Needs test-results/listen/footage/source-*.mp4 (listen-voice.py, then listen-footage.py).
 * Writes test-results/listen/runs/<name>/: cast/*.jpg and run.json with the frames, the video's own clock,
 * and every item with the time in the video at which its card appeared.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Page } from 'playwright';

declare const chrome: any;
const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes('--' + n);
const opt = (n: string, d = '') => (flag(n) ? argv[argv.indexOf('--' + n) + 1] : d);
const detectors = argv.filter((a, i) => !a.startsWith('--') && !['--ext', '--seconds'].includes(argv[i - 1]));
if (!detectors.length) throw Error('Which detectors? e.g. claude jev local');
const clean = flag('clean');
const work = path.resolve('test-results/listen');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** frames are filmed at one pixel per CSS pixel, so the window is large and the tab zoomed in */
const SHOT = clean ? { width: 3840, height: 2160, zoom: 3, video: 'source-4k.mp4' } : { width: 1440, height: 810, zoom: 3, video: 'source-1080p.mp4' };
const script = JSON.parse(fs.readFileSync('scripts/promo/listen-script.json', 'utf8'));
const speech = JSON.parse(fs.readFileSync(path.join(work, 'speech/times.json'), 'utf8'));

const file = path.join(work, 'footage', SHOT.video);
const size = fs.statSync(file).size;
const server = http.createServer((q, r) => {
  if (!q.url!.startsWith('/video.mp4')) {
    return r.writeHead(200, { 'content-type': 'text/html' }).end(
      '<!doctype html><title>Live</title><style>html,body{margin:0;height:100%;background:#000;overflow:hidden}video{display:block;width:100vw;height:100vh}</style><video src="/video.mp4" muted playsinline preload="auto"></video>');
  }
  const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range ?? '');
  const from = m ? Number(m[1]) : 0;
  const to = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  r.writeHead(m ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) });
  fs.createReadStream(file, { start: from, end: to }).on('error', () => r.destroy()).pipe(r);
}).listen(0, '127.0.0.1');
await new Promise((ok) => server.once('listening', ok));
const base = `http://localhost:${(server.address() as any).port}`;

async function run(detector: string) {
  const name = clean ? `clean-${detector}` : detector;
  const dir = path.join(work, 'runs', name);
  fs.rmSync(dir, { recursive: true, force: true });
  const cast = path.join(dir, 'cast');
  fs.mkdirSync(cast, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-remix-take-'));
  const ext = path.join(temp, 'ext');
  fs.cpSync(path.resolve(opt('ext', '.output/chrome-mv3-e2e')), ext, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['*://*/*'];
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));

  const ctx = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
    channel: 'msedge', headless: true, locale: 'en-US', colorScheme: 'dark', viewport: { width: SHOT.width, height: SHOT.height },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  });
  try {
    const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15_000 }));
    await ctx.addInitScript('globalThis.__name = f => f');
    const prefs = { detector, everySeconds: 10, autoAnswer: false, autoCheck: false, cardSeconds: clean ? 9 : 12, corner: 'top-right', show: 'over', start: 'button' };
    await sw.evaluate(async (listen) => {
      const { prefs = {} } = await chrome.storage.local.get('prefs');
      await chrome.storage.local.set({ prefs: { ...prefs, listen: { ...prefs.listen, ...listen } } });
    }, prefs);
    // (clean: older cards are gone before a fourth arrives, which would push the verdict out)
    // installed from the gallery, as a user would
    const panel = await ctx.newPage();
    panel.setDefaultTimeout(10_000);
    await panel.goto(`chrome-extension://${new URL(sw.url()).host}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Gallery' }).click();
    await panel.getByRole('button', { name: 'Global', exact: true }).click();
    await panel.locator('.mod-card').filter({ has: panel.getByText('Live fact-check', { exact: true }) }).click();
    await panel.getByRole('button', { name: 'Install', exact: true }).click();
    await panel.getByText(/Installed/).first().waitFor();
    await panel.close();

    const open = async (page: Page, hash: string) => {
      page.on('pageerror', (e) => console.error('page error', e.message));
      await page.goto(`${base}/#${hash}`);
      const tab = await sw.evaluate(async ([h, z]) => {
        const t = (await chrome.tabs.query({})).find((x: any) => x.url?.endsWith('#' + h));
        await chrome.tabs.setZoom(t.id, z);
        return t.id as number;
      }, [hash, SHOT.zoom] as const);
      const box = page.locator('[data-page-remix-listen]');
      await box.waitFor({ state: 'attached', timeout: 10_000 });
      const w = SHOT.width / SHOT.zoom, h = SHOT.height / SHOT.zoom;
      await page.waitForFunction((w) => innerWidth === w && document.querySelector('video')!.readyState === 4, w);
      return { tab, box, w, h };
    };
    const items = (tab: number) => sw.evaluate(async (k) => (await chrome.storage.session.get(k))[k], `listen:${tab}`);
    const listen = async (page: Page, box: any, w: number, h: number) => {
      await page.mouse.move(w / 2, h / 2);
      await box.getByRole('button', { name: 'Listen' }).click();
      await box.getByRole('button', { name: 'Listening' }).waitFor({ timeout: 60_000 });
    };

    if (flag('warm')) {
      const page = await ctx.newPage();
      const { tab, box, w, h } = await open(page, 'warm');
      await listen(page, box, w, h);
      await page.evaluate((at) => { const v = document.querySelector('video')!; v.currentTime = at; void v.play(); }, speech.lines[1].start - 0.3);
      await sleep((speech.lines[2].end - speech.lines[1].start + 1) * 1000);
      await page.evaluate(() => document.querySelector('video')!.pause());
      for (let i = 0; i < 180 && !(await items(tab))?.items.length; i++) await sleep(500);
      console.log(detector, 'warm:', (await items(tab))?.items.length ? 'answered' : 'no answer', (await items(tab))?.problem ?? '');
      await page.close();
    }

    const page = ctx.pages()[0];
    await page.bringToFront();
    const { tab, box, w, h } = await open(page, 'take');
    await listen(page, box, w, h);
    // out of the way before filming starts
    await page.mouse.move(w * 0.62, h - 2);

    await page.evaluate((cursor) => {
      const log = ((globalThis as any).take = { clock: [] as [number, number][], cards: [] as any[] });
      const v = document.querySelector('video')!;
      const now = () => performance.timeOrigin + performance.now();
      const tick = (t: number, m: any) => { log.clock.push([Math.round(performance.timeOrigin + m.expectedDisplayTime), m.mediaTime]); (v as any).requestVideoFrameCallback(tick); };
      (v as any).requestVideoFrameCallback(tick);
      const root = document.querySelector('[data-page-remix-listen]')!.shadowRoot!;
      const seen = new WeakMap<Element, string>();
      new MutationObserver(() => {
        for (const c of root.querySelectorAll('.card')) {
          const s = (c as HTMLElement).innerText;
          if (seen.get(c) !== s) { log.cards.push({ epoch: now(), video: v.currentTime, first: !seen.has(c), text: s }); seen.set(c, s); }
        }
      }).observe(root, { childList: true, subtree: true, characterData: true });
      if (!cursor) return;
      const c = document.createElement('div');
      c.setAttribute('popover', 'manual');
      c.setAttribute('data-cursor', '');
      c.style.cssText = 'position:fixed;inset:auto;left:0;top:0;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none;width:26px;height:26px;will-change:transform;transform:translate(-99px,-99px)';
      c.innerHTML = '<svg width="26" height="26" viewBox="0 0 26 26" style="display:block;transform-origin:3px 2px;transition:transform .12s"><path d="M3 2v18.2l4.6-4.3 2.9 6.7 3.5-1.5-2.9-6.6h6.3z" fill="#fff" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/></svg>';
      document.documentElement.append(c);
      (c as any).showPopover();
      addEventListener('mousemove', (e) => { c.style.transform = `translate(${e.clientX - 3}px,${e.clientY - 2}px)`; }, true);
      addEventListener('mousedown', () => { (c.firstChild as any).style.transform = 'scale(.8)'; }, true);
      addEventListener('mouseup', () => { (c.firstChild as any).style.transform = ''; }, true);
    }, clean);

    const cdp = await ctx.newCDPSession(page);
    const frames: { file: string; ms: number }[] = [];
    const writing: Promise<void>[] = [];
    cdp.on('Page.screencastFrame', ({ data, sessionId, metadata }) => {
      void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      const f = String(frames.length).padStart(5, '0') + '.jpg';
      frames.push({ file: f, ms: Math.round((metadata.timestamp ?? Date.now() / 1000) * 1000) });
      writing.push(fs.promises.writeFile(path.join(cast, f), Buffer.from(data, 'base64')));
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: clean ? 95 : 92 });
    await sleep(500);
    await page.evaluate(() => void document.querySelector('video')!.play());
    console.log(detector, 'playing');
    const marks: Record<string, number> = {};
    const at = () => page.evaluate(() => document.querySelector('video')!.currentTime);

    if (clean) {
      const stars = script.lines.find((l: any) => /billion/.test(l.text));
      const b = box.locator('.card').filter({ hasText: new RegExp(stars.match, 'i') }).getByRole('button', { name: 'Fact-check' });
      await b.waitFor({ timeout: 40_000 });
      marks.card = await at();
      await sleep(900);
      const r = (await b.boundingBox())!;
      const [x0, y0, x1, y1] = [w * 0.62, h - 2, r.x + r.width * 0.55, r.y + r.height * 0.6];
      const t0 = Date.now();
      for (let k = 0; k < 1; ) {
        k = Math.min(1, (Date.now() - t0) / 1100);
        const e = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
        await page.mouse.move(x0 + (x1 - x0) * e, y0 + (y1 - y0) * e + Math.sin(e * Math.PI) * -28);
        await sleep(8);
      }
      await sleep(350);
      marks.click = await at();
      await page.mouse.down();
      await sleep(90);
      await page.mouse.up();
      await sleep(500);
      // beside the card, so the pointer doesn't cover the verdict
      const [x2, y2] = [r.x - 60, r.y + 50];
      for (let k = 0; k < 1; ) { k = Math.min(1, k + 0.03); const e = 1 - (1 - k) ** 3; await page.mouse.move(x1 + (x2 - x1) * e, y1 + (y2 - y1) * e); await sleep(10); }
      const end = Date.now() + 60_000;
      for (;;) {
        const i = (await items(tab)).items.find((x: any) => x.kind === 'claim' && new RegExp(stars.match, 'i').test(x.text));
        if (i.state === 'done') { marks.verdict = await at(); console.log('verdict', i.verdict, '|', i.answer, '|', i.source); break; }
        if (i.state === 'failed' || Date.now() > end) throw Error('No verdict: ' + JSON.stringify(i));
        await sleep(150);
      }
      await sleep(3000);
      for (let k = 0; k <= 1; k += 0.025) { await page.mouse.move(x2 + (w * 0.55 - x2) * k, y2 + (h - 1 - y2) * k * k); await sleep(12); }
      await page.evaluate(() => (document.querySelector('[data-cursor]') as any).hidePopover());
    }

    const until = Number(opt('seconds', '999'));
    await page.waitForFunction((s) => { const v = document.querySelector('video')!; return v.ended || v.currentTime >= s; }, until, { timeout: 120_000 });
    const ended = Date.now();
    await sleep(500);
    await cdp.send('Page.stopScreencast');
    // whatever the detector still finds after the end is kept in the log, not in the picture
    await sleep(8000);
    const state = await items(tab);
    const { clock, cards } = await page.evaluate(() => (globalThis as any).take);
    await Promise.all(writing);

    const videoAt = (ms: number) => {
      const i = clock.findLastIndex((c: number[]) => c[0] <= ms);
      if (i < 0) return 0;
      return clock[i][1] + Math.min(ms - clock[i][0], ms > ended ? 1e9 : 100) / 1000;
    };
    // the line an item came from, by the words that were said (the speech model may spell them differently)
    const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/));
    const found = state.items.map((i: any) => {
      const said = words(i.said);
      const score = script.lines.map((l: any) => { const t = words(l.text); return [...t].filter((x) => said.has(x)).length / Math.max(t.size, said.size); });
      const line = score.indexOf(Math.max(...score));
      const shown = cards.find((c: any) => c.first && c.text.replace(/\s+/g, ' ').includes(i.text.replace(/\s+/g, ' ')));
      const t = videoAt(shown?.epoch ?? i.at);
      return { kind: i.kind, text: i.text, said: i.said, line, lineKind: script.lines[line].kind, video: +t.toFixed(2), delay: +(t - speech.lines[line].end).toFixed(2), state: i.state, verdict: i.verdict, answer: i.answer, source: i.source };
    });
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ detector, prefs, shot: SHOT, items: found, marks, problem: state.problem, heard: state.heard, cards: cards.map((c: any) => ({ ...c, video: +videoAt(c.epoch).toFixed(2) })), clock, frames }, null, 1));
    const secs = clock.at(-1)[1];
    console.log(name, frames.length, 'frames,', (frames.length / secs).toFixed(1), 'fps; video frames shown', clock.length, 'of', Math.round(secs * 30) + ', longest freeze', Math.round(1000 * Math.max(...clock.slice(1).map((c: number[], i: number) => c[1] - clock[i][1]))), 'ms', marks, state.problem);
    for (const i of found) console.log(`  ${i.video.toFixed(1).padStart(5)}s +${i.delay.toFixed(1)}  ${i.kind} [${i.lineKind}] ${i.text}`);
  } finally {
    await ctx.close();
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}
try {
  for (const d of detectors) await run(d);
} finally {
  server.close();
}
