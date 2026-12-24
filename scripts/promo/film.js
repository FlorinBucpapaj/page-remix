// The edit. Runs in a browser page and draws any moment t on a 1920x1080 canvas.
// Time is counted in beats (112.5 BPM, 32 frames at 60 fps). music.py uses the same beats.
globalThis.makeFilm = async ({ scale, takes }) => {
  const json = n => fetch('/takes/' + n + '.json').then(r => r.json());
  const [yt, gh, hn, wk, ask, rep, hov, thm, voc, micTw, micAz] = await Promise.all(['youtube', 'github', 'hn', 'wiki', 'ask', 'report',
    'cast-hover', 'cast-themes', 'cast-voice', 'voice-twitch', 'voice-amazon'].map(json));
  const logos = await fetch('/logos.json').then(r => r.json());
  const img = {};
  await Promise.all(takes.map(async n => {
    img[n] = await createImageBitmap(await (await fetch('/takes/' + n + '.png')).blob());
  }));
  const font = new FontFace('Brico', 'url(/font.woff2)', { weight: '200 800', stretch: '75% 100%' });
  document.fonts.add(await font.load());
  const canvas = document.createElement('canvas');
  canvas.width = 1920 * scale;
  canvas.height = 1080 * scale;
  const g = canvas.getContext('2d', { alpha: false });

  const ORANGE = '#ff723c', GOLD = '#ffbc42', MINT = '#17c5ad', PURPLE = '#554bd3', INK = '#17132e', PAPER = '#efe9ff', WHITE = '#fff';
  const TOP = 262, LEFT = 110;
  let b = 0; // current beat

  // ---- recorded motion. Frames load when first needed; draw() then paints again.
  const casts = { hover: hov, themes: thm, voice: voc }, cache = new Map();
  let missing = [];
  function cast(name, ms) {
    const fr = casts[name].frames;
    let lo = 0, hi = fr.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (fr[m].ms <= ms) lo = m; else hi = m - 1; }
    const url = '/takes/cast-' + name + '/' + fr[lo].file, hit = cache.get(url);
    if (!hit) { missing.push(url); return null; }
    cache.delete(url); cache.set(url, hit);
    return hit;
  }
  const loadCasts = urls => Promise.all(urls.map(async u => {
    const im = await createImageBitmap(await (await fetch(u)).blob());
    im.px = 2; // casts are shot at 2x, stills at 3x
    cache.set(u, im);
    while (cache.size > 10) { const [k, old] = cache.entries().next().value; old.close(); cache.delete(k); }
  }));

  // ---- motion
  const clamp = x => Math.min(1, Math.max(0, x));
  const mix = (a, c, u) => a + (c - a) * u;
  const lin = (from, len) => clamp((b - from) / len);
  const io = (from, len) => { const p = lin(from, len); return p < .5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2; };
  const out = (from, len) => 1 - (1 - lin(from, len)) ** 4;
  const back = (from, len, s = 1.9) => { const p = lin(from, len) - 1; return p <= -1 ? 0 : 1 + (s + 1) * p ** 3 + s * p * p; };
  const rnd = n => { const x = Math.sin(n * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };

  // ---- drawing
  const round = (x, y, w, h, r, fill) => { g.beginPath(); g.roundRect(x, y, w, h, r); if (fill) { g.fillStyle = fill; g.fill(); } };
  // Draw a crop given in the take's CSS pixels (takes are shot at 3x).
  const crop = (im, x, y, w, h, dx, dy, dw = w, dh = h) => {
    if (!im) return;
    const px = im.px || 3;
    const sx = Math.max(0, x * px), sy = Math.max(0, y * px);
    const ex = Math.min(im.width, (x + w) * px), ey = Math.min(im.height, (y + h) * px);
    if (ex - sx < 1 || ey - sy < 1) return;
    const kx = dw / (w * px), ky = dh / (h * px);
    g.drawImage(im, sx, sy, ex - sx, ey - sy, dx + (sx - x * px) * kx, dy + (sy - y * px) * ky, (ex - sx) * kx, (ey - sy) * ky);
  };
  const type = (size, weight = 800, stretch = 'semi-condensed') => {
    g.font = `${weight} ${size}px Brico`;
    g.fontStretch = stretch;
    g.letterSpacing = -size * .03 + 'px';
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
  };
  const text = (s, x, y, size, color, weight, center) => {
    type(size, weight);
    g.fillStyle = color;
    g.fillText(s, center ? x - g.measureText(s).width / 2 : x, y);
  };

  // ---- headline. Words roll in place; "out" is stamped in by the switch and cut off by gravity.
  const HEAD = 124, BASE = 188;
  const words = [
    { s: 'YouTube', in: 3.35, out: 10.8, first: 1 }, { s: 'with', in: 3.5, out: 10.8 }, { s: 'out', in: 6, out: 10.8, stamp: 1, glue: 1 }, { s: 'Shorts', in: 3.7, out: 10.8 },
    { s: 'Twitch', in: 13.7, out: 33.8, first: 1 }, { s: 'with', in: 13.85, out: 22.8 }, { s: 'live previews', in: 14, out: 22.8 },
    { s: 'in', in: 23.1, out: 33.8, link: 1 }, { s: 'your colors', in: 23.3, out: 25.35 }, { s: 'neon', in: 25.5, out: 28.05, rainbow: 1 },
    { s: 'pink', in: 28.2, out: 30.55 }, { s: 'black & red', in: 30.7, out: 33.8 },
    { s: 'GitHub', in: 36.7, out: 42.8, first: 1 }, { s: 'with', in: 36.85, out: 42.8 }, { s: 'out', in: 39, out: 42.8, stamp: 1, glue: 1 }, { s: 'bot comments', in: 37, out: 42.8 },
    { s: 'Hacker News', in: 45.6, out: 51.8, first: 1 }, { s: 'with', in: 45.75, out: 51.8 }, { s: 'out', in: 45.85, out: 48, glue: 1, fall: 1 }, { s: 'previews', in: 45.95, out: 51.8 },
    { s: 'Every site', in: 54.6, out: 68.8, first: 1 }, { s: 'with', in: 54.75, out: 68.8 }, { s: 'a mic', in: 54.9, out: 68.8 },
    { s: 'Wikipedia', in: 71.6, out: 79.6, first: 1 }, { s: 'with', in: 71.75, out: 79.6 }, { s: 'a reading log', in: 71.9, out: 79.6 },
    { s: 'Or just ask', in: 80.3, out: 82.4, first: 1 }, { s: 'for it.', in: 80.7, out: 82.4 },
    { s: 'Wikipedia', in: 102.6, out: 107.6, first: 1 }, { s: 'with', in: 102.75, out: 107.6 },
    { s: 'out', in: 104, out: 107.6, stamp: 1, glue: 1 }, { s: 'the clutter', in: 102.9, out: 107.6 },
    { s: 'Changed your mind?', in: 108, out: 112.3, first: 1 },
    { s: 'It’s just a switch.', in: 112.3, out: 115.4, first: 1 },
  ];
  // Reading order: site, with, out, thing.
  const slot = w => w.first ? 0 : w.s === 'with' || w.link ? 1 : w.glue ? 2 : 3;
  function headline(color, accent) {
    if (b < 2 || b > 116) return;
    type(HEAD);
    const space = g.measureText(' ').width * 1.12;
    let x = LEFT - 4;
    for (let k = 0; k < 4; k++) {
      let adv = 0;
      for (const w of words) {
        if (slot(w) !== k || b < w.in - .01 || b > w.out + (w.fall ? 4 : .75)) continue;
        type(HEAD);
        const width = g.measureText(w.s).width;
        const inn = w.stamp ? out(w.in, .3) : out(w.in, .7), exit = w.fall ? 0 : io(w.out, .45);
        const gap = k === 3 || (k === 0 && w.s === 'Changed your mind?') ? 0 : w.glue ? 0 : space;
        // Only a stamped or falling word pushes its neighbours; the rest keep their place while they roll.
        adv += (width + gap) * (w.stamp ? inn : 1) * (1 - (w.fall ? out(w.out + .42, .7) : 0));
        const at = x - (w.glue ? space * out(w.in - 3, .7) : 0);
        g.save();
        if (w.fall && b > w.out) {
          // Three loose letters.
          let lx = at;
          for (const [i, ch] of [...w.s].entries()) {
            const cw = g.measureText(ch).width, s = Math.max(0, (b - w.out - i * .1) * 32 / 60);
            g.save();
            g.translate(lx + cw / 2 + s * (i - .7) * 150, BASE - 34 + 4600 * s * s - 120 * s);
            g.rotate(s * (i - 1.3) * 3.4);
            g.fillStyle = accent;
            g.fillText(ch, -cw / 2, 34);
            g.restore();
            lx += cw;
          }
        } else if (w.stamp && b < w.out) {
          const u = back(w.in, .42, 2.6);
          g.translate(at + width / 2, BASE - 36);
          g.rotate((1 - u) * -.16);
          g.scale(1.5 - .5 * u, 1.5 - .5 * u);
          g.globalAlpha = clamp(lin(w.in, .1) * 1);
          g.fillStyle = accent;
          g.fillText(w.s, -width / 2, 36);
        } else {
          g.beginPath();
          g.rect(at - 12, BASE - HEAD * .82, width + 40, HEAD * 1.1);
          g.clip();
          g.fillStyle = w.glue ? accent : color;
          if (w.rainbow) {
            const wave = g.createLinearGradient(at - b * 90 % 700, 0, at - b * 90 % 700 + 1400, 0);
            '#ff004c #ff8a00 #ffe600 #2bff00 #00e5ff #6d7bff #ff004c #ff8a00 #ffe600 #2bff00 #00e5ff #6d7bff #ff004c'.split(' ').forEach((c, i) => wave.addColorStop(i / 12, c));
            g.fillStyle = wave;
          }
          // Letter by letter; prefix widths keep the kerning.
          [...w.s].forEach((ch, n) => {
            const up = w.stamp ? 1 : back(w.in + n * .035, .75, .9), away = io(w.out + n * .018, .42);
            if (up <= 0 || away >= 1) return;
            g.fillText(ch, at + g.measureText(w.s.slice(0, n + 1)).width - g.measureText(ch).width, BASE + (1 - up) * HEAD * 1.12 - away * HEAD * 1.12);
          });
        }
        g.restore();
      }
      x += adv;
    }
  }

  // ---- camera and window. World units are 1080p pixels at zoom 1.
  let cam = { x: 960, y: 540, z: 1 }, winH = 1296;
  const inWorld = draw => {
    g.save();
    g.translate(960, 540);
    g.scale(cam.z, cam.z);
    g.translate(-cam.x, -cam.y);
    draw();
    g.restore();
  };
  // A page sheet and the docked side panel. The painters work in CSS pixels.
  function sheet(v, page, panel) {
    g.save();
    g.shadowColor = 'rgba(23,19,46,.30)';
    g.shadowBlur = 60 * cam.z * scale;
    g.shadowOffsetY = 18 * cam.z * scale;
    round(LEFT, TOP, v.pageW + v.panelX + v.panelW, winH, 20, WHITE);
    g.restore();
    g.save();
    round(LEFT, TOP, v.pageW + v.panelX + v.panelW, winH, 20);
    g.clip();
    g.save();
    g.beginPath();
    g.rect(LEFT, TOP, v.pageW + v.panelX, winH);
    g.clip();
    g.translate(LEFT, TOP);
    g.scale(v.ps, v.ps);
    page();
    g.restore();
    g.fillStyle = v.panelBg || WHITE;
    g.fillRect(LEFT + v.pageW + v.panelX, TOP, v.panelW, winH);
    g.save();
    g.translate(LEFT + v.pageW + v.panelX, TOP);
    g.scale(v.qs, v.qs);
    panel();
    g.restore();
    g.fillStyle = 'rgba(23,19,46,.14)';
    g.fillRect(LEFT + v.pageW + v.panelX, TOP, 1.5, winH);
    g.restore();
  }
  const P = (v, x, y) => [LEFT + x * v.ps, TOP + y * v.ps];
  const Q = (v, x, y) => [LEFT + v.pageW + v.panelX + x * v.qs, TOP + y * v.qs];

  // A piece of the page: marked with a cut line, then it drops out of the frame.
  // (x, y) is its place in the world, u = seconds since it came loose.
  function loose(im, [sx, sy, sw, sh], x, y, k, cut, drop, seed, grow = .1) {
    const s = (b - drop) * 32 / 60;
    const w = sw * k, h = sh * k;
    const cy = y + h / 2 + (s > 0 ? 2300 * s * s - 330 * s : 0);
    if (cy - h > cam.y + 700 / cam.z) return;
    const dir = rnd(seed) - .5;
    g.save();
    g.translate(x + w / 2 + (s > 0 ? dir * 420 * s : 0), cy);
    const tug = s < 0 ? Math.sin((b - cut) * 22 + seed) * .012 * lin(cut, .3) : 0;
    g.rotate(tug + (s > 0 ? dir * 2.4 * s + tug : 0));
    const z = 1 + (s > 0 ? Math.min(grow * 4, grow * s * 5) : .012 * lin(cut, .3));
    g.scale(z, z);
    g.save();
    if (s > 0 && sw > 40) {
      g.shadowColor = 'rgba(23,19,46,.35)';
      g.shadowBlur = 40 * scale;
      g.shadowOffsetY = 24 * scale;
    }
    const r = Math.min(10, h / 6);
    round(-w / 2, -h / 2, w, h, r, WHITE);
    g.restore();
    g.save();
    round(-w / 2, -h / 2, w, h, r);
    g.clip();
    crop(im, sx, sy, sw, sh, -w / 2, -h / 2, w, h);
    g.restore();
    const line = lin(cut, .35);
    if (line > 0 && sw > 40) {
      round(-w / 2, -h / 2, w, h, r);
      g.setLineDash([13, 8]);
      g.lineDashOffset = -b * 26;
      g.lineWidth = 4;
      g.strokeStyle = INK;
      g.globalAlpha = line;
      g.stroke();
    }
    g.restore();
  }

  // ---- pointer
  function pointer(keys, clicks) {
    if (b < keys[0][0] || b > keys.at(-1)[0]) return;
    let i = keys.findIndex(k => k[0] > b);
    if (i < 1) i = keys.length - 1;
    const [t0, x0, y0] = keys[i - 1], [t1, x1, y1] = keys[i];
    const u = io(t0, t1 - t0);
    // Slight arc, like a hand.
    const bend = Math.sin(Math.PI * u) * Math.min(60, Math.hypot(x1 - x0, y1 - y0) * .09);
    const wx = mix(x0, x1, u) + bend * .4, wy = mix(y0, y1, u) - bend;
    const x = (wx - cam.x) * cam.z + 960, y = (wy - cam.y) * cam.z + 540;
    const click = clicks.findLast(c => b >= c - .14 && b < c + .9);
    g.save();
    g.translate(x, y);
    g.globalAlpha = clamp((b - keys[0][0]) * 5) * clamp((keys.at(-1)[0] - b) * 5);
    if (click !== undefined && b >= click) {
      const q = out(click, .9);
      g.beginPath();
      g.arc(0, 0, 10 + 62 * q, 0, 7);
      g.lineWidth = 9 * (1 - q);
      g.strokeStyle = INK;
      g.stroke();
    }
    const press = click === undefined ? 0 : 1 - Math.abs(clamp((b - click + .14) / .28) * 2 - 1);
    g.scale(1.35 - press * .22, 1.35 - press * .22);
    const arrow = new Path2D('M0 0 L2.5 38 L12 28.5 L20 45 L28.5 41 L20.5 25 L34 24 Z');
    g.lineJoin = 'round';
    g.shadowColor = 'rgba(23,19,46,.35)';
    g.shadowBlur = 10 * scale;
    g.shadowOffsetY = 4 * scale;
    g.lineWidth = 6;
    g.strokeStyle = WHITE;
    g.stroke(arrow);
    g.shadowColor = 'transparent';
    g.fillStyle = INK;
    g.fill(arrow);
    g.restore();
  }
  // Two states of the panel, switched on a click.
  const flip = (a, c, at) => {
    g.drawImage(img[a], 0, 0, 380, img[a].height / 3);
    const u = lin(at, .2);
    if (u) { g.save(); g.globalAlpha = u; g.drawImage(img[c], 0, 0, 380, img[c].height / 3); g.restore(); }
  };

  // ---- ribbons in the logo's colours. They braid along the moving edge between two papers.
  const speed = p => (p < .5 ? p * p : (1 - p) ** 2) * 4; // of io(), 0..1
  const RIBBONS = [[MINT, 58, 0, 1], [ORANGE, 40, 2.2, 1.25], [GOLD, 20, 4.1, .85]];
  // A wavy line across the frame. across: which way it runs; at: where it is; v: how fast it moves.
  function edgeLine(across, at, v, phase, sway, lag) {
    const len = across ? 1920 : 1080, pts = [];
    for (let k = -1; k <= 13; k++) {
      const t = k / 12, q = at + v * (sway * Math.sin(t * 5.2 + phase + b * 1.6) + 70 * Math.sin(t * Math.PI) - lag);
      pts.push(across ? [t * len, q] : [q, t * len]);
    }
    g.moveTo(...pts[0]);
    for (let k = 1; k < pts.length - 1; k++) g.quadraticCurveTo(...pts[k], (pts[k][0] + pts[k + 1][0]) / 2, (pts[k][1] + pts[k + 1][1]) / 2);
    g.lineTo(...pts.at(-1));
  }
  // Path of the new paper: everything past the edge.
  function paper(across, at, v) {
    g.beginPath();
    edgeLine(across, at, v, 0, 95, 0);
    if (across) { g.lineTo(2100, 2400); g.lineTo(-200, 2400); } else { g.lineTo(4200, 1200); g.lineTo(4200, -100); }
    g.closePath();
  }
  function braid(across, at, v) {
    if (v < .004) return;
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const [c, w, phase, sway] of RIBBONS) {
      g.beginPath();
      edgeLine(across, at, v, phase, 95 * sway, 0);
      g.lineWidth = w * Math.min(1, v * 3);
      g.strokeStyle = c;
      g.stroke();
    }
    g.restore();
  }
  // Nothing is ever quite still.
  const drift = (m, u) => { g.translate(5 * u * Math.sin(m * .31), 4 * u * Math.sin(m * .23 + 1)); };

  // ==== scenes
  // Captions sit on the frame, not on the page.
  const tag = (s, from, to) => {
    const e = out(from, .5) * (1 - io(to, .4));
    if (e <= 0) return;
    type(39, 600);
    const w = g.measureText(s).width + 68;
    g.save();
    g.translate(0, (1 - e) * 120);
    round(960 - w / 2, 922, w, 80, 40, INK);
    text(s, 960, 975, 39, WHITE, 600, true);
    g.restore();
  };

  const DOCK = { pageW: 1130, panelW: 570, panelX: 0, ps: 1130 / 1040, qs: 570 / 380 };

  function youtube() {
    const open = io(1.9, 1.7);
    const v = { ...DOCK, panelX: 700 * (1 - io(2.3, 1.5)) };
    const s0 = 78, head = 56; // page scroll, fixed header height
    const full = 1920 / v.pageW, push = 1 + .035 * lin(0, 2.2);
    const cx = LEFT + v.pageW / 2, cy = TOP + 540 / full;
    cam = { x: mix(cx, 960, open), y: mix(cy, 540, open), z: mix(full * push, 1, open) };
    const cards = yt.off.blocks.map((r, i) => ({ r, i })).filter(({ r, i }) => r && !yt.on.blocks[i] && r[1] > 200 && r[1] < 900)
      .map(({ r, i }) => ({ i, r: [r[0] - 7, r[1] - (r[3] < 60 ? 0 : 7), r[2] + 14, r[3] + (r[3] < 60 ? -8 : 12)] }));
    const order = [1, 4, 0, 3, 2, 5, 7, 10, 6, 9, 8, 11];
    const dropAt = n => 6.35 + order.indexOf(n) * .125;
    inWorld(() => {
      sheet(v, () => {
        crop(img['youtube-off'], 0, 0, 1040, 1000, 0, -s0);
        cards.forEach(({ r }, n) => { if (b >= 6) { g.fillStyle = WHITE; g.fillRect(r[0] - 4, r[1] - s0 - 4, r[2] + 8, r[3] + 8); } });
        // What was below the shelf slides up into the gap.
        for (let k = 0; k < 3; k++) {
          const y = 284 + k * 270, u = back(8 + k * .2, 1.25, .9);
          if (u > 0) { g.fillStyle = WHITE; const yy = y - s0 + (1 - u) * 760; g.fillRect(90, yy, 940, 270); crop(img['youtube-on'], 90, y, 940, 270, 90, yy); }
        }
        crop(img['youtube-off'], 0, 0, 76, 1000, 0, 0);
        crop(img['youtube-off'], 0, 0, 1040, head, 0, 0);
      }, () => flip('youtube-panel-off', 'youtube-panel-on', 6));
      if (b >= 6 && b < 10.9) cards.forEach(({ r, i }, n) => {
        const [x, y] = P(v, r[0], r[1] - s0);
        if (b < dropAt(n)) { g.save(); round(LEFT, TOP + head * v.ps, v.pageW, 900, 0); g.clip(); loose(img['youtube-off'], r, x, y, v.ps, 6, dropAt(n), i); g.restore(); }
        else loose(img['youtube-off'], r, x, y, v.ps, 6, dropAt(n), i);
      });
    });
    const [tx, ty] = Q({ ...v, panelX: 0 }, yt.toggle.x + 17, yt.toggle.y + 12);
    pointer([[3.6, 1240, 900], [5.6, tx, ty], [6.6, tx, ty], [8, tx - 60, ty + 210], [10.9, tx - 60, ty + 210]], [6]);
  }

  function github() {
    const v = { ...DOCK, pageW: 1060, panelW: 640, ps: 1060 / 580, qs: 640 / 380 };
    const pan = 118 * io(17, 1.5), head = 52;
    cam = { x: 960, y: 540, z: 1 + .012 * lin(12, 8) };
    const card = [14, 150, 486, 330];
    inWorld(() => {
      sheet(v, () => {
        const top = 40;
        crop(img['github-off'], 0, 0, 640, 1000, 0, -top - pan);
        if (b >= 15) { g.fillStyle = WHITE; g.fillRect(0, 146 - top - pan, 640, 900); }
        for (const [k, y, h] of [[0, 150, 79], [1, 229, 100], [2, 329, 92], [3, 421, 78], [4, 499, 146], [5, 645, 123]]) {
          const u = back(16.1 + k * .13, 1.2, .8);
          if (u > 0) crop(img['github-on'], 0, y, 640, h, 0, y - top - pan + (1 - u) * 620);
        }
        crop(img['github-off'], 0, 0, 640, head, 0, 0);
      }, () => flip('github-panel-off', 'github-panel-on', 15));
      if (b >= 15 && b < 18.9) {
        const [x, y] = P(v, card[0], card[1] - 40);
        // The comment comes off in three strips.
        [[0, 138], [138, 98], [236, 96]].forEach(([at, h], k) => loose(img['github-off'], [card[0], card[1] + at, card[2], h], x, y + at * v.ps, v.ps, 15, 15.35 + [0, .3, .15][k], 31 + k * 7));
      }
    });
    const [tx, ty] = Q(v, gh.toggle.x + 17, gh.toggle.y + 12);
    pointer([[12.7, 1500, 1000], [14.6, tx, ty], [15.7, tx, ty], [17, tx - 90, ty + 190], [18.9, tx - 90, ty + 190]], [15]);
  }

  function news() {
    const zoom = io(21.9, 1.9), more = io(24.2, 2);
    const ps = mix(DOCK.ps, 2.35, zoom) - .39 * more;
    const v = { ...DOCK, ps };
    const l = hn.link, k = hn.peek;
    const fx = mix(0, 168, zoom) + 170 * more, fy = mix(0, 40, zoom) + 74 * more;
    cam = { x: 960, y: 540, z: 1 };
    inWorld(() => sheet(v, () => {
      crop(img['hn-off'], 0, 0, 1040, 1000, -fx, -fy);
      const u = back(24, .7, 1.5);
      if (u > 0) {
        g.save();
        g.translate(l.x - fx, l.y + 14 - fy);
        g.scale(.55 + .45 * u, .55 + .45 * u);
        g.globalAlpha = clamp(u * 2.5);
        g.shadowColor = 'rgba(23,19,46,.45)';
        g.shadowBlur = 60 * scale;
        g.shadowOffsetY = 16 * scale;
        round(k.x - l.x, 3, k.width, k.height, 8, WHITE);
        g.shadowColor = 'transparent';
        g.clip();
        crop(img['hn-on'], k.x, k.y, k.width, k.height, k.x - l.x, 3);
        g.restore();
      }
    }, () => flip('hn-panel-on', 'hn-panel-on', 99)));
    const at = [LEFT + (l.x + 42 - fx) * ps, TOP + (l.y + 7 - fy) * ps];
    const a = 1 - io(22, 1.8);
    pointer([[21.9, at[0] + 560 * a, at[1] + 420 * a], [99, at[0] + 560 * a, at[1] + 420 * a]].map((q, i) => i && b > 24.3 ? [25, q[1], q[2]] : q), []);
  }

  // Twitch: hover a channel, then repaint the whole site.
  const THEMES = [
    ['Rainbow Gamer', 24.5, 25.5, '#130f33', WHITE], ['Pink Dream', 27.4, 28.2, '#ff8ccb', INK], ['Black & Red', 29.9, 30.7, '#c80500', WHITE],
  ];
  let sweeping = null; // the headline changes colour with the sweep
  const beatMs = n => n * 32 / 60 * 1000;
  function twitch() {
    const wide = io(22.8, 1.3), zoom = io(14.7, 1.9) - io(22.5, 1.4);
    const pageW = mix(DOCK.pageW, 1700, wide), panelW = 1700 - pageW;
    const v = { pageW, panelW, panelX: 0, qs: DOCK.qs, panelBg: '#18181b', ps: mix(mix(DOCK.pageW / 1360, 1.6, zoom), 1.25, wide) };
    const near = io(23.75, .9) - io(25.55, 1.3);
    v.ps += 1.05 * near;
    const sx = near ? 1360 - 1700 / v.ps : 0, sy = 470 * zoom;
    cam = { x: 960, y: 540, z: 1 };
    // The recorded clock, with the player's loading time trimmed.
    const HOVER = 17, since = beatMs(b - HOVER);
    const hoverMs = hov.marks.hover + (since < 410 ? Math.max(since, -1300) : since + 1730);
    // Themes: which colours are showing, and the one sweeping in.
    let k = THEMES.findLastIndex(t => b >= t[2]);
    const themeMs = b1 => {
      const i = THEMES.findLastIndex(t => b1 >= t[2]), next = THEMES[i + 1];
      if (next && b1 >= next[1]) return thm.marks['menu ' + next[0]] + 250 + beatMs(b1 - next[1]);
      return i < 0 ? Math.max(0, 700 - beatMs(24.5 - b1) * .3) : thm.marks[THEMES[i][0]] + 450 + beatMs(b1 - THEMES[i][2]);
    };
    const u = k >= 0 ? io(THEMES[k][2], 1.1) : 1;
    const spot = k >= 0 ? thm.spots[THEMES[k][0]] : null;
    const at = spot && P(v, spot.x + 50 - sx, spot.y + spot.height / 2);
    sweeping = u < 1 ? { x: at[0], y: at[1], r: 2300 * u, ink: k ? THEMES[k - 1][4] : WHITE } : null;
    const sweep = r => { g.beginPath(); g.arc(at[0], at[1], r, 0, 7); };
    if (k >= 0 && u < 1) {
      if (k > 0) { g.fillStyle = THEMES[k - 1][3]; g.fillRect(-200, -200, 2400, 1600); }
      g.fillStyle = THEMES[k][3];
      sweep(2300 * u);
      g.fill();
    }
    inWorld(() => {
      sheet(v, () => {
        g.fillStyle = '#0e0e10';
        g.fillRect(0, 0, 1360, 2200);
        const mixIn = lin(22.6, .13);
        if (mixIn < 1) crop(cast('hover', hoverMs), sx, sy, 1360, 1000, 0, 0);
        if (mixIn > 0) {
          g.save();
          g.globalAlpha = mixIn;
          if (u < 1) crop(cast('themes', themeMs(THEMES[k][2] - .02)), sx, sy, 1360, 1000, 0, 0);
          else crop(cast('themes', themeMs(b)), sx, sy, 1360, 1000, 0, 0);
          g.restore();
        }
      }, () => g.drawImage(img['twitch-panel-on'], 0, 0, 380, 860));
      if (u < 1) {
        g.save();
        round(LEFT, TOP, 1700, winH, 20);
        g.clip();
        sweep(2300 * u);
        g.clip();
        const im = cast('themes', themeMs(b));
        crop(im, sx, sy, 1360, 1000, LEFT, TOP, 1360 * v.ps, 1000 * v.ps);
        g.restore();
        sweep(2300 * u);
        g.lineWidth = 10 * (1 - u);
        g.strokeStyle = WHITE;
        g.stroke();
      }
    });
    if (b < 23) {
      const l = hov.link, to = [LEFT + (l.x + 150) * v.ps, TOP + (l.y + 22 - sy) * v.ps], a = 1 - io(15, 1.9);
      pointer([[14.6, to[0] + 700 * a, to[1] + 150 * a], [22.6, to[0] + 700 * a, to[1] + 150 * a]], []);
    } else {
      const s = thm.spots, w = n => P(v, s[n].x - sx + (n === 'picker' ? 18 : 130), s[n].y + s[n].height / 2 + 3), keys = [[23.4, 1300, 800]];
      for (const [n, open, pick] of THEMES) keys.push([open - .1, ...w('picker')], [open + .15, ...w('picker')], [pick - .1, ...w(n)], [pick + .2, ...w(n)]);
      keys.push([32.2, 1420, 760], [33.8, 1420, 760]);
      pointer(keys, THEMES.flatMap(t => [t[1], t[2]]));
    }
  }

  // Voice typing: a real dictation, then the same mic while sites pass behind it.
  const MIC = new Path2D('M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM19 10v2a7 7 0 0 1-14 0v-2M12 19V22');
  const CLICK = 56.5, SAID = CLICK + 750 / beatMs(1);
  function voice() {
    const zoom = io(54.8, 1.7);
    const v = { pageW: 1700, panelW: 0, panelX: 0, qs: 1, ps: mix(1700 / 1200, 2.15, zoom) };
    cam = { x: 960, y: 540, z: 1 };
    const mx = mix(voc.mic.x, 548, zoom), my = mix(voc.mic.y, 25, zoom); // where the mic sits, in page pixels
    const pos = io(64.4, 1.1) + io(66.6, 1.1);
    const ms = voc.marks.click + beatMs(b - CLICK);
    inWorld(() => sheet(v, () => {
      const wide = 1700 / v.ps;
      if (pos < 1) crop(cast('voice', Math.max(150, Math.min(ms, voc.marks.stop - 60))), voc.mic.x - mx, voc.mic.y - my, 1200, 760, -pos * wide, 0);
      [['voice-twitch', micTw], ['voice-amazon', micAz]].forEach(([n, m], i) => {
        const at = (i + 1 - pos) * wide;
        if (at > -wide && at < wide) { g.fillStyle = i ? WHITE : '#0e0e10'; g.fillRect(at, 0, wide, 900); crop(img[n], m.x - mx, m.y - my, 1200, 760, at, 0); }
      });
      const cue = out(55.7, .5) * (1 - lin(CLICK + .05, .3));
      if (cue > 0) {
        g.save();
        g.globalAlpha = clamp(cue * 2);
        g.lineWidth = 3.4;
        g.strokeStyle = MINT;
        g.beginPath(); g.arc(mx, my, 15 + 26 * (1 - out(55.7, .5)) + 1.2 * Math.sin(b * 6), 0, 7); g.stroke();
        g.restore();
      }
      const e = back(64.1, .5, 2.2);
      if (e > 0) {
        g.save();
        g.translate(mx, my);
        const beatPulse = 1 + .07 * Math.exp(-((b % 1) * 5));
        g.scale(e * beatPulse, e * beatPulse);
        g.shadowColor = 'rgba(23,19,46,.5)';
        g.shadowBlur = 26 * scale;
        g.beginPath(); g.arc(0, 0, 21, 0, 7); g.fillStyle = '#18181b'; g.fill();
        g.shadowColor = 'transparent';
        g.lineWidth = 3.4; g.strokeStyle = MINT; g.stroke();
        g.strokeStyle = WHITE; g.scale(1.05, 1.05); g.translate(-12, -12);
        g.lineWidth = 2; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke(MIC);
        g.restore();
      }
    }, () => {}));
    const m = [LEFT + mx * v.ps, TOP + my * v.ps], a = 1 - io(54.9, 1.4), off = io(57, 1.2);
    pointer([[54.7, m[0] - 500 * a, m[1] + 500 * a + 330 * off], [58.6, m[0] - 500 * a + 170 * off, m[1] + 500 * a + 330 * off]].map((q, i) => i ? q : [q[0], m[0] - 500 * a + 170 * off, q[2]]), [CLICK]);
    tag('“Um… how do honey bees make honey?”', SAID, 62.7);
    tag('Typed on your computer, with the companion app', 63.2, 68.6);
  }

  // The report's own cards, lifted out of the panel.
  function report() {
    const grow = io(29.4, 1.8);
    const v = { ...DOCK, pageW: mix(DOCK.pageW, 760, grow), panelW: mix(DOCK.panelW, 940, grow), qs: mix(DOCK.panelW, 940, grow) / (img['report-tall'].width / 3) };
    cam = { x: 960, y: 540, z: 1 };
    inWorld(() => sheet(v, () => crop(img['report-site'], 0, 0, 1040, 1000, 0, 0), () => {
      const im = img['report-tall'];
      const top = rep.top * grow;
      g.drawImage(im, 0, -top, im.width / 3, im.height / 3);
      // Walk down the rabbit hole, then follow the first one: Honey is the next scene.
      rep.rows.slice(1).forEach((y, k) => {
        const e = lin(31.2 + k * .33, .15) * (1 - .8 * lin(31.55 + k * .33, .4)) + (k ? 0 : .8 * lin(34, .3));
        if (e <= 0) return;
        g.save();
        g.globalCompositeOperation = 'multiply';
        g.globalAlpha = e;
        g.fillStyle = '#ffe2a6';
        g.fillRect(14, rep.rows[k] - top, 442, y - rep.rows[k]);
        g.restore();
      });
    }));
    const hx = LEFT + 760 + 76, hy = TOP + (rep.rows[0] + 15 - rep.top) * 2, a = 1 - io(32.9, 1.6);
    pointer([[32.8, hx + 420 * a, hy + 460 * a], [36.6, hx + 420 * a, hy + 460 * a]], [34.9]);
  }

  // -- Ask AI, then the page it changed. Kept as one world so the camera can travel.
  const wikiCuts = wk.off.blocks.map((r, i) => ({ r, i })).filter(({ r, i }) => r && !wk.on.blocks[i] && r[1] < 800);
  const wikiMoves = wk.off.blocks.map((r, i) => ({ r, o: wk.on.blocks[i], i })).filter(({ r, o }) => r && o && o[1] < 800);
  const wikiWords = Object.keys(wk.off.words).map(id => ({ a: wk.off.words[id], c: wk.on.words[id] })).filter(w => w.c && w.c[0][1] < 800 && w.a.length === w.c.length);
  const inside = (r, o) => r[0] >= o[0] - 2 && r[1] >= o[1] - 2 && r[0] + r[2] <= o[0] + o[2] + 2 && r[1] + r[3] <= o[1] + o[3] + 2;
  const holders = wikiMoves.map(m => m.r);
  const freeWords = wikiWords.filter(w => !holders.some(h => inside(w.a[0], h)));

  // u: 0 = page as it was, 1 = cleaned up.
  function wikiPage(u, gone) {
    if (u <= 0 && !gone) return crop(img['wiki-off'], 0, 0, 1040, 1000, 0, 0);
    if (u >= 1) return crop(img['wiki-on'], 0, 0, 1040, 1000, 0, 0);
    g.fillStyle = WHITE;
    g.fillRect(0, 0, 1040, 1000);
    for (const { r, o } of wikiMoves) crop(img['wiki-off'], ...r, mix(r[0], o[0], u), mix(r[1], o[1], u));
    for (const { a, c } of freeWords) a.forEach((r, k) => {
      const o = c[k], pad = 1.5;
      // Words that change line travel, the rest just rise.
      const from = r[1] < 985 ? 'wiki-off' : 'wiki-on', src = r[1] < 985 ? r : o;
      crop(img[from], src[0] - pad, src[1] - 2, src[2] + pad * 2, src[3] + 4, mix(r[0], o[0], u) - pad, mix(r[1], o[1], u) - 2);
    });
  }

  const ASK = [40.2, 44.8]; // typing
  const SEND = 45.5, DONE = 50, REVIEW = 51.8, INSTALL = 55, REFRESH = 57, SHED = 60;
  const letters = 73;
  function askPanel() {
    const im = n => g.drawImage(img[n], 0, 0, 380, 860);
    if (b < SEND) {
      im('ask-empty');
      const n = Math.round(letters * lin(ASK[0], ASK[1] - ASK[0]));
      if (b >= ASK[0] - .6) crop(img['type-' + String(n).padStart(2, '0')], 0, 0, 380, 170, 0, 690);
    } else if (b < DONE) {
      const ms = lin(SEND, DONE - SEND) * ask.log.at(-1).ms;
      im(ask.log.slice(0, -3).findLast(f => f.ms <= ms)?.file.replace('.png', '') ?? 'ask-run-000');
    } else if (b < REVIEW + .1) im('ask-proposal');
    else if (b < INSTALL + .1) im('ask-review');
    else if (b < REFRESH + .1) im('ask-done');
    else im('wiki-panel-on');
  }
  function track(keys) {
    let i = keys.findIndex(k => k[0] > b);
    if (i < 0) return keys.at(-1).slice(1);
    if (i === 0) return keys[0].slice(1);
    const u = io(keys[i - 1][0], keys[i][0] - keys[i - 1][0]);
    return keys[i].slice(1).map((c, k) => mix(keys[i - 1][k + 1], c, u));
  }
  const center = r => [r.x + r.width / 2 + 3, r.y + r.height / 2 + 4];

  function wiki() {
    const v = { ...DOCK };
    const q = (x, y) => Q(v, x, y);
    const type0 = q(190, 755), work = q(190, 300), card = q(190, 470), rev = q(190, 400), done = q(190, 170);
    const [x, y, z] = track([
      [36, 960, 540, 1], [38.6, 960, 540, 1], [40.2, type0[0], type0[1], 2.9], [45.6, type0[0], type0[1], 3.0],
      [46.35, work[0], work[1] + 10, 2.35], [49.6, work[0], work[1] + 50, 2.4], [50.4, card[0], card[1], 2.6], [51.88, card[0], card[1], 2.6],
      [52.5, rev[0], rev[1], 2.1], [55.12, rev[0], rev[1], 2.1], [55.75, done[0], done[1] + 20, 2.3], [57.2, done[0], done[1] + 20, 2.3], [58.7, 960, 540, 1],
    ]);
    cam = { x, y, z };
    // Off again, on again: the same cut played backwards.
    const OFF = 70, ON = 73;
    let u = back(61.1, 1.5, .5), t = null;
    if (b >= OFF) u = 1 - io(OFF, 1.1);
    if (b >= ON) u = io(ON + .75, 1.2);
    const state = b >= SHED && b < OFF ? 1 : b >= ON ? 1 : 0;
    inWorld(() => {
      sheet(v, () => wikiPage(clamp(u) === 1 || u > 1 ? (u > 1.0005 ? u : 1) : u, state),
        () => b < 58.4 ? askPanel()
          : b < OFF ? flip('wiki-panel-on', 'wiki-panel-on', 0)
          : b < ON ? flip('wiki-panel-on', 'wiki-panel-off', OFF) : flip('wiki-panel-off', 'wiki-panel-on', ON));
      const shed = (at, spread) => wikiCuts.forEach(({ r, i }, n) => {
        const big = r[2] > 40;
        const [wx, wy] = P(v, r[0], r[1]);
        const drop = at + .3 + (big ? n * .12 : .15 + rnd(i) * spread);
        loose(img['wiki-off'], r, wx, wy, v.ps, at, drop, i, big ? .06 : .55);
      });
      if (b >= SHED && b < 66) shed(SHED, 1.5);
      if (b >= OFF && b < ON) {
        // Pieces fly back up into place.
        const now = b, un = lin(OFF, 1.25);
        wikiCuts.forEach(({ r, i }) => {
          const e = 1 - (1 - clamp(un * 1.5 - rnd(i) * .5)) ** 3, [wx, wy] = P(v, r[0], r[1]);
          if (e >= 1 && u <= 0) return;
          g.save();
          g.translate(wx + r[2] * v.ps / 2 + (1 - e) * (rnd(i) - .5) * 500, wy + r[3] * v.ps / 2 + (1 - e) * 1100);
          g.rotate((1 - e) * (rnd(i + 5) - .5) * 4);
          crop(img['wiki-off'], ...r, -r[2] * v.ps / 2, -r[3] * v.ps / 2, r[2] * v.ps, r[3] * v.ps);
          g.restore();
        });
        b = now;
      }
      if (b >= ON) shed(ON, .7);
    });
    const c = n => q(...center(ask.boxes[n]));
    const sw = q(wk.toggle.x + 17, wk.toggle.y + 12), inp = q(...center(ask.boxes.input));
    pointer([[38, 1300, 960], [39.9, inp[0] - 90, inp[1]], [44.2, inp[0] - 90, inp[1] + 4], [45.2, ...c('send')], [46, ...c('send')], [47.5, c('send')[0] - 60, c('send')[1]],
      [50.2, c('review')[0] + 60, c('review')[1] + 80], [51.5, ...c('review')], [52.2, ...c('review')], [54.6, ...c('install')], [55.4, ...c('install')],
      [56.6, ...c('refresh')], [57.6, ...c('refresh')], [59.4, 1640, 780], [68.4, 1640, 780], [69.7, ...sw], [70.25, ...sw], [70.9, sw[0] + 46, sw[1] + 58], [72, sw[0] + 46, sw[1] + 58], [72.8, ...sw], [73.25, ...sw], [73.9, sw[0] + 46, sw[1] + 58], [80, sw[0] + 46, sw[1] + 58]], [39.95, SEND, REVIEW, INSTALL, REFRESH, OFF, ON]);
    tag('Runs on your own Codex or Claude login, with a small Windows app', 40.4, 45);
    tag('Real run, 35 seconds, sped up', 46, 49.8);
    tag('A mod you can read before you install it', 52.5, 55.3);
  }

  const CLAIMS = [['No sign-up.', MINT, 76.4, -.018, 0], ['No tracking.', GOLD, 78, .014, 260], ['Open source.', ORANGE, 80, -.01, 440]];
  const THIN = [83.3, 83.42, 83.54];
  function claims() {
    CLAIMS.forEach(([s, bg, at, tilt, inset], i) => {
      const u = back(at, .55, 1.3), flat = io(THIN[i], .55);
      if (u <= 0 || flat >= 1) return;
      type(232);
      const w = g.measureText(s).width + 120, h = mix(284, 37.2, flat);
      g.save();
      g.translate(LEFT + w / 2 - (1 - u) * 1900 + inset, 226 + i * 314);
      g.rotate(tilt * (1 - flat));
      round(-w / 2, -h / 2, w, h, mix(14, 18.6, flat), bg);
      g.globalAlpha = clamp(1 - flat * 1.6);
      g.scale(1, h / 284);
      text(s, 0, 72, 232, INK, 800, true);
      g.restore();
    });
  }

  const LOGO = [
    [new Path2D('M4 28Q4 14 18 14H38L29 28H22Q18 28 18 32V70Q18 74 22 74H69Q74 74 74 69V61L88 51V72Q88 88 72 88H20Q4 88 4 72Z'), PURPLE, -900, 300, -2],
    [null, MINT, -700, -700, 2.4],
    [new Path2D('M12 65Q12 59 19 59C43 59 42 37 57 29L43 19 92 4 79 49 69 40C52 49 53 72 19 72Q12 72 12 65Z'), ORANGE, 900, -500, -2.8],
    [new Path2D('M43 19 92 4 57 29Z'), GOLD, 1100, 500, 3],
  ];
  // Each strip runs off its right end, loops round and settles as one stroke of the logo (world pixels).
  let STROKES;
  const strokes = () => STROKES ??= CLAIMS.map(([s, color, , , inset], i) => {
    type(232);
    const w = g.measureText(s).width + 120, y = 226 + i * 314, x0 = LEFT + inset + 18.6, x1 = LEFT + inset + w - 18.6;
    const [loop, keep] = [
      [`C${x1 + 420} 226 ${x1 + 300} 700 900 640S560 238 870 238`, 'M870 238C960 238 936 322 1038 322'],
      [`C${x1 + 260} 540 ${x1 + 260} 900 1000 850S760 262 969 193`, 'M969 193L1056 152'],
      [`C${x1 + 260} 854 ${x1 + 120} 470 1180 540S480 317.5 876 317.5`, 'M876 317.5C960 317.5 957 253 1008 224.5'],
    ][i];
    const line = `M${x0} ${y}H${x1}` + loop + keep.replace(/^M[\d.]+ [\d.]+/, '');
    const len = d => { const e = document.createElementNS('http://www.w3.org/2000/svg', 'path'); e.setAttribute('d', d); return e.getTotalLength(); };
    return [new Path2D(line), len(line), len(keep), x1 - x0, color, THIN[i] + .55];
  });
  function strands() {
    const [mint, gold, orange] = strokes();
    g.save();
    g.lineCap = 'round';
    for (const [line, len, keep, start, color, at] of [mint, orange, gold]) {
      const u = io(at, 1.95);
      if (b < at || (color === GOLD && b > 86.3)) continue;
      const head = mix(start, len, u), tail = mix(0, len - keep, u);
      g.setLineDash([head - tail, 9999]);
      g.lineDashOffset = -tail;
      g.lineWidth = color === GOLD ? mix(37.2, 16, u) : 37.2;
      g.strokeStyle = color;
      g.stroke(line);
    }
    g.setLineDash([]);
    const tip = back(85.95, .5, 2);
    if (tip > 0) {
      g.translate(960, 262); g.scale(3, 3); g.translate(-47, -47);
      if (b > 86.3) { g.fillStyle = ORANGE; g.fill(LOGO[2][0]); }
      g.translate(57, 35); g.scale(tip, tip); g.translate(-57, -35);
      g.fillStyle = ORANGE;
      g.fill(new Path2D('M43 19 92 4 79 49Z'));
      g.fillStyle = GOLD;
      g.fill(LOGO[3][0]);
    }
    g.restore();
  }
  function end() {
    const tile = back(84.3, .6, 1.6), S = 3.0;
    g.save();
    g.translate(960, 262);
    g.save();
    g.scale(tile, tile);
    round(-170, -170, 340, 340, 78, WHITE);
    g.restore();
    g.scale(S, S);
    const frame = out(84.6, .62);
    if (frame > 0) {
      g.save();
      g.rotate(-1.4 * (1 - frame));
      g.scale(1.6 - .6 * frame, 1.6 - .6 * frame);
      g.globalAlpha = clamp(frame * 3);
      g.translate(-47, -47);
      g.fillStyle = PURPLE;
      g.fill(LOGO[0][0]);
      g.restore();
    }
    g.restore();
    const rise = (s, y, size, at, color = WHITE, weight = 800) => {
      const u = out(at, .7);
      if (u <= 0) return;
      g.save();
      g.beginPath();
      g.rect(0, y - size * .86, 1920, size * 1.16);
      g.clip();
      text(s, 960, y + (1 - u) * size * 1.2, size, color, weight, true);
      g.restore();
    };
    rise('Page Remix', 612, 176, 86.6);
    rise('Cut what you don’t want. Add what you do.', 706, 60, 87.5, WHITE, 600);
    const p = back(88.5, .6, 1.4);
    if (p > 0) {
      g.save();
      g.translate(960, 830);
      g.scale(p, p);
      round(-385, -56, 770, 112, 56, GOLD);
      text('Free on the Chrome Web Store', 0, 17, 50, INK, 700, true);
      g.restore();
    }
    rise('github.com/FlorinBucpapaj/page-remix', 966, 42, 89.3, WHITE, 500);
  }

  // Site to site: zoom out until the page is a card with its logo, swipe, zoom in.
  // Cards sit a full screen apart, so the old one is gone before the new one opens.
  const SWAP = 3, STEP = 1960;
  const NAMES = { youtube: ['YouTube', '#ff0000'], twitch: ['Twitch', '#9146ff'], github: ['GitHub', '#181717'], ycombinator: ['Hacker News', '#ff6600'], wikipedia: ['Wikipedia', '#000'], mic: ['Every site', INK] };
  function plate(key, dx, e, color) {
    const x = 960 + dx * 1.16;
    if (e <= .02) return;
    const [name, tint] = NAMES[key];
    type(118);
    const w = g.measureText(name).width, left = x - (w + 178) / 2;
    g.save();
    g.globalAlpha = clamp(e * 1.6 - .6);
    g.translate(0, (1 - e) * -90);
    g.save();
    g.translate(left + 73, 199);
    g.rotate(dx / 1960 * 5);
    round(-73, -73, 146, 146, 34, WHITE);
    if (key === 'mic') {
      g.translate(-48, -48); g.scale(4, 4);
      g.lineWidth = 2; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = tint; g.stroke(MIC);
    } else {
      g.translate(-45, -45); g.scale(3.75, 3.75);
      g.fillStyle = tint; g.fill(new Path2D(logos[key]));
    }
    g.restore();
    type(118);
    g.fillStyle = color;
    [...name].forEach((ch, n) => {
      const lag = Math.max(0, dx) * n * .05, hop = -Math.sin(Math.PI * clamp(Math.abs(dx) / 700 - n * .05)) * 34;
      g.fillText(ch, left + 178 + g.measureText(name.slice(0, n + 1)).width - g.measureText(ch).width + lag, 240 + hop);
    });
    g.restore();
  }
  const twitchInk = () => THEMES[THEMES.findLastIndex(t => b >= t[2])]?.[4] ?? WHITE;
  const twitchBg = () => THEMES[THEMES.findLastIndex(t => b >= t[2] + 1.1)]?.[3] ?? PURPLE;
  // [start, background, headline, accent, draw, local beat, logo]. With a logo, the site before it swipes away.
  const scenes = [
    [0, () => ORANGE, () => INK, WHITE, youtube, m => m, 'youtube'],
    [11, twitchBg, twitchInk, GOLD, twitch, m => m, 'twitch'],
    [34, () => MINT, () => INK, WHITE, github, m => m - 24, 'github'],
    [43, () => GOLD, () => INK, PURPLE, news, m => m - 24, 'ycombinator'],
    [52, () => ORANGE, () => INK, WHITE, voice, m => m, 'mic'],
    [69, () => MINT, () => INK, WHITE, report, m => m - 44, 'wikipedia'],
    [79.6, () => PAPER, () => INK, ORANGE, wiki, m => m < 107.5 ? m - 44 : m - 40],
    [115.8, () => INK, () => WHITE, WHITE, claims, m => m - 40],
    [123.8, () => PURPLE, () => WHITE, WHITE, end, m => m - 40],
  ];
  function paint(m) {
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    const i = scenes.findLastIndex(s => m >= s[0]), [start, bg, fg, accent, , , logo] = scenes[i];
    b = m;
    sweeping = null;
    if (i && logo && m < start + SWAP) {
      const from = scenes[i - 1];
      const out1 = io(start, 1.05), slide = io(start + .7, 1.5), in1 = io(start + 2, 1);
      // Each card brings its own paper; a braided, liquid edge travels between them.
      const edge = 960 + STEP * (.5 - slide), v = speed(lin(start + .7, 1.5));
      const cards = [[from, out1, -STEP * slide], [scenes[i], 1 - in1, STEP * (1 - slide)]];
      g.fillStyle = from[1]();
      g.fillRect(0, 0, 1920, 1080);
      cards.forEach(([s, c, dx], n) => {
        g.save();
        if (n) { paper(false, edge, v); g.clip(); g.fillStyle = bg(); g.fillRect(-200, 0, 4400, 1080); }
        if (Math.abs(dx) <= 1480) {
          g.save();
          // Cards hang on a big wheel: they swing in on an arc and lean into the move.
          const k = mix(1, .6, c), far = dx / 1000;
          g.translate(960 + dx, mix(671, 640, c) + 120 * far * far);
          g.rotate(far * .1);
          g.transform(1, 0, .06 * v, 1, 0, 0);
          g.scale(k, k);
          g.translate(-960, -671);
          drift(m, 1 - c);
          winH = mix(1296, 960, c);
          b = s[5](m);
          s[4]();
          g.restore();
          b = m;
          plate(s[6], dx, c, s[2]());
        }
        g.restore();
      });
      braid(false, edge, v);
      winH = 1296;
      headline(slide < .5 ? from[2]() : fg(), slide < .5 ? from[3] : accent);
      return;
    }
    // Same site or closing cards: a new sheet of coloured paper slides up.
    const wipe = i && !logo ? io(start, .9) : 1;
    for (const j of wipe < 1 ? [i - 1, i] : [i]) {
      const s = scenes[j], y = j === i ? 1100 * (1 - wipe) - 20 * (wipe < 1) : 0, v = j === i && wipe < 1 ? speed(lin(start, .9)) : 0;
      g.save();
      if (wipe < 1 && j === i) paper(true, y, v); else { g.beginPath(); g.rect(0, 0, 1920, 1080); }
      g.clip();
      g.fillStyle = s[1]();
      g.fillRect(0, -200, 1920, 1500);
      g.save();
      g.translate(0, j === i ? 1100 * (1 - wipe) : 0); // lands exactly in place
      drift(m, io(3.4, 3) * (1 - io(80, 2)) + io(116, 2));
      b = s[5](m);
      s[4]();
      g.restore();
      b = m;
      if (sweeping) {
        const { x, y: cy, r, ink } = sweeping;
        for (const inside of [false, true]) {
          g.save();
          g.beginPath();
          if (!inside) g.rect(0, 0, 1920, 1080);
          g.arc(x, cy, r, 0, 7);
          g.clip('evenodd');
          headline(inside ? s[2]() : ink, s[3]);
          g.restore();
        }
      } else headline(s[2](), s[3]);
      g.restore();
    }
    if (wipe < 1) braid(true, 1100 * (1 - wipe) - 20, speed(lin(start, .9)));
    if (m > 123) { b = m - 40; g.save(); drift(m, 1); strands(); g.restore(); b = m; }
  }
  const shutter = document.createElement('canvas');
  shutter.width = canvas.width; shutter.height = canvas.height;
  const film = shutter.getContext('2d', { alpha: false });
  const FAST = [...scenes.flatMap(([at, , , , , , logo], i) => !i ? [] : logo ? [[at + .8, at + 2.1, 10]] : [[at + .1, at + .85, 8]]),
    [6.4, 8.6, 5], [8.6, 9.4, 4], [39.4, 41.2, 5], [104.4, 106, 5], [113.5, 115, 5], [116.3, 116.9, 6], [117.9, 118.5, 6], [119.9, 120.5, 6], [123.8, 126.1, 8]];
  async function draw(m) {
    for (let tries = 0; tries < 4; tries++) {
      missing = [];
      paint(m);
      if (!missing.length) break;
      await loadCasts([...new Set(missing)]);
    }
    return canvas;
  }
  return async m => {
    const n = Math.max(1, ...FAST.filter(([a, z]) => m >= a && m < z).map(f => f[2]));
    if (n === 1) return draw(m);
    for (let k = 0; k < n; k++) {
      await draw(m + (k / n - .5) * .32 / 32);
      film.globalAlpha = 1 / (k + 1);
      film.drawImage(canvas, 0, 0);
    }
    return shutter;
  };
};
