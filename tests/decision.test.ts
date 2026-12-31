import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JS module of the companion
import { createListener } from '../companion/listen.mjs';
// @ts-expect-error plain JS module of the companion
import { decisionPicks, decisionRequest } from '../companion/listen-text.mjs';
import { companionOptions } from '@/lib/listen/background';
import { DEFAULT_LISTEN, normalizePrefs } from '@/lib/storage';

/** Answers with what it was asked, so mixed-up or garbled answers show. */
const WORKER = `
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
if (process.argv[2] === 'busy') { out({ event: 'error', message: 'Another model is running.' }); process.exit(1); }
console.log('not JSON');
out({ event: 'ready' });
let left = '';
process.stdin.on('data', (d) => {
  if (d.some((b) => b > 126)) out({ event: 'error', message: 'not ASCII' });
  const lines = (left + d).split('\\n');
  left = lines.pop();
  for (const l of lines) {
    const r = JSON.parse(l);
    if (r.state === 'bad') out({ event: 'error', message: 'Too long.' });
    else if (r.state === 'die') process.exit(1);
    else setTimeout(() => out({ event: 'result', result: { answers: { q: r.state } } }), r.state === 'slow' ? 80 : 0);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

describe('a worker as the local decision model', () => {
  let dir: string;
  let d: any;
  const config = (more: object = {}) =>
    writeFileSync(path.join(dir, 'worker.json'), JSON.stringify({ name: 'Test model', command: [process.execPath, path.join(dir, 'worker.cjs')], cwd: dir, ...more }));
  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'page-remix-decision-'));
    writeFileSync(path.join(dir, 'worker.cjs'), WORKER);
    vi.stubEnv('PAGE_REMIX_DECISION_DIR', dir);
    vi.resetModules();
    // @ts-expect-error plain JS module of the companion
    d = await import('../companion/decision.mjs');
  });
  afterEach(async () => {
    d.stopDecision();
    vi.unstubAllEnvs();
    await new Promise((ok) => setTimeout(ok, 100)); // Windows keeps the folder of a running program
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('is used only when everything it names is there', () => {
    expect(d.decisionInfo()).toBeNull();
    config();
    expect(d.decisionInfo()).toEqual({ name: 'Test model', preferred: false });
    config({ preferred: true, claimCutoff: 0.6 });
    expect(d.decisionInfo()).toEqual({ name: 'Test model', preferred: true, claimCutoff: 0.6 });
    config({ needs: [path.join(dir, 'weights.gguf')] });
    expect(d.decisionInfo()).toBeNull();
    writeFileSync(path.join(dir, 'worker.json'), '{');
    expect(d.decisionInfo()).toBeNull();
  });

  it('gives each request its own answer, survives a refused one and starts again after a crash', async () => {
    config();
    expect(await Promise.all(['slow', 'café “π” 😀', 'c'].map((state) => d.askDecision({ state })))).toEqual([{ q: 'slow' }, { q: 'café “π” 😀' }, { q: 'c' }]);
    await expect(d.askDecision({ state: 'bad' })).rejects.toThrow('Too long.');
    expect(await d.askDecision({ state: 'on' })).toEqual({ q: 'on' });
    await expect(d.askDecision({ state: 'die' })).rejects.toThrow(/stopped/);
    expect(await d.askDecision({ state: 'again' })).toEqual({ q: 'again' });
  });

  it('says why it could not start', async () => {
    config({ command: [process.execPath, path.join(dir, 'worker.cjs'), 'busy'] });
    await expect(d.askDecision({ state: 'x' })).rejects.toThrow('Another model is running.');
  });
});

describe('which detector is used', () => {
  async function used(options: object, info: object | null) {
    const asked: string[] = [];
    const phrases = ['The Milky Way has 13 billion stars.'];
    const listener = createListener({
      send: () => {}, shellArgs: (a: any) => a, kill: vi.fn(), workdir: '.',
      worker: { start: async () => ({}), request: async (m: any) => (m.kind === 'phraseFeed' ? { phrases: phrases.splice(0) } : {}) },
      ask: async (o: any) => (asked.push(o.agent), '[]'),
      decide: async () => (asked.push('decision'), { fact0: { noul: 0 } }),
      decision: () => info,
      warm: async () => {},
    });
    listener.handle({ type: 'listenStart', id: 'a', options: { everySeconds: 5, ...options } });
    listener.handle({ type: 'listenAudio', id: 'a', pcm: '' });
    await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 7000 });
    listener.handle({ type: 'listenStop', id: 'a' });
    return asked[0];
  }
  const preferred = { name: 'x', preferred: true };

  it('a preferred local model replaces only a detector nobody picked', async () => {
    expect(await used({ detector: 'claude', chosen: false }, preferred)).toBe('decision');
    const others = await Promise.all([
      used({ detector: 'claude', chosen: true }, preferred),
      used({ detector: 'claude' }, preferred), // an older extension doesn't say
      used({ detector: 'claude', chosen: false }, { name: 'x', preferred: false }),
      used({ detector: 'claude', chosen: false }, null),
    ]);
    expect(others).toEqual(['claude', 'claude', 'claude', 'claude']);
  }, 15_000);

  it('settings saved by older versions keep a detector that was picked', () => {
    const { detectorChosen, ...old } = DEFAULT_LISTEN;
    expect(detectorChosen).toBe(false);
    const read = (l: object) => normalizePrefs({ listen: { ...old, ...l } as never }).listen;
    expect(read({}).detectorChosen).toBe(false);
    expect(read({ detector: 'jev' })).toMatchObject({ detector: 'jev', detectorChosen: true });
    expect(read({ detector: 'claude', detectorChosen: true }).detectorChosen).toBe(true);
    expect(companionOptions(read({ detector: 'jev' }))).toMatchObject({ detector: 'jev', chosen: true });
  });
});

const CLAIM = 'The Milky Way has 13 billion stars.';
const OTHER = 'Mount Everest is 8849 metres tall.';
const QUESTION = 'What is the capital of Australia?';

describe('what the local decision model is asked', () => {
  const lines = [CLAIM, QUESTION, 'Wow, nice.', CLAIM, OTHER, QUESTION];
  const n = (noul: number) => ({ noul });

  it('asks once about a sentence said twice, with the whole transcript in order', () => {
    const r = decisionRequest(lines, ['Earlier.']);
    expect(Object.keys(r.questions)).toEqual(['fact0', 'ask1', 'fact4']);
    expect(r.questions.fact0.instructions).toContain(JSON.stringify(CLAIM));
    expect(r.state).toEqual({ video_transcript: ['Earlier.', ...lines].join(' ') });
    // only the very same text: another spelling could get another answer
    expect(Object.keys(decisionRequest([CLAIM, CLAIM.toLowerCase(), `${CLAIM.slice(0, -1)}!`]).questions)).toHaveLength(3);
  });

  it('gives the answer to every place it was said', () => {
    const picks = decisionPicks({ fact0: n(0.95), ask1: n(0.9), fact4: n(0.1) }, lines);
    expect(picks.map((p: any) => [p.kind, p.said])).toEqual([['claim', CLAIM], ['question', QUESTION], ['claim', CLAIM], ['question', QUESTION]]);
  });

  it('leaves out a kind that is off, but not from the transcript', () => {
    const state = decisionRequest(lines).state;
    const claims = decisionRequest(lines, [], { claims: true, questions: false });
    const questions = decisionRequest(lines, [], { claims: false, questions: true });
    expect([claims, questions].map((r) => Object.keys(r.questions))).toEqual([['fact0', 'fact4'], ['ask1']]);
    expect([claims.state, questions.state]).toEqual([state, state]);
    expect(decisionRequest(lines, [], { claims: false, questions: false }).questions).toEqual({});
  });

  it('needs every answer of the kinds that are on, and no others', () => {
    const claims = { claims: true, questions: false };
    expect(decisionPicks({ fact0: n(0.95), fact4: n(0) }, lines, undefined, claims)).toHaveLength(2);
    expect(() => decisionPicks({ fact0: n(0.95) }, lines, undefined, claims)).toThrow(/incomplete/);
    expect(() => decisionPicks({ fact0: n(0.95), fact4: n(0) }, lines)).toThrow(/incomplete/);
  });
});

describe('listening with the local decision model', () => {
  let sent: any[];
  let phrases: string[];
  let requests: string[][];
  let states: string[];
  let decide: ReturnType<typeof vi.fn>;
  let warm: ReturnType<typeof vi.fn>;
  let listener: any;
  /** answers waiting to be given, when `hold` is on */
  let hold: boolean;
  let release: (() => void)[];
  const yes = (r: any) => Object.fromEntries(Object.keys(r.questions).map((id) => [id, { noul: 0.99 }]));
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const set = (type: string, options: object) => listener.handle({ type, id: 'a', options: { detector: 'decision', ...options } });
  const say = async (...said: string[]) => {
    phrases = [said.join(' ')];
    listener.handle({ type: 'listenAudio', id: 'a', pcm: '' });
    await vi.advanceTimersByTimeAsync(10);
  };
  const shown = () => sent.filter((m) => m.event === 'items').flatMap((m) => m.items.map((i: any) => i.said));
  const problems = () => sent.filter((m) => m.event === 'problem').map((m) => m.message);
  beforeEach(() => {
    vi.useFakeTimers();
    [sent, phrases, requests, states, release, hold] = [[], [], [], [], [], false];
    decide = vi.fn(async (r: any) => {
      requests.push(Object.keys(r.questions));
      states.push(r.state.video_transcript);
      if (hold) await new Promise<void>((ok) => release.push(ok));
      return yes(r);
    });
    warm = vi.fn(async () => {});
    const worker = { start: async () => ({}), request: async (m: any) => (m.kind === 'phraseFeed' ? { phrases: phrases.splice(0) } : {}) };
    listener = createListener({ send: (m: any) => sent.push(m), shellArgs: (a: any) => a, kill: vi.fn(), workdir: '.', worker, ask: vi.fn(), decide, warm, decision: () => ({ name: 'x', preferred: false }) });
  });
  afterEach(() => vi.useRealTimers());

  it('shows a sentence said twice in a batch once, from one question', async () => {
    set('listenStart', {});
    await settle();
    await say(CLAIM, QUESTION, CLAIM);
    expect(requests).toEqual([['fact0', 'ask1']]);
    expect(states).toEqual([[CLAIM, QUESTION, CLAIM].join(' ')]);
    expect(shown()).toEqual([CLAIM, QUESTION]);
  });

  it('asks again in the next batch: nothing is remembered between requests', async () => {
    set('listenStart', {});
    await settle();
    await say(CLAIM);
    await say(CLAIM);
    expect(requests).toEqual([['fact0'], ['fact0']]);
  });

  it('makes no call and loads nothing while both kinds are off, then loads when one is turned on', async () => {
    set('listenStart', { claims: false, questions: false });
    await settle();
    await say(CLAIM, QUESTION);
    expect(warm).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
    set('listenOptions', { claims: true, questions: false });
    expect(warm).toHaveBeenCalledTimes(1);
    set('listenOptions', { claims: true, questions: true });
    expect(warm).toHaveBeenCalledTimes(1);
    await say(OTHER);
    expect(shown()).toEqual([OTHER]);
    expect(states).toEqual([[CLAIM, QUESTION, OTHER].join(' ')]); // what was skipped is still context
  });

  it('loads the model at the start when one kind is on, and only for this detector', async () => {
    set('listenStart', { claims: false });
    await settle();
    expect(warm).toHaveBeenCalledTimes(1);
    set('listenStart', { detector: 'claude' });
    await settle();
    set('listenOptions', { detector: 'claude', claims: false, questions: false });
    set('listenOptions', { detector: 'claude' });
    expect(warm).toHaveBeenCalledTimes(1);
  });

  it('sends no empty request when a batch only has the kind that is off', async () => {
    set('listenStart', { questions: false });
    await settle();
    await say(QUESTION);
    expect(decide).not.toHaveBeenCalled();
    await say(CLAIM, QUESTION);
    expect(requests).toEqual([['fact0']]);
    expect(problems()).toEqual([]);
  });

  it('drops a kind turned off while the model answers, even if its answer is missing', async () => {
    decide.mockImplementationOnce(async () => {
      set('listenOptions', { questions: false });
      return { fact0: { noul: 0.99 } };
    });
    set('listenStart', {});
    await settle();
    await say(CLAIM, QUESTION);
    expect(shown()).toEqual([CLAIM]);
    expect(problems()).toEqual([]);
  });

  it('asks about a kind turned on while the model answers, about the same sentences', async () => {
    hold = true;
    set('listenStart', { questions: false });
    await settle();
    await say(CLAIM, QUESTION);
    set('listenOptions', {});
    release.shift()!();
    await settle();
    expect(requests).toEqual([['fact0'], ['ask1']]);
    expect(states[1]).toBe(states[0]);
    release.shift()!();
    await settle();
    expect(shown()).toEqual([CLAIM, QUESTION]);
  });

  it('uses the answers it has when a kind is turned off and on again', async () => {
    hold = true;
    set('listenStart', {});
    await settle();
    await say(CLAIM, QUESTION);
    set('listenOptions', { claims: false });
    set('listenOptions', {});
    release.shift()!();
    await settle();
    expect(requests).toHaveLength(1);
    expect(shown()).toEqual([CLAIM, QUESTION]);
  });

  it.each([
    ['the video stopped', () => listener.handle({ type: 'listenStop', id: 'a' })],
    ['another detector was picked', () => set('listenOptions', { detector: 'claude' })],
  ])('asks nothing more once %s', async (_, change) => {
    hold = true;
    set('listenStart', { questions: false });
    await settle();
    await say(CLAIM, QUESTION);
    set('listenOptions', {});
    change();
    release.shift()!();
    await settle();
    expect(requests).toEqual([['fact0']]);
    expect(problems()).toEqual([]);
  });

  it('reports a missing answer, tries once more, and keeps the message until the model really answers', async () => {
    decide.mockResolvedValueOnce({}).mockResolvedValueOnce({});
    set('listenStart', { questions: false });
    await settle();
    await say(CLAIM);
    expect(problems()).toEqual([expect.stringMatching(/incomplete/)]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(decide).toHaveBeenCalledTimes(2);
    await say(QUESTION); // nothing to ask, so nothing is known about the model
    await vi.advanceTimersByTimeAsync(20_000);
    expect(decide).toHaveBeenCalledTimes(2);
    expect(problems()).not.toContain('');
    await say(OTHER);
    expect(problems().at(-1)).toBe('');
    expect(shown()).toEqual([OTHER]);
  });
});
