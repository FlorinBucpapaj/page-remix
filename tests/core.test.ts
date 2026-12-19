import { describe, expect, it } from 'vitest';
import reddit from '../mods/reddit-subreddit-insights.sitemod.json';
import twitch from '../mods/twitch-watch-insights.sitemod.json';
import x from '../mods/x-engagement-insights.sitemod.json';
import { extractRows } from '../src/core/extract';
import { formatDuration, formatValue } from '../src/core/format';
import { selectAll, selectFirst } from '../src/core/path';
import { summarizeCaptures, endpointPattern, type CaptureEntry } from '../src/core/recording';
import { redactJson, redactUrl, splitHeaders } from '../src/core/redact';
import { resolveLocalList } from '../src/core/resolve';
import { resolveVariables, runHttpSource, type PageOps } from '../src/core/runner';
import type { Mod, Row } from '../src/core/schema';
import { decodeShareCode, encodeShareCode, fingerprint } from '../src/core/share';
import { renderUrl } from '../src/core/template';
import { evaluateDatasets } from '../src/core/transform';
import { assertAllowedUrl, isAllowedLink, parseMod, summarizePermissions } from '../src/core/validate';
import { redditListing, xHomeResponse, xLikesResponse } from './fixtures';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
function mustParse(m: unknown): Mod {
  const r = parseMod(m);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.mod;
}

describe('path', () => {
  const doc = { a: { b: [{ c: 1 }, { c: 2 }] }, deep: { x: { entries: [1, 2] }, y: [{ entries: [3] }] } };
  it('selects keys, wildcards and indexes', () => {
    expect(selectAll(doc, 'a.b[*].c')).toEqual([1, 2]);
    expect(selectAll(doc, 'a.b[1].c')).toEqual([2]);
    expect(selectAll(doc, 'a.*')).toEqual([[{ c: 1 }, { c: 2 }]]);
  });
  it('finds keys at any depth with **', () => {
    expect(selectAll(doc, '**.entries[*]')).toEqual([1, 2, 3]);
  });
  it('falls back across paths', () => {
    expect(selectFirst(doc, ['nope.x', 'a.b[0].c'])).toBe(1);
  });
  it('does not walk the prototype', () => {
    expect(selectAll({}, 'constructor')).toEqual([]);
  });
});

describe('templates', () => {
  it('encodes values but not the origin', () => {
    const r = renderUrl('{{origin}}/user/{{var.u}}/x', { origin: 'https://www.reddit.com', var: { u: 'a b/c' } });
    expect(r.text).toBe('https://www.reddit.com/user/a%20b%2Fc/x');
    expect(r.missing).toEqual([]);
  });
  it('reports missing values', () => {
    expect(renderUrl('{{origin}}/{{var.nope}}', { origin: 'https://a.com' }).missing).toEqual(['var.nope']);
  });
});

describe('starter mods', () => {
  it('accepts local icon names and older mods without an icon', () => {
    const { icon, ...legacy } = reddit;
    expect(mustParse(legacy).icon).toBeUndefined();
    expect(mustParse({ ...legacy, icon: 'pin' }).icon).toBe('pin');
    expect(parseMod({ ...legacy, icon: 'https://example.com/icon.svg' }).ok).toBe(false);
  });
  it.each([
    ['reddit', reddit],
    ['twitch', twitch],
    ['x', x],
  ])('%s is valid', (_name, m) => {
    const r = parseMod(m);
    if (!r.ok) throw new Error(r.errors.join('\n'));
    expect(r.ok).toBe(true);
  });
});

describe('safety validation', () => {
  it('rejects requests to other sites', () => {
    const m = clone(reddit) as any;
    m.sources.upvoted.request.url = 'https://evil.example.com/steal?u={{var.username}}';
    const r = parseMod(m);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toMatch(/must start with/);
  });
  it('rejects forbidden headers', () => {
    const m = clone(reddit) as any;
    m.sources.upvoted.request.headers = { Cookie: 'x' };
    expect(parseMod(m).ok).toBe(false);
  });
  it('rejects links that leave the site', () => {
    const m = clone(reddit) as any;
    m.view.sections[1].widgets[0].link = 'https://phish.example/{{row.subreddit}}';
    expect(parseMod(m).ok).toBe(false);
  });
  it('rejects unknown keys and unknown datasets', () => {
    expect(parseMod({ ...clone(reddit), script: 'alert(1)' }).ok).toBe(false);
    const m = clone(reddit) as any;
    m.view.sections[1].widgets[0].dataset = 'nope';
    expect(parseMod(m).ok).toBe(false);
  });
  it('rejects dataset cycles', () => {
    const m = clone(reddit) as any;
    m.datasets.a = { from: 'b' };
    m.datasets.b = { from: 'a' };
    const r = parseMod(m);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toMatch(/cycle/);
  });
  it('blocks off-site URLs at runtime too', () => {
    const mod = mustParse(reddit);
    expect(() => assertAllowedUrl(mod, 'https://evil.example/x', 'https://www.reddit.com')).toThrow();
    expect(() => assertAllowedUrl(mod, 'https://old.reddit.com/x', 'https://www.reddit.com')).toThrow(/open a/);
    expect(assertAllowedUrl(mod, 'https://www.reddit.com/x', 'https://www.reddit.com').pathname).toBe('/x');
    expect(isAllowedLink(mod, 'javascript:alert(1)')).toBe(false);
  });
  it('summarizes permissions', () => {
    const s = summarizePermissions(mustParse(x));
    expect(s.reads).toEqual([]);
    expect(s.observes.map((o) => o.source)).toEqual(['likes', 'bookmarks', 'timeline']);
    const t = summarizePermissions(mustParse(twitch));
    expect(t.collects[0].everySeconds).toBe(30);
  });
});

describe('extraction', () => {
  const mod = mustParse(x);
  it('extracts liked posts from X GraphQL responses, ignoring quoted posts and cursors', () => {
    const src = mod.sources.likes;
    if (src.kind !== 'captured') throw new Error();
    const rows = extractRows(xLikesResponse, src);
    expect(rows.map((r) => [r.id, r.author])).toEqual([
      ['1', 'alice'],
      ['2', 'alice'],
      ['3', 'bob'],
    ]);
  });
  it('handles conversation modules and promoted posts in the home timeline', () => {
    const src = mod.sources.timeline;
    if (src.kind !== 'captured') throw new Error();
    const rows = extractRows(xHomeResponse, src);
    expect(rows.map((r) => r.id)).toEqual(['10', '11', '12', '13']);
    expect(rows.find((r) => r.id === '11')?.promoted).toBe(true);
    expect(rows.find((r) => r.id === '10')?.promoted).toBe(null);
  });
});

describe('transforms', () => {
  it('builds the X report datasets', () => {
    const mod = mustParse(x);
    const likes = extractRows(xLikesResponse, mod.sources.likes as any);
    const timeline = extractRows(xHomeResponse, mod.sources.timeline as any);
    const { datasets, errors } = evaluateDatasets(mod, { likes, bookmarks: [], timeline });
    expect(errors).toEqual([]);
    expect(datasets.likesByAuthor[0]).toMatchObject({ author: 'alice', likes: 2, name: 'ALICE' });
    expect(datasets.timelineByAuthor).toEqual([
      { author: 'carol', posts: 2, name: 'CAROL' },
      { author: 'dave', posts: 1, name: 'DAVE' },
    ]);
    expect(datasets.advertisers).toEqual([{ author: 'brand', ads: 1 }]);
  });

  it('builds the Twitch report from watch samples', () => {
    const mod = mustParse(twitch);
    const now = new Date(2026, 11, 1, 12).getTime();
    const day = 86_400_000;
    const watch: Row[] = [
      { ts: now - 1000, seconds: 30, channel: 'a', category: 'Chess' },
      { ts: now - 2000, seconds: 30, channel: 'a', category: 'Chess' },
      { ts: now - 3000, seconds: 30, channel: 'b', category: 'Just Chatting' },
      { ts: now - 40 * day, seconds: 600, channel: 'c', category: 'Chess' },
    ];
    const { datasets, errors } = evaluateDatasets(mod, { watch }, { now });
    expect(errors).toEqual([]);
    expect(datasets.byChannel[0]).toMatchObject({ channel: 'c', seconds: 600 });
    expect(datasets.byCategory[0]).toMatchObject({ category: 'Chess', seconds: 660, channels: 2 });
    expect(datasets.last30).toHaveLength(3);
    expect(datasets.byDay).toEqual([{ day: '2026-12-01', seconds: 90 }]);
  });

  it('finds Reddit subscriptions you never engage with', () => {
    const mod = mustParse(reddit);
    const sub = (s: string) => ({ id: s, subreddit: s, created: 1_760_000_000, score: 1, title: '', permalink: '' });
    const { datasets } = evaluateDatasets(mod, {
      upvoted: [sub('rust'), sub('Rust'), sub('golang')],
      comments: [sub('AskReddit')],
      submitted: [],
      saved: [],
      subscriptions: [
        { subreddit: 'rust', subscribers: 10, title: '' },
        { subreddit: 'askreddit', subscribers: 99, title: '' },
        { subreddit: 'cooking', subscribers: 50, title: '' },
      ],
    });
    expect(datasets.quietSubs.map((r) => r.subreddit)).toEqual(['cooking']);
    expect(datasets.topUpvoted[0]).toEqual({ subreddit: 'rust', upvotes: 1 });
  });
});

describe('runner', () => {
  function fakeReddit(opts: { loggedIn: boolean }) {
    const requests: string[] = [];
    const ops: PageOps = {
      origin: 'https://www.reddit.com',
      url: 'https://www.reddit.com/',
      async fetchJson(url) {
        requests.push(url);
        const u = new URL(url);
        if (u.pathname === '/api/me.json') return { status: 200, json: opts.loggedIn ? { data: { name: 'me_user' } } : {} };
        if (u.pathname.endsWith('/upvoted.json')) {
          const after = u.searchParams.get('after');
          const page = after ? Math.floor(Number(after.slice(3)) / 3) + 1 : 0;
          return { status: 200, json: redditListing(page) };
        }
        return { status: 404 };
      },
      async readCookies() {
        return {};
      },
      async queryDom() {
        return null;
      },
      sleep: async () => {},
    };
    return { ops, requests };
  }

  it('resolves the username and follows pagination cursors', async () => {
    const mod = mustParse(reddit);
    const { ops, requests } = fakeReddit({ loggedIn: true });
    const { ctx, needsInput, errors } = await resolveVariables(mod, ops, {});
    expect(errors).toEqual([]);
    expect(needsInput).toEqual([]);
    expect(ctx.var.username).toBe('me_user');
    const res = await runHttpSource(mod, 'upvoted', ops, ctx);
    expect(res.ok).toBe(true);
    expect(res.pages).toBe(3);
    expect(res.rows).toHaveLength(9);
    expect(res.note).toBe('Reached the end');
    expect(requests[1]).toBe('https://www.reddit.com/user/me_user/upvoted.json?limit=100&raw_json=1');
    expect(requests[2]).toContain('after=t3_2');
  });

  it('asks for input when the username cannot be detected', async () => {
    const mod = mustParse(reddit);
    const { ops } = fakeReddit({ loggedIn: false });
    const r1 = await resolveVariables(mod, ops, {});
    expect(r1.needsInput.map((n) => n.name)).toEqual(['username']);
    const r2 = await resolveVariables(mod, ops, { username: 'typed' });
    expect(r2.ctx.var.username).toBe('typed');
  });

  it('stops and explains on 403', async () => {
    const mod = mustParse(reddit);
    const ops: PageOps = {
      ...fakeReddit({ loggedIn: true }).ops,
      fetchJson: async () => ({ status: 403 }),
    };
    const res = await runHttpSource(mod, 'upvoted', ops, { var: { username: 'u' }, cookie: {} });
    expect(res.ok).toBe(false);
    expect(res.note).toMatch(/logged in/);
  });
});

describe('collector field resolution', () => {
  const mod = mustParse(twitch);
  const fields = mod.collectors!.watch.fields;
  const dom = (sel: string) => (sel.includes('stream-game-link') ? 'Chess' : sel.includes('stream-title') ? 'Title' : null);
  it('reads channel from URL and category from the page', () => {
    const env = { url: 'https://www.twitch.tv/somechannel', queryDom: dom };
    expect(resolveLocalList(fields.channel, env)).toBe('somechannel');
    expect(resolveLocalList(fields.category, env)).toBe('Chess');
  });
  it('ignores non-channel pages', () => {
    expect(resolveLocalList(fields.channel, { url: 'https://www.twitch.tv/directory' })).toBe(null);
    expect(new RegExp(mod.collectors!.watch.urlRegex).test('https://www.twitch.tv/directory/category/chess')).toBe(false);
    expect(new RegExp(mod.collectors!.watch.urlRegex).test('https://www.twitch.tv/somechannel')).toBe(true);
  });
  it('falls back when the category is missing', () => {
    expect(resolveLocalList(fields.category, { url: '', queryDom: () => null })).toBe('Unknown category');
  });
});

describe('redaction and recordings', () => {
  it('splits secret headers and drops cookies', () => {
    const r = splitHeaders({ Authorization: 'Bearer x', 'x-csrf-token': 'y', Cookie: 'z', accept: 'json' });
    expect(r.headers).toEqual({ accept: 'json' });
    expect(Object.keys(r.secretHeaders)).toEqual(['authorization', 'x-csrf-token']);
  });
  it('redacts sensitive keys, emails and tokens but keeps useful fields', () => {
    const out = redactJson(
      { author: 'bob', email: 'a@b.com', note: 'mail me at a@b.com', access_token: 'abc', list: [1, 2, 3, 4, 5] },
      { maxArray: 2 },
    );
    expect(out).toEqual({ author: 'bob', email: '<redacted>', note: 'mail me at <email>', access_token: '<redacted>', list: [1, 2, '<… 3 more>'] });
    expect(redactUrl('https://a.com/x?token=abc&q=1')).toBe('https://a.com/x?token=%3Credacted%3E&q=1');
  });
  it('groups endpoints and never exports secret header values', () => {
    expect(endpointPattern('https://x.com/i/api/graphql/AbCdEf123456GhIjKl/Likes?x=1').pattern).toBe('/i/api/graphql/{id}/Likes');
    const cap = (url: string): CaptureEntry => ({
      origin: 'https://x.com',
      pageUrl: 'https://x.com/me/likes',
      ts: 1,
      method: 'GET',
      url,
      status: 200,
      contentType: 'application/json',
      requestHeaders: { accept: '*/*' },
      secretHeaders: { authorization: 'Bearer SECRET' },
      requestBody: null,
      responseBody: JSON.stringify(xLikesResponse),
    });
    const s = summarizeCaptures('https://x.com', [
      cap('https://x.com/i/api/graphql/AbCdEf123456GhIjKl/Likes?a=1'),
      cap('https://x.com/i/api/graphql/AbCdEf123456GhIjKl/Likes?a=2'),
      cap('https://x.com/i/api/1.1/other.json'),
    ]);
    expect(s.endpoints[0]).toMatchObject({ pattern: '/i/api/graphql/{id}/Likes', count: 2 });
    expect(JSON.stringify(s)).not.toContain('SECRET');
    expect(s.endpoints[0].examples[0].requestHeaders.authorization).toMatch(/secret/);
  });
});

describe('sharing', () => {
  it('round-trips a mod through a share code', async () => {
    const code = await encodeShareCode(reddit);
    expect(code.startsWith('sitemod1.')).toBe(true);
    expect(code.length).toBeLessThan(JSON.stringify(reddit).length);
    expect(await decodeShareCode(code)).toEqual(reddit);
  });
  it('gives the same fingerprint regardless of key order', async () => {
    const reordered = Object.fromEntries(Object.entries(clone(reddit)).reverse());
    expect(await fingerprint(reordered)).toBe(await fingerprint(reddit));
    expect(await fingerprint(twitch)).not.toBe(await fingerprint(reddit));
  });
  it('rejects garbage share codes', async () => {
    await expect(decodeShareCode('hello')).rejects.toThrow(/start with/);
    await expect(decodeShareCode('sitemod1.!!!!')).rejects.toThrow();
  });
});

describe('formatting', () => {
  it('formats durations', () => {
    expect(formatDuration(45)).toBe('45s');
    expect(formatDuration(3600 + 120)).toBe('1h 2m');
    expect(formatValue(null)).toBe('–');
    expect(formatValue('2026-03', 'month')).toMatch(/2026/);
  });
});

describe('graphql capture matching', () => {
  const source = {
    kind: 'captured' as const,
    match: { urlRegex: '^https://gql\.twitch\.tv/gql$', method: 'POST' as const, operationName: 'FollowedChannels' },
    items: 'data.user.follows.edges[*].node',
    fields: { login: 'login' },
    key: 'login',
  };
  const batchBody = JSON.stringify([
    { operationName: 'PlaybackAccessToken', variables: {} },
    { operationName: 'FollowedChannels', variables: {} },
  ]);
  const batchResponse = JSON.stringify([
    { data: { streamPlaybackAccessToken: { value: 'x' } } },
    { data: { user: { follows: { edges: [{ node: { login: 'a' } }, { node: { login: 'b' } }] } } } },
  ]);

  it('picks the matching operation out of a batched request', async () => {
    const { rowsFromResponse, graphqlOperations } = await import('../src/core/capture');
    expect(graphqlOperations(batchBody)).toEqual(['PlaybackAccessToken', 'FollowedChannels']);
    const rows = rowsFromResponse(source, { url: 'https://gql.twitch.tv/gql', method: 'POST', requestBody: batchBody, responseBody: batchResponse });
    expect(rows.map((r) => r.login)).toEqual(['a', 'b']);
  });

  it('ignores other operations, methods and URLs', async () => {
    const { rowsFromResponse } = await import('../src/core/capture');
    const other = JSON.stringify({ operationName: 'Other' });
    expect(rowsFromResponse(source, { url: 'https://gql.twitch.tv/gql', method: 'POST', requestBody: other, responseBody: '{}' })).toEqual([]);
    expect(rowsFromResponse(source, { url: 'https://gql.twitch.tv/gql', method: 'GET', requestBody: batchBody, responseBody: batchResponse })).toEqual([]);
    expect(rowsFromResponse(source, { url: 'https://evil.tv/gql', method: 'POST', requestBody: batchBody, responseBody: batchResponse })).toEqual([]);
  });

  it('groups GraphQL recordings by operation', () => {
    const cap = (op: string): CaptureEntry => ({
      origin: 'https://www.twitch.tv',
      pageUrl: 'https://www.twitch.tv/x',
      ts: 1,
      method: 'POST',
      url: 'https://gql.twitch.tv/gql',
      status: 200,
      contentType: 'application/json',
      requestHeaders: {},
      secretHeaders: {},
      requestBody: JSON.stringify([{ operationName: op }]),
      responseBody: '{}',
    });
    const s = summarizeCaptures('https://www.twitch.tv', [cap('A'), cap('B'), cap('A')]);
    expect(s.endpoints.map((e) => [e.operations, e.count])).toEqual([
      [['A'], 2],
      [['B'], 1],
    ]);
  });
});

describe('graphql recording split', () => {
  it('splits batched operations into separate endpoints with their own response slice', async () => {
    const { explodeGraphql } = await import('../src/core/recording');
    const c: CaptureEntry = {
      origin: 'https://www.twitch.tv',
      pageUrl: 'https://www.twitch.tv/x',
      ts: 1,
      method: 'POST',
      url: 'https://gql.twitch.tv/gql',
      status: 200,
      contentType: 'application/json',
      requestHeaders: {},
      secretHeaders: {},
      requestBody: JSON.stringify([{ operationName: 'A' }, { operationName: 'B' }]),
      responseBody: JSON.stringify([{ data: { a: 1 } }, { data: { b: 2 } }]),
    };
    const parts = explodeGraphql(c);
    expect(parts.map((p) => [JSON.parse(p.requestBody!).operationName, JSON.parse(p.responseBody)])).toEqual([
      ['A', { data: { a: 1 } }],
      ['B', { data: { b: 2 } }],
    ]);
    const s = summarizeCaptures('https://www.twitch.tv', [c, c]);
    expect(s.endpoints.map((e) => [e.operations, e.count])).toEqual([
      [['A'], 2],
      [['B'], 2],
    ]);
  });
});
