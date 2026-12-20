// Run after npm run build. Only the temporary observer needs Chrome's Dev-only
// processes permission. It never runs in a user's profile or ships in Page Remix.
import { chromium } from 'playwright';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const extension = resolve('.output/chrome-mv3');
const observer = await mkdtemp(join(tmpdir(), 'remix-observer-'));
const paths = [extension, observer].join(',');
let context;
try {
  await writeFile(join(observer, 'manifest.json'), JSON.stringify({
    name: 'Local Page Remix benchmark', version: '1', manifest_version: 3,
    permissions: ['processes'], background: { service_worker: 'observer.js' },
  }));
  await writeFile(join(observer, 'observer.html'), '<title>Independent observer</title>');
  await writeFile(join(observer, 'observer.js'), `
    self.samples = [];
    chrome.processes?.onUpdatedWithMemory.addListener(ps => {
      const rows = Object.values(ps).filter(p => p.type === 'extension' &&
        p.tasks.some(t => t.title.includes('Extension: Page Remix')));
      if (rows.length === 1) {
        const p = rows[0];
        samples.push({ pid: p.osProcessId, cpu: p.cpu, memory: p.privateMemory, heap: p.jsMemoryUsed });
      }
    });
  `);
  context = await chromium.launchPersistentContext('', {
    headless: true, channel: 'chromium', executablePath: process.env.REMIX_CHROME || undefined,
    args: ['--disable-extensions-except=' + paths, '--load-extension=' + paths, '--lang=en-US'],
    viewport: { width: 360, height: 860 },
  });
  const worker = async name => {
    const matches = w => w.url().endsWith('/' + name);
    return context.serviceWorkers().find(matches) ?? context.waitForEvent('serviceworker', matches);
  };
  const [bg, monitor] = await Promise.all([worker('background.js'), worker('observer.js')]);
  if (!await monitor.evaluate(() => !!chrome.processes)) throw Error('Use Chrome for Testing with chrome.processes support');
  const page = context.pages()[0];
  page.on('pageerror', e => console.error(e));
  await page.goto(new URL('sidepanel.html', bg.url()).href);
  await page.click('[aria-label="Settings"]');
  await page.getByText('Resource use', { exact: true }).first().click();
  if (process.argv.includes('--windows')) await checkWindows(context, page, monitor);
  else await benchmark(page, monitor);
} finally {
  await context?.close();
  await rm(observer, { recursive: true, force: true });
}

async function checkWindows(context, page, monitor) {
  const other = await context.newPage();
  await other.goto(new URL('observer.html', monitor.url()).href);
  await page.bringToFront();
  // Restart with both extension documents open, then require a unique match.
  const toggle = page.locator('[aria-controls="set-resource-use"]');
  await toggle.click();
  await toggle.click();
  const live = page.locator('[data-memory-source="windows"]');
  await live.waitFor({ timeout: 15000 });
  const pids = await monitor.evaluate(async () => {
    const ps = await chrome.processes.getProcessInfo([], false);
    return Object.values(ps).filter(p => p.type === 'extension').map(p => p.osProcessId);
  });
  if (new Set(pids).size < 2) throw Error('Expected two independent extension renderers');
  // A second connection acknowledges the probes without changing memory.
  // The host must reject all candidates even if there is only one close match.
  const rejected = await page.evaluate(() => new Promise(resolve => {
    const port = chrome.runtime.connectNative('dev.pageremix.companion');
    const timeout = setTimeout(() => finish(false), 10000);
    let probes = 0;
    function finish(ok) {
      clearTimeout(timeout);
      port.disconnect();
      resolve(ok);
    }
    port.onDisconnect.addListener(() => finish(false));
    port.onMessage.addListener(msg => {
      if (msg.type !== 'memoryProbe') return finish(msg.type === 'memoryUnavailable' && probes === 8);
      probes++;
      port.postMessage({type:'memoryNext'});
    });
    port.postMessage({type:'memoryStart'});
  }));
  if (!rejected) throw Error('Expected unmatched renderer to be rejected');
  const sample = async () => {
    await page.waitForTimeout(3100);
    const windows = Number(await live.getAttribute('data-memory', {timeout:2000}));
    const chrome = await monitor.evaluate(() => samples.at(-1)?.memory);
    if (!windows || !chrome) throw Error('Missing process memory');
    return [windows, chrome];
  };
  const before = await sample();
  await page.evaluate(() => {
    window.testBuffer = new ArrayBuffer(24 * 1048576, { maxByteLength: 24 * 1048576 });
    new Uint8Array(window.testBuffer).fill(1);
  });
  const peak = await sample();
  await page.evaluate(() => window.testBuffer.resize(0));
  const after = await sample();
  console.log('Windows and Chrome private bytes', { before, peak, after });
  if (!peak.every((n, i) => n - before[i] > 18e6 && n - after[i] > 18e6))
    throw Error('Memory did not track the controlled allocation and release');
}

async function benchmark(page, monitor) {
  console.log(await page.evaluate(() => ({
    browser: navigator.userAgent, memory: typeof performance.measureUserAgentSpecificMemory,
    observers: PerformanceObserver.supportedEntryTypes, isolated: crossOriginIsolated,
  })));
  const mean = values => {
    const valid = values.filter(Number.isFinite);
    return valid.length ? +(valid.reduce((a, b) => a + b, 0) / valid.length).toFixed(2) : null;
  };
  const memoryTest = process.argv.includes('--memory');
  const workloads = memoryTest ? [['idle',0,0], ['heap',0,0], ['buffer',0,0], ['release',0,0]] : [
    ['idle', 0, 0], ['short', 10, 100], ['long', 65, 400], ['microtask', 10, 100], ['waiting', 0, 100],
  ];
  for (const [name, busy, period] of workloads) {
    await page.evaluate(({ name, busy, period, probe }) => {
      clearInterval(window.work);
      if (name === 'heap') window.heap = new Array(4_000_000).fill(1.5);
      if (name === 'buffer') window.buffer = new Uint8Array(24_000_000).fill(9);
      if (name === 'release') window.buffer = window.heap = null;
      if (period) window.work = setInterval(async () => {
        if (name === 'microtask') await Promise.resolve();
        if (name === 'waiting') await new Promise(resolve => setTimeout(resolve, 80));
        const end = performance.now() + busy;
        while (performance.now() < end) { /* controlled workload */ }
      }, period);
      // Optional competing estimator. Random sampling avoids synchronizing with the workload.
      if (probe && !window.delays) {
        window.delays = [];
        function sample() {
          const wait = 12 + Math.floor(Math.random() * 24);
          const due = performance.now() + wait;
          setTimeout(() => { window.delays.push(performance.now() - due); sample(); }, wait);
        }
        sample();
      }
    }, { name, busy, period, probe: process.argv.includes('--probe') });
    await page.waitForTimeout(4200);
    await monitor.evaluate(() => { samples.length = 0; });
    await page.evaluate(() => { if (window.delays) window.delays.length = 0; });
    const panel = [];
    for (let i = 0; i < 5; i++) {
      await page.waitForTimeout(2000);
      panel.push(await page.evaluate(() => Array.from(document.querySelectorAll('.metric-value'), e => e.textContent)));
    }
    const rows = await monitor.evaluate(() => samples);
    const heap = await page.evaluate(() => [performance.memory.usedJSHeapSize, performance.memory.totalJSHeapSize]);
    if (rows.length < 7 || new Set(rows.map(r => r.pid)).size !== 1) throw Error('Missing or unstable Page Remix process');
    const delays = await page.evaluate(() => window.delays);
    console.log(name, JSON.stringify({
      samples: rows.length, chromeCPU: mean(rows.map(r => r.cpu)), panelCPU: panel.map(r => r[0]),
      privateMB: mean(rows.map(r => r.memory / 1e6)), chromeHeapMB: mean(rows.map(r => r.heap / 1e6)),
      panelMeter: panel.map(r => r[1]), heap, delayedOver2msPct: delays && mean(delays.map(d => d > 2 ? 100 : 0)),
    }));
  }
}
