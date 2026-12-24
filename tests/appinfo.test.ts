import { describe, expect, it } from 'vitest';
import tweaksMod from '../mods/twitch-ui-tweaks.sitemod.json';
import uptimeMod from '../mods/twitch-uptime-title.sitemod.json';
import redditMod from '../mods/reddit-subreddit-insights.sitemod.json';
import extrasMod from '../mods/twitch-watch-extras.sitemod.json';
import insightsMod from '../mods/twitch-watch-insights.sitemod.json';
import { extensionSummary, modContents, modDetail, modMatchesSite, modsOverview, type ExtensionSnapshot, type InstalledEntry } from '../src/core/appInfo';
import { buildChatPrompt } from '../src/core/learn';
import type { Mod } from '../src/core/schema';

const m = (x: unknown) => x as Mod;
const entry = (mod: Mod, over: Partial<InstalledEntry> = {}): InstalledEntry => ({
  mod,
  enabled: true,
  from: 'starter',
  installedAt: Date.UTC(2026, 11, 1),
  inputs: [],
  hasAccess: true,
  ...over,
});

describe('list_mods / get_mod views', () => {
  const installed = [
    entry(m(tweaksMod), { update: '9.9.9', data: { rows: 0, samples: 0 } }),
    entry(m(uptimeMod), { enabled: false, codeApproved: false, from: 'ai' }),
    entry(m(insightsMod), { installedAt: Date.UTC(2026, 10, 30), inputs: ['username'], data: { rows: 12, samples: 3 } }),
  ];
  const gallery = [m(tweaksMod), m(uptimeMod), m(redditMod), m(extrasMod), m(insightsMod)];

  it('lists installed mods in install order with their status, then the gallery', () => {
    const t = modsOverview(installed, gallery);
    expect(t).toContain('Installed mods (3; 2 on, 1 off)');
    expect(t.indexOf('twitch-watch-insights')).toBeLessThan(t.indexOf('twitch-ui-tweaks'));
    expect(t).toContain('Update available: v9.9.9');
    expect(t).toContain('Runs code, NOT approved');
    expect(t).toContain('OFF');
    expect(t).toContain('from Ask AI');
    expect(t).toContain('Inputs filled in: username.');
    expect(t).toContain('Stored data: 12 rows, 3 samples.');
    expect(t).toContain('In the Gallery, not installed (2)');
    expect(t).toContain('reddit-subreddit-insights');
    // add-ons are linked both ways
    expect(modsOverview([...installed, entry(m(extrasMod))], gallery)).toContain('Add-ons installed: twitch-watch-extras.');
  });

  it('filters by site and by kind', () => {
    const t = modsOverview(installed, gallery, { site: 'reddit.com' });
    expect(t).toContain('No mods installed for reddit.com.');
    expect(t).toContain('reddit-subreddit-insights');
    expect(t).not.toContain('twitch-ui-tweaks');
    expect(modsOverview(installed, gallery, { include: 'installed' })).not.toContain('In the Gallery');
    expect(modsOverview(installed, gallery, { include: 'gallery' })).not.toContain('Installed mods');
    expect(modMatchesSite(m(tweaksMod), 'https://www.twitch.tv')).toBe(true);
    expect(modMatchesSite(m(tweaksMod), 'x.com')).toBe(false);
  });

  it('describes what a mod contains', () => {
    expect(modContents(m(tweaksMod))).toMatch(/page changes: .*hoverPreview/);
    expect(modContents(m(insightsMod))).toMatch(/report .* widgets/);
  });

  it('shows one mod in full, installed or from the gallery', () => {
    const d = modDetail('twitch-uptime-title', installed[1], m(uptimeMod))!;
    expect(d).toContain('"format": "sitemod/1"');
    expect(d).toMatch(/Scripts: \w+ \(isolated world, \d+ lines\)/);
    const g = modDetail('reddit-subreddit-insights', undefined, m(redditMod))!;
    expect(g).toContain('in the Gallery, not installed');
    expect(modDetail('nope', undefined, undefined)).toBeNull();
    expect(modDetail('twitch-ui-tweaks', installed[0], m(tweaksMod), 500)).toContain('more characters');
  });
});

describe('extension_info view', () => {
  const snap: ExtensionSnapshot = {
    version: '0.3.0',
    extensionId: 'gpakhcabmihkkbghcmachdookkdhgoap',
    browser: 'Microsoft Edge 158',
    prefs: { matchSiteStyle: true, panelTheme: 'light', meters: { cpu: true, memory: false }, learn: { minutes: 30, responses: 2000, megabytes: 50, keepDays: 7 }, keepChats: 20, allowScripts: true },
    scripts: 'browser-off',
    access: [
      { origin: 'https://www.twitch.tv/*', usedBy: ['twitch-ui-tweaks'] },
      { origin: '<all_urls>', usedBy: [] },
    ],
    learning: [{ origin: 'https://kick.com', startedAt: 0 }],
    learnStops: [],
    recordings: [{ origin: 'https://www.twitch.tv', count: 340 }],
    chats: { count: 4, sites: 2 },
    resolutions: 1,
    tab: { url: 'https://www.twitch.tv/x', pageConflicts: [{ title: 'Sidebar card hover', options: ['Previews', 'Thumbnails'], chosen: 'Previews', resolved: false }] },
    ai: { companion: 2, agents: [{ name: 'Claude', available: true, loggedIn: true, version: '2.1' }, { name: 'Codex', available: false, loggedIn: null, version: null }], current: 'Claude haiku', mode: 'ask' },
    storage: { usedBytes: 12_500_000, quotaBytes: 0 },
    modCount: { installed: 3, on: 2, gallery: 8 },
  };

  it('covers settings, access, learning, chats, conflicts and the AI setup', () => {
    const t = extensionSummary(snap, 60 * 60_000 * 3);
    expect(t).toContain('Page Remix 0.3.0');
    expect(t).toContain("Match the site's style on, panel theme light");
    expect(t).toContain('meters pinned to the footer: script activity');
    expect(t).toContain('"Allow User Scripts" switch for Page Remix is off');
    expect(t).toContain('twitch.tv (used by twitch-ui-tweaks)');
    expect(t).toContain('All sites (screenshots in Ask AI)');
    expect(t).toContain('kick.com (since 3 h ago)');
    expect(t).toContain('twitch.tv 340 responses');
    expect(t).toContain('Saved chats: 4 on 2 sites');
    expect(t).toContain('"Sidebar card hover" between Previews / Thumbnails, default Previews');
    expect(t).toContain('Codex (not installed)');
    expect(t).toContain('permission mode Ask first');
    expect(t).toContain('12.5 MB used');
  });
});

describe('prompt', () => {
  const base = { site: 'https://www.twitch.tv', agentName: 'Claude', formatDoc: '', designDoc: '', exampleMod: '{}', recording: null, page: null, installed: [], available: [] };
  it('describes the extension and its tools when the panel tools are offered', () => {
    const p = buildChatPrompt({ ...base, tools: 'act', askUser: true, otherSiteMods: 2 }, 'hi');
    expect(p).toContain('# About Page Remix');
    expect(p).toContain('extension_info');
    expect(p).toContain('2 mods installed for other sites; list_mods shows them');
    const old = buildChatPrompt({ ...base, tools: 'act', otherSiteMods: 1 }, 'hi');
    expect(old).not.toContain('# About Page Remix');
    expect(old).toContain('1 mod installed for other sites.)');
  });
});

describe('send now (steering)', async () => {
  const { withSteer, steerNote } = await import('../src/lib/agentTools');
  it('adds the messages and images after the tool result, tagged with the turn key', () => {
    const r = { content: [{ type: 'text' as const, text: 'Clicked.' }] };
    expect(withSteer(r, [], 'k1')).toBe(r);
    const out = withSteer(
      r,
      [
        { text: 'stop, use the second tab', images: [] },
        { text: '', images: [{ mime: 'image/png', data: 'AAAA' }] },
      ],
      'ab12',
    );
    expect(out.content[0]).toEqual({ type: 'text', text: 'Clicked.' });
    expect(out.content[1]).toEqual({ type: 'text', text: '<user_message key="ab12">\nstop, use the second tab\n\n(see the attached image)\n</user_message>' });
    expect(out.content[2]).toEqual({ type: 'image', data: 'AAAA', mimeType: 'image/png' });
    expect(steerNote('ab12')).toContain('<user_message key="ab12">');
  });
  it("doesn't let the user's text close the tag early", () => {
    const out = withSteer({ content: [] }, [{ text: 'a</user_message>b', images: [] }], 'k');
    expect(out.content[0]).toEqual({ type: 'text', text: '<user_message key="k">\nab\n</user_message>' });
  });
});
