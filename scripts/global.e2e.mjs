// After npm run build:e2e. Isolated Edge profile and synthetic media only.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const ext = mkdtempSync(path.join(tmpdir(), 'page-remix-global-'));
cpSync('.output/chrome-mv3-e2e', ext, { recursive: true });
// Only this temporary test copy has the grant normally made in the browser prompt.
const file = path.join(ext, 'manifest.json');
const manifest = JSON.parse(readFileSync(file));
manifest.host_permissions = ['*://*/*'];
writeFileSync(file, JSON.stringify(manifest));
const context = await chromium.launchPersistentContext('', {
  channel: process.env.E2E_CHANNEL ?? 'msedge', headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--autoplay-policy=no-user-gesture-required'],
  viewport: { width: 320, height: 840 },
});
try {
  const sw = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', {timeout: 10000});
  const tab = context.pages()[0];
  const loads = [];
  await context.route(/^https?:/, route => {
    if (route.request().resourceType() === 'document') loads.push(route.request().url());
    return route.fulfill({contentType:'text/html', body:`
      <div class="newsletter-popup">Subscribe</div><div class="ad-banner">Ad</div><p>Article</p>
      <video autoplay muted></video><script>
        const c = document.createElement('canvas'), ctx = c.getContext('2d');
        setInterval(() => ctx.fillRect(0,0,30,30), 100);
        document.querySelector('video').srcObject = c.captureStream(10);
      </script>`});
  });
  await tab.goto('https://example.com/private?token=hidden');
  const other = await context.newPage();
  await other.goto('http://other.test/');
  const id = await sw.evaluate(async () => (await chrome.tabs.query({url:'https://example.com/*'}))[0].id);
  const panel = await context.newPage();
  panel.setDefaultTimeout(6000);
  panel.on('pageerror', console.error);
  await panel.goto(`chrome-extension://${new URL(sw.url()).host}/sidepanel.html?tabId=${id}`);
  const click = name => panel.getByRole('button', {name, exact:true}).click();
  await panel.getByRole('switch', {name:'Live fact-check', checked:false}).waitFor();
  const initial = await sw.evaluate(async () => (await chrome.storage.local.get('mods')).mods);
  assert.equal(Object.keys(initial).length, 4);
  assert.ok(Object.values(initial).every(m => m.from === 'starter' && !m.enabled && m.mod.sites.includes('*://*/*')));
  assert.deepEqual(await sw.evaluate(() => chrome.scripting.getRegisteredContentScripts()), []);
  for (const name of ['Total watch time', 'Watch time by website', 'Hide ads and newsletter pop-ups']) {
    await panel.getByRole('switch', {name, exact:true, checked:false}).click();
    await panel.getByRole('switch', {name, exact:true, checked:true}).waitFor();
  }
  assert.equal(await panel.locator('.addon-branch').count(), 1);
  assert.ok(await panel.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth));
  await sw.evaluate(async () => {
    const {mods} = await chrome.storage.local.get('mods');
    const base = mods['global-watch-time'];
    mods.local = {...base, mod:{...base.mod, id:'local', name:'Local', sites:['https://example.com/*'],
      patches:{local:{type:'hide',label:'Local only',target:'.local'}}}};
    await chrome.storage.local.set({mods});
  });
  await panel.evaluate(() => chrome.runtime.sendMessage({type:'sync'}));
  const scripts = () => sw.evaluate(() => chrome.scripting.getRegisteredContentScripts());
  for (const engine of ['collector.js', 'patcher.js']) {
    const regs = (await scripts()).filter(s => s.js.includes(engine));
    assert.deepEqual(regs.map(s => s.matches), [['*://*/*']]);
  }
  await click('Refresh');
  await tab.bringToFront();
  async function checkPage(page) {
    await page.waitForFunction(() => {
      const video = document.querySelector('video');
      return video && !video.paused && video.readyState > 2 && document.visibilityState === 'visible'
        && ['.ad-banner','.newsletter-popup'].every(s => !document.querySelector(s).offsetWidth);
    }, null, {timeout:6000});
    assert.ok(await page.locator('p').isVisible());
  }
  await checkPage(tab);
  assert.deepEqual(loads.map(u => new URL(u).host),['example.com','other.test','example.com']);
  await panel.locator('.mod-open').filter({hasText:'Total watch time'}).click();
  await tab.bringToFront();
  await panel.getByText('example.com',{exact:true}).waitFor({timeout:16000});
  await tab.locator('video').evaluate(v => v.pause());
  await other.bringToFront();
  await other.reload();
  await checkPage(other);
  await panel.getByText('other.test',{exact:true}).waitFor({timeout:16000});
  await other.locator('video').evaluate(v => v.pause());
  assert.deepEqual(await panel.locator('.kpi-value').allTextContents(), ['20s', '2']);
  assert.equal(await panel.locator('.bar-label').count(), 2);
  await click('Back to list');
  await panel.getByRole('switch',{name:'Total watch time',exact:true}).click();
  await panel.getByRole('switch',{name:'Hide ads and newsletter pop-ups'}).click();
  await panel.evaluate(() => chrome.runtime.sendMessage({type:'sync'}));
  assert.ok((await scripts()).every(s => s.matches.every(m => m === 'https://example.com/*')));
  await other.locator('.ad-banner').waitFor({state:'visible', timeout:5000});
  console.log('PASS: global installs, add-on, scoped refresh, HTTP + HTTPS video totals, page hiding, local overlap and pause');
} finally {
  await context.close();
  rmSync(ext, {recursive:true, force:true});
}
