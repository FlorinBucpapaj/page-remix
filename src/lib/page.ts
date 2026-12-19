/**
 * Code that runs inside the user's tab. Requests are made from the site's own
 * page (isolated world), so the site's cookies apply and the extension never
 * sees or stores credentials. Each injected function must be self-contained.
 */
import { browser } from 'wxt/browser';
import type { PageOps } from '@/core/runner';
import { recordTraffic, type TrafficKind } from './usage';

async function run<T>(tabId: number, func: (...args: any[]) => T | Promise<T>, args: unknown[]): Promise<T> {
  const [res] = await browser.scripting.executeScript({ target: { tabId }, func: func as any, args: args as any });
  return res?.result as T;
}

export function pageFetchJson(url: string, headers: Record<string, string>) {
  return (async () => {
    try {
      if (new URL(url, location.href).origin !== location.origin) return { status: 0, error: 'Blocked cross-site request' };
      const res = await fetch(url, { credentials: 'include', headers, cache: 'no-store' });
      // Fetch has decompressed the body. Count its bytes before UTF-8 decoding.
      const body = await res.arrayBuffer();
      const bytes = body.byteLength;
      const text = new TextDecoder().decode(body);
      try {
        return { status: res.status, json: JSON.parse(text), bytes };
      } catch {
        return { status: res.status, error: `The site answered ${res.status} with something that is not JSON`, bytes };
      }
    } catch (e) {
      return { status: 0, error: String(e) };
    }
  })();
}

export function readCookiesInPage(names: string[]) {
  const out: Record<string, string> = {};
  for (const part of document.cookie.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (names.includes(k)) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

export function queryDomInPage(selector: string, attr: string | null) {
  let el: Element | null = null;
  try {
    el = document.querySelector(selector);
  } catch {
    return null;
  }
  if (!el) return null;
  if (!attr || attr === 'text') return (el.textContent ?? '').trim() || null;
  return el.getAttribute(attr);
}

/** Count completed response bodies, including non-JSON HTTP errors. */
export async function countedFetch(tabId: number, url: string, headers: Record<string, string>, kind: TrafficKind) {
  const res = await run(tabId, pageFetchJson, [url, headers]);
  if (res?.bytes != null) void recordTraffic(kind, res.bytes);
  return res;
}

export function pageOps(tabId: number, url: string): PageOps {
  const origin = new URL(url).origin;
  return {
    origin,
    url,
    fetchJson: (u, headers) => countedFetch(tabId, u, headers, 'mods'),
    readCookies: async (names) => (names.length ? run(tabId, readCookiesInPage, [names]) : {}),
    queryDom: (selector, attr) => run(tabId, queryDomInPage, [selector, attr ?? null]),
  };
}

// ---------------------------------------------------------------- style matching

export interface SiteTheme {
  bg: string;
  fg: string;
  accent: string | null;
  font: string;
  dark: boolean;
}

/** Reads the page's background, text colour, font and dominant accent colour. */
function extractThemeInPage() {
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

export async function readSiteTheme(tabId: number): Promise<SiteTheme | null> {
  try {
    return await run(tabId, extractThemeInPage, []);
  } catch {
    return null; // no access to this tab
  }
}

// ---------------------------------------------------------------- page outline (for the AI)

/**
 * A compact outline of the page's interactive and labelled elements, so the
 * AI can write selectors for page changes. Text is cut short; form values,
 * scripts and hidden inputs are never included.
 */
function siteSessionInPage(origin: string) {
  if (location.origin !== origin) return 'unknown';
  const visible = (selector: string) => [...document.querySelectorAll(selector)].some(el => el.getClientRects().length);
  if (location.hostname === 'www.twitch.tv') {
    if (visible('[data-a-target="login-button"]')) return 'signed out';
    if (visible('[data-a-target="whisper-box-button"], [data-a-target="bits-button"], [data-test-selector="user-menu-toggle__avatar"]')) return 'signed in';
  }
  if (visible('a[href="/logout"], form[action="/logout"], a[href="/signout"]')) return 'signed in';
  return 'unknown';
}

export async function readSiteSession(tabId: number, origin: string) {
  try {
    const [result] = await browser.scripting.executeScript({ target: { tabId }, func: siteSessionInPage, args: [origin] });
    const tab = await browser.tabs.get(tabId);
    return tab.url && new URL(tab.url).origin === origin ? result?.result ?? 'unknown' : 'unknown';
  } catch { return 'unknown'; }
}

function pageOutlineInPage(maxLines: number) {
  const KEEP_ATTRS = /^(id|role|aria-label|data-a-target|data-test-selector|data-testid|data-test-id|data-target|data-a-id|href|title|name|type)$/;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'PATH', 'TEMPLATE', 'IFRAME', 'LINK', 'META']);
  const lines: string[] = [];
  const interesting = (el: Element) =>
    el.id ||
    /^(A|BUTTON|NAV|HEADER|MAIN|ASIDE|SECTION|H1|H2|H3|VIDEO|INPUT|SELECT|LI)$/.test(el.tagName) ||
    [...el.attributes].some((a) => /^(role|aria-label|data-a-target|data-test-selector|data-testid|data-test-id)$/.test(a.name));
  const describe = (el: Element) => {
    let s = el.tagName.toLowerCase();
    const cls = [...el.classList].filter((c) => c.length < 40 && !/\d{3,}|^[A-Za-z]{5,7}$/.test(c)).slice(0, 3);
    if (cls.length) s += `.${cls.join('.')}`;
    for (const a of el.attributes) {
      if (!KEEP_ATTRS.test(a.name) || el.tagName === 'INPUT' && a.name === 'value') continue;
      let v = a.value;
      if (a.name === 'href') v = v.replace(/^https?:\/\/[^/]+/, '').slice(0, 60);
      s += `[${a.name}="${v.slice(0, 60)}"]`;
    }
    const own = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent ?? '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (own && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') s += ` "${own.slice(0, 50)}"`;
    return s;
  };
  const walk = (el: Element, depth: number, shown: number) => {
    if (lines.length >= maxLines || SKIP.has(el.tagName.toUpperCase())) return;
    if (el instanceof HTMLElement && el.offsetParent === null && getComputedStyle(el).position !== 'fixed' && el.tagName !== 'BODY') return;
    const show = interesting(el);
    if (show) lines.push(`${'  '.repeat(Math.min(shown, 12))}${describe(el)}`);
    for (const c of el.children) walk(c, depth + 1, show ? shown + 1 : shown);
  };
  walk(document.body, 0, 0);
  return { url: location.pathname, title: document.title, outline: lines.join('\n') };
}

export async function readPageOutline(tabId: number, maxLines = 350) {
  try {
    return await run(tabId, pageOutlineInPage, [maxLines]);
  } catch {
    return null;
  }
}
