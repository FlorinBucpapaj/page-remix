import { describe, expect, it } from 'vitest';
import redditMod from '../mods/reddit-subreddit-insights.sitemod.json';
import tweaksMod from '../mods/twitch-ui-tweaks.sitemod.json';
import xMod from '../mods/x-engagement-insights.sitemod.json';
import { formatJson, mask, networkEntryDetail, networkOverview, type NetEntry } from '../src/core/agentData';
import { buildChatPrompt } from '../src/core/learn';
import type { PageOps } from '../src/core/runner';
import { testMod, type TestEnv } from '../src/lib/modTest';
import { redditListing, xLikesResponse } from './fixtures';

const entry = (ref: string, over: Partial<NetEntry> = {}): NetEntry => ({
  ref,
  origin: 'https://x.com',
  pageUrl: 'https://x.com/someone/likes',
  ts: 1000 + Number(ref.replace(/\D/g, '')),
  method: 'GET',
  url: 'https://x.com/i/api/graphql/abc123def456ghi789/Likes?variables=%7B%7D',
  status: 200,
  contentType: 'application/json',
  requestHeaders: { accept: '*/*' },
  secretHeaders: { authorization: '' },
  requestBody: null,
  responseBody: JSON.stringify(xLikesResponse),
  ...over,
});

describe('network log views', () => {
  it('groups endpoints, newest first, with entry refs and counts by origin of the data', () => {
    const entries = [
      entry('r7', { ts: 10 }),
      entry('1', { url: 'https://x.com/i/api/1.1/settings.json', responseBody: '{"screen_name":"me"}', ts: 50 }),
      entry('2', { ts: 60 }),
      entry('3', { url: 'https://x.com/cdn-cgi/challenge', ts: 70 }),
    ];
    const text = networkOverview('https://x.com', entries);
    expect(text).toContain('2 JSON responses seen in the tab');
    expect(text).toContain("1 from the user's Learn recording");
    const lines = text.split('\n').filter((l) => l.startsWith('- '));
    expect(lines[0]).toContain('/Likes');
    expect(lines[0]).toContain('2×');
    expect(lines[0]).toContain('entries 2, r7');
    expect(lines[1]).toContain('settings.json');
    expect(text).not.toContain('cdn-cgi'); // noise is skipped
    expect(networkOverview('https://x.com', entries, { filter: 'settings' }).split('\n').filter((l) => l.startsWith('- '))).toHaveLength(1);
    expect(networkOverview('https://x.com', [])).toContain('reload the page');
  });

  it('shows one response redacted, and what a path selects in it', () => {
    const e = entry('4', {
      requestHeaders: { accept: '*/*' },
      responseBody: JSON.stringify({ data: { me: { email: 'a@b.co', token: 'zzz', items: [{ id: 1 }, { id: 2 }] } } }),
    });
    const full = networkEntryDetail('https://x.com', e);
    expect(full).toContain('"authorization":"<secret: required by the site>"');
    expect(full).not.toContain('a@b.co');
    expect(full).not.toContain('zzz');
    const sel = networkEntryDetail('https://x.com', e, { path: 'data.me.items[*].id' });
    expect(sel).toContain('matched 2 values');
    expect(formatJson({ a: 1 }, { path: 'b.c' })).toContain('matched nothing. Top level: object {a}');
    expect(formatJson({ s: 'x'.repeat(5000), more: Array.from({ length: 50 }, (_, i) => `item ${i} `.repeat(20)) }, { maxChars: 600 })).toContain('more characters cut');
  });

  it('masks resolved values', () => {
    expect(mask('spez_the_admin')).toBe('sp… (14 characters)');
    expect(mask('abc')).toBe('…');
  });
});

// ---------------------------------------------------------------- test_mod

function fakeEnv(over: Partial<TestEnv> & { fetch?: PageOps['fetchJson']; url?: string } = {}): TestEnv & { fetched: string[] } {
  const fetched: string[] = [];
  const url = over.url ?? 'https://www.reddit.com/';
  return {
    fetched,
    tabUrl: url,
    installed: {},
    ops: {
      origin: new URL(url).origin,
      url,
      fetchJson:
        over.fetch ??
        (async (u) => {
          fetched.push(u);
          if (u.endsWith('/api/me.json')) return { status: 200, json: { data: { name: 'spez_the_admin' } } };
          const after = new URL(u).searchParams.get('after');
          const page = after ? Number(after.replace('t3_', '')) / 3 + 1 : 0;
          return { status: 200, json: redditListing(Math.floor(page)) };
        }),
      readCookies: async () => ({}),
      queryDom: async () => null,
      sleep: async () => {},
    },
    // the access check; tests that need page answers pass their own
    run: (async () => true) as TestEnv['run'],
    entries: async () => [],
    ...over,
  };
}

describe('test_mod', () => {
  it('reports validation errors instead of running', async () => {
    const r = await testMod(fakeEnv(), { format: 'sitemod/1', id: 'x' });
    expect(r.ok).toBe(false);
    expect(r.text).toContain('fails validation');
    expect((await testMod(fakeEnv(), '{not json')).text).toContain('not valid JSON');
  });

  it('resolves variables (masked), fetches http sources with a page limit, and evaluates the report', async () => {
    const env = fakeEnv();
    const r = await testMod(env, redditMod);
    expect(r.ok).toBe(true);
    expect(r.text).toContain('username: resolved (sp… (14 characters))');
    expect(r.text).not.toContain('spez_the_admin');
    // 2 pages (the test limit) of 3 posts
    expect(r.text).toMatch(/- upvoted: 6 rows from 2 pages \(test limit 2\)/);
    expect(r.text).toContain('fields: id 100%');
    expect(r.text).toContain('## Report');
    expect(r.text).toContain('KPIs:');
    // nothing beyond page 2 for any source
    expect(env.fetched.filter((u) => u.includes('/upvoted.json'))).toHaveLength(2);
  });

  it('says when a variable needs the user, and uses inputs when given', async () => {
    const env = fakeEnv({ fetch: async (u) => (u.endsWith('/api/me.json') ? { status: 403 } : { status: 200, json: redditListing(0, 3, 1) }) });
    const asks = await testMod(env, redditMod);
    expect(asks.text).toContain('would ask the user for "Your Reddit username"');
    expect(asks.text).toContain('Not fetched');
    const withInput = await testMod(env, redditMod, { inputs: { username: 'someone' } });
    expect(withInput.text).toMatch(/- upvoted: 3 rows/);
  });

  it('does not run site requests when the tab is on another site', async () => {
    const env = fakeEnv({ url: 'https://example.com/' });
    const r = await testMod(env, redditMod);
    expect(r.text).toContain('not one of the mod');
    expect(env.fetched).toHaveLength(0);
  });

  it('matches captured sources against the network log and explains misses', async () => {
    const env = fakeEnv({ url: 'https://x.com/home', entries: async () => [entry('1'), entry('2')], run: (async () => true) as TestEnv['run'] });
    const r = await testMod(env, xMod);
    expect(r.text).toMatch(/- likes: \d+ rows from 2 matching responses/);
    expect(r.text).toMatch(/- bookmarks: no response in the network log matches/);
  });

  it('counts the elements page changes would touch', async () => {
    const env = fakeEnv({
      url: 'https://www.twitch.tv/somechannel',
      run: (async (func: (...a: any[]) => unknown, args: unknown[]) => {
        if (func.name === 'countSelectorsInPage') return (args[0] as string[][]).map((list) => list.map((_, j) => (j === 0 ? 0 : 2)));
        return true;
      }) as TestEnv['run'],
    });
    const r = await testMod(env, tweaksMod);
    expect(r.text).toContain('## Page changes');
    expect(r.text).toMatch(/2 elements \(selector 2 of \d+ matches first\)|2 elements/);
    expect(r.text).toContain('take effect only once the user installs');
  });
});

describe('chat prompt', () => {
  const base = { site: 'https://x.com', agentName: 'Claude', formatDoc: '', designDoc: '', exampleMod: '{}', recording: null, page: null, installed: [], available: [] };
  it('tells the agent about the data tools and to test mods first', () => {
    const p = buildChatPrompt({ ...base, tools: 'read' }, 'hi');
    expect(p).toContain('network_log, fetch_json, test_mod');
    expect(p).toContain('run test_mod');
    expect(p).toContain('Use network_log to see the responses');
    expect(p).toContain('or that you checked with fetch_json');
  });
  it('keeps the old rules without tools', () => {
    const p = buildChatPrompt({ ...base, tools: 'none' }, 'hi');
    expect(p).not.toContain('test_mod');
    expect(p).toContain('ask the user to turn on Learn');
  });
});
