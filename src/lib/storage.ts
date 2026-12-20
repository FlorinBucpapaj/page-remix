/** Installed mods, learning switches and preferences (chrome.storage.local). */
import { browser } from 'wxt/browser';
import type { Conflict, Resolutions } from '@/core/conflicts';
import { starterMods } from './starters';
import type { Mod } from '@/core/schema';

export interface LearnLimits {
  minutes: number;
  responses: number;
  megabytes: number;
  /** recordings older than this are deleted */
  keepDays: number;
}

/** Default limits: learning stops by itself when any of these is reached. Changeable in Settings. */
export const LEARN_LIMITS: LearnLimits =
  // e2e builds use a low response limit (15) so the automatic stop can be tested quickly
  import.meta.env.MODE === 'e2e'
    ? { minutes: 30, responses: 15, megabytes: 50, keepDays: 7 }
    : { minutes: 30, responses: 2000, megabytes: 50, keepDays: 7 };

/** Allowed ranges for the Settings inputs (also enforced when reading). */
export const LEARN_RANGES: Record<keyof LearnLimits, [number, number]> = {
  minutes: [1, 240],
  responses: [10, 20000],
  megabytes: [1, 500],
  keepDays: [1, 90],
};

/** Usage meters that can stay visible at the bottom of the sidebar. */
export type MeterId = 'memory' | 'cpu' | 'storage' | 'data';

export interface LearnSession {
  startedAt: number;
}
export interface LearnStop {
  reason: 'time' | 'responses' | 'size';
  at: number;
  responses: number;
}

export interface InstalledMod {
  mod: Mod;
  installedAt: number;
  enabled: boolean;
  /** Values the user typed for `input` variables (e.g. a username). */
  inputs: Record<string, string>;
  from: 'starter' | 'community' | 'import' | 'file' | 'ai';
  /**
   * For mods that run code: hash of the code the user approved (core/scripts.ts
   * codeHash). Scripts whose code doesn't match it are never registered.
   */
  approvedCode?: string;
}

export interface Prefs {
  matchSiteStyle: boolean;
  /** Used when site matching is off or the page has no readable theme. */
  panelTheme: 'system' | 'dark' | 'light';
  /** usage meters shown at the bottom of the sidebar */
  meters: Record<MeterId, boolean>;
  learn: LearnLimits;
  /** how many recent Ask AI chats are kept */
  keepChats: number;
  /** run `script` patches of mods (off by default; the browser's "Allow User Scripts" switch must be on too) */
  allowScripts: boolean;
  /** a mic button in text boxes on every site (needs access to all sites and the companion) */
  voiceEverywhere: boolean;
}

export const KEEP_CHATS_OPTIONS = [10, 20, 50, 100];

export const DEFAULT_PREFS: Prefs = {
  matchSiteStyle: true,
  panelTheme: 'system',
  meters: { memory: false, cpu: false, storage: false, data: false },
  learn: LEARN_LIMITS,
  keepChats: 20,
  allowScripts: false,
  voiceEverywhere: false,
};

function clamp(n: unknown, [lo, hi]: [number, number], fallback: number) {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

/** Fills in defaults and keeps values in range (stored prefs may come from older versions). */
export function normalizePrefs(raw: Partial<Prefs> | undefined): Prefs {
  const r = raw ?? {};
  const learn = { ...LEARN_LIMITS };
  for (const k of Object.keys(LEARN_RANGES) as (keyof LearnLimits)[]) learn[k] = clamp(r.learn?.[k], LEARN_RANGES[k], LEARN_LIMITS[k]);
  return {
    matchSiteStyle: r.matchSiteStyle ?? DEFAULT_PREFS.matchSiteStyle,
    panelTheme: r.panelTheme === 'dark' || r.panelTheme === 'light' ? r.panelTheme : DEFAULT_PREFS.panelTheme,
    meters: { ...DEFAULT_PREFS.meters, ...r.meters },
    learn,
    keepChats: KEEP_CHATS_OPTIONS.includes(Number(r.keepChats)) ? Number(r.keepChats) : DEFAULT_PREFS.keepChats,
    allowScripts: r.allowScripts === true,
    voiceEverywhere: r.voiceEverywhere === true,
  };
}

const KEYS = {
  mods: 'mods',
  learning: 'learning',
  learnStops: 'learnStops',
  prefs: 'prefs',
  resolutions: 'resolutions',
} as const;

export async function getInstalled(): Promise<Record<string, InstalledMod>> {
  const r = await browser.storage.local.get(KEYS.mods);
  const installed = (r[KEYS.mods] as Record<string, InstalledMod>) ?? {};
  const twitch = installed['twitch-ui-tweaks'];
  if (twitch?.from === 'starter' && ['0.1.0', '0.1.1'].includes(twitch.mod.version)) {
    const update = starterMods.find(m => m.id === twitch.mod.id);
    if (update) twitch.mod = update;
  }
  return installed;
}

export async function saveInstalled(m: InstalledMod) {
  const all = await getInstalled();
  all[m.mod.id] = m;
  await browser.storage.local.set({ [KEYS.mods]: all });
}

export async function removeInstalled(id: string) {
  const all = await getInstalled();
  delete all[id];
  await browser.storage.local.set({ [KEYS.mods]: all });
}

/** Sites where learning (recording network responses) is switched on, with when it started. */
export async function getLearningSessions(): Promise<Record<string, LearnSession>> {
  const r = await browser.storage.local.get(KEYS.learning);
  const v = r[KEYS.learning];
  // older versions stored a plain list of origins
  if (Array.isArray(v)) return Object.fromEntries(v.map((o: string) => [o, { startedAt: Date.now() }]));
  return (v as Record<string, LearnSession>) ?? {};
}

export async function getLearningSites(): Promise<string[]> {
  return Object.keys(await getLearningSessions());
}

export async function setLearning(origin: string, on: boolean, stop?: LearnStop) {
  const sessions = await getLearningSessions();
  if (on) sessions[origin] = { startedAt: Date.now() };
  else delete sessions[origin];
  const stops = await getLearnStops();
  if (stop) stops[origin] = stop;
  else delete stops[origin];
  await browser.storage.local.set({ [KEYS.learning]: sessions, [KEYS.learnStops]: stops });
}

/** Why learning last stopped by itself, per site (cleared when the user toggles it). */
export async function getLearnStops(): Promise<Record<string, LearnStop>> {
  const r = await browser.storage.local.get(KEYS.learnStops);
  return (r[KEYS.learnStops] as Record<string, LearnStop>) ?? {};
}

export async function dismissLearnStop(origin: string) {
  const stops = await getLearnStops();
  delete stops[origin];
  await browser.storage.local.set({ [KEYS.learnStops]: stops });
}

// ---------------------------------------------------------------- conflicts

export async function getResolutions(): Promise<Resolutions> {
  const r = await browser.storage.local.get(KEYS.resolutions);
  return (r[KEYS.resolutions] as Resolutions) ?? {};
}

export async function setResolution(key: string, choice: string) {
  await browser.storage.local.set({ [KEYS.resolutions]: { ...(await getResolutions()), [key]: choice } });
}

/** Page conflicts seen by the patcher, per site. Session storage: cleared when the browser closes. */
export async function getPageConflicts(origin: string): Promise<Conflict[]> {
  const r = await browser.storage.session.get('pageConflicts');
  return ((r.pageConflicts as Record<string, Conflict[]>) ?? {})[origin] ?? [];
}

export async function setPageConflicts(origin: string, conflicts: Conflict[]) {
  const r = await browser.storage.session.get('pageConflicts');
  const all = (r.pageConflicts as Record<string, Conflict[]>) ?? {};
  if (conflicts.length) all[origin] = conflicts;
  else delete all[origin];
  await browser.storage.session.set({ pageConflicts: all });
}

export function onPageConflictsChanged(cb: () => void): () => void {
  const listener = (changes: Record<string, unknown>, area: string) => {
    if (area === 'session' && 'pageConflicts' in changes) cb();
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

export async function getPrefs(): Promise<Prefs> {
  const r = await browser.storage.local.get(KEYS.prefs);
  return normalizePrefs(r[KEYS.prefs] as Partial<Prefs> | undefined);
}

export type PrefsPatch = Partial<Omit<Prefs, 'meters' | 'learn'>> & {
  meters?: Partial<Prefs['meters']>;
  learn?: Partial<LearnLimits>;
};

export async function setPrefs(p: PrefsPatch) {
  const cur = await getPrefs();
  await browser.storage.local.set({
    [KEYS.prefs]: normalizePrefs({
      ...cur,
      ...p,
      meters: { ...cur.meters, ...p.meters },
      learn: { ...cur.learn, ...p.learn },
    }),
  });
}

export async function getLearnLimits(): Promise<LearnLimits> {
  return (await getPrefs()).learn;
}

export function onStorageChanged(keys: (keyof typeof KEYS)[], cb: () => void): () => void {
  const names = keys.map((k) => KEYS[k]);
  const listener = (changes: Record<string, unknown>, area: string) => {
    if (area === 'local' && names.some((n) => n in changes)) cb();
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}
