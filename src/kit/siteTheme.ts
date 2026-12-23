/** The look of the site a page belongs to, so Page Remix can match it. */
export interface SiteTheme {
  bg: string;
  fg: string;
  accent: string | null;
  font: string;
  dark: boolean;
}

/**
 * Reads the page's background, text colour, font and dominant accent colour. Must not use anything
 * outside itself: the panel sends this function into the page.
 */
export function siteTheme(): SiteTheme {
  type RGBA = [number, number, number, number];
  const parse = (c: string | null | undefined): RGBA | null => {
    const m = c ? /rgba?\(([^)]+)\)/.exec(c) : null;
    if (!m) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat);
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const opaqueBg = (start: Element | null): RGBA | null => {
    for (let el = start; el; el = el.parentElement) {
      const c = parse(getComputedStyle(el).backgroundColor);
      if (c && c[3] > 0.9) return c;
    }
    return null;
  };
  const hex = (c: RGBA) => `#${c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  const lum = (c: RGBA) => {
    const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const sl = (c: RGBA) => {
    const [r, g, b] = c.map((v) => v / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const s = max === min ? 0 : l > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min);
    return { s, l };
  };

  const bgVotes = new Map<string, { c: RGBA; n: number }>();
  for (const [fx, fy] of [
    [0.5, 0.5],
    [0.2, 0.7],
    [0.8, 0.3],
    [0.5, 0.9],
  ]) {
    const c = opaqueBg(document.elementFromPoint(innerWidth * fx, innerHeight * fy));
    if (!c) continue;
    const k = hex(c);
    bgVotes.set(k, { c, n: (bgVotes.get(k)?.n ?? 0) + 1 });
  }
  const bgC = [...bgVotes.values()].sort((a, b) => b.n - a.n)[0]?.c ?? opaqueBg(document.body) ?? [255, 255, 255, 1];

  const body = getComputedStyle(document.body);
  const fgC = parse(body.color) ?? [0, 0, 0, 1];

  // Interactive elements, including inside open shadow roots (web-component sites).
  const candidates: Element[] = [];
  let scanned = 0;
  const walk = (root: Document | ShadowRoot) => {
    for (const el of root.querySelectorAll('*')) {
      if (++scanned > 30_000 || candidates.length > 1200) return;
      if (el.matches('a, button, [role="button"], [role="tab"], svg')) {
        const r = el.getBoundingClientRect();
        if (r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < innerHeight * 2 && r.right > 0 && r.left < innerWidth) {
          candidates.push(el);
        }
      }
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  // Browser defaults for unstyled links say nothing about the site's brand.
  const ignore = new Set(['#0000ee', '#551a8b', '#0000ff', '#ff0000', '#ee0000']);

  const votes = new Map<string, number>();
  for (const el of candidates) {
    const cs = getComputedStyle(el);
    for (const [value, weight] of [
      [cs.backgroundColor, 3],
      [cs.color, 1],
      [cs.fill, 1],
    ] as const) {
      const c = parse(value);
      if (!c || c[3] < 0.9) continue;
      const { s, l } = sl(c);
      if (s < 0.4 || l < 0.25 || l > 0.75) continue;
      const k = hex(c);
      if (ignore.has(k)) continue;
      votes.set(k, (votes.get(k) ?? 0) + weight);
    }
  }
  const meta = document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null;
  const accent = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? meta;

  return { bg: hex(bgC), fg: hex(fgC), accent, font: body.fontFamily, dark: lum(bgC) < 0.35 };
}
