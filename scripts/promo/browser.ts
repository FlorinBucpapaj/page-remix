/** Shared helpers for filming the real extension in a logged-out Edge profile. */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';

declare const chrome: any;
export const takes = path.resolve(process.env.PROMO_TAKES || 'test-results/promo');
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export const PANEL = { width: 380, height: 860 };

export async function launch(width: number, height: number, scale = 2, args: string[] = []) {
  const ext = path.resolve('.output/chrome-mv3-e2e');
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'msedge', headless: true, locale: 'en-US', timezoneId: 'America/New_York', colorScheme: 'light',
    viewport: { width, height }, deviceScaleFactor: scale,
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext, '--mute-audio', ...args],
  });
  ctx.setDefaultTimeout(25000);
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
  const site = ctx.pages()[0] ?? await ctx.newPage();
  // tsx keeps function names with this helper, also inside evaluate().
  await ctx.addInitScript('globalThis.__name = f => f');
  return { ctx, sw, site };
}

export async function openPanel(ctx: BrowserContext, sw: Worker, site: Page) {
  const tabId = await sw.evaluate(async href =>
    (await chrome.tabs.query({})).find((t: any) => t.url === href)?.id, site.url());
  if (!tabId) throw Error('No tab for ' + site.url());
  const url = 'chrome-extension://' + new URL(sw.url()).host + '/sidepanel.html?tabId=' + tabId;
  const opening = ctx.waitForEvent('page', p => p.url().startsWith(url));
  await sw.evaluate(url => chrome.windows.create({ url, type: 'popup', width: 400, height: 950 }), url);
  const panel = await opening;
  await panel.setViewportSize(PANEL);
  await panel.waitForSelector('.tabs');
  return panel;
}

export async function install(panel: Page, name: string, film?: (step: string) => Promise<void>) {
  await panel.getByRole('tab', { name: 'Gallery' }).click();
  await panel.getByRole('button', { name: 'This site', exact: true }).click();
  await sleep(400);
  await film?.('gallery');
  await panel.locator('.mod-card').filter({ hasText: name }).first().click();
  await sleep(400);
  await film?.('review');
  await panel.getByRole('button', { name: 'Install', exact: true }).click();
  await panel.getByText(/Installed “/).waitFor();
  await film?.('installed');
}

export function save(name: string, data: Buffer | object) {
  fs.mkdirSync(takes, { recursive: true });
  const file = path.join(takes, name);
  fs.writeFileSync(file, Buffer.isBuffer(data) ? data : JSON.stringify(data));
  console.log('saved', name);
}
