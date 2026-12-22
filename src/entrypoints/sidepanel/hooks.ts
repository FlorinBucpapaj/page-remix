import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { readSiteTheme, type SiteTheme } from '@/lib/page';
import type { Conflict, Resolutions } from '@/core/conflicts';
import {
  getInstalled,
  getPageConflicts,
  getPrefs,
  getResolutions,
  onPageConflictsChanged,
  onStorageChanged,
  setPrefs,
  type InstalledMod,
  DEFAULT_PREFS,
  normalizePrefs,
  type Prefs,
  type PrefsPatch,
} from '@/lib/storage';

export interface ActiveTab {
  tabId: number;
  url: string;
  favIconUrl?: string;
  /** null when the tab isn't a regular web page */
  origin: string | null;
}

/** The tab the side panel is looking at. `?tabId=` pins it (handy for testing). */
export function useActiveTab(): ActiveTab | null {
  const [tab, setTab] = useState<ActiveTab | null>(null);
  useEffect(() => {
    const pinned = new URLSearchParams(location.search).get('tabId');
    const getPinned = async (id: number) => {
      // tabs.get throws synchronously on invalid ids, so guard before calling it
      if (!Number.isInteger(id) || id < 0) return undefined;
      try {
        return await browser.tabs.get(id);
      } catch {
        return undefined;
      }
    };
    const update = async () => {
      const t = pinned
        ? await getPinned(Number(pinned))
        : (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      if (!t || t.id === undefined) return setTab(null);
      const url = t.url ?? '';
      setTab({ tabId: t.id, url, favIconUrl: t.favIconUrl, origin: /^https?:/.test(url) ? new URL(url).origin : null });
    };
    void update();
    const onUpdated = (_id: number, info: { url?: string; status?: string; favIconUrl?: string }) => {
      if (info.url || 'favIconUrl' in info || info.status === 'complete') void update();
    };
    const onActivated = () => void update();
    browser.tabs.onUpdated.addListener(onUpdated);
    browser.tabs.onActivated.addListener(onActivated);
    browser.windows.onFocusChanged.addListener(onActivated);
    return () => {
      browser.tabs.onUpdated.removeListener(onUpdated);
      browser.tabs.onActivated.removeListener(onActivated);
      browser.windows.onFocusChanged.removeListener(onActivated);
    };
  }, []);
  return tab;
}

export function useInstalled(): Record<string, InstalledMod> | null {
  const [mods, setMods] = useState<Record<string, InstalledMod> | null>(null);
  useEffect(() => {
    const load = () => void getInstalled().then(setMods);
    load();
    return onStorageChanged(['mods'], load);
  }, []);
  return mods;
}

export function usePrefs(): [Prefs, (p: PrefsPatch) => void] {
  const [prefs, set] = useState<Prefs>(DEFAULT_PREFS);
  useEffect(() => {
    const load = () => void getPrefs().then(set);
    load();
    return onStorageChanged(['prefs'], load);
  }, []);
  // update at once (controls feel instant), then save; the storage event confirms it
  const update = useCallback((p: PrefsPatch) => {
    set((cur) => normalizePrefs({ ...cur, ...p, meters: { ...cur.meters, ...p.meters }, learn: { ...cur.learn, ...p.learn }, listen: { ...cur.listen, ...p.listen } }));
    void setPrefs(p);
  }, []);
  return [prefs, update];
}

const themeCache = new Map<string, SiteTheme | null>();

/** Colours and font of the current site, used to make reports look native. */
export function useSiteTheme(tab: ActiveTab | null, enabled: boolean): SiteTheme | null {
  const [theme, setTheme] = useState<SiteTheme | null>(null);
  useEffect(() => {
    if (!enabled || !tab?.origin) return setTheme(null);
    const key = tab.origin;
    if (themeCache.has(key)) return setTheme(themeCache.get(key)!);
    let cancelled = false;
    void readSiteTheme(tab.tabId).then((t) => {
      if (t) themeCache.set(key, t);
      if (!cancelled) setTheme(t);
    });
    return () => {
      cancelled = true;
    };
  }, [tab?.tabId, tab?.origin, enabled]);
  return theme;
}

// ---------------------------------------------------------------- theme application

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

export function applyTheme(theme: SiteTheme | null, panelTheme: 'dark' | 'light') {
  const root = document.documentElement;
  root.dataset.theme = panelTheme;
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

// ---------------------------------------------------------------- conflicts

export function useResolutions(): Resolutions {
  const [r, set] = useState<Resolutions>({});
  useEffect(() => {
    const load = () => void getResolutions().then(set);
    load();
    return onStorageChanged(['resolutions'], load);
  }, []);
  return r;
}

/** Page conflicts the patcher found on this site. Re-checks when the user decides. */
export function usePageConflicts(origin: string | null): Conflict[] {
  const [c, set] = useState<Conflict[]>([]);
  useEffect(() => {
    if (!origin) return set([]);
    const load = () => void getPageConflicts(origin).then(set);
    load();
    return onPageConflictsChanged(load);
  }, [origin]);
  return c;
}
