/** Twitch: live preview on hover, then the themes mod (made with Ask AI). */
import fs from 'node:fs';
import { launch, openPanel, save, sleep } from './browser';
import { screencast, zoomTab } from './screencast';
const channel = process.env.PROMO_CHANNEL || 'marinemammalrescue', hover = process.env.PROMO_HOVER || 'hoothouselivestream';
const only = process.argv[2];
const { ctx, sw, site } = await launch(only === 'panel' ? 1360 : 2720, only === 'panel' ? 1000 : 2000, only === 'panel' ? 3 : 1, ['--autoplay-policy=no-user-gesture-required']);
try {
  // Script mods need the browser's "Allow user scripts" switch. Changing it restarts the extension.
  const id = new URL(sw.url()).host;
  await site.goto('chrome://extensions/?id=' + id).catch(() => {});
  await site.evaluate(async id => (globalThis as any).chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, userScriptsAccess: true }), id);
  await sleep(1500);
  const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const mods = {
    'twitch-ui-tweaks': { mod: { sources: {}, datasets: {}, tags: [], setup: [], ...read('mods/twitch-ui-tweaks.sitemod.json') }, enabled: true, inputs: {}, installedAt: 1 },
    'twitch-themes': read('scripts/promo/mods/twitch-themes.installed.json'),
  };
  const worker = () => ctx.serviceWorkers().find(w => w.url().includes(id))!;
  for (let i = 0; i < 5; i++) {
    const ready = await worker().evaluate(async m => {
      const c = (globalThis as any).chrome;
      await c.storage.local.set({ mods: m, prefs: { allowScripts: true, matchSiteStyle: true } });
      await new Promise(r => setTimeout(r, 700));
      return (await c.userScripts.getScripts()).length + (await c.scripting.getRegisteredContentScripts()).length;
    }, mods).catch(e => String(e).slice(0, 90));
    console.log('registered', ready);
    if (Number(ready) >= 2) break;
    await sleep(700);
  }
  await ctx.addInitScript(`try { if (location.host === 'www.twitch.tv') localStorage.setItem('twilight.theme', '1') } catch {}`);
  await site.goto('https://www.twitch.tv/' + channel, { waitUntil: 'domcontentloaded' });
  if (only !== 'panel') await zoomTab(worker(), 'www.twitch.tv');
  await site.locator('.stt-btn').waitFor();
  const link = site.locator(`a.side-nav-card__link[href="/${hover}"]`);
  await link.waitFor();
  await sleep(6000);
  // Close sign-up banners and tips, with their own buttons.
  for (const b of await site.locator('[data-a-target="tw-consent-banner"] button, button[aria-label="Dismiss"], button[aria-label="Close"], [data-test-selector="callout-close"], .consent-banner button').all()) await b.click({ timeout: 1500 }).catch(() => {});
  const panel = await openPanel(ctx, worker(), site);
  await sleep(1500);
  if (only === 'panel') { save('twitch-panel-on.png', await panel.screenshot()); await ctx.close(); process.exit(0); }
  const toggles = await Promise.all((await panel.getByRole('switch').all()).map(s => s.boundingBox()));
  await site.bringToFront();
  await site.mouse.move(1400, 1280);
  await sleep(1200);
  save('twitch-still.png', await site.screenshot());
  if (only !== 'themes') {
    const cast = await screencast(site, 'hover');
    await sleep(1200);
    const box = (await link.boundingBox())!;
    await site.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 12 });
    cast.mark('hover');
    await sleep(16000);
    const peek = await site.locator('[data-sitemod-patch]').evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height, (e as HTMLElement).tagName]; }));
    save('twitch-hover-still.png', await site.screenshot());
    await cast.stop({ link: box, peek, toggles });
    console.log(JSON.stringify({ box, peek }));
    await site.mouse.move(1400, 1280);
    await sleep(1000);
  }
  if (only !== 'hover') {
    const btn = site.locator('.stt-btn'), spots: Record<string, any> = { picker: await btn.boundingBox() };
    const cast = await screencast(site, 'themes');
    await sleep(700);
    for (const name of ['Rainbow Gamer', 'Pink Dream', 'Black & Red']) {
      await site.mouse.move(spots.picker.x + 32, spots.picker.y + 32);
      await btn.click();
      cast.mark('menu ' + name);
      await sleep(900);
      const item = site.getByRole('menuitemradio', { name });
      spots[name] = await item.boundingBox();
      await item.click();
      cast.mark(name);
      await sleep(400);
      await site.mouse.move(1400, 1280);
      await sleep(3400);
      save('twitch-' + name.split(' ')[0].toLowerCase() + '.png', await site.screenshot());
    }
    await cast.stop({ spots, toggles });
  }
} catch (e) { console.log(String(e).slice(0, 700)); save('twitch-error.png', await site.screenshot()); }
await ctx.close();
