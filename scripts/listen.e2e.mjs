// Live fact-check, end to end. After npm run build:e2e and npm run companion:install, on Windows.
// Real extension, companion and speech model, in an isolated Edge profile. The speech is made with
// Windows' own voices. Items are found by the detector in LISTEN_DETECTOR (default: local, free);
// one claim and one question are checked with your Claude login (Haiku) unless LISTEN_CHECK=0; then a
// stand-in for the claude command fails in the usual ways instead.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const detector = process.env.LISTEN_DETECTOR ?? 'local';
const checks = process.env.LISTEN_CHECK !== '0';
const shots = process.env.LISTEN_SHOTS;
const dir = mkdtempSync(path.join(tmpdir(), 'page-remix-listen-'));
const ext = path.join(dir, 'ext');
cpSync('.output/chrome-mv3-e2e', ext, { recursive: true });
const manifestFile = path.join(ext, 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestFile));
manifest.host_permissions = ['*://*/*'];
writeFileSync(manifestFile, JSON.stringify(manifest));

const SPEECH = {
  space: 'The Milky Way galaxy has thirteen billion stars in it. By the way, what is the capital of Australia? I had pizza yesterday and it was really good. Thank you all for watching today.',
  history: 'The Great Wall of China is visible from the moon. Light from the sun takes about eight minutes to reach the Earth. I really like this song. Let me fix my microphone.',
  // played later in the first video's player
  ocean: 'The Pacific Ocean covers about one third of the surface of the Earth. Thank you all for watching today.',
  // noticing that takes a few seconds, so nothing important is said first
  everest: 'Hello everyone and welcome back. I hope you are all having a lovely day today. Mount Everest is eight thousand eight hundred metres tall. Thank you all for watching today.',
  tower: 'Hello everyone and welcome back to the channel. I hope you are all having a lovely day today. Let us get started. The Eiffel Tower in Paris is three hundred and thirty metres tall. Thank you all for watching today.',
};
const ps = Object.entries(SPEECH).map(([n, t]) => `$s.SetOutputToWaveFile('${path.join(dir, n)}.wav'); $s.Speak('${t}');`).join(' ');
execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ${ps} $s.Dispose()`]);

const calls = path.join(dir, 'calls.txt');
if (!checks) {
  // first the plan's limit, then a refusal, then an answer
  writeFileSync(calls, '');
  writeFileSync(path.join(dir, 'claude.cmd'), '@node "%~dp0claude-stand-in.mjs" %*\r\n');
  writeFileSync(path.join(dir, 'claude-stand-in.mjs'), `import fs from 'node:fs';
if (process.argv.includes('--version')) { console.log('2.1.0 (Claude Code)'); process.exit(0); }
fs.readFileSync(0);
const calls = ${JSON.stringify(calls)};
fs.appendFileSync(calls, 'x');
const n = fs.readFileSync(calls, 'utf8').length;
const say = (result, more) => console.log(JSON.stringify({ type: 'result', result, ...more }));
if (n === 1) { say("You've hit your limit · resets 3am", { is_error: true, modelUsage: {} }); process.exit(1); }
say(n === 2 ? "I can't help with that." : '{"verdict":"false","answer":"100 to 400 billion.","source":""}', { modelUsage: { m: { inputTokens: 2, cacheReadInputTokens: 5000, outputTokens: 98 } } });`);
  process.env.PATH = `${dir};${process.env.PATH}`;
}

const server = http.createServer((q, r) => {
  const name = q.url.slice(1).replace(/\.wav$/, '');
  if (!SPEECH[name]) return r.writeHead(404).end();
  if (q.url.endsWith('.wav')) return r.writeHead(200, { 'content-type': 'audio/wav' }).end(readFileSync(path.join(dir, `${name}.wav`)));
  // a strict page: nothing the extension does may depend on the page's own policy
  r.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'" });
  const player = `<style>body{margin:0;background:#ddd}#player{position:relative}video{background:#223;width:760px;height:428px;display:block}#spare{position:absolute;inset:0;opacity:0;pointer-events:none}</style><div id="player"><video src="/${name}.wav" controls muted></video><video id="spare" muted></video></div>`;
  // The second page starts with both videos inside Reddit's fixed viewer, before the first scan.
  const reddit = `<shreddit-player-2 style="position:fixed;inset:0"><template shadowrootmode="open">
    <reddit-video-player><template shadowrootmode="open">${player}</template></reddit-video-player>
  </template></shreddit-player-2>`;
  r.end(`<title>${name}</title>${name === 'history' ? reddit : player}`);
}).listen(0, '127.0.0.1');
await new Promise((ok) => server.once('listening', ok));
const base = `http://localhost:${server.address().port}`;

const context = await chromium.launchPersistentContext(path.join(dir, 'profile'), {
  channel: process.env.E2E_CHANNEL ?? 'msedge', headless: true, viewport: { width: 900, height: 700 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--autoplay-policy=no-user-gesture-required'],
});
const t0 = Date.now();
const step = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s ${s}`);
try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 10_000 }));
  await sw.evaluate(async (d) => {
    const cur = (await chrome.storage.local.get('prefs')).prefs ?? {};
    await chrome.storage.local.set({ prefs: { ...cur, listen: { detector: d, everySeconds: 10, autoAnswer: false, cardSeconds: 0 } } });
  }, detector);
  const names = ['space', 'history'];
  const pages = {};
  for (const n of names) {
    pages[n] = n === names[0] ? context.pages()[0] : await context.newPage();
    pages[n].on('pageerror', (e) => console.error('page error', e.message));
    await pages[n].goto(`${base}/${n}`);
  }
  const ids = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, `${base}/${n}`)])));

  // Exercise gallery reinstallation and its AI disclosure after removal.
  await sw.evaluate(async () => {
    const { mods } = await chrome.storage.local.get('mods');
    delete mods['global-live-fact-check'];
    await chrome.storage.local.set({ mods });
  });
  const panel = await context.newPage();
  panel.setDefaultTimeout(8000);
  panel.on('pageerror', (e) => console.error('panel error', e.message));
  await panel.setViewportSize({ width: 380, height: 900 });
  await panel.goto(`chrome-extension://${new URL(sw.url()).host}/sidepanel.html?tabId=${ids.space}`);
  await panel.getByRole('tab', { name: 'Gallery' }).click();
  await panel.getByRole('button', { name: 'Global', exact: true }).click();
  await panel.locator('.mod-card').filter({ has: panel.getByText('Live fact-check', { exact: true }) }).click();
  await panel.getByText('Sends to AI:').waitFor();
  if (shots) await panel.screenshot({ path: path.join(shots, 'install.png'), fullPage: true });
  await panel.getByRole('button', { name: 'Install', exact: true }).click();
  await panel.getByRole('button', { name: 'Open report', exact: true }).click();
  await panel.getByRole('heading', { name: 'Heard in this tab' }).waitFor();
  step('installed');

  // both videos at once, muted: nothing is played aloud, and it must still be heard
  for (const n of names) await pages[n].reload();
  const box = (p) => p.locator('[data-page-remix-listen]');
  for (const n of names) {
    const p = pages[n];
    await p.bringToFront();
    await box(p).waitFor({ state: 'attached', timeout: 8000 });
    await p.mouse.move(300, 200);
    // like Kick, the page has an empty second player on top of the real one
    const button = box(p).getByRole('button', { name: 'Listen' }).filter({ visible: true });
    await button.waitFor({ timeout: 5000 });
    assert.equal(await button.count(), 1, 'one button, though there are two players');
    if (n === 'space') {
      // like Kick's reward window: a decorative clip (with sound, but muted) in a window over the page
      await p.evaluate(() => {
        const w = document.createElement('div');
        w.id = 'reward';
        w.style.cssText = 'position:fixed;inset:0;background:#000c';
        w.innerHTML = '<video src="/everest.wav" autoplay loop muted aria-hidden="true" style="width:500px;height:300px;margin:60px"></video>';
        document.body.append(w);
      });
      const shown = box(p).locator('.listen.show').filter({ visible: true });
      await p.mouse.move(310, 210);
      for (let i = 0; i < 25 && (await shown.count()); i++) await p.waitForTimeout(100);
      await p.waitForTimeout(1200); // by now the clip was noticed too
      await p.mouse.move(300, 200);
      await p.waitForTimeout(200);
      assert.equal(await shown.count(), 0, 'no button on the decorative clip, nor on the video behind the window');
      await p.evaluate(() => document.querySelector('#reward').remove());
      await p.waitForTimeout(1100);
      await p.mouse.move(300, 201);
    }
    if (n === 'history') {
      // Fullscreen the Reddit host itself. Its shadow tree has no slot for overlays.
      await p.locator('shreddit-player-2').evaluate((host) => host.requestFullscreen());
      await p.waitForFunction(() => document.fullscreenElement !== null);
      await p.mouse.move(301, 201);
    }
    await button.click({ timeout: 5000 });
    await p.locator('video').first().evaluate((v) => v.play());
  }
  step('listening to both');
  const state = (n) => sw.evaluate(async (k) => (await chrome.storage.session.get(k))[k], `listen:${ids[n]}`);
  async function until(what, fn, ms = 40_000) {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`Timed out: ${what}. ${JSON.stringify(await Promise.all(names.map(state)))}`);
      await new Promise((ok) => setTimeout(ok, 250));
    }
  }
  const has = async (n, kind, re) => (await state(n))?.items.find((i) => i.kind === kind && re.test(i.text));
  await Promise.all([
    until('claim in the first video', () => has('space', 'claim', /billion/i)),
    until('question in the first video', () => has('space', 'question', /Australia/i)),
    until('claim in the second video', () => has('history', 'claim', /Great Wall|eight minutes/i)),
  ]);
  const [a, b] = [await state('space'), await state('history')];
  assert.ok(!a.items.some((i) => /wall|sun/i.test(i.text)) && !b.items.some((i) => /milky|australia/i.test(i.text)), 'items stay with their own video');
  assert.ok(![...a.items, ...b.items].some((i) => /pizza|song|microphone|watching/i.test(i.text)), 'small talk is left out');
  assert.equal(a.items[0].about?.title, 'space', 'items know which video they are from');
  step(`found: ${[...a.items, ...b.items].map((i) => `${i.kind} "${i.text}"`).join(', ')}`);

  const reddit = pages.history;
  const claim = box(reddit).locator('.card').filter({ hasText: /Great Wall|eight minutes/i }).first();
  await claim.getByRole('button', { name: 'Dismiss' }).click({ timeout: 5000 });
  await reddit.evaluate(() => document.exitFullscreen());
  await reddit.waitForFunction(() => document.querySelector('[data-page-remix-listen]')?.parentNode === document.documentElement);
  await box(reddit).getByRole('button', { name: 'Listening' }).waitFor({ timeout: 5000 });
  step('Reddit fullscreen: started listening, dismissed a claim and kept listening after exit');

  const first = pages.space;
  await first.bringToFront();
  // tall enough for every card, so none makes room for another
  await first.addStyleTag({ content: 'video{height:640px!important}' });
  const card = (re) => box(first).locator('.card').filter({ hasText: re });
  await card(/billion/i).waitFor();
  if (shots) await first.screenshot({ path: path.join(shots, 'cards.png') });
  if (checks) {
    await card(/billion/i).getByRole('button', { name: 'Fact-check' }).click();
    await card(/Australia/i).getByRole('button', { name: 'Answer' }).click();
    const [claim, question] = await Promise.all([
      until('verdict', async () => { const i = await has('space', 'claim', /billion/i); return i.state !== 'checking' && i; }, 60_000),
      until('answer', async () => { const i = await has('space', 'question', /Australia/i); return i.state !== 'checking' && i; }, 60_000),
    ]);
    assert.equal(claim.verdict, 'false', JSON.stringify(claim));
    assert.match(question.answer ?? '', /Canberra/, JSON.stringify(question));
    await card(/False/).waitFor();
    step(`checked: ${claim.verdict}: ${claim.answer} | ${question.answer}`);
    if (shots) await first.screenshot({ path: path.join(shots, 'answers.png') });
    await panel.getByText('Canberra').first().waitFor();
  } else {
    const seconds = (cardSeconds) => sw.evaluate(async (cardSeconds) => {
      const { prefs } = await chrome.storage.local.get('prefs');
      await chrome.storage.local.set({ prefs: { ...prefs, listen: { ...prefs.listen, cardSeconds } } });
    }, cardSeconds);
    await seconds(2);
    await card(/billion/i).getByRole('button', { name: 'Fact-check' }).click();
    await first.mouse.move(100, 600);
    await card(/Couldn't check this/).getByText('Your Claude plan’s limit is reached (resets 3am).').waitFor({ timeout: 10_000 });
    await first.waitForTimeout(3500);
    if (shots) await first.screenshot({ path: path.join(shots, 'failed.png') });
    assert.equal(await card(/Couldn't check this/).count(), 1, 'a failed check stays until the user has seen it');
    await seconds(0);
    await card(/billion/i).getByRole('button', { name: 'Try again' }).click();
    await card(/False.*100 to 400 billion/s).waitFor({ timeout: 10_000 });
    assert.equal(readFileSync(calls, 'utf8').length, 3, 'a refusal is asked once more');
    step('a failed check says why and stays; a refusal is tried again');
  }
  await panel.setViewportSize({ width: 380, height: 2100 });
  await panel.getByRole('radio', { name: /On this computer, small/ }).waitFor();
  if (shots) await panel.screenshot({ path: path.join(shots, 'panel.png') });
  assert.ok(await panel.locator('.report').evaluate((e) => e.scrollWidth <= e.clientWidth), 'the panel does not scroll sideways');

  // Settings → Resource use counts the listening: this script, the companion and the AI calls
  const settings = await context.newPage();
  settings.on('pageerror', (e) => console.error('settings error', e.message));
  await settings.setViewportSize({ width: 380, height: 1500 });
  await settings.goto(`chrome-extension://${new URL(sw.url()).host}/sidepanel.html?tabId=${ids.space}`);
  await settings.getByRole('button', { name: 'Settings' }).first().click();
  const resources = settings.locator('[aria-controls="set-resource-use"]');
  if ((await resources.getAttribute('aria-expanded')) !== 'true') await resources.click();
  const metric = (name) => settings.locator('.metric').filter({ has: settings.locator('.metric-name', { hasText: new RegExp(`^${name}$`) }) });
  await metric('Live fact-check').getByText(/CPU [\d.<]+% · RAM \d/).waitFor({ timeout: 15_000 });
  await metric('Live fact-check').getByText('2 videos').waitFor();
  await metric('Live fact-check').getByText(checks ? /Checking with Claude: \d+ calls, \d/ : 'Checking with Claude: 2 calls, 10k tokens').waitFor();
  await settings.locator('.metric-list').getByText(/Live fact-check/).first().waitFor();
  if (shots) await settings.screenshot({ path: path.join(shots, 'usage.png'), fullPage: true });
  step(`resource use: ${(await metric('Live fact-check').innerText()).split('\n').slice(0, 4).join(' | ')}`);
  await settings.close();
  await first.bringToFront();

  // fullscreen: cards stay on top of the video
  await first.evaluate(() => document.querySelector('#player').requestFullscreen());
  await first.waitForFunction(() => document.fullscreenElement?.querySelector('[data-page-remix-listen]'));
  const dismissed = async () => (await has('space', 'claim', /billion/i)).state === 'dismissed';
  await card(/billion/i).getByRole('button', { name: 'Dismiss' }).click();
  await until('a click in fullscreen', dismissed, 5000);
  await first.evaluate(() => document.exitFullscreen());
  await first.waitForFunction(() => document.querySelector('[data-page-remix-listen]')?.parentNode === document.documentElement);
  await card(/Australia/i).waitFor();
  step('cards work in fullscreen');

  // another stream opens in the same player, as on Twitch: a fresh start, without the old stream's words and cards
  const swap = (name) => first.evaluate((n) => { const v = document.querySelector('video'); v.src = `/${n}.wav`; return v.play(); }, name);
  await sw.evaluate(async () => {
    const { prefs } = await chrome.storage.local.get('prefs');
    await chrome.storage.local.set({ prefs: { ...prefs, listen: { ...prefs.listen, cardSeconds: 6 } } });
  });
  // pointing at the countdown offers a pin; the pinned card outlives everything below
  const pin = card(/Australia/i).locator('.pin');
  await pin.hover();
  await pin.getByText('Pin', { exact: true }).waitFor({ timeout: 3000 });
  if (shots) await first.screenshot({ path: path.join(shots, 'pin.png') });
  await pin.click();
  await first.mouse.move(100, 600); // off the cards
  await pin.getByText('Pinned').waitFor({ timeout: 3000 });
  await first.evaluate(() => history.pushState(null, '', '/another'));
  await swap('ocean');
  const ocean = await until('a claim after the video was swapped', () => has('space', 'claim', /Pacific/i));
  assert.doesNotMatch(ocean.context, /Milky|Australia/i, 'streams stay apart');
  assert.equal(await card(/eight|8 minutes|Milky/i).count(), 0, 'cards of the old stream are gone');
  // the card counts down, waits under the pointer, then goes
  const left = card(/Pacific/i).locator('.left');
  await until('the countdown', async () => /^[1-4]s$/.test(await left.textContent()), 6000);
  if (shots) await first.screenshot({ path: path.join(shots, 'countdown.png') });
  assert.ok(await left.isVisible());
  await card(/Pacific/i).locator('.pin').hover();
  await card(/Pacific/i).getByText('Pin', { exact: true }).waitFor({ timeout: 3000 });
  assert.ok(!(await left.isVisible()), 'the pin takes the place of the seconds');
  if (shots) await first.screenshot({ path: path.join(shots, 'pin-hover.png') });
  await first.waitForTimeout(1500);
  assert.equal(await left.textContent(), '6s', 'the countdown waits under the pointer');
  await first.mouse.move(100, 600);
  await card(/Pacific/i).waitFor({ state: 'detached', timeout: 8000 });
  assert.equal(await card(/Australia/i).count(), 1, 'the pinned card stays');
  if (shots) await first.screenshot({ path: path.join(shots, 'pinned.png') });
  step('cards count down and go, a pinned one stays');
  // the player loads something else and nothing announces it: the missing sound does
  await first.evaluate(() => { for (const t of ['emptied', 'loadeddata', 'playing']) window.addEventListener(t, (e) => e.stopImmediatePropagation(), true); });
  await first.addStyleTag({ content: 'video{height:200px!important}' });
  await swap('tower');
  await until('a claim after a silent swap', () => has('space', 'claim', /Eiffel|metres/i));
  step('keeps listening when the player swaps its video');
  // the video is now too small for two cards: the pinned one keeps its place
  assert.equal(await card(/Eiffel|metres/i).count(), 0, 'the new card waits in the side panel');
  await pin.click();
  await first.mouse.move(100, 600);
  await card(/Australia/i).waitFor({ state: 'detached', timeout: 8000 });
  step('a pinned card keeps its place, and goes once it is unpinned');

  // the site plays on in its second player: listening goes along
  await first.evaluate(() => {
    document.querySelector('video').pause();
    const v = document.querySelector('#spare');
    v.src = '/everest.wav';
    return v.play();
  });
  await until('a claim from the second player', () => has('space', 'claim', /Everest/i));
  assert.equal(await box(first).locator('.listen').filter({ visible: true }).count(), 1, 'one button for both players');
  step('follows the site to another player in the same place');

  // stopping and turning the mod off
  await box(first).getByRole('button', { name: 'Listening' }).click();
  await until('stopped', async () => (await state('space')).listening === 0, 5000);
  assert.equal((await state('history')).listening, 1, 'the other video keeps listening');
  await sw.evaluate(async () => {
    const { mods } = await chrome.storage.local.get('mods');
    mods['global-live-fact-check'].enabled = false;
    await chrome.storage.local.set({ mods });
  });
  await until('off everywhere', async () => (await state('history')).listening === 0, 5000);
  await box(first).locator('.ui').first().waitFor({ state: 'detached', timeout: 5000 });
  step('stops on click, and everywhere when the mod is paused');
  console.log('PASS');
} finally {
  await context.close();
  server.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
