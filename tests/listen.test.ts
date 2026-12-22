import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JS module of the companion
import * as text from '../companion/listen-text.mjs';
// @ts-expect-error plain JS module of the companion
import { codexReply, createListener, onceArgs } from '../companion/listen.mjs';
import { parseMod, summarizePermissions } from '@/core/validate';
import { Downsampler } from '@/lib/listen/capture';
import { DEFAULT_LISTEN, normalizePrefs } from '@/lib/storage';
import liveFactCheck from '../mods/global-live-fact-check.sitemod.json';

describe('transcript text', () => {
  it('splits phrases into sentences and restores a dropped question mark', () => {
    expect(text.splitSentences('It is big. How big is it? I forget')).toEqual(['It is big.', 'How big is it?', 'I forget']);
    expect(text.splitSentences('How far away is the moon anyway')).toEqual(['How far away is the moon anyway?']);
    expect(text.splitSentences('What a shot')).toEqual(['What a shot']);
  });

  it('cuts spoken lead-ins, also misheard ones', () => {
    expect(text.tidy('By the way Chad, what is the capital of Australia?')).toBe('What is the capital of Australia?');
    expect(text.tidy('So, light takes eight minutes.')).toBe('Light takes eight minutes.');
    expect(text.tidy('Yeah.')).toBe('Yeah.');
  });

  it('tells English from another language written as English', () => {
    const english = 'So today I want to talk about space. The Milky Way has a lot of stars in it, and I think that is a crazy number for you to have in your head.';
    const german = 'Wassmann Yazid, Zendie emissionen des materiales, das undie herum weld, das Nentman Akritions Scheibe, Eskept also material, das Zernell unchrist';
    expect(text.englishShare(english)).toBeGreaterThan(text.ENGLISH_SHARE);
    expect(text.englishShare(german)).toBeLessThan(text.ENGLISH_SHARE);
  });

  it('recognises the same claim said again', () => {
    expect(text.sameItem('The Milky Way has 13 billion stars.', 'The Milky Way galaxy has 13 billion stars')).toBe(true);
    expect(text.sameItem('The Milky Way has 13 billion stars.', 'The sun is one of billions of stars')).toBe(false);
  });

  it('only takes picks that point at a real line', () => {
    const lines = ['A.', 'The moon is made of rock.'];
    expect(text.parsePicks('Sure! [{"n":2,"kind":"claim","text":"The Moon is made of rock."},{"n":9,"kind":"claim","text":"x"},{"n":1,"kind":"order","text":"x"}]', lines)).toEqual([
      { kind: 'claim', text: 'The Moon is made of rock.', said: lines[1] },
    ]);
    expect(text.parsePicks('[]', lines)).toEqual([]);
    expect(text.parsePicks('I cannot help', lines)).toBeNull();
  });

  it('combines the decision model answers in code', () => {
    const n = (noul: number) => ({ noul });
    const answers = { fact0: n(0.9), own0: n(0.1), ask0: n(0), fact1: n(0.9), own1: n(0.8), ask1: n(0), fact2: n(0.2), own2: n(0), ask2: n(0.9) };
    expect(text.jevPicks(answers, ['a fact here', 'my own life', 'a question?']).map((p: any) => p.kind)).toEqual(['claim', 'question']);
    expect(() => text.jevPicks({}, ['x'])).toThrow();
  });

  it('asks a local decision model one question per sentence', () => {
    const lines = ['The moon is made of rock.', 'What year did it land?', 'Wow, nice.', 'I love this song so much.'];
    const r = text.decisionRequest(lines, ['Earlier.']);
    expect(Object.keys(r.questions)).toEqual(['fact0', 'ask1', 'fact3']);
    const answers = { fact0: { noul: 0.95 }, ask1: { noul: 0.9 }, fact3: { noul: 0.05 } };
    expect(text.decisionPicks(answers, lines).map((p: any) => [p.kind, p.said])).toEqual([['claim', lines[0]], ['question', lines[1]]]);
    expect(() => text.decisionPicks({}, lines)).toThrow();
  });

  it('local detector: questions by wording, claims by the model', () => {
    const lines = ['What year did the first iPhone come out?', 'Can you guys hear me okay?', 'The sun is a star like others.', 'Wow, nice one.'];
    expect(text.localPicks([0, 0, 0.9, 0.9], lines).map((p: any) => p.said)).toEqual([lines[0], lines[2]]);
  });

  it('reads answers strictly and only links to web addresses', () => {
    expect(text.parseCheck('claim', '```json\n{"verdict":"False","answer":"100 to 400 billion.","source":"https://nasa.gov/x"}\n```')).toEqual({ verdict: 'false', answer: '100 to 400 billion.', source: 'https://nasa.gov/x' });
    expect(text.parseCheck('question', '{"answer":"Canberra","source":"javascript:alert(1)"}').source).toBe('');
    expect(() => text.parseCheck('claim', '{"verdict":"maybe","answer":"x"}')).toThrow();
    expect(() => text.parseCheck('question', 'no')).toThrow();
  });
});

describe('calls to the CLIs', () => {
  it('give no tools beyond web search and leave out personal settings', () => {
    const pick = onceArgs({ agent: 'claude', model: 'claude-haiku-5-5', effort: 'low', web: false, systemFile: 's.txt' });
    expect(pick[pick.indexOf('--tools') + 1]).toBe('');
    expect(pick[pick.indexOf('--setting-sources') + 1]).toBe('');
    expect(pick).not.toContain('--allowedTools');
    const check = onceArgs({ agent: 'claude', web: true, systemFile: 's.txt' });
    expect(check[check.indexOf('--tools') + 1]).toBe('WebSearch');
    expect(onceArgs({ agent: 'codex', web: false })).toContain("web_search='disabled'");
    expect(() => onceArgs({ agent: 'claude', model: 'x & calc', systemFile: 's' })).toThrow();
    expect(() => onceArgs({ agent: 'rm' })).toThrow();
  });
  it('reads the last Codex message and its errors', () => {
    expect(codexReply('{"type":"item.completed","item":{"type":"agent_message","text":"[]"}}\nnoise')).toBe('[]');
    expect(() => codexReply('{"type":"turn.failed","error":{"message":"limit"}}')).toThrow('limit');
  });
});

describe('listener', () => {
  let sent: any[];
  let phrases: string[];
  let ask: ReturnType<typeof vi.fn>;
  let listener: any;
  const events = (id: string, event: string) => sent.filter((m) => m.id === id && m.event === event);
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const say = async (id: string, phrase: string) => {
    phrases = [phrase];
    listener.handle({ type: 'listenAudio', id, pcm: 'AAA=' });
    await settle();
  };
  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    phrases = [];
    ask = vi.fn(async ({ prompt }: any) => (/Milky/.test(prompt) ? '[{"n":1,"kind":"claim","text":"The Milky Way has 13 billion stars."}]' : '[]'));
    const worker = { start: async () => ({}), request: async (m: any) => (m.kind === 'phraseFeed' ? { phrases: phrases.splice(0) } : {}) };
    listener = createListener({ send: (m: any) => sent.push(m), shellArgs: (a: any) => a, kill: vi.fn(), workdir: '.', worker, ask });
  });
  afterEach(() => vi.useRealTimers());
  const options = { detector: 'claude', everySeconds: 20 };

  it('keeps two videos apart', async () => {
    listener.handle({ type: 'listenStart', id: 'a', options });
    listener.handle({ type: 'listenStart', id: 'b', options });
    await settle();
    await say('a', 'The Milky Way has 13 billion stars.');
    await say('b', 'I had pizza for dinner today.');
    await vi.advanceTimersByTimeAsync(21_000);
    expect(events('a', 'items')).toHaveLength(1);
    expect(events('b', 'items')).toHaveLength(0);
    for (const [c] of ask.mock.calls as any) expect(/Milky/.test(c.prompt) && /pizza/.test(c.prompt)).toBe(false);
  });

  it('batches, and shows a repeated claim once', async () => {
    listener.handle({ type: 'listenStart', id: 'a', options });
    await settle();
    await say('a', 'The Milky Way has 13 billion stars.');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(ask).toHaveBeenCalledTimes(1);
    await say('a', 'The Milky Way has 13 billion stars.');
    await vi.advanceTimersByTimeAsync(21_000);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(events('a', 'items')).toHaveLength(1);
  });

  it('asks nothing after it stops, or while the speech is not English', async () => {
    listener.handle({ type: 'listenStart', id: 'a', options });
    await settle();
    await say('a', 'Wassmann Yazid Zendie emissionen des materiales das undie herum weld '.repeat(12));
    expect(events('a', 'language').at(-1).english).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    listener.handle({ type: 'listenStart', id: 'b', options });
    await settle();
    await say('b', 'The Milky Way has 13 billion stars.');
    listener.handle({ type: 'listenStop', id: 'b' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ask).not.toHaveBeenCalled();
  });

  it('says when the detector fails and slows down, then clears the message', async () => {
    ask.mockRejectedValueOnce(new Error('limit reached'));
    listener.handle({ type: 'listenStart', id: 'a', options });
    await settle();
    await say('a', 'The Milky Way has 13 billion stars.');
    await vi.advanceTimersByTimeAsync(20_500);
    expect(events('a', 'problem').at(-1).message).toBe('limit reached');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(events('a', 'problem').at(-1).message).toBe('');
    expect(events('a', 'items')).toHaveLength(1);
  });

  it('gives the local decision model small batches', async () => {
    const sizes: number[] = [];
    const decide = async (r: any) => {
      const ids = Object.keys(r.questions);
      sizes.push(ids.length);
      return Object.fromEntries(ids.map((id) => [id, { noul: 0.1 }]));
    };
    const worker = { start: async () => ({}), request: async (m: any) => (m.kind === 'phraseFeed' ? { phrases: phrases.splice(0) } : {}) };
    listener = createListener({ send: (m: any) => sent.push(m), shellArgs: (a: any) => a, kill: vi.fn(), workdir: '.', worker, ask, decide });
    listener.handle({ type: 'listenStart', id: 'a', options: { detector: 'decision' } });
    await settle();
    await say('a', Array.from({ length: 14 }, (_, i) => `This is the sentence number ${i} about the moon.`).join(' '));
    await vi.advanceTimersByTimeAsync(100);
    expect(sizes).toEqual([6, 6, 2]);
    expect(ask).not.toHaveBeenCalled();
  });

  it('answers checks, and reports unusable replies', async () => {
    ask.mockResolvedValueOnce('{"verdict":"false","answer":"100 to 400 billion.","source":""}').mockResolvedValueOnce('hm');
    listener.handle({ type: 'listenCheck', id: 'x', kind: 'claim', text: 't', agent: 'claude' });
    listener.handle({ type: 'listenCheck', id: 'y', kind: 'claim', text: 't', agent: 'claude' });
    await settle();
    expect(sent.find((m) => m.id === 'x')).toMatchObject({ type: 'listenAnswer', ok: true, verdict: 'false' });
    expect(sent.find((m) => m.id === 'y')).toMatchObject({ type: 'listenAnswer', ok: false });
  });
});

describe('extension side', () => {
  it('brings any sample rate to 16 kHz mono', () => {
    for (const rate of [16000, 44100, 48000, 192000]) {
      const d = new Downsampler(rate);
      const out: number[] = [];
      const left = new Float32Array(rate / 100).fill(0.5);
      const right = new Float32Array(rate / 100).fill(-0.1);
      for (let i = 0; i < 100; i++) d.push([left, right], (v) => out.push(v));
      expect(Math.abs(out.length - 16000)).toBeLessThanOrEqual(1);
      expect(out[100]).toBeCloseTo(0.2, 5);
    }
  });

  it('keeps settings valid', () => {
    expect(normalizePrefs({}).listen).toEqual(DEFAULT_LISTEN);
    const l = normalizePrefs({ listen: { ...DEFAULT_LISTEN, detector: 'x' as never, everySeconds: 1, cardSeconds: 0, pickModel: { claude: 'a b', codex: 'gpt-6-luna' } } }).listen;
    expect(l).toMatchObject({ detector: 'claude', everySeconds: 10, cardSeconds: 0, pickModel: { claude: null, codex: 'gpt-6-luna' } });
  });

  it('the mod is valid and says what it does', () => {
    const r = parseMod(liveFactCheck);
    expect(r.ok).toBe(true);
    if (r.ok) expect(summarizePermissions(r.mod).changes[0].what).toMatch(/turned into text on this computer/);
  });
});
