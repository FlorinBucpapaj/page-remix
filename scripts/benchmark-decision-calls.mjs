/**
 * Counts what Live fact-check asks the local decision model, on made-up transcripts and with a
 * stand-in for the model: nothing is loaded and no video is needed. Each question is one pass of the
 * real model over the transcript part, so fewer questions is less time on the graphics card.
 *
 *   node scripts/benchmark-decision-calls.mjs [another companion folder, to compare with]
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const F = [
  'The Milky Way has 13 billion stars.', 'Mount Everest is 8849 metres tall.', 'Honey never goes bad if you keep it closed.', 'The first iPhone came out in 2007.',
  'I really love how this one turned out.', 'Light from the sun takes eight minutes to get here.', 'We are going to try the other door now.', 'Venus is the hottest planet we know.',
  'My brother used to play this all the time.', 'Octopuses have three hearts and blue blood.', 'The Great Wall is over 20000 kilometres long.', 'That was honestly a pretty good round.',
];
const Q = ['What is the capital of Australia?', 'How far away is the moon?', 'Can you guys hear me okay?', 'When did the Titanic sink?'];
const S = ['Wow, nice.', 'Okay.', 'Let us go.'];
/** phrases as they are heard: 6 sentences make a batch */
const SCENES = {
  'talk: no repeats': [[F[0], F[4], Q[0], F[1], S[0], F[2]], [F[3], F[5], F[7], Q[1], F[6], F[8]], [F[9], S[1], F[10], F[11], Q[3], S[2]]],
  'stream: some repeats': [[F[0], F[0], Q[2], F[6], S[0], F[11]], [Q[0], Q[0], F[3], S[1], F[4], F[8]], [F[9], F[6], F[9], S[2], Q[1], F[2]]],
  'chorus or loop: many repeats': [[F[4], F[4], F[4], F[6], F[4], F[6]], [Q[2], F[4], Q[2], F[4], S[0], F[4]], [F[6], F[6], F[6], F[6], S[1], F[6]]],
};
const MODES = { both: {}, 'claims only': { questions: false }, 'questions only': { claims: false }, 'both off': { claims: false, questions: false } };

/** the same question about the same transcript always gets the same chance */
const chance = (state, q) => createHash('sha256').update(JSON.stringify([state, q])).digest().readUInt16LE(0) / 65535;

async function run(createListener, phrases, options) {
  const use = { requests: 0, questions: 0, shown: [], problems: 0 };
  let heard = [];
  let fed = () => {};
  const listener = createListener({
    send: (m) => {
      if (m.event === 'items') use.shown.push(...m.items.map((i) => `${i.kind}: ${i.said}`));
      if (m.event === 'problem' && m.message) use.problems++;
    },
    shellArgs: (a) => a, kill() {}, workdir: path.join('no', 'such', 'folder'), ask: async () => '[]', warm: async () => {}, decision: () => ({ name: 'stand-in', preferred: false, claimCutoff: 0.5 }),
    worker: { start: async () => ({}), request: async (m) => (m.kind === 'phraseFeed' ? (fed(), { phrases: heard.splice(0) }) : {}) },
    decide: async ({ state, questions }) => {
      const ids = Object.keys(questions);
      if (ids.length < 1 || ids.length > 8) throw new Error('Use between 1 and 8 questions for this local trial.'); // as the LP worker
      use.requests++;
      use.questions += ids.length;
      return Object.fromEntries(ids.map((id) => [id, { noul: chance(state, questions[id]) }]));
    },
  });
  listener.handle({ type: 'listenStart', id: 'v', options: { detector: 'decision', ...options } });
  for (const p of phrases) {
    heard = [p.join(' ')];
    await new Promise((ok) => {
      fed = ok;
      listener.handle({ type: 'listenAudio', id: 'v', pcm: '' });
    });
    await new Promise((ok) => setTimeout(ok, 40)); // detection starts on a timer
  }
  listener.handle({ type: 'listenStop', id: 'v' });
  return use;
}

// A copy from before `warm` could be replaced would start the installed model.
process.env.PAGE_REMIX_DECISION_DIR = path.resolve('no', 'decision', 'model');
const load = async (dir) => (await import(pathToFileURL(path.resolve(dir, 'listen.mjs')).href)).createListener;
const now = await load(path.join(import.meta.dirname, '..', 'companion'));
const other = process.argv[2] && (await load(process.argv[2]));

const rows = [];
let same = true;
for (const [scene, phrases] of Object.entries(SCENES))
  for (const [mode, options] of Object.entries(MODES)) {
    const a = await run(now, phrases, options);
    const b = other && (await run(other, phrases, options));
    if (b) same &&= JSON.stringify(a.shown) === JSON.stringify(b.shown) && !a.problems && !b.problems;
    rows.push({ scene, mode, ...(b ? { 'questions before': b.questions, 'requests before': b.requests } : {}), questions: a.questions, requests: a.requests, ...(b ? { saved: `${Math.round(100 * (1 - a.questions / b.questions))}%` } : {}), shown: a.shown.length });
  }
console.table(rows);
if (other) console.log(same ? 'Both show the same items in every case, without errors.' : 'DIFFERENT items or errors.');
process.exit(same ? 0 : 1);
