/** Puts Page Remix's colours (theme.css), or those of the current site, on the side panel and on what the extension draws on pages. */
import { siteTheme, type SiteTheme } from './siteTheme';

/** Settings → Appearance */
export interface Look {
  matchSite: boolean;
  mode: 'system' | 'dark' | 'light';
}
export const lookOf = (p: { matchSiteStyle: boolean; panelTheme: Look['mode'] }): Look => ({ matchSite: p.matchSiteStyle, mode: p.panelTheme });

function hexToRgb(h: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(h.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function luminance([r, g, b]: [number, number, number]) {
  const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a: string, b: string): number {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  if (!x || !y) return 1;
  const [l1, l2] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** `root` is what theme.css calls :root. */
export function paint(root: HTMLElement, theme: SiteTheme | null, mode: 'dark' | 'light') {
  root.dataset.theme = theme ? (theme.dark ? 'dark' : 'light') : mode;
  const props = ['--bg', '--fg', '--accent', '--on-accent', '--font'];
  if (!theme) {
    props.forEach((p) => root.style.removeProperty(p));
    delete root.dataset.site;
    return;
  }
  const fg = contrast(theme.fg, theme.bg) >= 4.5 ? theme.fg : theme.dark ? '#ececec' : '#1b1b1b';
  root.style.setProperty('--bg', theme.bg);
  root.style.setProperty('--fg', fg);
  if (theme.accent && contrast(theme.accent, theme.bg) >= 3) {
    root.style.setProperty('--accent', theme.accent);
    root.style.setProperty('--on-accent', contrast(theme.accent, '#ffffff') >= 4.5 ? '#ffffff' : '#000000');
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--on-accent');
  }
  root.style.setProperty('--font', theme.font);
  root.dataset.site = 'matched';
}

let read: { at: number; theme: SiteTheme } | null = null;
/** Reading a page's style looks at many of its elements, so it's kept for a while. */
const KEEP_MS = 60_000;

/** For what is drawn on the page this runs in. Call it again when showing something new: the site may have switched to dark. */
export function paintOnPage(root: HTMLElement, look: Look) {
  if (look.matchSite && document.body && (!read || Date.now() - read.at > KEEP_MS)) {
    try {
      read = { at: Date.now(), theme: siteTheme() };
    } catch {
      read = null; // an unusual page: our own colours do
    }
  }
  const dark = look.mode === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : look.mode === 'dark';
  paint(root, look.matchSite ? (read?.theme ?? null) : null, dark ? 'dark' : 'light');
}
