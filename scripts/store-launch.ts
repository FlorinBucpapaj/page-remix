/** Launch cut. All timestamps here and in store-music.ts are on the same 120 BPM grid. */
import fs from 'node:fs';
import type { Page } from 'playwright';
import type { Takes } from './store-video';
import { clicks } from './store-music';

export async function launchFilm(page: Page, takes: Takes) {
  takes.images.logo = 'data:image/svg+xml;base64,' + fs.readFileSync('site/logo.svg').toString('base64');
  await page.evaluate('globalThis.__name = f => f');
  const film = await page.evaluateHandle(async ({ images, targets, clicks }) => {
    const photos: Record<string, HTMLImageElement> = {};
    await Promise.all(Object.entries(images).map(async ([name, src]) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      photos[name] = image;
    }));
    const W = 1440, H = 810;
    const canvas = () => {
      const c = document.createElement('canvas');
      c.width = 1920;
      c.height = 1080;
      return c;
    };
    const screen = canvas(), shutter = canvas();
    const g = screen.getContext('2d', { alpha: false })!;
    g.scale(4 / 3, 4 / 3);
    g.imageSmoothingQuality = 'high';
    const white = '#ffffff', gold = '#ffbc42', mint = '#17c5ad', purple = '#554bd3', ink = '#21194c';
    let t = 0;
    const clamp = (x: number) => Math.min(1, Math.max(x, 0));
    function ease(start: number, len: number) {
      const p = clamp((t - start) / len);
      return p * p * (3 - 2 * p);
    }
    function pop(start: number, len = .45) {
      const p = clamp((t - start) / len) - 1;
      return p === -1 ? 0 : 1 + 2.3 * p ** 3 + 1.3 * p ** 2;
    }
    function box(x: number, y: number, w: number, h: number, r: number, fill?: string) {
      g.beginPath();
      g.roundRect(x, y, w, h, r);
      if (fill) { g.fillStyle = fill; g.fill(); }
    }
    function font(size: number, weight = 700) {
      g.font = weight + ' ' + size + 'px "Segoe UI", sans-serif';
      g.textBaseline = 'middle';
      g.letterSpacing = -size * .032 + 'px';
    }
    function line(text: string, x: number, y: number, size: number, color = white, center = false, weight = 700) {
      font(size, weight);
      g.fillStyle = color;
      g.fillText(text, center ? x - g.measureText(text).width / 2 : x, y);
    }
    // Animate the baseline and scale per word. Settle before the action happens.
    function title(text: string, at: number, until: number, x: number, y: number, size: number, center = false, color = white) {
      font(size);
      if (center) x -= g.measureText(text).width / 2;
      for (const [i, word] of text.split(' ').entries()) {
        const u = pop(at + i * .045, .38), v = ease(until - .23 + i * .015, .23);
        g.save();
        g.translate(x, y + 53 * (1 - u) - 34 * v);
        g.scale(.9 + u * .1, .9 + u * .1);
        g.globalAlpha = clamp(u) * (1 - v);
        line(word, 0, 0, size, color);
        g.restore();
        x += g.measureText(word + ' ').width;
      }
    }
    function logo(cx: number, cy: number, size: number) {
      box(cx - size / 2, cy - size / 2, size, size, size * .235, white);
      g.drawImage(photos.logo, cx - size * .42, cy - size * .42, size * .84, size * .84);
    }
    function brand() {
      logo(107, 99, 61);
      line('Page Remix', 153, 97, 38);
    }
    function backdrop() {
      const sx = Math.sin(t * .58), sy = Math.cos(t * .49);
      const bg = g.createRadialGradient(1010 + 310 * sx, 260 + 130 * sy, 80, 940, 370, 1190);
      bg.addColorStop(0, '#8379ed');
      bg.addColorStop(.51, purple);
      bg.addColorStop(1, '#302287');
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);
      // Broad arcs follow the two crossing paths of the Page Remix icon.
      for (const side of [0, 1]) {
        g.save();
        if (side) { g.translate(W, H); g.rotate(Math.PI); }
        g.translate(44 * sx, 23 * sy);
        g.lineCap = 'round';
        for (const [i, col] of [mint, '#ff723c', gold].entries()) {
          g.beginPath();
          g.moveTo(-110, 595 + i * 33);
          g.bezierCurveTo(172, 496 + i * 90, 77 + 70 * sy, 936 - i * 51, 620 + 95 * sx, 915 + i * 45);
          g.lineWidth = [64, 38, 17][i];
          g.strokeStyle = col;
          g.stroke();
        }
        g.restore();
      }
    }
    // Keep artwork and hit locations in CSS pixels inside each floating surface.
    function surface(x: number, y: number, width: number, height: number, angle: number, draw: () => void) {
      g.save();
      g.translate(x + width / 2, y + height / 2);
      g.rotate(angle);
      g.transform(1, 0, angle * -.38, 1, 0, 0);
      g.translate(-width / 2, -height / 2);
      g.save();
      g.shadowColor = '#160c5380';
      g.shadowOffsetY = 25;
      g.shadowBlur = 52;
      box(-2, -2, width + 4, height + 4, 27, '#ffffffad');
      g.restore();
      box(0, 0, width, height, 25, white);
      g.clip();
      draw();
      g.restore();
    }
    function shot(name: string, z = 1, x = 0, y = 0) {
      const img = photos[name];
      g.drawImage(img, x, y, img.width * z / 1.5, img.height * z / 1.5);
    }
    function focus(x: number, y: number, w: number, h: number, alpha: number) {
      if (alpha <= 0) return;
      g.save();
      g.globalAlpha = alpha;
      box(x, y, w, h, 13);
      g.strokeStyle = purple;
      g.lineWidth = 3;
      g.stroke();
      g.rect(-1700, -1000, 3600, 2500);
      g.fillStyle = '#1b15443a';
      g.fill('evenodd');
      g.restore();
    }
    function pointer(x: number, y: number, a: number) {
      if (a <= 0) return;
      g.save();
      g.translate(x, y);
      g.globalAlpha = a;
      const delta = t - (clicks.find(s => Math.abs(t - s) < .43) ?? -2);
      if (delta >= 0 && delta < .43) {
        const u = delta / .43;
        g.globalAlpha = (1 - u) * a;
        g.beginPath();
        g.arc(0, 0, 11 + 47 * Math.sqrt(u), 0, 2 * Math.PI);
        g.lineWidth = 6 - 4 * u;
        g.strokeStyle = purple;
        g.stroke();
      }
      g.globalAlpha = a;
      const scale = 1 - .23 * Math.max(0, 1 - Math.abs(delta) * 7);
      g.scale(scale, scale);
      g.lineJoin = 'round';
      g.shadowColor = '#23194c55';
      g.shadowBlur = 7;
      g.strokeStyle = white;
      g.fillStyle = ink;
      g.lineWidth = 3;
      const arrow = new Path2D('M0 0 L3 39 L13 28 L21 45 L29 41 L21 25 L36 24 Z');
      g.stroke(arrow);
      g.fill(arrow);
      g.restore();
    }
    function intro() {
      const u = ease(-.05, 1.66);
      brand();
      if (t < 2) {
        title('Too many', -.24, 2, 72, 317, 92);
        title('Shorts?', .08, 2, 72, 418, 106, false, '#ffdc8a');
      } else {
        title('Make', 2, 4, 72, 260, 90);
        title('YouTube', 2.08, 4, 72, 361, 102, false, '#ffdc8a');
        title('yours.', 2.16, 4, 72, 466, 102);
      }
      const slide = pop(2, .75);
      surface(579 + 57 * u + 105 * slide, 68 + 44 * u, 1240, 855, -.055 + u * .023 + slide * .055, () => {
        shot('before', 1.65 - u * .4, -78, 0);
      });
      if (slide) {
        const x = 1500 - 906 * slide;
        surface(x, 302, 665, 285, .045 * (1 - slide), () => {
          box(10, 13, 645, 258, 12);
          g.clip();
          shot('choose', 1.67, 0, 142 - 1.67 * targets.choose.y);
        });
        pointer(x + 511, 555 - 40 * ease(2.72, .93), ease(2.7, .24));
      }
    }

    function gallery() {
      brand();
      const names = ['start', 'gallery', 'choose', 'install', 'refresh'];
      const i = [5, 6, 7.5, 9.27].filter(s => t >= s).length;
      const down = ease(6, 1.02), up = ease(9.04, .43);
      const size = 1.53 + .09 * ease(4, 1) + .09 * down;
      const y = 349 * down - 25 * ease(7.55, .58) - 324 * up;
      const cardX = 724 - size * 15;
      const cx = (at: number, key: string) => [at, targets[key].x, targets[key].y];
      const keys = [[4, -30, 251], cx(4.83, 'start'), cx(5.14, 'start'), cx(5.88, 'gallery'),
        cx(6.05, 'gallery'), cx(7.12, 'choose'), cx(7.61, 'choose'), cx(8.7, 'install'),
        cx(9, 'install'), [9.47, 155, 338], cx(10.48, 'refresh'), cx(11.15, 'refresh')];
      let [, px, py] = keys[0];
      for (let k = 1; k < keys.length; k++) {
        const [end, a, b] = keys[k];
        const start = keys[k - 1][0], u = ease(start, end - start);
        px += (a - px) * u;
        py += (b - py) * u;
      }
      if (t < 6) {
        title('Open the', 4, 6, 72, 300, 84);
        title('Gallery.', 4.09, 6, 72, 400, 100, false, '#ffdc8a');
      } else if (t < 8) {
        title('Pick a mod', 6, 8, 72, 300, 84);
        title('for this site.', 6.08, 8, 72, 395, 84);
      } else if (t < 9.66) {
        title('One click', 8, 9.66, 72, 300, 92, false, '#ffdc8a');
        title('to install.', 8.06, 9.66, 72, 399, 92);
      } else {
        title('Refresh', 9.66, 11.5, 72, 300, 91);
        title('to apply.', 9.72, 11.5, 72, 398, 91);
      }
      surface(cardX, 50, size * 400, 710, 0, () => {
        g.scale(size, size);
        g.translate(0, -y);
        shot(names[i]);
        if (i === 2) focus(14, targets.choose.y - 76, 372, 154, ease(6.55, .37));
        if (i === 3) focus(20, targets.install.y - 22, 73, 44, ease(7.67, .3));
        if (i === 4) focus(238, targets.refresh.y - 22, 81, 44, ease(9.55, .36));
      });
      pointer(cardX + px * size, 50 + (py - y) * size, ease(4.12, .27) - ease(11.12, .31));
    }

    function reveal() {
      const wipe = .52 * ease(12, .7) + .48 * ease(13.45, .65);
      title('Same search.', 11.5, 14, 720, 77, 69, true);
      title('No Shorts.', 14, 16, 720, 77, 69, true);
      const w = 1210 + 60 * ease(14, 1.9), split = w * wipe;
      surface((W - w) / 2, 149, w, 603, 0, () => {
        shot('before', w / 1000);
        g.save();
        g.beginPath();
        g.rect(0, 0, split, 603);
        g.clip();
        shot('after', w / 1000);
        g.restore();
        if (split > 0 && split < w) {
          box(split - 3, 0, 6, 603, 0, purple);
          box(split - 34, 262, 68, 68, 34, purple);
          line('‹  ›', split, 291, 42, white, true);
        }
        for (const [x, word, color] of [[22, 'After', '#006e61'], [w - 158, 'Before', ink]] as const) {
          if (word === 'After' ? split < 170 : split > w - 174) continue;
          box(x, 527, 136, 54, 27, color);
          line(word, x + 68, 552, 28, white, true);
        }
      });
    }

    function control() {
      brand();
      const paused = t >= 17 && t < 18.5;
      title('Every mod', 16, 20, 72, 291, 85);
      title('has a switch.', 16.1, 20, 72, 386, 85);
      const z = 1.55 + .24 * ease(16.05, .78) - .13 * ease(18.58, .96);
      const y = 109 * ease(16, .76);
      const x = 1035 - 200 * z;
      surface(x, 97, 400 * z, 609, 0, () => {
        shot(paused ? 'paused' : 'enabled', z, 0, -y * z);
        focus(28 * z, (targets.enabled.y - y - 23) * z, 345 * z, 46 * z, ease(16.5, .36));
      });
      const u = ease(16.1, .75), back = ease(17.07, .28) - ease(18.03, .35);
      pointer(x + (targets.enabled.x - 120 * (1 - u) - 36 * back) * z,
        97 + (targets.enabled.y - y + 70 * (1 - u) + 42 * back) * z, u - ease(18.68, .26));
    }
    function comments() {
      title('Hover to preview comments.', 20, 26, 720, 72, 63, true);
      const u = ease(20.45, 1.2), zoom = ease(22, .88), drift = ease(23, 2.93);
      const { x, y } = targets.news;
      const z = 1.19 + .55 * u + .22 * zoom + .08 * drift;
      const dx = 90 * u + 200 * zoom + 15 * drift, dy = 63 * u + 90 * zoom + 41 * drift;
      surface(101, 145, 1238, 608, 0, () => {
        shot(t < 22 ? 'news' : 'peek', z, -dx * z, -dy * z);
        focus((x - dx - 41) * z, (y - dy - 10) * z, 82 * z, 21 * z, ease(20.91, .44) - ease(21.94, .26));
      });
      const a = 1 - ease(20.55, .82);
      pointer(101 + (x - dx + 370 * a) * z, 145 + (y - dy + 120 * a) * z, ease(20.2, .3) - ease(22, .21));
    }

    function reading() {
      if (t < 28) {
        title('One article leads to another.', 26, 28, 720, 72, 62, true);
        for (const [i, name] of ['Red_panda', 'Himalayas', 'Bamboo'].entries()) {
          const u = pop(25.7 + i * .6, .57);
          if (u <= 0) continue;
          surface(88 + i * 147 + (1 - u) * 960, 141 + i * 56, 965, 671, (i - 1) * .056, () => shot(name));
        }
      } else {
        brand();
        title('See your', 28, 32, 72, 257, 80);
        title('reading time', 28.07, 32, 72, 351, 85, false, '#ffdc8a');
        title('by article.', 28.14, 32, 72, 443, 83);
        const u = ease(28.56, .95), v = ease(29.55, 1.52);
        const scale = 1.49 + .21 * u + .07 * v;
        const scroll = 93 * u + 118 * v;
        surface(694, 57, scale * 400, 697, 0, () => {
          shot(t < 28.5 ? 'wikiPanel' : 'report', scale, 0, -scroll * scale);
          focus(16, (420 - scroll) * scale, scale * 400 - 32, 121 * scale, ease(30.26, .43));
        });
        pointer(694 + (targets.wikiPanel.x - 65 * (1 - ease(28, .43))) * scale,
          57 + (targets.wikiPanel.y + 41 * (1 - ease(28, .43))) * scale, ease(28, .14) - ease(28.51, .21));
      }
    }
    function montage() {
      title('Mods for the sites you use.', 32, 38, 720, 71, 63, true);
      const sites = [
        ['shop', 'shopPanel'], ['code', 'codePanel'], ['peek', 'hnPanel'],
        ['Red_panda', 'wikiPanel'], ['after', 'enabled'],
      ];
      const i = Math.min(4, Math.floor(t - 32)), at = 32 + i;
      const [site, panel] = sites[i];
      const enter = ease(at, .27);
      surface(77, 146, 791, 597, -.012, () => {
        const z = .81 + .037 * ease(at, i === 4 ? 1.9 : 1);
        shot(site, z, -10 - (1 - enter) * 8, 0);
      });
      surface(889, 146, 473, 597, .012, () => shot(panel, 1.184));
    }
    function privacy() {
      const u = pop(38, .68);
      g.save();
      g.translate(720, 206 + 31 * (1 - u));
      g.scale(.68 + .32 * u, .68 + .32 * u);
      g.lineWidth = 12;
      g.strokeStyle = white;
      g.stroke(new Path2D('M-36 0 V-25 A36 36 0 0 1 36 -25 V0'));
      box(-57, -6, 114, 90, 18, white);
      g.strokeStyle = '#00796b';
      g.lineCap = 'round';
      g.setLineDash([80 * ease(38.34, .5), 100]);
      g.stroke(new Path2D('M-22 38 L-6 55 L24 23'));
      g.restore();
      title('No account.', 38, 42, 720, 388, 89, true);
      title('No tracking.', 38.5, 42, 720, 487, 89, true, '#ffdc8a');
      title('Your data stays in your browser.', 39.34, 42, 720, 606, 49, true);
    }
    function end() {
      const u = pop(42, .61);
      logo(720, 151 + 35 * (1 - u), 106 + 44 * u);
      title('Page Remix', 42, 49, 720, 308, 98, true);
      title('Mods for the sites you use.', 42.35, 49, 720, 404, 46, true);
      title('Your data stays in your browser.', 42.49, 49, 720, 460, 46, true);
      g.save();
      g.globalAlpha = ease(42.93, .36);
      const y = 546 + 33 * (1 - pop(42.93));
      box(446, y, 548, 85, 43, white);
      line('Free on the Chrome Web Store', 720, y + 40, 34, purple, true);
      if (photos.github) {
        // Preserve the white Invertocat and its padding. Move the complete row
        // as one unit, separately from the Page Remix logo and store CTA.
        const label = 'Open source on GitHub';
        font(35);
        const x = (W - g.measureText(label).width - 70) / 2;
        const cy = 689 + 26 * (1 - pop(43.5));
        g.globalAlpha = ease(43.5, .3);
        g.drawImage(photos.github, x, cy - 30, 60, 60);
        line(label, x + 70, cy - 2, 35);
        g.globalAlpha = ease(44, .29);
        line('github.com/FlorinBucpapaj/page-remix', 720, 739 + 19 * (1 - pop(44)), 29, white, true, 600);
      } else {
        line('https://florinbucpapaj.github.io/page-remix/', 720, 694, 32, white, true, 600);
      }
      g.restore();
    }
    // Stagger the foreground against the moving background. Sample a short
    // shutter only at speed, leaving text perfectly sharp during reading holds.
    const scenes: [number, () => void][] = [
      [0, intro], [4, gallery], [11.5, reveal], [16, control], [20, comments],
      [26, reading], [32, montage], [38, privacy], [42, end],
    ];
    return (time: number, poster: boolean) => {
      t = time;
      backdrop();
      const index = scenes.findLastIndex(([at]) => t >= at - .25);
      const [at, paint] = scenes[index];
      if (index && t < at + .25) {
        const slide = ease(at - .25, .5);
        for (const [j, draw] of [scenes[index - 1][1], paint].entries()) {
          g.save();
          g.translate((j - slide) * 1480, 0);
          g.globalAlpha = j ? slide : 1 - slide;
          t = j ? Math.max(at, time) : Math.min(at - .001, time);
          draw();
          t = time;
          g.restore();
        }
        const blur = 25 * Math.sin(Math.PI * slide);
        const tmp = shutter.getContext('2d')!;
        tmp.drawImage(screen, 0, 0);
        g.save();
        for (const offset of [-1, -.6, -.3, .3, .6, 1]) {
          g.globalAlpha = .11;
          g.drawImage(shutter, offset * blur, 0, W, H);
        }
        g.restore();
      } else paint();
      return poster ? screen.toDataURL() : screen.toDataURL('image/jpeg', .97);
    };
  }, { ...takes, clicks });
  return async (time: number, poster = false) => {
    const url = await film.evaluate((paint, args) => paint(args.time, args.poster), { time, poster });
    return Buffer.from(url.split(',')[1], 'base64');
  };
}
