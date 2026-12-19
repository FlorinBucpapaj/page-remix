/**
 * Tools that let the Ask AI agent look at the extension itself: installed and
 * gallery mods, settings, site access, learning, chats and the AI setup.
 * Read only, local to the panel, offered in every mode.
 */
import { browser } from 'wxt/browser';
import { extensionSummary, modDetail, modsOverview, type ExtensionSnapshot, type InstalledEntry } from '@/core/appInfo';
import { codeHash, runsCode } from '@/core/scripts';
import { matchesOrigin } from '@/core/scope';
import { accessOrigins, usesGrant } from '@/core/validate';
import { listChats } from './chats';
import { modDataCounts, recordedSites } from './db';
import { scriptsStatus } from './registrations';
import { starterMods, starterUpdateFor } from './starters';
import { getLearningSessions, getLearnStops, getPageConflicts, getPrefs, getResolutions, type InstalledMod } from './storage';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

export const APP_TOOL_DEFS = [
  {
    name: 'list_mods',
    description:
      "List the user's installed mods in Page Remix (all sites, or one site): on/off, version, sites, where they came from, what they contain, add-ons, updates, code approval, missing site access, stored data. Then the Gallery mods that aren't installed.",
    inputSchema: obj({
      site: { type: 'string', description: 'Only mods for this site, e.g. "twitch.tv" (default: all sites)' },
      include: { type: 'string', enum: ['installed', 'gallery', 'all'], description: 'Default all' },
    }),
  },
  {
    name: 'get_mod',
    description: 'Show one mod (installed or in the Gallery) in full: its status and complete sitemod/1 JSON. Use it before changing or extending a mod.',
    inputSchema: obj({ id: { type: 'string', description: 'Mod id from list_mods' } }, ['id']),
  },
  {
    name: 'extension_info',
    description:
      "Everything about the Page Remix extension: version, every setting, mods that run code, the sites it has access to, Learn recordings, saved chats, conflicts on the current tab, the AI agents and permission mode, storage used. Use it for any question about the extension or the user's setup.",
    inputSchema: obj({}),
  },
];

export const APP_TOOL_NAMES = new Set(APP_TOOL_DEFS.map((t) => t.name));

/** Ask AI state that only the panel knows. */
export interface AiSnapshot {
  companion: number;
  agents: { name: string; available: boolean; loggedIn: boolean | null; version: string | null }[];
  current?: string;
  mode: string;
}

async function entries(installed: Record<string, InstalledMod>, withData = false): Promise<InstalledEntry[]> {
  return Promise.all(
    Object.values(installed).map(async (im) => ({
      mod: im.mod,
      enabled: im.enabled,
      from: im.from,
      installedAt: im.installedAt,
      inputs: Object.keys(im.inputs ?? {}).filter((k) => im.inputs[k]),
      ...(runsCode(im.mod) ? { codeApproved: !!im.approvedCode && im.approvedCode === (await codeHash(im.mod).catch(() => '')) } : {}),
      ...(im.from === 'starter' && starterUpdateFor(im.mod) ? { update: starterUpdateFor(im.mod)!.version } : {}),
      hasAccess: await browser.permissions.contains({ origins: accessOrigins(im.mod).map(o => o + '/*') }).catch(() => false),
      ...(withData ? { data: await modDataCounts(im.mod.id).catch(() => ({ rows: 0, samples: 0 })) } : {}),
    })),
  );
}

function browserName() {
  const brands = (navigator as Navigator & { userAgentData?: { brands: { brand: string; version: string }[] } }).userAgentData?.brands ?? [];
  const b = brands.find((x) => /Edge|Chrome|Opera|Brave/.test(x.brand) && !/Not/.test(x.brand)) ?? brands.find((x) => !/Not|Chromium/.test(x.brand));
  return b ? `${b.brand} ${b.version}` : navigator.userAgent.match(/(Edg|Chrome)\/[\d.]+/)?.[0] ?? 'browser';
}

export async function runAppTool(
  name: string,
  args: Record<string, any>,
  ctx: { installed: Record<string, InstalledMod>; tabId: number; ai?: AiSnapshot },
): Promise<{ text: string; isError?: boolean }> {
  switch (name) {
    case 'list_mods': {
      const include = ['installed', 'gallery', 'all'].includes(args.include) ? args.include : 'all';
      return { text: modsOverview(await entries(ctx.installed, true), starterMods, { site: typeof args.site === 'string' ? args.site : undefined, include }) };
    }
    case 'get_mod': {
      const id = String(args.id ?? '').trim();
      const im = ctx.installed[id];
      const [entry] = im ? await entries({ [id]: im }, true) : [];
      const out = modDetail(id, entry, starterMods.find((m) => m.id === id));
      return out ? { text: out } : { text: `No mod "${id}". Call list_mods for the ids.`, isError: true };
    }
    case 'extension_info': {
      const manifest = browser.runtime.getManifest();
      const [prefs, granted, learning, stops, recordings, chats, resolutions, estimate, tab] = await Promise.all([
        getPrefs(),
        browser.permissions.getAll().catch(() => ({ origins: [] as string[] })),
        getLearningSessions(),
        getLearnStops(),
        recordedSites().catch(() => []),
        listChats().catch(() => []),
        getResolutions(),
        navigator.storage?.estimate?.().catch(() => null) ?? null,
        browser.tabs.get(ctx.tabId).catch(() => null),
      ]);
      const mods = Object.values(ctx.installed);
      let tabInfo: ExtensionSnapshot['tab'];
      if (tab?.url && /^https?:/.test(tab.url)) {
        const conflicts = await getPageConflicts(new URL(tab.url).origin);
        tabInfo = {
          url: tab.url,
          pageConflicts: conflicts.map((c) => ({
            title: c.title,
            options: c.options.map((o) => o.label),
            chosen: c.options.find((o) => o.id === c.chosen)?.label ?? (c.chosen === '*both' ? 'keep both' : c.chosen),
            resolved: c.resolved,
          })),
        };
      }
      const snapshot: ExtensionSnapshot = {
        version: manifest.version,
        build: manifest.version_name,
        extensionId: browser.runtime.id,
        browser: browserName(),
        prefs,
        scripts: scriptsStatus(prefs.allowScripts),
        access: (granted.origins ?? []).map((o) => ({
          origin: o,
          usedBy: mods.filter((im) => usesGrant(im.mod, o)).map((im) => im.mod.id),
        })),
        learning: Object.entries(learning).map(([origin, s]) => ({ origin, startedAt: s.startedAt })),
        learnStops: Object.entries(stops).map(([origin, s]) => ({ origin, ...s })),
        recordings,
        chats: { count: chats.length, sites: new Set(chats.map((c) => c.origin)).size },
        resolutions: Object.keys(resolutions).length,
        ...(tabInfo ? { tab: tabInfo } : {}),
        ...(ctx.ai ? { ai: ctx.ai } : {}),
        ...(estimate ? { storage: { usedBytes: estimate.usage ?? 0, quotaBytes: estimate.quota ?? 0 } } : {}),
        modCount: { installed: mods.length, on: mods.filter((m) => m.enabled).length, gallery: starterMods.length },
      };
      return { text: extensionSummary(snapshot) };
    }
  }
  return { text: `Unknown tool ${name}`, isError: true };
}

/** Mods installed on other sites than this one, as one line for the first prompt. */
export function otherSitesLine(installed: Record<string, InstalledMod>, origin: string): string {
  const others = Object.values(installed).filter((im) => !matchesOrigin(im.mod, origin));
  return others.length ? `The user also has ${others.length} mod${others.length === 1 ? '' : 's'} installed for other sites (list_mods shows them).` : '';
}
