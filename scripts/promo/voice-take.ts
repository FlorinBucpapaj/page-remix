/** Voice input: real dictation on YouTube (test-results/promo/voice.wav as the microphone), and the mic on other sites. */
import path from 'node:path';
import type { Locator } from 'playwright';
import { launch, save, sleep, takes } from './browser';
import { screencast, zoomTab } from './screencast';
const job = process.argv[2];
const sites: Record<string, [url: string, box: string]> = {
  youtube: ['https://www.youtube.com/results?search_query=hummingbird+slow+motion', 'input[name="search_query"]'],
  amazon: ['https://www.amazon.com/s?k=honey', '#twotabsearchtextbox'],
  twitch: ['https://www.twitch.tv/directory/category/animals-aquariums-and-zoos', 'input[type="search"]'],
  wikipedia: ['https://en.wikipedia.org/wiki/Honey', 'input[name="search"]'],
};
const { ctx, sw, site } = await launch(job === 'dictate' ? 2400 : 1200, job === 'dictate' ? 1520 : 760, job === 'dictate' ? 1 : 3, ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  '--use-file-for-fake-audio-capture=' + path.join(takes, 'voice.wav') + '%noloop']);
await sw.evaluate(async () => (globalThis as any).chrome.storage.local.set({ prefs: { voiceEverywhere: true } }));
const inject = async (host: string) => sw.evaluate(async h => {
  const c = (globalThis as any).chrome;
  const tab = (await c.tabs.query({})).find((t: any) => t.url?.includes(h));
  await c.scripting.executeScript({ target: { tabId: tab.id }, files: ['/voice.js'] });
}, host);
const mic = async (l: Locator) => {
  const r = (await l.boundingBox())!, s = r.height > 60 ? 28 : Math.max(20, Math.min(28, r.height - 8));
  return { x: r.x + r.width - s / 2 - 6, y: r.y + r.height / 2, s, box: r };
};
try {
  const key = job === 'dictate' ? 'youtube' : job;
  const [url, sel] = sites[key];
  await site.goto(url, { waitUntil: 'domcontentloaded' });
  if (job === 'dictate') await zoomTab(sw, 'www.youtube.com');
  if (job === 'twitch') { await site.evaluate(`localStorage.setItem('twilight.theme', '1')`); await site.reload({ waitUntil: 'domcontentloaded' }); }
  await sleep(3500);
  await inject(new URL(url).host);
  const input = site.locator(sel).first();
  // Elsewhere, resting the pointer on the box is enough to show the mic, without opening suggestions.
  if (job === 'dictate') { await input.click(); await input.fill(''); } else await input.hover();
  await sleep(700);
  const m = await mic(input);
  save(`voice-${key}.png`, await site.screenshot({ caret: 'hide' }));
  if (job === 'dictate') {
    const cast = await screencast(site, 'voice');
    await sleep(500);
    await site.mouse.move(m.x - 200, m.y + 160);
    await site.mouse.move(m.x, m.y, { steps: 8 });
    await site.mouse.down(); await site.mouse.up();
    cast.mark('click');
    const heard: [number, string][] = [];
    const t0 = Date.now();
    let last = '';
    while (Date.now() - t0 < 6000) {
      const v = await input.inputValue();
      if (v !== last) { heard.push([Date.now() - t0, v]); last = v; }
      await sleep(40);
    }
    save('voice-mid.png', await site.screenshot());
    await site.mouse.click(m.box.x + m.box.width - 3 - 13, m.box.y + m.box.height + 6 + 16);
    cast.mark('stop');
    await sleep(2500);
    console.log(JSON.stringify(heard), '=>', await input.inputValue());
    save('voice-end.png', await site.screenshot());
    await cast.stop({ mic: m, heard });
  } else save(`voice-${key}.json`, m);
  console.log(key, JSON.stringify(m));
} catch (e) { console.log(job, String(e).slice(0, 400)); save(`voice-error-${job}.png`, await site.screenshot()); }
await ctx.close();
