import { describe, expect, it, vi } from 'vitest';
import uptimeMod from '../mods/twitch-uptime-title.sitemod.json';
import tweaksMod from '../mods/twitch-ui-tweaks.sitemod.json';
import { likelyPatchOverlaps, patchSelectors } from '../src/core/conflicts';
import type { Mod, ScriptPatch } from '../src/core/schema';
import {
  codeHash,
  codeSignature,
  diffHunks,
  lineDiff,
  runsCode,
  scriptChanges,
  scriptPatches,
  userScriptId,
  wrapScript,
} from '../src/core/scripts';
import { describePatch, parseMod, summarizePermissions } from '../src/core/validate';
import { normalizePrefs } from '../src/lib/storage';

function parsed(json: unknown): Mod {
  const r = parseMod(json);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.mod;
}

const uptime = parsed(uptimeMod);
const tweaks = parsed(tweaksMod);

function withScript(code: string, extra: Partial<ScriptPatch> = {}): Mod {
  return {
    ...uptime,
    patches: { uptimeTitle: { ...(uptime.patches!.uptimeTitle as ScriptPatch), code, ...extra } },
  };
}

describe('script patches in the format', () => {
  it('parses a mod with a script and warns that it runs code', () => {
    const r = parseMod(uptimeMod);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.warnings.join()).toMatch(/runs code/);
    expect(runsCode(uptime)).toBe(true);
    expect(runsCode(tweaks)).toBe(false);
  });

  it('rejects unknown fields, empty code and bad worlds', () => {
    const base = structuredClone(uptimeMod) as any;
    base.patches.uptimeTitle.code = '';
    expect(parseMod(base).ok).toBe(false);
    const world = structuredClone(uptimeMod) as any;
    world.patches.uptimeTitle.world = 'MAIN';
    expect(parseMod(world).ok).toBe(false);
    const extra = structuredClone(uptimeMod) as any;
    extra.patches.uptimeTitle.src = 'https://evil.example/x.js';
    expect(parseMod(extra).ok).toBe(false);
  });

  it('describes the script in the permission summary', () => {
    const p = uptime.patches!.uptimeTitle;
    expect(describePatch(p)).toMatch(/runs its own JavaScript \(\d+ lines\)/);
    expect(describePatch({ ...(p as ScriptPatch), world: 'page' })).toMatch(/page's own scripts/);
    expect(summarizePermissions(uptime).changes[0].what).toMatch(/JavaScript/);
  });

  it('takes no part in selector conflicts', () => {
    expect(patchSelectors(uptime.patches!.uptimeTitle)).toEqual([]);
    expect(likelyPatchOverlaps(uptime, [tweaks])).toEqual([]);
  });

  it('is off by default in prefs, and only true turns it on', () => {
    expect(normalizePrefs(undefined).allowScripts).toBe(false);
    expect(normalizePrefs({ allowScripts: 'yes' as any }).allowScripts).toBe(false);
    expect(normalizePrefs({ allowScripts: true }).allowScripts).toBe(true);
  });
});

describe('approval hash', () => {
  it('is empty for mods without code and stable otherwise', async () => {
    expect(codeSignature(tweaks)).toBe('');
    expect(await codeHash(tweaks)).toBe('');
    const h = await codeHash(uptime);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await codeHash(structuredClone(uptime))).toBe(h);
  });

  it('ignores name, description and version, but not code, sites, world, timing or urlRegex', async () => {
    const h = await codeHash(uptime);
    expect(await codeHash({ ...uptime, name: 'Other', description: 'x', version: '9.9.9' } as Mod)).toBe(h);
    expect(await codeHash(withScript('alert(1)'))).not.toBe(h);
    expect(await codeHash({ ...uptime, sites: ['https://www.twitch.tv/*', 'https://m.twitch.tv/*'] })).not.toBe(h);
    expect(await codeHash(withScript((uptime.patches!.uptimeTitle as ScriptPatch).code, { world: 'page' }))).not.toBe(h);
    expect(await codeHash(withScript((uptime.patches!.uptimeTitle as ScriptPatch).code, { runAt: 'start' }))).not.toBe(h);
    expect(await codeHash(withScript((uptime.patches!.uptimeTitle as ScriptPatch).code, { urlRegex: '^https://www\\.twitch\\.tv/x' }))).not.toBe(h);
  });
});

describe('reviewing changes', () => {
  it('lists added, changed, unchanged and removed scripts', () => {
    expect(scriptChanges(undefined, uptime).map((c) => c.status)).toEqual(['added']);
    expect(scriptChanges(uptime, uptime).map((c) => c.status)).toEqual(['same']);
    expect(scriptChanges(uptime, withScript('x()')).map((c) => c.status)).toEqual(['changed']);
    const moved = scriptChanges(uptime, withScript((uptime.patches!.uptimeTitle as ScriptPatch).code, { world: 'page' }));
    expect(moved[0]).toMatchObject({ status: 'changed', settingsChanged: true });
    expect(scriptChanges(uptime, tweaks).map((c) => c.status)).toEqual(['removed']);
  });

  it('diffs lines', () => {
    const d = lineDiff('a\nb\nc\nd', 'a\nB\nc\nd\ne');
    expect(d.map((l) => l.op + l.text)).toEqual([' a', '-b', '+B', ' c', ' d', '+e']);
    expect(lineDiff('same', 'same')).toEqual([{ op: ' ', text: 'same' }]);
  });

  it('folds unchanged lines into gaps', () => {
    const before = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
    const after = before.replace('line 15', 'line fifteen');
    const h = diffHunks(lineDiff(before, after), 2);
    expect(h[0]).toEqual({ op: 'gap', count: 13 });
    expect(h.filter((x) => x.op === '+')).toEqual([{ op: '+', text: 'line fifteen' }]);
    expect(h.at(-1)).toEqual({ op: 'gap', count: 12 });
  });
});

describe('registered code', () => {
  const run = (code: string, href: string, globals: Record<string, unknown> = {}) => {
    const names = ['location', ...Object.keys(globals)];
    // eslint-disable-next-line no-new-func
    return new Function(...names, code)({ href }, ...Object.values(globals));
  };

  it('ids are safe for chrome.userScripts', () => {
    expect(userScriptId('twitch-uptime-title', 'uptimeTitle')).toBe('sm-us-twitch-uptime-title--uptimeTitle');
    expect(scriptPatches(uptime).map(([id]) => id)).toEqual(['uptimeTitle']);
  });

  it('runs only where urlRegex allows, labels errors and exposes its ids', () => {
    const seen: unknown[] = [];
    const p: ScriptPatch = { type: 'script', label: 'Test', code: 'seen.push(sitemod.patch); throw new Error("boom")', urlRegex: '^https://www\\.twitch\\.tv/videos/' };
    const code = wrapScript(uptime, 'p1', p);
    const console = { error: vi.fn() };
    run(code, 'https://www.twitch.tv/chess', { seen, console });
    expect(seen).toEqual([]);
    run(code, 'https://www.twitch.tv/videos/1', { seen, console });
    expect(seen).toEqual(['p1']);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Twitch: stream uptime in the tab title / Test'), expect.any(Error));
  });

  it('the example mod puts the uptime in front of the title, once', () => {
    const p = uptime.patches!.uptimeTitle as ScriptPatch;
    let uptimeText: string | null = '4:49:51';
    const document = {
      title: 'Chess - Twitch',
      querySelector: (s: string) => (s.includes('live-time') && uptimeText ? { textContent: ` ${uptimeText} ` } : null),
    };
    const ticks: (() => void)[] = [];
    run(wrapScript(uptime, 'uptimeTitle', p), 'https://www.twitch.tv/chess', { document, setInterval: (fn: () => void) => ticks.push(fn), console });
    expect(document.title).toBe('4:49:51 · Chess - Twitch');
    uptimeText = '4:49:52';
    ticks[0]();
    expect(document.title).toBe('4:49:52 · Chess - Twitch');
    uptimeText = null; // left for a page that isn't live
    document.title = '4:49:52 · Browse - Twitch';
    ticks[0]();
    expect(document.title).toBe('Browse - Twitch');
  });
});
