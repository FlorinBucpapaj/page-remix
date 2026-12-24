/** Wikipedia reading report with real reading time. Runs about 9 minutes. */
import { launch, openPanel, install, save, sleep } from './browser';
const { ctx, sw, site } = await launch(1040, 1000, 3);
const wiki = 'https://en.wikipedia.org/wiki/';
await site.goto(wiki + 'Honey', { waitUntil: 'load' });
const panel = await openPanel(ctx, sw, site);
await panel.setViewportSize({ width: 470, height: 860 });
await install(panel, 'what you read');
await panel.getByRole('button', { name: 'Refresh', exact: true }).click();
await sleep(2000);
// One article leads to another. Every second here is really spent on the page.
const plan: [string, number][] = [['Honey', 155], ['Waggle_dance', 125], ['Bee', 80], ['Beeswax', 65], ['Candle', 50], ['Lighthouse', 35], ['Fog', 20]];
for (const [article, secs] of plan) {
  await site.goto(wiki + article, { waitUntil: 'load' });
  await site.bringToFront();
  await sleep(secs * 1000);
  console.log(article, secs);
}
await panel.getByRole('tab', { name: 'This site' }).click();
await panel.locator('.mod-open').first().click();
await sleep(2500);
save('report-site.png', await site.screenshot());
save('report-panel.png', await panel.screenshot());
const h = await panel.evaluate(`document.querySelector('main, .report').scrollHeight`) as number;
await panel.setViewportSize({ width: 470, height: Math.min(2600, h + 160) });
await sleep(800);
save('report-tall.png', await panel.screenshot());
// Row edges of the "most time" table, for the highlight in the edit.
const rows = await panel.evaluate(`[...document.querySelector('table').querySelectorAll('tbody tr')].map(r => r.getBoundingClientRect()).flatMap((r, i) => i ? [r.bottom] : [r.top, r.bottom])`) as number[];
save('report.json', { top: rows[0] - 7, rows });
save('report-storage.json', await sw.evaluate(async () => (globalThis as any).chrome.storage.local.get(null)));
await ctx.close();
