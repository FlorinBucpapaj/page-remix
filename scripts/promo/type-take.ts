/** One composer frame per letter of the Ask AI prompt. Nothing is sent. */
import { launch, openPanel, save, sleep } from './browser';
import { PROMPT } from './prompt';
const { ctx, sw, site } = await launch(1040, 1000, 3);
await site.goto('https://en.wikipedia.org/wiki/Honey', { waitUntil: 'load' });
const panel = await openPanel(ctx, sw, site);
await panel.getByRole('tab', { name: 'Ask AI' }).click();
const input = panel.getByRole('textbox', { name: 'Message' });
await input.waitFor();
await sleep(3500);
await input.click();
const clip = { x: 0, y: 690, width: 380, height: 170 };
for (let i = 0; i <= PROMPT.length; i++) {
  await input.fill(PROMPT.slice(0, i));
  save(`type-${String(i).padStart(2, '0')}.png`, await panel.screenshot({ clip, caret: 'initial' }));
}
await ctx.close();
