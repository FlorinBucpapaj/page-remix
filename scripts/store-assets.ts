/**
 * Store screenshots (1280×800) and the small promo tile (440×280), taken from
 * the real extension on Twitch, logged out.
 *   npm run build:e2e && npm run store:assets
 * Output: store/assets/. Uses Microsoft Edge (Twitch's H.264 video plays there).
 * Captions live in CAPTIONS below; edit them and re-run to refresh the images.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';

declare const chrome: any;

const EXT = path.resolve('.output/chrome-mv3-e2e');
const OUT = path.resolve('store/assets');
const CHANNEL = process.env.E2E_CHANNEL ?? 'msedge';
const WATCH_SECONDS = Number(process.env.STORE_WATCH_SECONDS ?? 70);
const W = 1280;
const H = 800;
const BAND = 84; // caption band height
const PANEL_W = 400;
// Twitch shows its full sidebar only on wide windows, so the site is captured at
// 1280 wide and scaled down to fit next to the panel.
const SITE_W = 1280;
const SITE_H = Math.round(((H - BAND) * SITE_W) / (W - PANEL_W));
fs.mkdirSync(OUT, { recursive: true });

const CAPTIONS = {
  gallery: 'Ready-made mods for the sites you use',
  previews: 'Live previews when you hover a Twitch channel',
  report: 'See what you actually watch on Twitch',
  ai: 'Build new mods with your own ChatGPT or Claude plan',
  privacy: 'No account. No tracking. Your data stays in your browser.',
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function dismissConsent(page: Page) {
  for (const sel of ['button:has-text("Accept all")', 'button:has-text("Accept All")', 'button:has-text("Accept")']) {
    const b = page.locator(sel).first();
    if (await b.isVisible().catch(() => false)) {
      await b.click().catch(() => {});
      await sleep(500);
      return;
    }
  }
}

/** Chat is live, unmoderated text from strangers: keep it out of store screenshots. */
async function hideChat(page: Page) {
  await page.addStyleTag({ content: '.channel-root__right-column,.right-column{display:none!important}' }).catch(() => {});
  await sleep(500);
}

async function openPanel(ctx: BrowserContext, sw: Worker, extId: string, tabId: number): Promise<Page> {
  const url = `chrome-extension://${extId}/sidepanel.html?tabId=${tabId}`;
  const pageP = ctx.waitForEvent('page', (p) => p.url().startsWith(url));
  await sw.evaluate((u) => chrome.windows.create({ url: u, type: 'popup', width: 420, height: 900 }), url);
  const page = await pageP;
  await page.setViewportSize({ width: PANEL_W, height: H - BAND });
  await page.waitForSelector('.tabs, .report');
  return page;
}

async function tab(panel: Page, name: string) {
  await panel.getByRole('tab', { name }).click();
  await sleep(600);
}

async function install(panel: Page, name: string) {
  await tab(panel, 'Gallery');
  await panel
    .locator('.mod-card', { has: panel.locator('.mod-name', { hasText: name }) })
    .click({ timeout: 10_000 })
    .catch(async (e) => {
      await panel.screenshot({ path: path.join(OUT, 'debug-panel.png') });
      throw e;
    });
  await panel.getByRole('button', { name: /^(Install|Update)$/ }).click();
  await panel.getByText(/Installed “/).waitFor({ timeout: 10_000 });
  // The gallery now shows an "Installed" card; open the report and go back to get the list again.
  await panel.getByRole('button', { name: 'Open report' }).click();
  await panel.getByRole('button', { name: 'Back to list' }).click({ timeout: 10_000 });
  await sleep(500);
}

const png = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Lays out caption band + site (left) + panel (right) and saves a 1280×800 PNG. */
async function compose(ctx: BrowserContext, file: string, caption: string, site: Buffer, panel: Buffer) {
  const page = await ctx.newPage();
  await page.setViewportSize({ width: W, height: H });
  await page.setContent(`<!doctype html><style>
    body{margin:0;width:${W}px;height:${H}px;overflow:hidden;background:#17151f;font:600 34px/1 "Segoe UI",system-ui,sans-serif}
    .band{height:${BAND}px;display:flex;align-items:center;gap:18px;padding:0 32px;background:#554bd3;color:#fff}
    .band img{width:44px;height:44px}
    .row{display:flex;height:${H - BAND}px}
    .row img{display:block;height:100%}
    .site{width:${W - PANEL_W}px}
    .panel{border-left:1px solid #2c2a36}
  </style><div class="band"><img src="${png(fs.readFileSync(path.resolve('public/icon/128.png')))}">${esc(caption)}</div>
  <div class="row"><img class="site" src="${png(site)}"><img class="panel" src="${png(panel)}"></div>`);
  await page.screenshot({ path: path.join(OUT, file) });
  await page.close();
  console.log('wrote', file);
}

async function promoTile(ctx: BrowserContext) {
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 440, height: 280 });
  await page.setContent(`<!doctype html><style>
    body{margin:0;width:440px;height:280px;background:#554bd3;color:#fff;font-family:"Segoe UI",system-ui,sans-serif;display:flex;flex-direction:column;justify-content:center;padding:0 36px;box-sizing:border-box}
    .t{display:flex;align-items:center;gap:14px;font-weight:700;font-size:40px;line-height:1}
    .t img{width:64px;height:64px;background:#fff;border-radius:14px;padding:6px}
    p{font-weight:500;font-size:21px;line-height:1.3;margin:18px 0 0}
  </style><div class="t"><img src="${png(fs.readFileSync(path.resolve('public/icon/128.png')))}">Page Remix</div>
  <p>Mods for the sites you use. Your data stays in your browser.</p>`);
  await page.screenshot({ path: path.join(OUT, 'promo-small-440x280.png') });
  await page.close();
  console.log('wrote promo-small-440x280.png');
}

async function main() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pageremix-store-'));
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    channel: CHANNEL,
    headless: !process.env.E2E_HEADED,
    viewport: { width: SITE_W, height: SITE_H },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  });
  try {
    // STORE_ONLY=promo re-renders just the promo tile.
    if (process.env.STORE_ONLY === 'promo') return void (await promoTile(ctx));
    const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 20_000 }));
    const extId = new URL(sw.url()).host;

    const twitch = ctx.pages()[0] ?? (await ctx.newPage());
    await twitch.goto('https://www.twitch.tv/directory/category/minecraft', { waitUntil: 'domcontentloaded' });
    await dismissConsent(twitch);
    const card = twitch.locator('a[data-a-target="preview-card-image-link"]').first();
    await card.waitFor({ timeout: 30_000 });
    const channelPath = (await card.getAttribute('href')) ?? '';
    await twitch.goto(`https://www.twitch.tv${channelPath}`, { waitUntil: 'domcontentloaded' });
    await dismissConsent(twitch);
    await sleep(6000);
    // More room for the video: collapse chat.
    await hideChat(twitch);

    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({})).find((t: any) => t.url?.startsWith('https://www.twitch.tv/'))?.id ?? -1);
    const panel = await openPanel(ctx, sw, extId, tabId);

    // 1. Gallery
    await tab(panel, 'Gallery');
    await panel.getByRole('button', { name: 'This site', exact: true }).click().catch(() => {});
    await sleep(500);
    await compose(ctx, '1-gallery.png', CAPTIONS.gallery, await twitch.screenshot(), await panel.screenshot());

    // 2. Hover previews (and the Clip button next to Follow)
    await install(panel, 'Twitch: live previews and a Clip button');
    await install(panel, 'Twitch: what you actually watch');
    await twitch.reload({ waitUntil: 'domcontentloaded' });
    await dismissConsent(twitch);
    await sleep(6000);
    await hideChat(twitch);
    await tab(panel, 'This site');
    await twitch.locator('a.side-nav-card__link').first().hover();
    await sleep(7000);
    await compose(ctx, '2-previews.png', CAPTIONS.previews, await twitch.screenshot(), await panel.screenshot());

    // 3. Watch-time report
    await twitch.mouse.move(600, 400);
    console.log(`watching for ${WATCH_SECONDS}s so the report has data…`);
    await sleep(WATCH_SECONDS * 1000);
    await tab(panel, 'This site');
    await panel.getByText('Twitch: what you actually watch').first().click();
    await sleep(2000);
    await compose(ctx, '3-report.png', CAPTIONS.report, await twitch.screenshot(), await panel.screenshot());
    await panel.getByRole('button', { name: 'Back to list' }).click().catch(() => {});

    // 4. Ask AI
    await tab(panel, 'Ask AI');
    await sleep(1500);
    await compose(ctx, '4-ask-ai.png', CAPTIONS.ai, await twitch.screenshot(), await panel.screenshot());

    // 5. Privacy: Settings
    await panel.getByRole('button', { name: 'Settings' }).click();
    await sleep(1000);
    await compose(ctx, '5-privacy.png', CAPTIONS.privacy, await twitch.screenshot(), await panel.screenshot());

    await promoTile(ctx);
  } finally {
    await ctx.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
