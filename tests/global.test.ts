import { describe, expect, it } from 'vitest';
import watch from '../mods/global-watch-time.sitemod.json';
import sites from '../mods/global-watch-time-sites.sitemod.json';
import hide from '../mods/global-hide-promotions.sitemod.json';
import { composeReport } from '../src/core/compose';
import { likelyPatchOverlaps } from '../src/core/conflicts';
import { buttonUrl } from '../src/core/patch';
import { resolveLocalList } from '../src/core/resolve';
import { GLOBAL_PATTERN, matchesOrigin } from '../src/core/scope';
import { codeSignature } from '../src/core/scripts';
import { modSearchDoc, searchMods } from '../src/core/search';
import { evaluateDatasets } from '../src/core/transform';
import { assertAllowedUrl, checkMod, isAllowedLink, parseMod } from '../src/core/validate';

function valid(input: unknown) {
  const result = parseMod(input);
  if (!result.ok) throw new Error(result.errors.join(' / '));
  return result.mod;
}

const base = valid(watch);
const addon = valid(sites);
const local = valid({ ...hide, id: 'local', sites: ['https://example.com/*'] });

describe('global mods', () => {
  it('accepts only the explicit all-web pattern or a list of exact HTTPS sites', () => {
    for (const bad of [['<all_urls>'], ['https://*/*'], ['*'], ['https://*.example.com/*'], [GLOBAL_PATTERN, ...local.sites]]) {
      expect(parseMod({ ...hide, sites: bad }).ok).toBe(false);
    }
    for (const origin of ['http://localhost:8080', 'https://sub.example.org']) {
      expect(matchesOrigin(base, origin)).toBe(true);
      expect(matchesOrigin(local, origin)).toBe(false);
    }
    for (const origin of ['null', 'file://', 'chrome://settings', 'chrome-extension://abc', 'ftp://example.com']) {
      expect(matchesOrigin(base, origin)).toBe(false);
    }
  });

  it('keeps reports local and page URLs tied to the current site', () => {
    const origin = 'https://example.com';
    expect(parseMod({ ...watch, sources: { data: { kind: 'captured', match: { urlRegex: '.' }, items: '*', fields: {} } } }).ok).toBe(false);
    expect(parseMod({ ...watch, sources: { data: { kind: 'http', request: { url: '{{origin}}/secret' }, items: '*', fields: {} } } }).ok).toBe(false);
    expect(() => assertAllowedUrl(base, origin, origin)).toThrow();
    expect(isAllowedLink(base, origin)).toBe(false);
    expect(buttonUrl(base, '{{origin}}/help', origin)).toBe(origin + '/help');
    expect(buttonUrl(base, 'https://other.test/', origin)).toBeNull();
    const patches = { run: { type: 'script' as const, label: 'test', code: 'void 0' } };
    expect(codeSignature({ ...local, patches })).not.toBe(codeSignature({ ...local, sites: base.sites, patches }));
  });

  it('uses the same owner and aggregates site totals without storing paths or credentials', () => {
    const report = composeReport(base, [addon]);
    expect(report.problems).toEqual([]);
    expect(report.owners).toEqual({ watch: base.id });
    expect(report.sections.map(s => s.from)).toEqual([base.id, addon.id]);
    const rows = ['https://user:pass@a.test/watch#private', 'http://b.test:81/path', 'https://a.test/?token=foo']
      .map(url => ({ site: resolveLocalList(base.collectors!.watch.fields.site, { url }), seconds: 10 }));
    expect(evaluateDatasets(report.mod, { watch: rows }).datasets.bySite).toEqual([
      { site: 'a.test', seconds: 20 }, { site: 'b.test', seconds: 10 },
    ]);
    expect(checkMod({ ...addon, extends: local.id }, { base: local }).errors.length).toBeGreaterThan(0);
    expect(checkMod({ ...addon, sites: local.sites }, { base }).errors.length).toBeGreaterThan(0);
  });

  it('includes global changes in site search and conflict checks', () => {
    const global = valid(hide);
    const docs = [global, local].map(modSearchDoc);
    expect(searchMods(docs, '', { origin: 'https://other.test' }).map(r => r.doc.id)).toEqual([global.id]);
    expect(likelyPatchOverlaps(global, [local])).toHaveLength(2);
    expect(likelyPatchOverlaps(local, [global])).toHaveLength(2);
  });
});
