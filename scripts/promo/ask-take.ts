/** Film a real Ask AI run on Wikipedia: prompt, work, proposal, install, result. */
import { launch, openPanel, save, sleep } from './browser';
import { pick, measure } from './pieces';
import { PROMPT } from './prompt';
const { ctx, sw, site } = await launch(1040, 1000, 3);
const log: { file: string; ms: number }[] = [];
try {
  await site.goto('https://en.wikipedia.org/wiki/Honey', { waitUntil: 'load' });
  await sleep(1200);
  const panel = await openPanel(ctx, sw, site);
  await panel.getByRole('tab', { name: 'Ask AI' }).click();
  const input = panel.getByRole('textbox', { name: 'Message' });
  await input.waitFor();
  await sleep(2500);
  save('ask-empty.png', await panel.screenshot());
  await input.click();
  // One frame per typed word; the edit interpolates letters from the composer text.
  let typed = '';
  const words = PROMPT.split(/(?<= )/);
  for (const [i, w] of words.entries()) {
    typed += w;
    await input.fill(typed);
    save(`ask-type-${String(i).padStart(2, '0')}.png`, await panel.screenshot({ caret: 'hide' }));
  }
  const send = panel.getByRole('button', { name: 'Send', exact: true });
  const boxes: Record<string, any> = { send: await send.boundingBox(), input: await input.boundingBox() };
  await send.click();
  const start = Date.now();
  const review = panel.getByRole('button', { name: 'Review & install' });
  for (let i = 0; Date.now() - start < 480_000; i++) {
    const allow = panel.getByRole('button', { name: 'Allow', exact: true });
    const file = `ask-run-${String(i).padStart(3, '0')}.png`;
    save(file, await panel.screenshot());
    log.push({ file, ms: Date.now() - start });
    if (await allow.isVisible()) { console.log('approval:', await panel.locator('.approval').innerText()); await allow.click(); }
    if (await review.isVisible() && !await panel.getByRole('button', { name: 'Stop', exact: true }).isVisible()) break;
    await sleep(900);
  }
  await review.scrollIntoViewIfNeeded();
  await sleep(600);
  boxes.review = await review.boundingBox();
  save('ask-proposal.png', await panel.screenshot());
  console.log(await panel.locator('.messages').innerText());
  await review.click();
  const button = panel.getByRole('button', { name: 'Install', exact: true });
  await button.waitFor();
  await sleep(500);
  save('ask-review-top.png', await panel.screenshot());
  await button.scrollIntoViewIfNeeded();
  await sleep(300);
  boxes.install = await button.boundingBox();
  save('ask-review.png', await panel.screenshot());
  await button.click();
  await sleep(1500);
  save('ask-done.png', await panel.screenshot());
  const mods = await sw.evaluate(async () => (globalThis as any).chrome.storage.local.get(null));
  save('ask-storage.json', mods);
  const refresh = panel.getByRole('button', { name: 'Refresh', exact: true });
  if (await refresh.isVisible()) { boxes.refresh = await refresh.boundingBox(); await Promise.all([site.waitForEvent('load'), refresh.click()]); await sleep(2500); }
  await panel.getByRole('tab', { name: 'This site' }).click();
  const toggle = panel.getByRole('switch').first();
  const dismiss = panel.getByRole('button', { name: 'Dismiss' });
  await toggle.click(); await sleep(700);
  if (await dismiss.isVisible()) await dismiss.click();
  await sleep(300);
  await pick(site, 'body *');
  const content = '#firstHeading, .mw-page-container';
  await site.evaluate('scrollTo(0,0)'); await sleep(700);
  boxes.toggle = await toggle.boundingBox();
  save('ask-off.png', await site.screenshot());
  save('ask-panel-off.png', await panel.screenshot());
  const off = await measure(site, content);
  await toggle.click(); await sleep(900);
  if (await dismiss.isVisible()) await dismiss.click();
  await site.evaluate('scrollTo(0,0)'); await sleep(700);
  save('ask-on.png', await site.screenshot());
  save('ask-panel-on.png', await panel.screenshot());
  save('ask.json', { off, on: await measure(site, content), boxes, log });
} catch (e) {
  console.log(String(e).slice(0, 700));
  for (const [i, p] of ctx.pages().entries()) save(`ask-error-${i}.png`, await p.screenshot().catch(() => Buffer.from('')));
}
await ctx.close();
