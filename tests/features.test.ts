import { describe, expect, it } from 'vitest';
import kickMod from '../mods/kick-followed-and-chat.sitemod.json';
import redditMod from '../mods/reddit-subreddit-insights.sitemod.json';
import thumbsMod from '../mods/twitch-sidebar-thumbnails.sitemod.json';
import tweaksMod from '../mods/twitch-ui-tweaks.sitemod.json';
import extrasMod from '../mods/twitch-watch-extras.sitemod.json';
import twitchMod from '../mods/twitch-watch-insights.sitemod.json';
import xMod from '../mods/x-engagement-insights.sitemod.json';
import { rowsFromResponse } from '../src/core/capture';
import { composeReport } from '../src/core/compose';
import { decidePagePatches, KEEP_BOTH, likelyPatchOverlaps, type PatchRef } from '../src/core/conflicts';
import { buildChatPrompt, modsInReply } from '../src/core/learn';
import { previewUrl } from '../src/core/patch';
import { compareVersions, starterUpdateFor } from '../src/lib/starters';
import { endpointKind, isNoise, summarizeCaptures, type CaptureEntry } from '../src/core/recording';
import type { Mod, Patch } from '../src/core/schema';
import { modSearchDoc, searchMods, similarity } from '../src/core/search';
import { evaluateDatasets } from '../src/core/transform';
import { accessOrigins, checkMod, embedPatchOrigins, parseMod } from '../src/core/validate';

const mod = (m: unknown): Mod => {
  const r = parseMod(m);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.mod;
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

const twitch = mod(twitchMod);
const extras = mod(extrasMod);
const tweaks = mod(tweaksMod);
const thumbs = mod(thumbsMod);

// ---------------------------------------------------------------- add-ons

describe('add-ons', () => {
  it('validates on its own, deferring references to the base', () => {
    expect(extras.extends).toBe('twitch-watch-insights');
    expect(checkMod(extras).errors).toEqual([]);
  });

  it('validates against the base it extends', () => {
    expect(checkMod(extras, { base: twitch }).errors).toEqual([]);
    const bad = clone(extrasMod) as any;
    bad.overrides[0].widget = 'nope';
    bad.datasets.watch = { from: 'byChannel' }; // clashes with the base's source id
    const errors = checkMod(mod(bad), { base: twitch }).errors.join('\n');
    expect(errors).toMatch(/no widget with id "nope"/);
    expect(errors).toMatch(/"watch" already exists/);
  });

  it('rejects add-ons for other sites, and overrides without extends', () => {
    const otherSite = clone(extrasMod) as any;
    otherSite.sites = ['https://www.reddit.com/*'];
    expect(checkMod(mod(otherSite), { base: twitch }).errors.join()).toMatch(/not one of twitch-watch-insights's sites/);
    const noExtends = clone(extrasMod) as any;
    delete noExtends.extends;
    expect(parseMod(noExtends).ok).toBe(false);
  });

  it('composes a report: overrides replace base widgets, add-on sections come after', () => {
    const r = composeReport(twitch, [extras]);
    expect(r.problems).toEqual([]);
    expect(r.addons.map((a) => a.id)).toEqual(['twitch-watch-extras']);
    const channels = r.sections.flatMap((s) => s.widgets).find((w) => w.id === 'topChannels');
    expect(channels?.type).toBe('table');
    expect(r.sections.at(-1)?.from).toBe('twitch-watch-extras');
    expect(r.owners.watch).toBe('twitch-watch-insights');

    // the merged mod evaluates add-on datasets from base data
    const now = Date.UTC(2026, 11, 1, 12);
    const watch = [
      { channel: 'a', category: 'Chess', title: 'Blitz', ts: now - 3600_000, seconds: 30 },
      { channel: 'a', category: 'Chess', title: 'Blitz', ts: now - 2 * 86400_000, seconds: 30 },
      { channel: 'b', category: 'Art', title: null, ts: now, seconds: 30 },
    ];
    const { datasets, errors } = evaluateDatasets(r.mod, { watch }, { now });
    expect(errors).toEqual([]);
    expect(datasets.channelTable[0]).toMatchObject({ channel: 'a', seconds: 60, days: 2 });
    expect(datasets.topTitles).toEqual([{ channel: 'a', title: 'Blitz', seconds: 60 }]);
  });

  it('asks the user when two add-ons replace the same widget; first installed wins until then', () => {
    const second = clone(extrasMod) as any;
    second.id = 'twitch-watch-other';
    second.name = 'Other';
    second.overrides = [{ widget: 'topChannels', with: null }];
    for (const k of Object.keys(second.datasets)) {
      second.datasets[`${k}2`] = second.datasets[k];
      delete second.datasets[k];
    }
    second.datasets.channelTable2.from = 'watchDays2';
    second.datasets.topTitles2.from = 'watchDays2';
    second.datasets.lateNight2.from = 'watchDays2';
    delete second.view;
    const other = mod(second);

    const r = composeReport(twitch, [extras, other]);
    expect(r.problems).toEqual([]);
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0]).toMatchObject({ kind: 'widget', resolved: false, chosen: 'twitch-watch-extras' });
    expect(r.sections.flatMap((s) => s.widgets).some((w) => w.id === 'topChannels')).toBe(true);

    const chosen = composeReport(twitch, [extras, other], { [r.conflicts[0].key]: 'twitch-watch-other' });
    expect(chosen.conflicts[0].resolved).toBe(true);
    expect(chosen.sections.flatMap((s) => s.widgets).some((w) => w.id === 'topChannels')).toBe(false);
  });
});

// ---------------------------------------------------------------- patches

describe('page patches', () => {
  it('starter patch mods are valid and need no view', () => {
    expect(tweaks.view).toBeUndefined();
    expect(Object.keys(tweaks.patches!)).toEqual(['sidebarPreview', 'previewLabels', 'clipButton']);
    expect(thumbs.embeds).toEqual(['https://static-cdn.jtvnw.net']);
  });

  it('rejects embeds from origins the mod did not declare, and unknown params', () => {
    const m = clone(tweaksMod) as any;
    m.embeds = [];
    expect(parseMod(m).ok).toBe(false);
    const p = clone(tweaksMod) as any;
    p.patches.sidebarPreview.content.url = 'https://player.twitch.tv/?channel={{param.nope}}';
    expect(JSON.stringify(parseMod(p))).toMatch(/unknown template reference \{\{param.nope\}\}/);
    const empty = { format: 'sitemod/1', id: 'empty-mod', name: 'x', description: 'x', version: '0.1.0', sites: ['https://a.example.com/*'] };
    expect(JSON.stringify(parseMod(empty))).toMatch(/needs a view, patches/);
  });

  it('builds preview URLs with encoded params, only on allowed origins', () => {
    const p = tweaks.patches!.sidebarPreview as Extract<Patch, { type: 'hoverPreview' }>;
    const page = { origin: 'https://www.twitch.tv', host: 'www.twitch.tv' };
    expect(previewUrl(tweaks, p, { channel: 'shroud' }, page)).toBe(
      'https://player.twitch.tv/?channel=shroud&parent=www.twitch.tv&muted=true&autoplay=true&controls=false',
    );
    expect(previewUrl(tweaks, p, { channel: 'a&parent=evil.com' }, page)).toContain('channel=a%26parent%3Devil.com');
    expect(previewUrl(tweaks, p, { channel: null }, page)).toBeNull();
    expect(previewUrl({ ...tweaks, embeds: [] }, p, { channel: 'x' }, page)).toBeNull();
  });

  it('hide patches inside an embed need a declared embed and ask for its site access', () => {
    expect(embedPatchOrigins(tweaks)).toEqual(['https://player.twitch.tv']);
    expect(accessOrigins(tweaks)).toEqual(['https://www.twitch.tv', 'https://player.twitch.tv']);
    const bad = clone(tweaksMod) as any;
    bad.patches.previewLabels.inEmbed = 'https://evil.example.com';
    expect(JSON.stringify(parseMod(bad))).toMatch(/inEmbed: must be one of the origins listed in \\"embeds\\"/);
  });

  it('finds updates only when the bundled version is newer', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBe(1);
    expect(compareVersions('0.2.0', '0.2')).toBe(0);
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    const starters = [{ ...tweaks, version: '0.2.0' }];
    expect(starterUpdateFor({ ...tweaks, version: '0.1.0' }, starters)?.version).toBe('0.2.0');
    expect(starterUpdateFor({ ...tweaks, version: '0.2.0' }, starters)).toBeNull();
    expect(starterUpdateFor({ ...tweaks, version: '0.3.0' }, starters)).toBeNull();
    expect(starterUpdateFor({ ...tweaks, id: 'someone-elses-mod' }, starters)).toBeNull();
  });

  const ref = (modId: string, patch: string, type: Patch['type'], order: number): PatchRef => ({
    key: `${modId}/${patch}`,
    modId,
    modName: modId,
    label: patch,
    type,
    order,
  });

  it('detects page conflicts between mods; the first installed wins until the user picks', () => {
    const video = ref('twitch-ui-tweaks', 'sidebarPreview', 'hoverPreview', 1);
    const thumb = ref('twitch-sidebar-thumbnails', 'sidebarThumb', 'hoverPreview', 2);
    const groups = [[video, thumb], [thumb, video]]; // same pair on many elements -> one conflict
    const d = decidePagePatches(groups, {});
    expect(d.conflicts).toHaveLength(1);
    expect(d.conflicts[0]).toMatchObject({ resolved: false, chosen: video.key, canKeepBoth: false });
    expect([...d.disabled]).toEqual([thumb.key]);

    const picked = decidePagePatches(groups, { [d.conflicts[0].key]: thumb.key });
    expect([...picked.disabled]).toEqual([video.key]);
    // "keep both" is not allowed for two hover previews
    expect([...decidePagePatches(groups, { [d.conflicts[0].key]: KEEP_BOTH }).disabled]).toEqual([thumb.key]);
  });

  it('lets two added buttons coexist, and never flags patches of the same mod', () => {
    const a = ref('mod-a', 'clip', 'button', 1);
    const b = ref('mod-b', 'share', 'button', 2);
    const d = decidePagePatches([[a, b]], {});
    expect(d.conflicts[0].canKeepBoth).toBe(true);
    expect(decidePagePatches([[a, b]], { [d.conflicts[0].key]: KEEP_BOTH }).disabled.size).toBe(0);
    expect(decidePagePatches([[a, ref('mod-a', 'other', 'hide', 1)]], {}).conflicts).toEqual([]);
  });

  it('warns before install when another mod targets the same selectors', () => {
    const overlaps = likelyPatchOverlaps(thumbs, [tweaks, twitch]);
    expect(overlaps.map((o) => `${o.patch}->${o.otherMod.id}/${o.otherPatch}`)).toEqual(['sidebarThumb->twitch-ui-tweaks/sidebarPreview']);
  });
});

// ---------------------------------------------------------------- search

describe('search', () => {
  const docs = [twitchMod, extrasMod, tweaksMod, thumbsMod, redditMod, xMod, kickMod].map((m) => modSearchDoc(mod(m)));
  const ids = (q: string, origin?: string) => searchMods(docs, q, { origin }).map((h) => h.doc.id);

  it('finds mods by what they do, not just their name', () => {
    expect(ids('video preview when hovering the sidebar')[0]).toBe('twitch-ui-tweaks');
    expect(ids('which subreddits do I comment in')[0]).toBe('reddit-subreddit-insights');
    expect(ids('ads in my timeline')[0]).toBe('x-engagement-insights');
    expect(ids('clip button')[0]).toBe('twitch-ui-tweaks');
    expect(ids('most watched categories')).toContain('twitch-watch-insights');
  });

  it('matches the word being typed, and filters by site', () => {
    expect(ids('thumbn')[0]).toBe('twitch-sidebar-thumbnails');
    expect(ids('', 'https://kick.com')).toEqual(['kick-followed-and-chat']);
    expect(ids('watch time', 'https://www.reddit.com')).not.toContain('twitch-watch-insights');
  });

  it('scores similar mods for duplicate warnings', () => {
    const [, , tw, th, rd] = docs;
    expect(similarity(tw, th)).toBeGreaterThan(similarity(tw, rd));
    expect(similarity(tw, rd)).toBe(0); // different sites
  });
});

// ---------------------------------------------------------------- recordings

describe('recording privacy', () => {
  const site = 'https://kick.com';
  const cap = (method: string, url: string, body: string | null = null, response: unknown = { ok: true }): CaptureEntry => ({
    origin: site,
    pageUrl: 'https://kick.com/somechannel',
    ts: 1,
    method,
    url,
    status: 200,
    contentType: 'application/json',
    requestHeaders: {},
    secretHeaders: { authorization: '' },
    requestBody: body,
    responseBody: JSON.stringify(response),
  });

  it('classifies endpoints', () => {
    expect(endpointKind(site, 'GET', 'web.kick.com', null)).toBe('data');
    expect(endpointKind(site, 'POST', 'kick.com', '{"content":"hi"}')).toBe('action');
    expect(endpointKind(site, 'GET', 'geolocation.onetrust.com', null)).toBe('thirdParty');
    expect(endpointKind('https://www.twitch.tv', 'POST', 'gql.twitch.tv', '{"operationName":"X","query":"query X { a }"}')).toBe('data');
    expect(endpointKind('https://www.twitch.tv', 'POST', 'gql.twitch.tv', '{"operationName":"Y","query":"mutation Y { a }"}')).toBe('action');
    expect(isNoise('https://kick.com/cdn-cgi/challenge-platform/h/g/abc')).toBe(true);
  });

  it('exports only data endpoints unless the user ticks others', () => {
    const captures = [
      cap('GET', 'https://kick.com/api/v2/channels/followed', null, { channels: [] }),
      cap('POST', 'https://kick.com/api/v2/messages/send/123', '{"content":"my message"}'),
      cap('GET', 'https://cdn-au.onetrust.com/consent.json'),
      cap('POST', 'https://kick.com/cdn-cgi/challenge-platform/h/g/token'),
    ];
    const def = summarizeCaptures(site, captures);
    expect(def.endpoints.map((e) => e.pattern)).toEqual(['/api/v2/channels/followed']);
    expect(JSON.stringify(def)).not.toContain('my message');
    const all = summarizeCaptures(site, captures, { include: () => true });
    expect(all.endpoints.map((e) => e.kind).sort()).toEqual(['action', 'data', 'thirdParty']); // never the bot check
  });
});

// ---------------------------------------------------------------- Kick (AI-generated starter)

describe('kick mod', () => {
  it('reads followed channels from what Kick loads', () => {
    const k = mod(kickMod);
    const src = k.sources.followed;
    if (src.kind !== 'captured') throw new Error('expected captured');
    const rows = rowsFromResponse(src, {
      url: 'https://kick.com/api/v2/channels/followed',
      method: 'GET',
      requestBody: null,
      responseBody: JSON.stringify({
        channels: [
          { channel_id: 1, is_live: true, channel_slug: 'one', user_username: 'One', viewer_count: 50, show_view_count: true, category_name: 'Chess', category_slug: 'chess', session_title: 'hi' },
          { channel_id: 2, is_live: false, channel_slug: 'two', user_username: 'Two', viewer_count: 0, show_view_count: true, category_name: '', category_slug: '', session_title: null },
        ],
      }),
    });
    expect(rows).toHaveLength(2);
    const { datasets, errors } = evaluateDatasets(k, { followed: rows, sentMessages: [] });
    expect(errors).toEqual([]);
    expect(datasets.liveFollowed.map((r) => r.slug)).toEqual(['one']);
  });
});

// ---------------------------------------------------------------- chat

describe('Ask AI prompt', () => {
  it('includes context once and finds mods in replies', () => {
    const prompt = buildChatPrompt(
      {
        site: 'https://www.twitch.tv',
        agentName: 'Codex',
        formatDoc: 'FORMAT',
        designDoc: 'DESIGN',
        exampleMod: '{}',
        recording: null,
        page: { url: '/x', title: 'X', outline: 'a.side-nav-card__link[href="/x"]' },
        installed: [twitch],
        available: [{ id: 'twitch-ui-tweaks', name: 'Tweaks', description: 'd' }],
      },
      'show previews',
    );
    expect(prompt).toContain('twitch-ui-tweaks: Tweaks');
    expect(prompt).toContain('No recording');
    expect(prompt).toContain('a.side-nav-card__link');
    expect(prompt.endsWith('show previews')).toBe(true);

    const reply = 'Here you go:\n```json\n' + JSON.stringify(tweaksMod) + '\n```\nand ```js\nnot a mod\n```';
    expect(modsInReply(reply)).toHaveLength(1);
  });
});

describe('recent chats grouping', () => {
  it('groups by site, then mod, then add-on, newest first', async () => {
    const { groupChats } = await import('../src/core/chatGroups');
    const twitch = 'https://www.twitch.tv';
    const chats = [
      { id: 'a', origin: twitch, mod: { id: 'details', name: 'Details', base: { id: 'watch', name: 'watch' } } },
      { id: 'b', origin: 'https://www.reddit.com' },
      { id: 'c', origin: twitch, mod: { id: 'watch', name: 'Watch insights' } },
      { id: 'd', origin: twitch },
      { id: 'e', origin: twitch, mod: { id: 'details', name: 'Details', base: { id: 'watch', name: 'watch' } } },
    ];
    const groups = groupChats(chats);
    expect(groups.map((g) => g.origin)).toEqual([twitch, 'https://www.reddit.com']);
    const t = groups[0];
    expect(t.chats.map((c) => c.id)).toEqual(['d']);
    expect(t.mods).toHaveLength(1);
    // the base mod's own chat supplies its name, even though an add-on chat came first
    expect(t.mods[0].mod).toEqual({ id: 'watch', name: 'Watch insights' });
    expect(t.mods[0].chats.map((c) => c.id)).toEqual(['c']);
    expect(t.mods[0].addons).toEqual([{ mod: { id: 'details', name: 'Details' }, chats: [chats[0], chats[4]] }]);
  });
});
