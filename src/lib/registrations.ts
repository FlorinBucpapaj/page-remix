/**
 * Content scripts are registered dynamically, per site, only where needed:
 *  - recorder (fetch/XHR observer) on sites with learning on, or with an
 *    enabled mod that has `captured` sources
 *  - collector on sites with an enabled mod that has collectors
 *  - patcher on sites with an enabled mod that changes the page
 *  - live fact-check (Listen button on videos) on sites with an enabled mod that has a `listen` change
 *  - user scripts (chrome.userScripts) for approved `script` patches, only
 *    while the user allows mods that run code
 *  - voice input (mic button in text boxes) on all sites, only while it's on
 *    in Settings and all-sites access is granted
 * Nothing is injected anywhere else, and nothing without site access granted.
 */
import { browser, type Browser } from 'wxt/browser';
import { GLOBAL_ORIGIN, GLOBAL_PATTERN, isGlobal } from '@/core/scope';
import { codeHash, scriptPatches, USER_SCRIPT_PREFIX, userScriptId, wrapScript } from '@/core/scripts';
import { embedPatchOrigins, siteOrigins } from '@/core/validate';
import { getInstalled, getLearningSites, getPrefs, type InstalledMod } from './storage';

const PREFIX = 'sm-';
let chain: Promise<void> = Promise.resolve();

export function syncRegistrations(): Promise<void> {
  chain = chain.then(doSync, doSync);
  return chain;
}

async function hasAccess(origin: string) {
  return browser.permissions.contains({ origins: [`${origin}/*`] });
}

export async function voiceEnabled() {
  return (await getPrefs()).voiceEverywhere && (await hasAccess(GLOBAL_ORIGIN));
}

// Recheck the broad grant when serving existing tabs too. A site-specific
// script may still be present after all-websites access was revoked.
export async function runnableMods(all: Record<string, InstalledMod>) {
  const enabled = Object.values(all).filter(im => {
    if (!im.enabled) return false;
    const parent = im.mod.extends;
    if (!parent) return true;
    const base = all[parent];
    return base?.enabled && !base.mod.extends && isGlobal(base.mod) === isGlobal(im.mod);
  });
  if (!enabled.some(im => isGlobal(im.mod)) || await hasAccess(GLOBAL_ORIGIN)) return enabled;
  return enabled.filter(im => !isGlobal(im.mod));
}

async function doSync() {
  const installed = await runnableMods(await getInstalled());
  const recorderOrigins = new Set(await getLearningSites());
  const collectorOrigins = new Set<string>();
  const patcherOrigins = new Set<string>();
  const embedPatcherOrigins = new Set<string>();
  const listenOrigins = new Set<string>();
  for (const { mod } of installed) {
    if (Object.values(mod.sources).some((s) => s.kind === 'captured')) siteOrigins(mod).forEach((o) => recorderOrigins.add(o));
    if (Object.keys(mod.collectors ?? {}).length) siteOrigins(mod).forEach((o) => collectorOrigins.add(o));
    if (Object.values(mod.patches ?? {}).some((p) => p.type !== 'script' && p.type !== 'listen')) siteOrigins(mod).forEach((o) => patcherOrigins.add(o));
    if (Object.values(mod.patches ?? {}).some((p) => p.type === 'listen')) siteOrigins(mod).forEach((o) => listenOrigins.add(o));
    embedPatchOrigins(mod).forEach((o) => embedPatcherOrigins.add(o));
  }

  const want: Parameters<typeof browser.scripting.registerContentScripts>[0] = [];
  for (const o of recorderOrigins) {
    if (!(await hasAccess(o))) continue;
    const host = new URL(o).host;
    want.push(
      {
        id: `${PREFIX}rec-main-${host}`,
        js: ['recorder-main.js'],
        matches: [`${o}/*`],
        runAt: 'document_start',
        world: 'MAIN',
        persistAcrossSessions: true,
      },
      {
        id: `${PREFIX}rec-bridge-${host}`,
        js: ['recorder-bridge.js'],
        matches: [`${o}/*`],
        runAt: 'document_start',
        persistAcrossSessions: true,
      },
    );
  }
  // One top-level injection per engine even if a global and a local mod
  // both apply. Embedded players get a separate, exact-host registration.
  const frames: string[] = [];
  for (const o of embedPatcherOrigins) if (await hasAccess(o)) frames.push(o + '/*');
  for (const [engine, origins] of [['collector', collectorOrigins], ['patcher', patcherOrigins], ['listen', listenOrigins]] as const) {
    const matches: string[] = [];
    if (origins.has(GLOBAL_ORIGIN)) matches.push(GLOBAL_PATTERN);
    else for (const o of origins) if (await hasAccess(o)) matches.push(o + '/*');
    if (matches.length) want.push({
      id: PREFIX + engine,
      js: [engine + '.js'],
      matches,
      ...(engine === 'patcher' && frames.length ? { excludeMatches: frames } : {}),
      // embedded players are often frames
      ...(engine === 'listen' ? { allFrames: true } : {}),
      runAt: 'document_idle',
      persistAcrossSessions: true,
    });
  }
  if (await voiceEnabled()) want.push({
    id: PREFIX + 'voice',
    js: ['voice.js'],
    matches: [GLOBAL_PATTERN],
    allFrames: true,
    runAt: 'document_idle',
    persistAcrossSessions: true,
  });
  if (frames.length) want.push({
    id: PREFIX + 'patcher-frame',
    js: ['patcher.js'],
    matches: frames,
    allFrames: true,
    runAt: 'document_idle',
    persistAcrossSessions: true,
  });

  const existing = await browser.scripting.getRegisteredContentScripts();
  const ours = existing.filter((s) => s.id.startsWith(PREFIX)).map((s) => s.id);
  if (ours.length) await browser.scripting.unregisterContentScripts({ ids: ours });
  if (want.length) await browser.scripting.registerContentScripts(want);

  await syncUserScripts(installed).catch((e) => console.warn('user scripts sync failed', e));
}

// ---------------------------------------------------------------- mods that run code

type UserScriptsApi = typeof browser.userScripts;
type RegisteredUserScript = Browser.userScripts.RegisteredUserScript;

/**
 * chrome.userScripts, when the user has allowed it for this extension
 * (Chrome/Edge 138+: "Allow User Scripts" on the extension's details page;
 * older versions: developer mode). Undefined or throwing otherwise.
 */
export function userScriptsApi(): UserScriptsApi | null {
  try {
    const api = browser.userScripts as UserScriptsApi | undefined;
    if (!api) return null;
    // throws when the switch is off on versions that keep the object around
    void api.getScripts().catch(() => {});
    return api;
  } catch {
    return null;
  }
}

/** Why scripts of installed mods are or aren't running (Settings and the install screen show it). */
export type ScriptsStatus = 'off' | 'browser-off' | 'on';

export function scriptsStatus(allowScripts: boolean): ScriptsStatus {
  if (!allowScripts) return 'off';
  return userScriptsApi() ? 'on' : 'browser-off';
}

async function syncUserScripts(installed: InstalledMod[]) {
  const api = userScriptsApi();
  if (!api) return; // nothing can be registered, and nothing registered runs while the switch is off
  const { allowScripts } = await getPrefs();
  const want: RegisteredUserScript[] = [];
  if (allowScripts) {
    for (const im of installed) {
      const scripts = scriptPatches(im.mod);
      if (!scripts.length) continue;
      // only exactly the code the user approved
      if (!im.approvedCode || im.approvedCode !== (await codeHash(im.mod))) continue;
      const origins: string[] = [];
      for (const o of siteOrigins(im.mod)) if (await hasAccess(o)) origins.push(o);
      if (!origins.length) continue;
      for (const [patchId, p] of scripts) {
        const page = p.world === 'page';
        want.push({
          id: userScriptId(im.mod.id, patchId),
          matches: origins.map((o) => `${o}/*`),
          js: [{ code: wrapScript(im.mod, patchId, p) }],
          runAt: p.runAt === 'start' ? 'document_start' : p.runAt === 'end' ? 'document_end' : 'document_idle',
          world: page ? 'MAIN' : 'USER_SCRIPT',
          // each mod gets its own world, so mods can't read each other's variables
          ...(page ? {} : { worldId: `sitemod-${im.mod.id}` }),
        } as RegisteredUserScript);
      }
    }
  }
  const ours = (await api.getScripts()).filter((s) => s.id.startsWith(USER_SCRIPT_PREFIX)).map((s) => s.id);
  if (ours.length) await api.unregister({ ids: ours });
  if (!want.length) return;
  try {
    await api.register(want);
  } catch (e) {
    // worldId needs Chrome 133+; fall back to the shared user script world
    if (!want.some((s) => s.worldId) || !/worldId/i.test(String(e))) throw e;
    await api.register(want.map(({ worldId: _w, ...s }) => s));
  }
}
