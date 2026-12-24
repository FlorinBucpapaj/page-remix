/** Put the runs filmed by listen-take.ts side by side, each at the same moment of the video.
 *
 *   npx tsx scripts/promo/listen-compare.ts claude jev local [decision]     (2 to 4, left to right)
 *
 * --label decision="Name|where it runs"   other wording for a detector
 * --stills 20,40,62                       only write those seconds as test-results/listen/stills/<s>.png
 * --out file                              default store/video/page-remix-listen-comparison.mp4
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const values = (n: string) => argv.flatMap((a, i) => (a === '--' + n ? [argv[i + 1]] : []));
const taken = new Set(argv.flatMap((a, i) => (a.startsWith('--') ? [i, i + 1] : [])));
const ids = argv.filter((_, i) => !taken.has(i));
if (ids.length < 2 || ids.length > 4) throw Error('Give 2 to 4 detectors, e.g. claude jev local');
const LABELS: Record<string, [string, string]> = {
  claude: ['Claude Haiku', 'your plan'],
  codex: ['GPT Luna', 'your plan'],
  jev: ['Jev', 'cloud'],
  local: ['Small claim model', 'this PC'],
  decision: ['Decision model', 'this PC'],
};
for (const l of values('label')) { const [id, rest] = l.split(/=(.*)/s); LABELS[id] = rest.split('|') as [string, string]; }

const work = path.resolve('test-results/listen');
const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
const script = read('scripts/promo/listen-script.json');
const speech = read(path.join(work, 'speech/times.json'));
const FPS = 30, HOLD = 4;
const END: number = speech.duration;
const TOTAL = Math.floor((END + HOLD) * FPS);
const runs = ids.map((id) => ({ id, ...read(path.join(work, 'runs', id, 'run.json')) }));

// ---------------------------------------------------------------- layout
const M = 24, GAP = 20, TOP = 150, HEAD = 92;
const W = Math.floor((1920 - 2 * M - GAP * (ids.length - 1)) / ids.length / 2) * 2;
const H = Math.round((W * 9) / 32) * 2;
const cols = ids.map((_, i) => M + i * (W + GAP));

// ---------------------------------------------------------------- what each detector did
const targets = script.lines.map((l: any, line: number) => ({ ...l, line, ...speech.lines[line] })).filter((l: any) => l.kind !== 'chat');
const panes = runs.map((r) => {
  const used = new Set();
  const slots = targets.map((t: any) => {
    const hit = r.items.find((i: any) => i.line === t.line);
    if (hit) used.add(hit);
    // passed over: it already showed something said later, or the video is over
    const later = r.items.filter((i: any) => i.line > t.line).map((i: any) => i.video);
    return { short: t.short, kind: t.kind, said: t.end, at: hit?.video ?? null, text: hit?.text ?? '', delay: hit ? Math.max(0, hit.delay) : null, missed: hit ? null : Math.min(END - 0.5, ...later) };
  });
  // a second item from the same line is a repeat, not small talk
  const wrong = r.items.filter((i: any) => !used.has(i) && script.lines[i.line].kind === 'chat').map((i: any) => ({ at: i.video, text: i.text }));
  const [name, where] = LABELS[r.id] ?? [r.id, ''];
  return { name, where, slots, wrong };
});
const lines = script.lines.map((l: any, i: number) => ({ kind: l.kind, text: l.text, ...speech.lines[i] }));

const html = `<!doctype html><style>
@font-face{font-family:Head;src:url(data:font/woff2;base64,${fs.readFileSync('store/video/fonts/bricolage-grotesque.woff2').toString('base64')});font-weight:200 800}
*{box-sizing:border-box;margin:0}
body{width:1920px;height:1080px;overflow:hidden;background:#0e0f13;color:#f4f4f5;font:400 20px/1.3 'Segoe UI',sans-serif;position:relative}
.top{position:absolute;left:${M}px;right:${M}px;top:16px;height:${TOP - 28}px;display:grid;grid-template-columns:330px 1fr;gap:28px;align-items:center}
h1{font:700 30px/1.12 Head,sans-serif}.top p{font-size:17px;color:#a1a1aa;margin-top:6px}
.said{height:100%;border-radius:12px;background:#1a1c22;padding:12px 24px 0;position:relative;overflow:hidden}
.lab{display:flex;gap:12px;align-items:center;font-size:17px;color:#a1a1aa;height:28px}
.chip{padding:2px 12px 3px;border-radius:99px;font-weight:600;font-size:17px;color:#0e0f13}
.chip.claim{background:#7cc4ff}.chip.question{background:#c7a6ff}.chip.chat{background:#33363f;color:#c9c9d1}
.words{font:600 33px/1.2 'Segoe UI',sans-serif;margin-top:9px;white-space:nowrap}.words i{font-style:normal;color:#6b6e78}
.bar{position:absolute;left:0;bottom:0;height:5px;background:#7cc4ff}
.col{position:absolute;top:${TOP}px;width:${W}px}
.head{height:${HEAD}px;display:flex;justify-content:space-between;align-items:center}
.name{font:700 ${ids.length > 3 ? 25 : 30}px/1.1 Head,sans-serif}.where{font-size:19px;color:#a1a1aa;margin-top:4px}
.tally{text-align:right}.n{font:700 ${ids.length > 3 ? 30 : 36}px/1 Head,sans-serif;color:#6ee7b7}.n small{font:400 19px 'Segoe UI';color:#a1a1aa}
.w{font-size:17px;color:#a1a1aa;margin-top:5px}.w b{font-weight:600;color:#fcd34d}
.hole{height:${H}px;background:#000}
.list{margin-top:8px}
.s{height:${ids.length > 3 ? 66 : 57}px;display:grid;grid-template-columns:34px 1fr auto;align-items:center;gap:4px;border-bottom:1px solid #24262e;padding:0 4px;color:#50535d;font-size:${ids.length > 3 ? 18 : 20}px;line-height:1.15;border-radius:4px}
.s .m{font-weight:700;font-size:22px;text-align:center}.s .d{font-size:18px;white-space:nowrap;padding-left:8px}
.s.heard{color:#a1a1aa}.s.hit{color:#f4f4f5}.s.hit .m,.s.hit .d{color:#6ee7b7}.s.miss{color:#8d8f99}.s.miss .m,.s.miss .d{color:#fca5a5}
.x{margin-top:9px;font-size:18px;color:#fcd34d;display:grid;grid-template-columns:34px 1fr;gap:4px;padding:0 4px;line-height:1.2}.x .m{font-weight:700;text-align:center;font-size:20px}
.x span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
</style>
<div class="top"><div><h1>Which AI finds the<br>claims in a video?</h1><p>Claims and questions, not small talk</p></div>
<div class="said"><div class="lab"></div><div class="words"></div><div class="bar"></div></div></div>
${panes.map((_, i) => `<div class="col" style="left:${cols[i]}px"></div>`).join('')}`;

/** Runs in the page. */
function draw(t: number, d: any) {
  const $ = (s: string) => document.querySelector(s) as HTMLElement;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const cur = d.lines.findLast((l: any) => l.start - 0.15 <= t);
  const over = t > d.lines.at(-1).end + 1;
  $('.bar').style.width = Math.min(100, (t / d.end) * 100) + '%';
  if (over || !cur) {
    $('.lab').innerHTML = over ? 'The video is over' : 'Being said now';
    $('.words').textContent = over ? `Found = claims and questions picked, out of ${d.panes[0].slots.length}.  Time = from speech to card.` : '';
  } else {
    const label: any = { claim: 'Claim', question: 'Question', chat: 'Small talk' };
    $('.lab').innerHTML = `Being said now <span class="chip ${cur.kind}">${label[cur.kind]}</span>`;
    const words = cur.text.split(' ');
    const chars = cur.text.length * Math.min(1, (t - cur.start) / (cur.end - cur.start));
    let n = 0;
    const done = words.filter((w: string) => (n += w.length + 1) - w.length * 0.6 <= chars + 1).length;
    $('.words').innerHTML = `${esc(words.slice(0, done).join(' '))} <i>${esc(words.slice(done).join(' '))}</i>`;
  }
  const w = $('.words');
  w.style.fontSize = '33px';
  if (w.scrollWidth > w.clientWidth) w.style.fontSize = Math.floor((33 * w.clientWidth) / w.scrollWidth) + 'px';
  document.querySelectorAll('.col').forEach((c, k) => {
    const p = d.panes[k];
    const got = p.slots.filter((s: any) => s.at !== null && s.at <= t);
    const wrong = p.wrong.filter((x: any) => x.at <= t);
    const delays = got.map((s: any) => s.delay).sort((a: number, b: number) => a - b);
    const mid = delays.length ? (delays[(delays.length - 1) >> 1] + delays[delays.length >> 1]) / 2 : 0;
    const list = p.slots.map((s: any) => {
      if (s.at !== null && s.at <= t) {
        const flash = Math.max(0, 1 - (t - s.at) / 1.2);
        return `<div class="s hit" style="background:rgba(110,231,183,${(flash * 0.35).toFixed(3)})"><span class="m">✓</span><span>${esc(s.text)}</span><span class="d">${s.delay.toFixed(1)} s</span></div>`;
      }
      if (s.missed !== null && s.missed <= t) return `<div class="s miss"><span class="m">✗</span><span>${esc(s.short)}</span><span class="d">missed</span></div>`;
      if (s.said <= t) return `<div class="s heard"><span class="m">·</span><span>${esc(s.short)}</span><span class="d">…</span></div>`;
      return '<div class="s"></div>';
    }).join('');
    c.innerHTML = `<div class="head"><div><div class="name">${esc(p.name)}</div><div class="where">${esc(p.where)}</div></div>
      <div class="tally"><div class="n">${got.length}<small> of ${p.slots.length} found</small></div><div class="w">${wrong.length ? `<b>${wrong.length} wrong</b>` : '0 wrong'}${got.length ? `, ${mid.toFixed(1)} s typical` : ''}</div></div></div>
      <div class="hole"></div><div class="list">${list}</div>
      ${wrong.slice(-2).map((x: any) => `<div class="x"><span class="m">!</span><span>Not a claim: ${esc(x.text)}</span></div>`).join('')}`;
  });
}

const dir = path.join(work, 'compare');
fs.mkdirSync(dir, { recursive: true });
const stills = values('stills')[0]?.split(',').map(Number);
const wanted = stills ? stills.map((s) => Math.min(TOTAL - 1, Math.round(s * FPS))) : Array.from({ length: TOTAL }, (_, i) => i);

/** The filmed frame that was on screen at a time of the video. */
function filmed(r: any) {
  let c = 0, f = 0;
  return (t: number) => {
    while (c + 1 < r.clock.length && r.clock[c + 1][1] <= t + 1e-3) c++;
    const ms = r.clock[c][0] + Math.min(Math.max(0, t - r.clock[c][1]) * 1000, 1000 / FPS);
    while (f + 1 < r.frames.length && r.frames[f + 1].ms <= ms + 2) f++;
    return path.join(work, 'runs', r.id, 'cast', r.frames[f].file);
  };
}
async function panel(r: any) {
  const out = path.join(dir, `pane-${r.id}.mp4`); // mp4 keeps exact frame times; mkv rounds them to milliseconds, one frame off
  const at = filmed(r);
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', 'pipe:0', '-vf', `scale=${W}:${H}:flags=lanczos:in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '8', '-video_track_timescale', '15360', out], { stdio: ['pipe', 'inherit', 'inherit'] });
  const closed = once(ff, 'close');
  let last = '', data: Buffer = Buffer.alloc(0);
  for (const n of wanted) {
    const f = at(n / FPS);
    if (f !== last) data = fs.readFileSync((last = f));
    if (!ff.stdin.write(data)) await once(ff.stdin, 'drain');
  }
  ff.stdin.end();
  if ((await closed)[0]) throw Error('ffmpeg failed: ' + r.id);
  return out;
}
async function screens() {
  const ui = path.join(dir, 'ui');
  fs.rmSync(ui, { recursive: true, force: true });
  fs.mkdirSync(ui);
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const n = Math.min(6, wanted.length), size = Math.ceil(wanted.length / n);
  await Promise.all(Array.from({ length: n }, async (_, k) => {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.addInitScript('globalThis.__name = f => f');
    await page.goto('about:blank');
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(`globalThis.data = ${JSON.stringify({ lines, panes, end: END })}; globalThis.draw = ${draw.toString()}`);
    for (let i = k * size; i < Math.min(wanted.length, (k + 1) * size); i++) {
      await page.evaluate((t) => (globalThis as any).draw(t, (globalThis as any).data), wanted[i] / FPS);
      await page.screenshot({ path: path.join(ui, String(i).padStart(5, '0') + '.png') });
    }
  }));
  await browser.close();
  return path.join(ui, '%05d.png');
}
const t0 = Date.now();
const [ui, ...clips] = await Promise.all([screens(), ...runs.map(panel)]);
let graph = '[0:v]format=yuv420p[v0]', v = 'v0';
clips.forEach((_, i) => { graph += `;[${v}][${i + 1}:v]overlay=${cols[i]}:${TOP + HEAD}[v${i + 1}]`; v = `v${i + 1}`; });
const inputs = ['-framerate', String(FPS), '-i', ui, ...clips.flatMap((c) => ['-i', c])];
if (stills) {
  const out = path.join(work, 'stills');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out);
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', graph, '-map', `[${v}]`, path.join(out, '%d.png')]);
  stills.forEach((s, i) => fs.renameSync(path.join(out, `${i + 1}.png`), path.join(out, `at-${s}.png`)));
} else {
  const out = values('out')[0] ?? 'store/video/page-remix-listen-comparison.mp4';
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...inputs, '-i', path.join(work, 'speech/narration.wav'), '-filter_complex', graph + `;[${clips.length + 1}:a]apad[a]`, '-map', `[${v}]`, '-map', '[a]', '-t', String(TOTAL / FPS),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_trc', 'bt709', '-color_primaries', 'bt709', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out]);
  console.log(out);
}
for (const p of panes) console.log(p.name, '|', p.slots.filter((s: any) => s.at !== null).length, 'found,', p.wrong.length, 'wrong');
console.log(((Date.now() - t0) / 1000).toFixed(0), 's');
