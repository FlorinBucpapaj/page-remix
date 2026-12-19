// Run after npm run build:e2e. Uses only an intercepted page in a temporary profile.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';

const ext = path.resolve('.output/chrome-mv3-e2e');
const context = await chromium.launchPersistentContext('', {
  channel: process.env.E2E_CHANNEL ?? 'msedge',
  headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  viewport: { width: 320, height: 760 },
  colorScheme: 'light',
});
try {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 10000 });
  const site = context.pages()[0];
  await site.route('https://example.com/**', route => route.fulfill({
    contentType: 'text/html',
    body: '<style>html,body{background:#182c40;color:white}</style>Sample site',
  }));
  await site.goto('https://example.com/');
  const id = await worker.evaluate(async () => {
    // Older installations stored no theme preference.
    await chrome.storage.local.set({ prefs: { matchSiteStyle: false, keepChats: 50 } });
    return (await chrome.tabs.query({ url: 'https://example.com/*' }))[0].id;
  });
  const panel = await context.newPage();
  panel.setDefaultTimeout(5000);
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/sidepanel.html?tabId=${id}`);
  const settings = () => panel.getByRole('button', { name: 'Settings' }).click();
  const matches = panel.getByLabel("Match the site's style");
  const pick = name => panel.locator('.panel-theme-options label').getByText(name).click();
  const check = async (mode, bg) => {
    await panel.waitForFunction(([mode, bg]) => getComputedStyle(document.documentElement).colorScheme === mode
      && getComputedStyle(document.body).backgroundColor === bg, [mode, bg]);
    assert.ok(await panel.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth));
  };
  const light = () => check('light', 'rgb(247, 248, 252)');
  const dark = () => check('dark', 'rgb(17, 23, 29)');
  await settings();
  await light();
  assert.ok(await panel.getByRole('radio', { name: 'Computer' }).isChecked());
  await panel.emulateMedia({ colorScheme: 'dark' });
  await dark();
  await pick('Light');
  await light();
  await panel.reload();
  await settings();
  await light();
  assert.ok(await panel.getByRole('radio', { name: 'Light' }).isChecked());
  await matches.check();
  await check('dark', 'rgb(24, 44, 64)');
  assert.equal(await panel.locator('.panel-theme-options input:disabled').count(), 3);
  await matches.uncheck();
  await light();
  await panel.emulateMedia({ colorScheme: 'light' });
  await pick('Dark');
  await dark();
  await pick('Computer');
  await light();
  await panel.waitForFunction(async () => (await chrome.storage.local.get('prefs')).prefs.panelTheme === 'system');
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('prefs')).prefs.keepChats), 50);
  console.log('PASS: legacy preferences, live computer theme, dark/light overrides, persistence, site priority and 320px width.');
} finally {
  await context.close();
}
