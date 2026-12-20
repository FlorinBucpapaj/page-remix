/**
 * The public mod library: a GitHub repository (FlorinBucpapaj/page-remix-mods)
 * published with GitHub Pages. The Gallery downloads its index.json and, when
 * the user picks a mod, that mod's file. Only GET requests to LIBRARY_BASE;
 * nothing is sent. Pure functions here; lib/library.ts does the fetching.
 *
 * Mods that run code are never installed from here: browser stores treat code
 * downloaded at run time as remote code. The Gallery links to them on GitHub
 * instead, and the user can import the file by hand.
 */
import type { Mod } from './schema';
import { runsCode } from './scripts';
import type { SearchDoc } from './search';
import { fingerprint } from './share';
import { parseMod } from './validate';

export const LIBRARY_REPO = 'FlorinBucpapaj/page-remix-mods';
export const LIBRARY_BRANCH = 'main';
export const LIBRARY_BASE = 'https://florinbucpapaj.github.io/page-remix-mods/';
export const LIBRARY_INDEX_URL = `${LIBRARY_BASE}index.json`;
export const LIBRARY_REPO_URL = `https://github.com/${LIBRARY_REPO}`;
export const LIBRARY_FORMAT = 'sitemod-registry/1';

export interface LibraryEntry {
  id: string;
  name: string;
  description: string;
  author: string | null;
  version: string;
  tags: string[];
  extends: string | null;
  sites: string[];
  /** always mods/<id>.sitemod.json */
  file: string;
  fingerprint: string;
  runsCode: boolean;
  /** part of the starter pack that ships with the extension */
  official: boolean;
}

const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const FINGERPRINT = /^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/;
const VERSION = /^\d+(\.\d+){0,3}([+-][0-9A-Za-z.-]{1,40})?$/;
const MAX_ENTRIES = 5000;

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const strings = (v: unknown, maxItems: number, maxLen: number): v is string[] =>
  Array.isArray(v) && v.length <= maxItems && v.every((s) => str(s, maxLen));

/** One index entry, or null when it is malformed (it is then skipped, not fatal). */
function parseEntry(raw: unknown): LibraryEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Record<string, unknown>;
  if (!str(e.id, 64) || !ID.test(e.id)) return null;
  if (!str(e.name, 200) || !e.name.trim() || !str(e.description, 2000) || !str(e.version, 60) || !VERSION.test(e.version)) return null;
  // The file must be the mod's own file in mods/: no other paths, no other hosts.
  if (e.file !== `mods/${e.id}.sitemod.json`) return null;
  if (!str(e.fingerprint, 19) || !FINGERPRINT.test(e.fingerprint)) return null;
  if (typeof e.runsCode !== 'boolean') return null;
  if (!strings(e.tags ?? [], 30, 60) || !strings(e.sites, 50, 300)) return null;
  if (e.extends != null && (!str(e.extends, 64) || !ID.test(e.extends))) return null;
  if (e.author != null && !str(e.author, 200)) return null;
  return {
    id: e.id,
    name: e.name,
    description: e.description,
    author: (e.author as string | null | undefined) ?? null,
    version: e.version,
    tags: (e.tags as string[] | undefined) ?? [],
    extends: (e.extends as string | null | undefined) ?? null,
    sites: e.sites,
    file: e.file,
    fingerprint: e.fingerprint,
    runsCode: e.runsCode,
    official: e.official === true,
  };
}

/** Reads index.json. Throws if it isn't a library index; skips malformed entries and repeated ids. */
export function parseLibraryIndex(data: unknown): { entries: LibraryEntry[]; skipped: number } {
  if (!data || typeof data !== 'object' || (data as { format?: unknown }).format !== LIBRARY_FORMAT) {
    throw new Error('The library index has an unknown format');
  }
  const mods = (data as { mods?: unknown }).mods;
  if (!Array.isArray(mods)) throw new Error('The library index has no mod list');
  const entries: LibraryEntry[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const raw of mods.slice(0, MAX_ENTRIES)) {
    const e = parseEntry(raw);
    if (!e || seen.has(e.id)) {
      skipped++;
      continue;
    }
    seen.add(e.id);
    entries.push(e);
  }
  return { entries, skipped: skipped + Math.max(0, mods.length - MAX_ENTRIES) };
}

/** Where a mod's file is published. Always under LIBRARY_BASE. */
export function libraryFileUrl(entry: Pick<LibraryEntry, 'id'>): string {
  if (!ID.test(entry.id)) throw new Error('Not a mod id');
  return `${LIBRARY_BASE}mods/${entry.id}.sitemod.json`;
}

/** The mod's file on GitHub, where people can read it (and its history) before importing it. */
export const libraryPageUrl = (entry: Pick<LibraryEntry, 'id'>) => `${LIBRARY_REPO_URL}/blob/${LIBRARY_BRANCH}/mods/${entry.id}.sitemod.json`;

export interface CommunityListing {
  /** mods the Gallery offers to install */
  installable: LibraryEntry[];
  /** mods that run code: linked to GitHub, never installed from the Gallery */
  runsCode: LibraryEntry[];
  /** built-in mods the library has a newer version of (the library's copy is shown instead) */
  replaces: Set<string>;
  /** library mods hidden because the same or a newer version is built in */
  bundled: number;
}

/**
 * What the Community section lists. A library mod with the id of a built-in
 * mod is shown only when its version is newer (then it replaces the built-in
 * card); otherwise the built-in one is shown and the library copy is hidden.
 */
export function communityListing(
  entries: LibraryEntry[],
  bundled: Pick<Mod, 'id' | 'version'>[],
  compareVersions: (a: string, b: string) => number,
): CommunityListing {
  const byId = new Map(bundled.map((m) => [m.id, m]));
  const out: CommunityListing = { installable: [], runsCode: [], replaces: new Set(), bundled: 0 };
  for (const e of entries) {
    const built = byId.get(e.id);
    if (built && compareVersions(e.version, built.version) <= 0) {
      out.bundled++;
      continue;
    }
    if (e.runsCode) {
      out.runsCode.push(e);
      continue;
    }
    if (built) out.replaces.add(e.id);
    out.installable.push(e);
  }
  return out;
}

export const librarySearchDoc = (e: LibraryEntry): SearchDoc & { entry: LibraryEntry } => ({
  id: e.id,
  name: e.name,
  description: e.description,
  tags: e.tags,
  sites: e.sites,
  text: '',
  entry: e,
});

export type VerifiedLibraryMod = { ok: true; mod: Mod; warnings: string[] } | { ok: false; error: string };

/**
 * Checks a downloaded mod file against its index entry before it may be
 * installed: it must be a valid mod, have the entry's id, match the
 * fingerprint the library's CI computed, and contain no code.
 */
export async function verifyLibraryMod(entry: LibraryEntry, data: unknown): Promise<VerifiedLibraryMod> {
  const r = parseMod(data);
  if (!r.ok) return { ok: false, error: `The library's file for this mod isn't valid: ${r.errors.slice(0, 3).join('; ')}` };
  if (r.mod.id !== entry.id) return { ok: false, error: `The library's file is for a different mod (${r.mod.id}).` };
  if (runsCode(r.mod)) return { ok: false, error: 'This mod runs code, so it can only be imported by hand after reading it on GitHub.' };
  const fp = await fingerprint(r.mod);
  if (fp !== entry.fingerprint) {
    return {
      ok: false,
      error: `The file doesn't match the library's fingerprint (expected ${entry.fingerprint}, got ${fp}). The library may be mid-update: try Refresh in a few minutes.`,
    };
  }
  return { ok: true, mod: r.mod, warnings: r.warnings };
}

// ---------------------------------------------------------------- submitting

/** GitHub refuses very long URLs; above this, the file is downloaded and the upload page opened instead. */
export const MAX_PREFILL_URL = 8000;

/** The file a submission contains: the mod definition only (never inputs or collected data). */
export const submissionJson = (mod: Mod) => `${JSON.stringify(mod, null, 2)}\n`;

export type Submission =
  /** GitHub's new-file page with the JSON filled in */
  | { kind: 'prefill'; url: string }
  /** too long for a URL: download the file, then drop it on the upload page */
  | { kind: 'upload'; url: string }
  /** the library already has this id: edit that file (the JSON goes to the clipboard) */
  | { kind: 'edit'; url: string };

export function submissionFor(mod: Mod, opts: { exists: boolean }): Submission {
  const repo = `${LIBRARY_REPO_URL}`;
  const file = `${mod.id}.sitemod.json`;
  if (opts.exists) return { kind: 'edit', url: `${repo}/edit/${LIBRARY_BRANCH}/mods/${file}` };
  const url = `${repo}/new/${LIBRARY_BRANCH}/mods?filename=${encodeURIComponent(file)}&value=${encodeURIComponent(submissionJson(mod))}`;
  if (url.length <= MAX_PREFILL_URL) return { kind: 'prefill', url };
  return { kind: 'upload', url: `${repo}/upload/${LIBRARY_BRANCH}/mods` };
}
