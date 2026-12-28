// Run after npm run build:e2e. No real site data or user profile.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';

const ext = path.resolve('.output/chrome-mv3-e2e');
const context = await chromium.launchPersistentContext('', {
  channel: process.env.E2E_CHANNEL ?? 'msedge', headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  viewport: {width: 320, height: 840},
});
try {
  const sw = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', {timeout: 10000});
  const tab = context.pages()[0];
  let loads = 0;
  await tab.route('https://example.com/**', route => {
    loads++;
    return route.fulfill({contentType:'text/html', body:'<p>Demo</p>'});
  });
  await tab.goto('https://example.com/');
  const long = 'Highlight pull requests waiting for my team’s review';
  const id = await sw.evaluate(async name => {
    // a fresh install first saves the bundled global mods, which would overwrite these
    while (!(await chrome.storage.local.get('mods')).mods) await new Promise(r => setTimeout(r, 50));
    const entry = (id, from, title, enabled, parent) => ({
      mod: {id, name:title, format:'sitemod/1', version:'0.1.0', sites:['https://example.com/*'],
        description:'Demo', sources:{}, datasets:{}, ...(id==='mine' ? {icon:'pin'} : {}), ...(parent ? {extends:parent} : {})}, enabled, inputs:{}, from, installedAt:1
    });
    const mods = {
      store:entry('store', 'starter', 'Marketplace example', true),
      mine:entry('mine', 'ai', name, false),
      child:entry('child', 'ai', name + ' details', true, 'mine')
    };
    await chrome.storage.local.set({mods, prefs:{matchSiteStyle:false}});
    return (await chrome.tabs.query({url:'https://example.com/*'}))[0].id;
  },long);
  const p = await context.newPage();
  p.setDefaultTimeout(5000);
  await p.goto(`chrome-extension://${new URL(sw.url()).host}/sidepanel.html?tabId=${id}`);
  const click = name => p.getByRole('button',{name, exact:true}).click();
  // voice input is always listed under All websites; these are the site's own mods
  const titles = p.locator('.mod-group:has(.mod-filters) .installed-card .mod-title');
  await titles.first().waitFor();
  assert.equal(await p.title(), 'Page Remix');
  assert.ok(await p.locator('.brand img').evaluate(el => el.complete && el.naturalWidth > 0));
  assert.equal(await p.locator('.tabs button svg').count(),5);
  assert.equal(await p.locator('.site-heading h2').innerText(),'example.com');
  assert.equal(await p.locator('.site-heading .muted').innerText(),'2 of 3 enabled');
  assert.equal(await p.locator('.installed-group .mod-filters').count(),1);
  assert.equal(await p.locator('.installed-group .mod-divider').count(),1);
  assert.equal(await p.locator('.installed-group [data-icon=pin]').count(),1);
  assert.equal(await p.locator('.installed-group [data-icon=default]').count(),2);
  // Voice input is there without any global mod installed, off until access is granted
  const voice = p.getByRole('switch',{name:'Voice input'});
  const voicePref = () => sw.evaluate(async () => !!(await chrome.storage.local.get('prefs')).prefs.voiceEverywhere);
  assert.match(await p.locator('.mod-group:not(:has(.mod-filters)) summary').first().innerText(),/All websites\s*1/);
  assert.equal(await voice.getAttribute('aria-checked'),'false');
  // automation can't click the browser's permission dialog, so its answer is faked
  await p.evaluate(() => { chrome.permissions.request = async () => false; });
  await voice.click();
  await p.getByText('Allow access to all websites to add the mic').waitFor();
  assert.equal(await voicePref(),false);
  await p.evaluate(() => { chrome.permissions.request = async () => true; });
  await voice.click();
  await p.locator('.mod-switch[aria-label="Voice input"][aria-checked=true]').waitFor();
  assert.equal(await voicePref(),true);
  await voice.click();
  await p.locator('.mod-switch[aria-label="Voice input"][aria-checked=false]').waitFor();
  assert.equal(await voicePref(),false);
  if (process.env.SHOT) await p.screenshot({path:process.env.SHOT});
  await click('Voice input');
  await p.getByText('Mic button in text boxes on every site').waitFor();
  assert.ok(await p.getByText('Mic button in text boxes on every site').evaluate(el => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
  await p.getByRole('tab',{name:'This site'}).click();
  await titles.first().hover();
  assert.ok(await p.getByRole('button',{name:'Copy share code'}).first().isVisible());
  assert.ok(await p.getByRole('button',{name:'Download mod file'}).first().isVisible());
  assert.deepEqual(await titles.allTextContents(),[long,long+' details','Marketplace example']);
  assert.equal(await titles.first().getAttribute('title'),long);
  assert.ok(await titles.first().evaluate(el=>el.scrollWidth>el.clientWidth && getComputedStyle(el).textOverflow==='ellipsis'));
  await click('Enabled');
  assert.deepEqual(await titles.allTextContents(),[long+' details','Marketplace example']);
  await click('Paused');
  assert.deepEqual(await titles.allTextContents(),[long]);
  await click('All');
  const toggle=p.getByRole('switch',{name:long,exact:true});
  await toggle.click();
  await click('Dismiss');
  assert.equal(loads,1);
  await toggle.click();
  const card=p.locator('.refresh-card'), shortcut=p.locator('.refresh-shortcut');
  await card.waitFor();
  await p.getByRole('tab',{name:'Learn'}).click();
  await p.getByRole('tab',{name:'This site'}).click();
  await p.waitForTimeout(9500);
  assert.ok(await card.isVisible());
  await shortcut.waitFor({timeout:2000});
  await p.waitForTimeout(500);
  assert.equal(await shortcut.innerText(),'');
  assert.equal(loads,1);
  for(const width of [320,365,390]) {
    await p.setViewportSize({width,height:840});
    const gear=await p.locator('.tab-settings').boundingBox();
    const button=await shortcut.boundingBox();
    assert.ok(Math.abs(gear.y+gear.height/2-button.y-button.height/2)<2 && button.x+button.width<=gear.x);
    assert.ok(await p.locator('.tabs').evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.ok(await p.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.deepEqual(await p.getByRole('tab').allTextContents(), ['This site','Ask AI','Gallery','Learn','Import']);
  }
  await shortcut.click();
  await shortcut.waitFor({state:'detached'});
  await tab.waitForLoadState();
  assert.equal(loads,2);
  await p.locator('.installed-group .mod-open').first().click();
  await p.locator('.report').waitFor();
  await p.getByRole('button',{name:'Back to list'}).click();
  await click('Browse gallery');
  assert.equal(await p.getByRole('tab',{name:'Gallery'}).getAttribute('aria-selected'),'true');
  console.log('PASS: ordering, ellipses, filters, direct switches, dismiss, 10s collapse, navigation, icon-only refresh, gallery and 320–390px fit');
} finally {
  await context.close();
}
