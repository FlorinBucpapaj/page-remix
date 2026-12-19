// npm run build, then node scripts/benchmark-twitch.mjs [--granted]
// Isolated, logged-out Chrome for Testing. No changes to the build or user profile.
import { chromium } from 'playwright';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'page-remix-twitch-'));
const ext = join(root, 'remix');
const monitor = join(root, 'monitor');
const granted = process.argv.includes('--granted');
// Passive runs read the panel once per phase. Repeated DevTools evaluations
// are measurable CPU work in the very process being benchmarked.
const passive = process.argv.includes('--passive');
const windows = process.argv.includes('--windows');
const phases = [];
const json = async name => JSON.parse(await readFile(name, 'utf8'));
const mean = ns => +(ns.reduce((a,b) => a + b, 0) / ns.length).toFixed(2);
let ctx;
try {
  await cp('.output/chrome-mv3', ext, { recursive: true });
  const manifest = await json(join(ext, 'manifest.json'));
  manifest.host_permissions = ['https://www.twitch.tv/*', 'https://player.twitch.tv/*'];
  // Pregrant only in the disposable copy. Headless Chrome has no permission dialog.
  if (granted) {
    manifest.permissions.push('processes');
    delete manifest.optional_permissions;
  }
  await writeFile(join(ext, 'manifest.json'), JSON.stringify(manifest));
  await mkdir(monitor);
  await writeFile(join(monitor, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'Benchmark observer', version: '1', permissions: ['processes'],
    background: { service_worker: 'observer.js' },
  }));
  await writeFile(join(monitor, 'observer.js'), `
    self.rows = [];
    chrome.processes.onUpdatedWithMemory.addListener(ps => {
      const processes = Object.values(ps);
      const ext = processes.find(p => p.type === 'extension' && p.tasks.some(t => t.title.includes('Extension: Page Remix')));
      const twitch = processes.find(p => p.type === 'renderer' && p.tasks.some(t => t.tabId === self.twitchId));
      if (ext && twitch) rows.push({time:Date.now(), pid: ext.osProcessId, cpu: ext.cpu, mb: ext.privateMemory/1e6, heap:ext.jsMemoryUsed/1e6,
        twitchPid: twitch.osProcessId, twitchCPU: twitch.cpu, twitchMB: twitch.privateMemory/1e6});
    });
  `);
  ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', executablePath: process.env.REMIX_CHROME || undefined, headless: true,
    viewport: { width: 1280, height: 900 },
    args: ['--disable-extensions-except=' + ext + ',' + monitor, '--load-extension=' + ext + ',' + monitor,
      '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--lang=en-US'],
  });
  const worker = async name => {
    const matches = w => w.url().endsWith('/' + name);
    return ctx.serviceWorkers().find(matches) ?? ctx.waitForEvent('serviceworker', matches);
  };
  const [sw, observer] = await Promise.all([worker('background.js'), worker('observer.js')]);
  const twitch = ctx.pages()[0];
  await twitch.goto('https://www.twitch.tv/directory/all', {waitUntil:'domcontentloaded'});
  const first = twitch.locator('a[data-a-target="preview-card-image-link"]').first();
  const channel = new URL(process.env.REMIX_CHANNEL || await first.getAttribute('href'), twitch.url());
  if (channel.origin !== 'https://www.twitch.tv' || !/^\/\w+\/?$/.test(channel.pathname)) throw Error('Unexpected channel');
  const tabId = await sw.evaluate(async () => (await chrome.tabs.query({url:'https://www.twitch.tv/*'}))[0].id);
  await observer.evaluate(id => { self.twitchId = id; }, tabId);
  const panelURL = new URL('sidepanel.html?tabId=' + tabId, sw.url()).href;
  const opening = ctx.waitForEvent('page', p => p.url() === panelURL);
  await sw.evaluate(url => chrome.windows.create({url, type:'popup', width:400, height:900}), panelURL);
  const panel = await opening;
  panel.on('pageerror', e => console.error(e));
  if (process.argv.includes('--reduced-motion')) await panel.emulateMedia({reducedMotion:'reduce'});
  await panel.setViewportSize({width:390,height:900});
  await panel.click('[aria-label="Settings"]');
  await panel.locator('[aria-controls="set-resource-use"]').click();
  console.log(channel.pathname, {granted}, await panel.evaluate(() => [navigator.userAgent,typeof chrome.processes]));
  const playback = () => twitch.evaluate(() => Array.from(document.querySelectorAll('video'), v =>
    [!v.paused && v.readyState > 2, Math.floor(v.currentTime), v.videoWidth, v.getVideoPlaybackQuality().totalVideoFrames]));
  async function watch() {
    await twitch.goto(channel.href, {waitUntil:'domcontentloaded'});
    await twitch.waitForTimeout(8000);
    console.log('video', await playback(), await twitch.locator('body').innerText().then(t=>t.slice(0,160)));
  }
  async function sample(name, count) {
    if (windows && !granted) await panel.locator('[data-memory-source="windows"]').waitFor({timeout:15000});
    const start = await observer.evaluate(() => rows.length);
    const readings = [];
    if (passive) {
      const data = await panel.evaluate(async seconds => {
        const samples = [];
        const timer = setInterval(() => {
          const text = sel => Array.from(document.querySelectorAll(sel),n=>n.textContent).slice(0,2);
          samples.push({time:Date.now(), labels:text('.metric-name'), values:text('.metric-value'),
            raw:{...document.querySelector('[aria-label="Resource use"] .set-live')?.dataset},
            refresh:!!document.querySelector('.refresh-card'),
            heap:performance.memory.usedJSHeapSize/1e6, allocated:performance.memory.totalJSHeapSize/1e6,
            detail:document.querySelector('.metric-detail')?.textContent.slice(0,150)});
        },2000);
        await new Promise(resolve=>setTimeout(resolve,seconds*1000+100));
        clearInterval(timer);
        return samples;
      }, count*2);
      readings.push(...data);
    } else for (let i=0;i<count * 2;i++) {
      await panel.waitForTimeout(1000);
      readings.push(await panel.evaluate(()=>({
        time:Date.now(), labels:Array.from(document.querySelectorAll('.metric-name'),n=>n.textContent).slice(0,2),
        values:Array.from(document.querySelectorAll('.metric-value'),n=>n.textContent).slice(0,2),
        raw:{...document.querySelector('[aria-label="Resource use"] .set-live')?.dataset},
      })));
    }
    const history = await observer.evaluate(() => rows);
    const rows = history.slice(start);
    if (readings.some(r => (r.labels.join(',') === 'Process CPU,Private RAM') !== granted)) throw Error('Unexpected meter source: '+JSON.stringify(readings));
    // Compare both rounded values to the same recent Chrome event, allowing
    // for rendering and delivery skew between two independent consumers.
    const matches = granted ? readings.filter(({time,values})=>history.some(r=>{
      const cpu = r.cpu>0 && r.cpu<0.1 ? '<0.1%' : r.cpu.toFixed(r.cpu<10?1:0)+'%';
      return time-r.time >= -50 && time-r.time <= 1500 && cpu===values[0] && Math.round(r.mb)+' MB'===values[1];
    })).length : undefined;
    const ping = await panel.evaluate(id => chrome.tabs.sendMessage(id,{type:'usage:ping'},{frameId:0}).catch(()=>null),tabId);
    console.log(name, JSON.stringify({n:rows.length, averages:Object.fromEntries(['cpu','mb','twitchCPU','twitchMB'].map(k=>[k,mean(rows.map(r=>r[k]))])),
      panel:readings.map(r=>r.values),matches,video:await playback(),ping,details:await panel.locator('.metric').first().innerText()}));
    if (!rows.length || rows.some(r=>r.pid===r.twitchPid)) throw Error('Missing separate processes');
    if (windows && !granted) {
      if (await panel.getByText('Process ID', {exact:true}).count()) throw Error('Unexpected PID prompt');
      if (!readings.length || readings.some(r=>r.raw.memorySource !== 'windows' || !(Number(r.raw.memory)>0))) {
        throw Error('Missing automatic Windows readings');
      }
      const differences = readings.map(({time,raw}) => {
        // Chrome and Windows sample independently. Find the closest preceding Chrome event.
        const chrome = history.findLast(r=>r.time<=time && time-r.time<=1500);
        return chrome ? Math.abs(Number(raw.memory)/1e6-chrome.mb) : NaN;
      }).filter(Number.isFinite);
      if (!differences.length) throw Error('No contemporaneous Chrome readings');
      console.log(name, 'Windows vs Chrome mean absolute difference (MB)', mean(differences));
    }
    phases.push({name, rows, readings, video:await playback(), scripts:ping?.scripts});
    if (passive) {
      await mkdir('test-results',{recursive:true});
      const run = process.env.REMIX_RUN || (granted?'direct':'fallback');
      if (!/^[a-z0-9-]+$/.test(run)) throw Error('Invalid run name');
      await writeFile('test-results/usage-'+run+'.json',JSON.stringify(phases,null,2));
    }
  }
  await watch();
  await sample('no mods', 6);
  for (const id of ['twitch-watch-insights','twitch-ui-tweaks']) {
    const mod = await json('mods/' + id + '.sitemod.json');
    await panel.getByRole('tab',{name:'Gallery'}).click();
    await panel.locator('.mod-card',{has:panel.locator('.mod-name',{hasText:mod.name})}).click();
    await panel.getByRole('button',{name:/^Install$/}).click();
    await panel.getByText(/Installed .*Twitch/).first().waitFor({timeout:8000});
    await panel.getByRole('button',{name:'Open report'}).click();
    await panel.getByRole('button',{name:'Back to list'}).click();
    console.log('Installed',id);
  }
  await panel.click('[aria-label="Settings"]');
  if (await panel.locator('[aria-controls="set-resource-use"]').getAttribute('aria-expanded')==='false')
    await panel.locator('[aria-controls="set-resource-use"]').click();
  console.log('registered',await panel.evaluate(async()=> (await chrome.scripting.getRegisteredContentScripts()).map(s=>s.id)));
  await twitch.reload({waitUntil:'domcontentloaded'});
  await twitch.waitForTimeout(8000);
  console.log('clip',await twitch.locator('[data-sitemod-patch="twitch-ui-tweaks/clipButton"]').count());
  await panel.locator('.metric-list').getByText(/Collectors/).first().waitFor({timeout:6000});
  await sample('mods', 12);
  await twitch.locator('a.side-nav-card__link').first().hover({timeout:8000});
  await twitch.waitForTimeout(3000);
  console.log('preview',await twitch.locator('[data-sitemod-patch="twitch-ui-tweaks/sidebarPreview"]').count());
  await sample('hover', 7);
  console.log('preview video', await Promise.all(twitch.frames().filter(f=>f.url().startsWith('https://player.twitch.tv/'))
    .map(f=>f.evaluate(()=>Array.from(document.querySelectorAll('video'),v=>[!v.paused,v.currentTime,v.videoWidth])))));
  console.log('saved samples', await panel.evaluate(()=>new Promise(resolve=>{
    const req=indexedDB.open('sitemods');
    req.onsuccess=()=>{const c=req.result.transaction('samples').objectStore('samples').count();c.onsuccess=()=>resolve(c.result);};
  })));
} finally {
  await ctx?.close();
  await rm(root, {recursive:true,force:true});
}
