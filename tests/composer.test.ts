import { describe, expect, it } from 'vitest';
import { formatDuration, historyStep, type HistoryNav } from '../src/entrypoints/sidepanel/util';

describe('formatDuration', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(8_900)).toBe('8s');
    expect(formatDuration(64_000)).toBe('1m 04s');
    expect(formatDuration(3_720_000)).toBe('1h 02m');
    expect(formatDuration(-5)).toBe('0s');
  });
});

describe('prompt history', () => {
  const history = ['first', 'second', 'third'];

  it('walks up from an empty box and back down to the draft', () => {
    let nav: HistoryNav = null;
    let input = '';
    const press = (dir: 'up' | 'down') => {
      const s = historyStep(history, nav, input, dir);
      if (s) ({ nav, input } = s);
      return s;
    };
    expect(press('up')?.input).toBe('third');
    expect(press('up')?.input).toBe('second');
    expect(press('up')?.input).toBe('first');
    expect(press('up')).toBeNull(); // oldest: the key does nothing special
    expect(input).toBe('first');
    expect(press('down')?.input).toBe('second');
    expect(press('down')?.input).toBe('third');
    expect(press('down')).toEqual({ nav: null, input: '' });
    expect(press('down')).toBeNull(); // not browsing any more
  });

  it("leaves a typed draft alone", () => {
    expect(historyStep(history, null, 'half a thought', 'up')).toBeNull();
    expect(historyStep(history, null, '', 'down')).toBeNull();
    expect(historyStep([], null, '', 'up')).toBeNull();
  });

  it('brings back the draft it started from', () => {
    const s = historyStep(history, null, '   ', 'up')!;
    expect(s.nav).toEqual({ index: 2, draft: '   ' });
    expect(historyStep(history, s.nav, s.input, 'down')).toEqual({ nav: null, input: '   ' });
  });
});

describe('handoff and questions', async () => {
  const { transcriptOf, buildChatPrompt } = await import('../src/core/learn');
  const { parseQuestion, toolsForMode } = await import('../src/lib/agentTools');

  it('keeps the newest messages and skips errors', () => {
    const msgs = [
      { role: 'user', text: 'old question' },
      { role: 'assistant', text: 'x'.repeat(3000) },
      { role: 'error', text: 'usage limit' },
      { role: 'user', text: 'latest' },
    ];
    const t = transcriptOf(msgs, 1540, 1500); // fits the two newest (1527 chars), not the oldest
    expect(t).not.toContain('usage limit');
    expect(t.endsWith('User: latest')).toBe(true);
    expect(t).toContain('[…]');
    expect(t).not.toContain('old question'); // over the budget
  });

  it('tells a new agent about the earlier chat and ask_user', () => {
    const base = { site: 'https://x.com', agentName: 'Codex', formatDoc: '', designDoc: '', exampleMod: '{}', recording: null, page: null, installed: [], available: [] };
    const p = buildChatPrompt({ ...base, tools: 'none', askUser: true, earlier: 'User: hi' }, 'go on');
    expect(p).toContain('# Earlier in this chat');
    expect(p).toContain('Your only tools are ask_user and the extension tools');
    expect(buildChatPrompt({ ...base, tools: 'act' }, 'x')).not.toContain('ask_user');
  });

  it('offers ask_user in every mode', () => {
    expect(toolsForMode('off').map((t) => t.name)).toEqual(['list_mods', 'get_mod', 'extension_info', 'ask_user']);
    expect(toolsForMode('read').map((t) => t.name)).toContain('ask_user');
    expect(toolsForMode('read').map((t) => t.name)).not.toContain('click');
  });

  it('cleans up questions', () => {
    expect(parseQuestion({ question: '  ' })).toBeNull();
    expect(parseQuestion({ question: 'Which?', options: ['A', 'a', '', 3, 'B'], multiple: true })).toEqual({ question: 'Which?', options: ['A', 'B'], multiple: true });
    expect(parseQuestion({ question: 'Name?', multiple: true })).toEqual({ question: 'Name?', options: [], multiple: false });
  });
});

describe('plans', async () => {
  const { buildChatPrompt } = await import('../src/core/learn');
  const { parsePlan, toolsForMode } = await import('../src/lib/agentTools');

  it('offers update_plan only with browser tools', () => {
    expect(toolsForMode('off').map((t) => t.name)).not.toContain('update_plan');
    expect(toolsForMode('read').map((t) => t.name)).toContain('update_plan');
    expect(toolsForMode('auto').map((t) => t.name)).toContain('update_plan');
  });

  it('reads update_plan steps', () => {
    expect(parsePlan({})).toBeNull();
    expect(parsePlan({ steps: [{ step: '  ', status: 'pending' }] })).toBeNull();
    expect(
      parsePlan({
        steps: [
          { step: 'Read the page', status: 'completed' },
          { step: 'Find   the feed', status: 'in_progress' },
          { step: 'Test the mod', status: 'in_progress' },
          'junk',
        ],
      }),
    ).toEqual([
      { text: 'Read the page', status: 'done' },
      { text: 'Find the feed', status: 'active' },
      { text: 'Test the mod', status: 'pending' }, // one active step at most
    ]);
  });

  it("marks the first unfinished step active, and reads Codex's todo items", () => {
    expect(parsePlan({ items: [{ text: 'A', completed: true }, { text: 'B', completed: false }, { text: 'C', completed: false }] })).toEqual([
      { text: 'A', status: 'done' },
      { text: 'B', status: 'active' },
      { text: 'C', status: 'pending' },
    ]);
    expect(parsePlan({ items: [{ text: 'A', completed: true }] })).toEqual([{ text: 'A', status: 'done' }]);
    expect(parsePlan({ steps: Array.from({ length: 20 }, (_, i) => ({ step: `s${i}`, status: 'pending' })) })).toHaveLength(12);
  });

  it('tells the agent to plan only when it has browser tools', () => {
    const base = { site: 'https://x.com', agentName: 'Codex', formatDoc: '', designDoc: '', exampleMod: '{}', recording: null, page: null, installed: [], available: [] };
    expect(buildChatPrompt({ ...base, tools: 'act', askUser: true }, 'x')).toContain('update_plan');
    expect(buildChatPrompt({ ...base, tools: 'none', askUser: true }, 'x')).not.toContain('update_plan');
    expect(buildChatPrompt({ ...base, tools: 'act' }, 'x')).not.toContain('update_plan');
  });
});
