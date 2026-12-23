import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { designHints } from '@/core/designHints';
import { axisLabels } from '@/core/format';
import { buildChatPrompt, buildLearnPrompt } from '@/core/learn';
import { modIcons, type Mod } from '@/core/schema';
import { parseMod } from '@/core/validate';
import { testMod } from '@/lib/modTest';
import { starterMods } from '@/lib/starters';

const doc = (name: string) => readFileSync(`docs/${name}`, 'utf8').replace(/\r\n/g, '\n');
const design = doc('mod-design.md');

/** the guide's own example, completed into a whole mod */
function example(): Record<string, any> {
  const part = JSON.parse(`{${/```jsonc\n([\s\S]*?)```/.exec(design)![1]}}`);
  return {
    format: 'sitemod/1', id: 'example-reading', name: 'Example: what you read', description: 'Topics you read about.', version: '0.1.0', sites: ['https://example.com/*'], ...part,
    collectors: { read: { label: 'Reading', description: 'Counts reading time.', urlRegex: '^https://example\\.com/', everySeconds: 30, when: { visible: true }, fields: { topic: { from: 'dom', selector: 'h1' } }, require: ['topic'] } },
    sources: { reads: { kind: 'collected', collector: 'read' } },
    datasets: {
      byArticle: { from: 'reads', pipeline: [{ op: 'dedupe', by: 'topic' }] },
      topTopics: { from: 'reads', pipeline: [{ op: 'groupBy', by: 'topic', agg: { seconds: { fn: 'sum', field: 'seconds' } } }, { op: 'sort', by: 'seconds', dir: 'desc' }, { op: 'limit', n: 10 }] },
      perDay: { from: 'reads', pipeline: [{ op: 'derive', field: 'day', of: 'ts', fn: 'date' }, { op: 'groupBy', by: 'day', agg: { seconds: { fn: 'sum', field: 'seconds' } } }] },
    },
  };
}

describe('how mods look in the extension', () => {
  it('the guide names every icon, and its example is valid and follows it', () => {
    for (const icon of modIcons) expect(design, icon).toContain(`\`${icon}\``);
    const r = parseMod(example());
    expect(r.ok ? [] : r.errors).toEqual([]);
    expect(designHints((r as { mod: Mod }).mod)).toEqual([]);
  });

  it('notices what does not fit', () => {
    const m = example();
    delete m.icon;
    m.name = '🚀 Super Reading Tool';
    delete m.view.title;
    const [numbers, most, when] = m.view.sections;
    delete most.widgets[0].empty;
    most.widgets[0].title = 'Most read';
    delete when.title;
    m.datasets.topTopics.pipeline.pop();
    m.view.sections = [most, numbers, when];
    const hints = designHints((parseMod(m) as { mod: Mod }).mod).join('\n');
    for (const re of [/"icon"/, /what it does/, /emoji/, /view a "title"/, /to the top/, /repeats|empty/, /"limit"/, /Section 3 needs/, /no "empty" text/]) expect(hints).toMatch(re);
  });

  it('leaves mods that only change a page, and the gallery, mostly alone', () => {
    const page = starterMods.filter((m) => !m.view);
    expect(page.length).toBeGreaterThan(8);
    expect(page.flatMap((m) => designHints(m)).length).toBeLessThanOrEqual(1);
    for (const m of starterMods) expect(designHints(m).length, m.id).toBeLessThanOrEqual(4);
  });

  it('reaches the AI: in the first message and in test_mod', async () => {
    const c = { site: 'https://example.com', agentName: 'Claude', formatDoc: 'FORMAT', designDoc: design, exampleMod: '{}', recording: null, page: null, installed: [], available: [] };
    const chat = buildChatPrompt(c, 'hi');
    expect(chat).toContain('# How a mod looks in Page Remix');
    expect(chat).toMatch(/unless the user asks for something else/);
    expect(buildLearnPrompt({ goal: 'g', recording: { site: 'https://example.com', endpoints: [] } as any, formatDoc: 'F', designDoc: design, exampleMod: '{}', agentName: 'x' })).toContain('# How a mod looks in Page Remix');
    const m = example();
    delete m.icon;
    const run = (mod: unknown) => testMod({ tabUrl: 'https://other.com/', installed: {}, ops: {} as any, run: async () => null as any, entries: async () => [] }, mod);
    expect((await run(m)).text).toMatch(/How it looks in the extension[\s\S]*"icon"/);
    expect((await run(example())).text).not.toMatch(/How it looks/);
  });

  it('the skill carries the same guides (else: node scripts/sync-skill.mjs)', () => {
    for (const name of ['mod-format.md', 'mod-design.md']) expect(readFileSync(`skills/page-remix-mods/references/${name}`, 'utf8').replace(/\r\n/g, '\n')).toBe(doc(name));
  });
});

describe('labels under column charts', () => {
  it('shortens dates and shows only as many as fit', () => {
    const days = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
    const shown = axisLabels(days, 'date').filter(Boolean);
    expect(shown.length).toBeGreaterThanOrEqual(3);
    expect(shown.join('').length * 5.6 + shown.length * 8).toBeLessThanOrEqual(290);
    expect(shown[0]).not.toContain('2026');
    expect(axisLabels(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(axisLabels([])).toEqual([]);
  });
});
