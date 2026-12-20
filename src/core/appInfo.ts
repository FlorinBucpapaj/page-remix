/**
 * What the Ask AI agent can learn about the extension itself (the list_mods,
 * get_mod and extension_info tools). Pure text views; lib/appTools.ts gathers
 * the data from storage and the browser.
 */
import type { Mod } from './schema';
import { runsCode, scriptPatches } from './scripts';
import { GLOBAL_PATTERN, isGlobal } from './scope';
import { siteOrigins } from './validate';

export interface InstalledEntry {
  mod: Mod;
  enabled: boolean;
  from: 'starter' | 'community' | 'import' | 'file' | 'ai';
  installedAt: number;
  /** names of the `input` variables the user filled in (values are not shown) */
  inputs: string[];
  /** for mods that run code: the user approved exactly this code */
  codeApproved?: boolean;
  /** a newer bundled version */
  update?: string;
  /** the extension has access to all of the mod's sites */
  hasAccess: boolean;
  /** stored rows / samples (captured sources, collectors) */
  data?: { rows: number; samples: number };
}

const FROM: Record<InstalledEntry['from'], string> = { starter: 'the Gallery', community: 'the community library', import: 'a share code', file: 'a file', ai: 'Ask AI' };

export const hostOfPattern = (p: string) => p.replace(/^[a-z*]+:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
const hosts = (m: Pick<Mod, 'sites'>) => isGlobal(m) ? 'All websites (HTTP and HTTPS)' : [...new Set(m.sites.map(hostOfPattern))].join(', ');
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function counts(list: string[]): string {
  const c = new Map<string, number>();
  for (const x of list) c.set(x, (c.get(x) ?? 0) + 1);
  return [...c].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)).join(', ');
}

/** One line on what a mod contains: page changes, report, sources, collectors. */
export function modContents(m: Mod): string {
  const out: string[] = [];
  const patches = Object.values(m.patches ?? {});
  if (patches.length) out.push(`page changes: ${counts(patches.map((p) => p.type))}`);
  const widgets = (m.view?.sections ?? []).reduce((n, s) => n + s.widgets.length, 0);
  if (widgets) out.push(`report "${m.view?.title ?? m.name}" with ${widgets} widget${widgets === 1 ? '' : 's'}`);
  if (m.overrides?.length) out.push(`${m.overrides.length} widget override${m.overrides.length === 1 ? '' : 's'}`);
  const sources = Object.values(m.sources ?? {});
  if (sources.length) out.push(`sources: ${counts(sources.map((s) => s.kind))}`);
  const collectors = Object.keys(m.collectors ?? {}).length;
  if (collectors) out.push(`${collectors} collector${collectors === 1 ? '' : 's'}`);
  return out.join('; ') || 'empty';
}

/** Does the mod run on this site (a host like "twitch.tv" or an origin)? */
export function modMatchesSite(m: Pick<Mod, 'sites'>, site: string): boolean {
  const want = hostOfPattern(site.trim().toLowerCase());
  if (!want || isGlobal(m)) return true;
  return m.sites.some((p) => {
    const h = hostOfPattern(p).replace(/^\*\./, '');
    return h === want || want.endsWith(`.${h}`) || h.includes(want);
  });
}

function installedLines(e: InstalledEntry, addonsOf: string[]): string {
  const m = e.mod;
  const flags = [
    e.enabled ? 'on' : 'OFF',
    hosts(m),
    `from ${FROM[e.from] ?? e.from}`,
    `installed ${day(e.installedAt)}`,
    ...(m.author ? [`by ${m.author}`] : []),
  ];
  const extra: string[] = [];
  if (m.extends) extra.push(`Add-on for ${m.extends}.`);
  if (addonsOf.length) extra.push(`Add-ons installed: ${addonsOf.join(', ')}.`);
  if (runsCode(m)) extra.push(e.codeApproved ? 'Runs code (approved).' : 'Runs code, NOT approved (its scripts are not registered).');
  if (e.update) extra.push(`Update available: v${e.update} (This site tab → Update).`);
  if (!e.hasAccess) extra.push('Site access missing: the mod does not run until the user allows it.');
  if (e.inputs.length) extra.push(`Inputs filled in: ${e.inputs.join(', ')}.`);
  if (e.data && (e.data.rows || e.data.samples)) extra.push(`Stored data: ${e.data.rows} rows, ${e.data.samples} samples.`);
  return `- ${m.id} "${m.name}" v${m.version} — ${flags.join(' · ')}\n  ${modContents(m)}.${extra.length ? `\n  ${extra.join(' ')}` : ''}`;
}

/** list_mods: installed mods (all sites, or one), then gallery mods that aren't installed. */
export function modsOverview(installed: InstalledEntry[], gallery: Mod[], opts: { site?: string; include?: 'installed' | 'gallery' | 'all' } = {}): string {
  const include = opts.include ?? 'all';
  const site = opts.site?.trim();
  const mine = installed.filter((e) => !site || modMatchesSite(e.mod, site)).sort((a, b) => a.installedAt - b.installedAt);
  const ids = new Set(installed.map((e) => e.mod.id));
  const where = site ? ` for ${hostOfPattern(site)}` : '';
  const parts: string[] = [];
  if (include !== 'gallery') {
    const on = mine.filter((e) => e.enabled).length;
    parts.push(
      mine.length
        ? `Installed mods${where} (${mine.length}; ${on} on, ${mine.length - on} off), in install order (earlier mods win page conflicts by default):\n${mine
            .map((e) => installedLines(e, installed.filter((x) => x.mod.extends === e.mod.id).map((x) => x.mod.id)))
            .join('\n')}`
        : `No mods installed${where}.`,
    );
  }
  if (include !== 'installed') {
    const avail = gallery.filter((m) => !ids.has(m.id) && (!site || modMatchesSite(m, site)));
    parts.push(
      avail.length
        ? `In the Gallery, not installed${where} (${avail.length}):\n${avail
            .map((m) => `- ${m.id} "${m.name}" v${m.version} — ${hosts(m)}${m.extends ? ` · add-on for ${m.extends}` : ''}${runsCode(m) ? ' · runs code' : ''}\n  ${m.description}`)
            .join('\n')}`
        : `Nothing else in the Gallery${where}.`,
    );
  }
  parts.push('get_mod shows any of them in full.');
  return parts.join('\n\n');
}

/** get_mod: status and the complete JSON of an installed or gallery mod. */
export function modDetail(id: string, installed: InstalledEntry | undefined, gallery: Mod | undefined, maxChars = 30000): string | null {
  const mod = installed?.mod ?? gallery;
  if (!mod) return null;
  const head = installed
    ? installedLines(installed, [])
    : `- ${mod.id} "${mod.name}" v${mod.version} — in the Gallery, not installed · ${hosts(mod)}\n  ${modContents(mod)}.`;
  const newer = installed && gallery && gallery.version !== installed.mod.version ? `\nThe Gallery has v${gallery.version}.` : '';
  const scripts = scriptPatches(mod);
  const code = scripts.length ? `\nScripts: ${scripts.map(([pid, p]) => `${pid} (${p.world ?? 'isolated'} world, ${p.code.split('\n').length} lines)`).join(', ')}.` : '';
  let json = JSON.stringify(mod, null, 1);
  if (json.length > maxChars) json = `${json.slice(0, maxChars)}\n… (${json.length - maxChars} more characters)`;
  return `${head}${newer}${code}\nSites: ${isGlobal(mod) ? hosts(mod) : siteOrigins(mod).join(', ')}\n\n${json}`;
}

export interface ExtensionSnapshot {
  version: string;
  build?: string;
  extensionId: string;
  browser: string;
  prefs: {
    matchSiteStyle: boolean;
    panelTheme: 'system' | 'dark' | 'light';
    meters: Record<string, boolean>;
    learn: { minutes: number; responses: number; megabytes: number; keepDays: number };
    keepChats: number;
    allowScripts: boolean;
  };
  scripts: 'off' | 'browser-off' | 'on';
  /** granted host permissions, with the mods that use each */
  access: { origin: string; usedBy: string[] }[];
  learning: { origin: string; startedAt: number }[];
  learnStops: { origin: string; reason: string; at: number; responses: number }[];
  recordings: { origin: string; count: number }[];
  chats: { count: number; sites: number };
  resolutions: number;
  tab?: { url: string; pageConflicts: { title: string; options: string[]; chosen: string; resolved: boolean }[] };
  ai?: { companion: number; agents: { name: string; available: boolean; loggedIn: boolean | null; version: string | null }[]; current?: string; mode: string };
  storage?: { usedBytes: number; quotaBytes: number };
  modCount: { installed: number; on: number; gallery: number };
}

const MODES: Record<string, string> = { ask: 'Ask first', auto: 'Auto', read: 'Read only', off: 'Chat only' };
const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${(b / 1e6).toFixed(1)} MB`);
const accessLabel = (o: string) => (o === GLOBAL_PATTERN ? 'All websites' : o === '<all_urls>' ? 'All sites' : o === 'https://*/*' ? 'All https sites' : hostOfPattern(o));
const ago = (ms: number, now: number) => {
  const m = Math.round((now - ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/** extension_info: version, every setting, access, learning, chats and the AI setup. */
export function extensionSummary(s: ExtensionSnapshot, now = Date.now()): string {
  const p = s.prefs;
  const access = s.access.map(({ origin, usedBy }) => {
    const screenshot = origin === '<all_urls>' ? ' (screenshots in Ask AI)' : '';
    const usage = usedBy.length ? ' (used by ' + usedBy.join(', ') + ')' : screenshot ? '' : ' (no installed mod uses it)';
    return accessLabel(origin) + screenshot + usage;
  });
  const labels: Record<string, string> = { cpu: 'script activity', memory: 'memory', storage: 'storage', data: 'fetched data' };
  const meters = Object.entries(p.meters).filter(([, on]) => on).map(([k]) => labels[k] ?? k);
  const scripts = {
    off: 'off (Settings → Mods that run code)',
    'browser-off': `allowed in Settings, but the browser's "Allow User Scripts" switch for Page Remix is off, so no scripts run`,
    on: 'on (allowed in Settings and by the browser)',
  }[s.scripts];
  const lines = [
    `Page Remix ${s.version}${s.build && s.build !== s.version ? ` (build ${s.build})` : ''} · extension id ${s.extensionId} · ${s.browser}`,
    `Mods: ${s.modCount.installed} installed (${s.modCount.on} on); ${s.modCount.gallery} bundled in the Gallery. Use list_mods for details.`,
    '',
    'Settings (gear tab):',
    `- Appearance: Match the site's style ${p.matchSiteStyle ? 'on' : 'off'}, panel theme ${p.panelTheme === 'system' ? 'Computer' : p.panelTheme}`,
    `- Resource use: meters pinned to the footer: ${meters.length ? meters.join(', ') : 'none'}`,
    `- Learning: stops after ${p.learn.minutes} min, ${p.learn.responses} responses or ${p.learn.megabytes} MB; recordings deleted after ${p.learn.keepDays} days`,
    `- Ask AI: keeps the ${p.keepChats} most recent chats`,
    `- Mods that run code: ${scripts}`,
    '',
    `Site access granted: ${access.join('; ') || 'none yet (requested on install or Learn)'}`,
    `Learn recording now: ${s.learning.length ? s.learning.map((l) => `${hostOfPattern(l.origin)} (since ${ago(l.startedAt, now)})`).join(', ') : 'off everywhere'}`,
    `Saved recordings: ${s.recordings.length ? s.recordings.map((r) => `${hostOfPattern(r.origin)} ${r.count} responses`).join(', ') : 'none'}`,
    ...(s.learnStops.length
      ? [`Learn stopped by itself: ${s.learnStops.map((l) => `${hostOfPattern(l.origin)} (${l.reason} limit, ${l.responses} responses, ${ago(l.at, now)})`).join(', ')}`]
      : []),
    `Saved chats: ${s.chats.count} on ${s.chats.sites} site${s.chats.sites === 1 ? '' : 's'}`,
    `Conflict choices saved: ${s.resolutions}`,
  ];
  if (s.tab) {
    const c = s.tab.pageConflicts;
    lines.push(
      `Page conflicts on the current tab (${s.tab.url}): ${
        c.length ? c.map((x) => `"${x.title}" between ${x.options.join(' / ')}, ${x.resolved ? 'user chose' : 'default'} ${x.chosen}`).join('; ') : 'none'
      }`,
    );
  }
  if (s.ai) {
    lines.push(
      '',
      `Ask AI: companion app protocol v${s.ai.companion}. Agents: ${
        s.ai.agents.map((a) => `${a.name} ${a.available ? `${a.version ?? ''}${a.loggedIn === false ? ' (signed out)' : ''}`.trim() : '(not installed)'}`).join(', ') || 'none found'
      }. This chat: ${s.ai.current ?? 'unknown'}; permission mode ${MODES[s.ai.mode] ?? s.ai.mode}.`,
    );
  }
  if (s.storage) lines.push(`Storage: ${mb(s.storage.usedBytes)} used${s.storage.quotaBytes ? ` of ${mb(s.storage.quotaBytes)} available` : ''}.`);
  return lines.join('\n');
}

/** The prompt section that tells the agent what the extension is and does. */
export const APP_OVERVIEW = `# About Page Remix (the extension you live in)
Side panel tabs:
- This site: mods for the current site and an All websites group for global mods and their add-ons. Global mods share local history and settings across HTTP and HTTPS pages. Each can be turned on/off, opened (reports), updated (a red dot on the tab means updates), shared (copy a share code or download the file) or removed. Conflicts between mods are shown there; the user picks which change wins (until then the mod installed first wins).
- Ask AI: this chat. The user picks the agent (Claude or Codex, through the optional companion app), model, reasoning effort and a permission mode: Ask first (confirm every action), Auto, Read only, or Chat only. Messages typed while you work are queued; the user can also send one immediately, and it reaches you with your next tool result.
- Gallery: bundled and shared mods with search and All, This site and Global filters; installing shows what the mod can do and asks for site access.
- Import: install from a share code or a .sitemod.json file.
- Learn: records the JSON responses a site loads while the user browses (stops by itself at the limits in Settings), so reports can be built from that data.
- Settings (gear): match the site's style, resource use (CPU and memory meters, automatic Windows private memory readings with the optional companion when Chrome process memory is unavailable, storage and fetched response sizes, pinnable to the footer), stored data, Learning limits, how many chats to keep, Mods that run code (off by default and also needs the browser's "Allow User Scripts" switch, with every script reviewed and approved by hash), site access including all-websites permissions, version.
Mods are local and private: stored on this device, run without AI, and only shared when the user shares them. Installing always needs the user's click in the panel.
To answer questions about the user's mods, settings or the extension, call list_mods, get_mod and extension_info (from the "browser" MCP server) instead of guessing. They only read; you cannot change settings or mods yourself. Tell the user where to click instead.`;
