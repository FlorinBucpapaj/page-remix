// node scripts/score-usage.mjs test-results/usage-<run>.json ...
// Compare the same elapsed windows. Chrome reports about once a second
// and the sidebar polls every two seconds, with independent clocks.
import { readFile } from 'node:fs/promises';
import { strict as assert } from 'node:assert';

const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
const rounded = n => Number(n.toFixed(3));
function summary(name, points) {
  assert(points.length, 'No aligned readings for ' + name);
  const avg = fn => rounded(mean(points.map(fn)));
  return {
    name, windows:points.length, cpu:avg(p => p.cpu), estCPU:avg(p => p.estimate),
    busyMAE:avg(p => Math.abs(p.activity - p.cpu)),
    cpuMAE:avg(p => Math.abs(p.estimate - p.cpu)),
    processMB:avg(p => p.mb),
    heapMB:avg(p => p.heap),
  };
}

for (const file of process.argv.slice(2)) {
  const phases = JSON.parse(await readFile(file, 'utf8'));
  const totals = [], all = [];
  for (const {name, rows, readings} of phases) {
    assert(new Set(rows.map(r => r.pid)).size === 1, 'Extension process changed');
    const points = [];
    let last = 0;
    for (const {raw, heap} of readings) {
      const end = Number(raw.at);
      if (!end || end === last) continue;
      const start = last || end - 2000;
      last = end;
      let duration = 0, cpu = 0, mb = 0;
      rows.forEach((r, i) => {
        const from = i ? rows[i-1].time : r.time - 1000;
        const overlap = Math.max(0, Math.min(end, r.time) - Math.max(start, from));
        duration += overlap;
        cpu += r.cpu * overlap;
        mb += r.mb * overlap;
      });
      // Reject partial windows at either edge, particularly after navigation.
      if (duration < 0.75 * (end-start)) continue;
      // These cover different scopes. Never score a heap snapshot
      // as a prediction of the private bytes of the whole renderer.
      const reading = {cpu:cpu/duration, mb:mb/duration, estimate:Number(raw.cpu),
        activity:Number(raw.activity ?? raw.sidebar), heap:raw.heap ? Number(raw.heap)/1e6 : heap};
      assert(Object.values(reading).every(Number.isFinite), 'Missing estimate or invalid reference');
      points.push(reading);
    }
    totals.push(summary(name, points));
    all.push(...points);
  }
  console.log(file);
  console.table([...totals, summary('overall', all)]);
}
