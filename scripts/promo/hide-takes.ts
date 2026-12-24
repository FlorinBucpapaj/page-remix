/** YouTube and GitHub: the same page with a mod off and on. */
import { launch, openPanel, install, save, sleep, takes } from './browser';
import { pick, measure } from './pieces';

const scenes: Record<string, { url: string; mod: string; ready: string; gone: string; pieces: string; top: number; width?: number }> = {
  youtube: {
    url: 'https://www.youtube.com/results?search_query=hummingbird+slow+motion', mod: 'hide Shorts and end-screen',
    ready: 'grid-shelf-view-model', gone: 'grid-shelf-view-model',
    pieces: 'ytd-video-renderer, grid-shelf-view-model ytm-shorts-lockup-view-model, grid-shelf-view-model yt-section-header-view-model, ytd-mini-guide-entry-renderer, ytd-guide-entry-renderer',
    top: -300,
  },
  github: {
    url: 'https://github.com/' + (process.env.PROMO_PR || 'vuejs/core/pull/16733'), mod: 'hide bot comments',
    ready: '.js-timeline-item, [data-wrapper-timeline-id]', gone: '',
    pieces: '.js-timeline-item, [data-wrapper-timeline-id], .js-discussion > .TimelineItem', top: -150, width: 800,
  },
};
for (const key of process.argv.slice(2) as (keyof typeof scenes)[]) {
  const s = scenes[key];
  const { ctx, sw, site } = await launch(s.width ?? 1040, 1000, 3);
  try {
    await site.goto(s.url, { waitUntil: 'domcontentloaded' });
    await site.locator(s.ready).first().waitFor({ state: 'attached' });
    const panel = await openPanel(ctx, sw, site);
    await sleep(2500);
    await install(panel, s.mod, async step => save(`${key}-panel-${step}.png`, await panel.screenshot()));
    await Promise.all([site.waitForEvent('domcontentloaded'), panel.getByRole('button', { name: 'Refresh', exact: true }).click()]);
    await site.bringToFront();
    // Load lazy images down the page, then settle.
    for (let y = 0; y < 5200; y += 650) { await site.mouse.wheel(0, 650); await sleep(260); }
    await panel.getByRole('tab', { name: 'This site' }).click();
    const sw1 = panel.getByRole('switch').first();
    await sw1.click();
    await panel.locator('.mod-switch[aria-checked="false"]').waitFor();
    await sleep(700);
    // Leave no pending-refresh notice in the frame: both states apply live.
    const dismiss = panel.getByRole('button', { name: 'Dismiss' });
    if (await dismiss.isVisible()) await dismiss.click();
    await site.evaluate('scrollTo(0,0)');
    await sleep(700);
    const n = await pick(site, s.pieces);
    let top = s.top;
    const off0 = await measure(site);
    await sw1.click(); await sleep(800);
    const on0 = await measure(site);
    const removed = off0.blocks.map((b, i) => b && !on0.blocks[i] ? { i, y: Math.round(b[1]), x: Math.round(b[0]), h: Math.round(b[3]) } : null).filter(Boolean);
    console.log(key, n, 'pieces, removed', JSON.stringify(removed));
    if (top < 0) {
      // Scroll to where most removed pieces share the view.
      const ys = removed.map(r => r!.y);
      const best = ys.map(y => ({ y, n: removed.filter(r => r!.y >= y && r!.y + r!.h * .6 < y + 760).length })).sort((a, b) => b.n - a.n || a.y - b.y)[0];
      top = Math.max(0, (best?.y ?? 0) + (top < -1 ? top : -190));
    }
    await sw1.click(); await sleep(500);
    if (await dismiss.isVisible()) await dismiss.click();
    await sleep(300);
    await site.evaluate(y => scrollTo(0, y), top);
    await site.mouse.move((s.width ?? 1040) - 8, 990);
    await sleep(1800);
    save(`${key}-off.png`, await site.screenshot());
    const off = await measure(site);
    save(`${key}-panel-off.png`, await panel.screenshot());
    const sb = await sw1.boundingBox();
    await sw1.click();
    await sleep(900);
    if (await dismiss.isVisible()) await dismiss.click();
    await sleep(500);
    // Hold the last kept piece above the first cut in place, so the page closes up from below.
    const first = off.blocks.findIndex((b, i) => b && b[1] > 40 && b[1] < 1000 && !on0.blocks[i]);
    let a = first - 1;
    while (a > 0 && !(off0.blocks[a] && on0.blocks[a])) a--;
    const shift = a >= 0 && on0.blocks[a] ? on0.blocks[a]![1] - off0.blocks[a]![1] : 0;
    await site.evaluate(y => scrollTo(0, y), top + shift);
    await sleep(1500);
    save(`${key}-on.png`, await site.screenshot());
    const on = await measure(site);
    save(`${key}-panel-on.png`, await panel.screenshot());
    save(`${key}.json`, { off, on, toggle: sb, top });
  } catch (e) {
    console.log(key, String(e).slice(0, 500));
    save(`${key}-error.png`, await site.screenshot());
  }
  await ctx.close();
}
console.log('takes in', takes);
