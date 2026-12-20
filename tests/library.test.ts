import { describe, expect, it } from 'vitest';
import hideComments from '../mods/hackernews-hide-comments.sitemod.json';
import uptimeMod from '../mods/twitch-uptime-title.sitemod.json';
import {
  communityListing,
  LIBRARY_BASE,
  libraryFileUrl,
  librarySearchDoc,
  MAX_PREFILL_URL,
  parseLibraryIndex,
  submissionFor,
  submissionJson,
  verifyLibraryMod,
  type LibraryEntry,
} from '../src/core/library';
import type { Mod } from '../src/core/schema';
import { searchMods } from '../src/core/search';
import { fingerprint } from '../src/core/share';
import { parseMod, siteOrigins } from '../src/core/validate';

const compareVersions = (a: string, b: string) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return Math.sign((pa[i] ?? 0) - (pb[i] ?? 0));
  return 0;
};

function parsed(json: unknown): Mod {
  const r = parseMod(json);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.mod;
}

async function entryFor(mod: Mod, extra: Partial<LibraryEntry> = {}): Promise<LibraryEntry> {
  return {
    id: mod.id,
    name: mod.name,
    description: mod.description,
    author: mod.author ?? null,
    version: mod.version,
    tags: mod.tags ?? [],
    extends: mod.extends ?? null,
    sites: siteOrigins(mod),
    file: `mods/${mod.id}.sitemod.json`,
    fingerprint: await fingerprint(mod),
    runsCode: false,
    official: false,
    ...extra,
  };
}

const raw = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Mod ${id}`,
  description: 'Does a thing.',
  author: null,
  version: '0.1.0',
  tags: ['x'],
  extends: null,
  sites: ['https://example.com'],
  file: `mods/${id}.sitemod.json`,
  fingerprint: '0123-4567-89ab-cdef',
  runsCode: false,
  ...extra,
});

describe('library index', () => {
  it('reads a sitemod-registry/1 index', () => {
    const { entries, skipped } = parseLibraryIndex({ format: 'sitemod-registry/1', mods: [raw('abc-one', { official: true }), raw('abc-two')] });
    expect(skipped).toBe(0);
    expect(entries.map((e) => [e.id, e.official])).toEqual([['abc-one', true], ['abc-two', false]]);
  });

  it('refuses other formats', () => {
    expect(() => parseLibraryIndex({ format: 'sitemod-registry/2', mods: [] })).toThrow(/format/);
    expect(() => parseLibraryIndex(null)).toThrow();
    expect(() => parseLibraryIndex({ format: 'sitemod-registry/1' })).toThrow(/list/);
  });

  it('skips malformed entries, repeated ids and files outside mods/<id>', () => {
    const { entries, skipped } = parseLibraryIndex({
      format: 'sitemod-registry/1',
      mods: [
        raw('good-one'),
        raw('good-one'), // repeated id
        raw('bad-file', { file: '../evil/bad-file.sitemod.json' }),
        raw('other-file', { file: 'mods/good-one.sitemod.json' }),
        raw('abs-url', { file: 'https://evil.example/abs-url.sitemod.json' }),
        raw('Bad Id'),
        raw('bad-fp', { fingerprint: 'nope' }),
        raw('bad-code', { runsCode: 'no' }),
        raw('bad-sites', { sites: 'https://example.com' }),
        'not an object',
      ],
    });
    expect(entries.map((e) => e.id)).toEqual(['good-one']);
    expect(skipped).toBe(9);
  });

  it('downloads mod files only from the library', () => {
    expect(libraryFileUrl({ id: 'abc-one' })).toBe(`${LIBRARY_BASE}mods/abc-one.sitemod.json`);
    expect(() => libraryFileUrl({ id: '../x' })).toThrow();
    expect(LIBRARY_BASE).toMatch(/^https:\/\/[a-z0-9.-]+\.github\.io\//);
  });

  it('makes searchable docs from entries', async () => {
    const e = await entryFor(parsed(hideComments));
    const hits = searchMods([librarySearchDoc(e)], 'hacker news comments');
    expect(hits[0]?.doc.entry.id).toBe(e.id);
  });
});

describe('fingerprint check before install', () => {
  it('accepts the file the index describes', async () => {
    const mod = parsed(hideComments);
    const r = await verifyLibraryMod(await entryFor(mod), hideComments);
    expect(r.ok).toBe(true);
  });

  it('refuses a changed file', async () => {
    const mod = parsed(hideComments);
    const entry = await entryFor(mod);
    const r = await verifyLibraryMod(entry, { ...hideComments, description: 'Changed on the way.' });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/fingerprint/) });
  });

  it('refuses a file for another id, and invalid files', async () => {
    const mod = parsed(hideComments);
    const entry = await entryFor(mod, { id: 'something-else' });
    expect(await verifyLibraryMod(entry, hideComments)).toMatchObject({ ok: false, error: expect.stringMatching(/different mod/) });
    expect(await verifyLibraryMod(await entryFor(mod), { id: mod.id })).toMatchObject({ ok: false });
  });

  it('never installs a mod that runs code, even if the index says it does not', async () => {
    const mod = parsed(uptimeMod);
    const r = await verifyLibraryMod(await entryFor(mod, { runsCode: false }), uptimeMod);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/runs code/) });
  });
});

describe('community listing', () => {
  const bundled = [{ id: 'starter-a', version: '0.2.0' }, { id: 'starter-b', version: '0.1.0' }];

  it('hides library copies of built-in mods unless they are newer', () => {
    const { entries } = parseLibraryIndex({
      format: 'sitemod-registry/1',
      mods: [
        raw('starter-a', { version: '0.2.0', official: true }), // same version: built-in wins
        raw('starter-b', { version: '0.1.1', official: true }), // newer: library wins
        raw('community-c'),
      ],
    });
    const l = communityListing(entries, bundled, compareVersions);
    expect(l.installable.map((e) => e.id)).toEqual(['starter-b', 'community-c']);
    expect([...l.replaces]).toEqual(['starter-b']);
    expect(l.bundled).toBe(1);
  });

  it('keeps older library copies out too', () => {
    const { entries } = parseLibraryIndex({ format: 'sitemod-registry/1', mods: [raw('starter-a', { version: '0.1.9' })] });
    const l = communityListing(entries, bundled, compareVersions);
    expect(l.installable).toEqual([]);
    expect(l.replaces.size).toBe(0);
  });

  it('lists mods that run code separately, never as installable', () => {
    const { entries } = parseLibraryIndex({
      format: 'sitemod-registry/1',
      mods: [raw('code-mod', { runsCode: true }), raw('starter-b', { version: '0.2.0', runsCode: true })],
    });
    const l = communityListing(entries, bundled, compareVersions);
    expect(l.installable).toEqual([]);
    expect(l.runsCode.map((e) => e.id)).toEqual(['code-mod', 'starter-b']);
    // a code mod doesn't replace the built-in card, since it can't be installed from the gallery
    expect(l.replaces.size).toBe(0);
  });
});

describe('submitting to the library', () => {
  it("opens GitHub's new-file page with the mod filled in", () => {
    const mod = parsed(hideComments);
    const s = submissionFor(mod, { exists: false });
    expect(s.kind).toBe('prefill');
    const url = new URL(s.url);
    expect(url.origin + url.pathname).toBe('https://github.com/FlorinBucpapaj/page-remix-mods/new/main/mods');
    expect(url.searchParams.get('filename')).toBe(`${mod.id}.sitemod.json`);
    expect(JSON.parse(url.searchParams.get('value')!)).toEqual(JSON.parse(submissionJson(mod)));
  });

  it('falls back to the upload page for long mods', () => {
    const mod = { ...parsed(hideComments), description: 'x'.repeat(MAX_PREFILL_URL) };
    const s = submissionFor(mod, { exists: false });
    expect(s).toEqual({ kind: 'upload', url: 'https://github.com/FlorinBucpapaj/page-remix-mods/upload/main/mods' });
  });

  it('edits the existing file when the library already has the id', () => {
    const mod = parsed(hideComments);
    expect(submissionFor(mod, { exists: true })).toEqual({
      kind: 'edit',
      url: `https://github.com/FlorinBucpapaj/page-remix-mods/edit/main/mods/${mod.id}.sitemod.json`,
    });
  });

  it('contains only the mod definition', () => {
    const mod = parsed(hideComments);
    expect(JSON.parse(submissionJson(mod))).toEqual(JSON.parse(JSON.stringify(mod)));
  });
});
