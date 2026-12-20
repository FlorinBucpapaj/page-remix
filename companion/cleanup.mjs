/**
 * Transcript cleanup with a small local model: removes filler words ("um",
 * "uh", "you know"), false starts and self-corrections ("go to the, I mean,
 * open the file" → "open the file").
 *
 * The model is the cleanup tagger T3 Code downloads for its voice input
 * (an int8 ONNX token classifier on the ettin-encoder-32m backbone, with its
 * tokenizer.json and runtime.json). Each word gets an action label (keep,
 * filler, restart, correction…); a CRF with the weights from runtime.json picks
 * the most likely labels, and only labels the model is confident about count.
 * Words labelled as anything but "keep" are dropped.
 *
 * Only the word-removal head is used. The model's punctuation, casing and
 * number-formatting heads are not.
 */
import fs from 'node:fs';
import path from 'node:path';

const NEG = -Infinity;
const ACTIONS = 15;
const WINDOW = 256; // tokens per model call
const OVERLAP = 16; // words shared by neighbouring windows

// ------------------------------------------------------------ tokenizer (byte-level BPE)

const PRETOKENIZE = /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+/gu;

function byteChars() {
  const out = [];
  let extra = 256;
  for (let b = 0; b < 256; b++) {
    const printable = (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || b >= 174;
    out.push(String.fromCodePoint(printable ? b : extra++));
  }
  return out;
}

function loadTokenizer(json) {
  const t = JSON.parse(json);
  if (t.model?.type !== 'BPE' || t.pre_tokenizer?.type !== 'ByteLevel') throw new Error('Unsupported cleanup tokenizer');
  const vocab = new Map(Object.entries(t.model.vocab));
  const byteIds = byteChars().map((c) => vocab.get(c));
  const merges = new Map();
  t.model.merges.forEach((m, rank) => {
    const [a, b] = typeof m === 'string' ? [m.slice(0, m.indexOf(' ')), m.slice(m.indexOf(' ') + 1)] : m;
    const ia = vocab.get(a);
    const ib = vocab.get(b);
    const merged = vocab.get(a + b);
    if (ia === undefined || ib === undefined || merged === undefined) return;
    const key = ia * 1048576 + ib;
    if (!merges.has(key)) merges.set(key, { rank, merged });
  });
  const added = (t.added_tokens ?? []).filter((a) => a.content.trim());
  const special = (s) => {
    const a = added.find((x) => x.content === s);
    if (!a) throw new Error(`Cleanup tokenizer has no ${s}`);
    return a.id;
  };
  const cls = special('[CLS]');
  const sep = special('[SEP]');
  const bpe = (piece, out) => {
    const ids = [];
    for (const b of Buffer.from(piece, 'utf8')) if (byteIds[b] !== undefined) ids.push(byteIds[b]);
    for (;;) {
      let best;
      for (let i = 0; i + 1 < ids.length; i++) {
        const m = merges.get(ids[i] * 1048576 + ids[i + 1]);
        if (m && (!best || m.rank < best.rank)) best = { ...m, at: i };
      }
      if (!best) break;
      ids.splice(best.at, 2, best.merged);
    }
    out.push(...ids);
  };
  const cache = new Map();
  const word = (w) => {
    let ids = cache.get(w);
    if (ids) return ids;
    ids = [];
    for (const m of w.normalize('NFC').matchAll(PRETOKENIZE)) bpe(m[0], ids);
    if (cache.size > 4096) cache.clear();
    cache.set(w, ids);
    return ids;
  };
  return {
    cls,
    sep,
    word,
    id: (s) => added.find((a) => a.content === s)?.id,
  };
}

/**
 * Splits the words into model calls of at most WINDOW tokens: [CLS] prefix
 * words… [SEP]. Neighbouring windows overlap so every word is scored with
 * context on both sides. `first` is each word's first-token position.
 */
function windows(tok, words, prefix) {
  const room = Math.max(WINDOW - 2 - prefix.length, 1);
  const ids = words.map((w) => tok.word(w).slice(0, room));
  const out = [];
  let start = 0;
  while (start < words.length) {
    const inputIds = [tok.cls, ...prefix];
    const first = [];
    let end = start;
    let used = 0;
    while (end < words.length && used + ids[end].length <= room) {
      first.push(inputIds.length);
      inputIds.push(...ids[end]);
      used += ids[end].length;
      end++;
    }
    if (end === start) end++; // a single word longer than the window (cut above)
    inputIds.push(tok.sep);
    out.push({ start, end, inputIds, first });
    if (end >= words.length) break;
    start = Math.max(end - Math.min(OVERLAP, Math.max(end - start - 1, 0)), start + 1);
  }
  return out;
}

// ------------------------------------------------------------ CRF decoding

const range = (n) => Array.from({ length: n }, (_, i) => i);
const ALL = range(ACTIONS);
function lse(xs) {
  let m = NEG;
  for (const x of xs) {
    if (m === NEG) m = x;
    else if (x !== NEG) m = Math.max(m, x) + Math.log1p(Math.exp(-Math.abs(m - x)));
  }
  return m;
}
function argmax(xs) {
  let best = 0;
  for (let i = 1; i < xs.length; i++) if (xs[i] > xs[best]) best = i;
  return best;
}

// Labels: 0 KEEP, 1-2 OPENER (B/I), 3-6 FILLER (S/B/I/E), 7-10 RESTART (S/B/I/E),
// 11-12 REPARANDUM (B/I), 13-14 CUE (B/I)
const BEGINS = new Set([0, 1, 3, 4, 7, 8, 11]);
function allowed(from, to) {
  switch (from) {
    case 4:
    case 5:
      return to === 5 || to === 6;
    case 8:
    case 9:
      return to === 9 || to === 10;
    case 11:
    case 12:
      return to === 12 || to === 13;
    case 1:
    case 2:
      return to === 2 || BEGINS.has(to);
    case 13:
    case 14:
      return to === 14 || BEGINS.has(to);
    default:
      return BEGINS.has(to);
  }
}
/** The CRF with impossible label sequences ruled out, and a small bias toward keeping words. */
function actionCrf(w, keepBias) {
  return {
    start: ALL.map((i) => (BEGINS.has(i) ? w.start[i] - (i === 0 ? 0 : keepBias) : NEG)),
    end: ALL.map((i) => ([4, 5, 8, 9, 11, 12].includes(i) ? NEG : w.end[i])),
    trans: ALL.map((a) => ALL.map((b) => (allowed(a, b) ? w.trans[a][b] - (a === 0 && b !== 0 ? keepBias : 0) : NEG))),
  };
}
function viterbi(crf, em) {
  if (!em.length) return [];
  let score = ALL.map((i) => crf.start[i] + em[0][i]);
  const back = [ALL.map(() => 0)];
  for (let t = 1; t < em.length; t++) {
    const from = [];
    score = ALL.map((j) => {
      const k = argmax(ALL.map((i) => score[i] + crf.trans[i][j]));
      from.push(k);
      return score[k] + crf.trans[k][j] + em[t][j];
    });
    back.push(from);
  }
  const path = em.map(() => 0);
  path[path.length - 1] = argmax(ALL.map((i) => score[i] + crf.end[i]));
  for (let t = path.length - 1; t > 0; t--) path[t - 1] = back[t][path[t]];
  return path;
}
function step(crf, em, prev, noKeep) {
  return ALL.map((j) => (noKeep && j === 0 ? NEG : em[j] + lse(ALL.map((i) => prev[i] + crf.trans[i][j]))));
}
function posteriors(crf, em) {
  const n = em.length;
  const alpha = [ALL.map((i) => crf.start[i] + em[0][i])];
  for (let t = 1; t < n; t++) alpha.push(step(crf, em[t], alpha[t - 1], false));
  const beta = Array.from({ length: n }, () => ALL.map(() => NEG));
  beta[n - 1] = [...crf.end];
  for (let t = n - 2; t >= 0; t--) beta[t] = ALL.map((i) => lse(ALL.map((j) => crf.trans[i][j] + em[t + 1][j] + beta[t + 1][j])));
  const z = lse(ALL.map((i) => alpha[n - 1][i] + crf.end[i]));
  return Number.isFinite(z) ? { alpha, beta, z } : null;
}
/** Viterbi labels, but a run of non-keep words survives only if P(all of it is removable) >= minProb. */
function gatedDecode(crf, em, minProb) {
  const path = viterbi(crf, em);
  if (!path.some((label) => label !== 0)) return path;
  const post = posteriors(crf, em);
  if (!post) return path.map(() => 0);
  for (let s = 0; s < path.length; ) {
    if (path[s] === 0) {
      s++;
      continue;
    }
    let e = s;
    while (e < path.length && path[e] !== 0) e++;
    let a = [...post.alpha[s]];
    a[0] = NEG;
    for (let t = s + 1; t < e; t++) a = step(crf, em[t], a, true);
    const p = Math.exp(lse(ALL.slice(1).map((i) => a[i] + post.beta[e - 1][i])) - post.z);
    if (p < minProb) path.fill(0, s, e);
    s = e;
  }
  return path;
}

const kind = (l) => (l === 0 ? 'keep' : l <= 2 ? 'opener' : l <= 6 ? 'filler' : l <= 10 ? 'restart' : 'correction');
const endsSentence = (w) => /[.?!]["'”’)\]}»]*$/.test(w);
const bare = (w) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/**
 * Safety net (after T3 Code's): a removal that would cross a sentence end is
 * kept, unless it's only filler words or the same words are said again right
 * after (a real restart). And a transcript is never removed entirely.
 */
function enforce(words, acts) {
  for (let a = 0; a < acts.length; ) {
    if (acts[a] === 'keep') {
      a++;
      continue;
    }
    let s = a;
    if (acts[a] === 'filler' || acts[a] === 'opener') while (s < acts.length && acts[s] === acts[a]) s++;
    else while (s < acts.length && acts[s] !== 'keep') s++;
    let l = a - 1;
    while (l >= 0 && acts[l] !== 'keep') l--;
    if (l >= 0 && !endsSentence(words[l])) {
      let n = a;
      while (n < s && !endsSentence(words[n])) n++;
      if (n < s && !acts.slice(a, n + 1).every((x) => x === 'filler')) {
        const r = n + 1 - a;
        const repeated =
          s + r <= words.length &&
          acts.slice(s, s + r).every((x) => x === 'keep') &&
          words.slice(a, n + 1).every((w, i) => bare(w) === bare(words[s + i])) &&
          endsSentence(words[s + r - 1]) &&
          !(r === 1 && ['no', 'not', 'never'].includes(bare(words[a])));
        if (!repeated) {
          acts.fill('keep', a, n + 1);
          a = n + 1;
          continue;
        }
      }
    }
    a = s;
  }
  if (!acts.includes('keep')) acts.fill('keep');
  return acts;
}

const startsUpper = (w) => /^["'(\[{“‘«]*\p{Lu}/u.test(w);
const capitalise = (w) => w.replace(/\p{Ll}/u, (c) => c.toUpperCase());

/**
 * The kept words. When removed words began a sentence with a capital
 * ("Hello, hello, test" → "hello, test"), the first kept word takes it.
 */
export function render(words, acts) {
  const out = [];
  let sentenceStart = true; // no kept word yet, or the last one ended a sentence
  let removedCapital = false;
  /** the words removed since the last kept one */
  let removed = [];
  for (let i = 0; i < words.length; i++) {
    let w = words[i];
    if (acts[i] !== 'keep') {
      if (sentenceStart && startsUpper(w)) removedCapital = true;
      removed.push(i);
      continue;
    }
    // "need to, um, fix it" → "need to fix it": a filler set off by commas takes one comma with it
    const prev = out.length - 1;
    if (prev >= 0 && removed.length && removed.every((j) => acts[j] === 'filler') && out[prev].endsWith(',') && words[removed.at(-1)].endsWith(','))
      out[prev] = out[prev].slice(0, -1);
    if (sentenceStart && removedCapital && !startsUpper(w)) w = capitalise(w);
    out.push(w);
    sentenceStart = endsSentence(w);
    removedCapital = false;
    removed = [];
  }
  return out.join(' ');
}

// ------------------------------------------------------------ the cleaner

/**
 * Loads the model from `dir` (cleanup_tagger_v3.int8.onnx, tokenizer.json,
 * runtime.json) with onnxruntime-node (`ort`). `asr` picks the decode settings
 * tuned for that speech model.
 */
export async function loadCleanup(dir, ort, asr = 'parakeet') {
  const runtime = JSON.parse(fs.readFileSync(path.join(dir, 'runtime.json'), 'utf8'));
  if (runtime.schema_version !== 3) throw new Error('Unsupported cleanup model version');
  const tok = loadTokenizer(fs.readFileSync(path.join(dir, 'tokenizer.json'), 'utf8'));
  const decode = { keep_bias: 0.2, min_span_prob: 0.5, ...runtime.decode, ...runtime.decode_by_asr?.[asr] };
  const prefix = runtime.prefix_tokens ? [`<asr:${asr}>`, '<style:prose>'].map((s) => tok.id(s)).filter((x) => x !== undefined) : [];
  const crf = actionCrf(runtime.action_crf, decode.keep_bias);
  ort.env.logLevel = 'error';
  const session = await ort.InferenceSession.create(path.join(dir, runtime.onnx_model ?? 'cleanup_tagger_v3.int8.onnx'), {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
    // x64 CPUs without VNNI overflow on int8 weights otherwise (noted by T3 Code)
    extra: { session: { x64quantprecision: '1' } },
  });

  async function actionLogits(words) {
    const scores = new Array(words.length);
    const centrality = new Array(words.length).fill(0);
    for (const w of windows(tok, words, prefix)) {
      const n = w.inputIds.length;
      const out = await session.run({
        input_ids: new ort.Tensor('int64', BigInt64Array.from(w.inputIds, BigInt), [1, n]),
        attention_mask: new ort.Tensor('int64', new BigInt64Array(n).fill(1n), [1, n]),
      }, ['action_logits']);
      const data = out.action_logits.data;
      // each word takes its scores from the window where it sits most centrally
      w.first.forEach((pos, i) => {
        const at = w.start + i;
        const c = Math.min(i, w.first.length - 1 - i) + 1;
        if (c <= centrality[at]) return;
        centrality[at] = c;
        const row = Array.from(data.subarray(pos * ACTIONS, (pos + 1) * ACTIONS));
        if (!decode.delete_openers) row[1] = row[2] = NEG; // sentence openers ("so", "well") stay
        scores[at] = row;
      });
    }
    return scores;
  }

  /** Returns the cleaned text (the input when there's nothing to remove). */
  async function clean(text) {
    const out = [];
    for (const line of text.split('\n')) {
      const words = line.split(/\s+/).filter(Boolean);
      if (!words.length) {
        out.push(line);
        continue;
      }
      const labels = gatedDecode(crf, await actionLogits(words), decode.min_span_prob);
      const acts = enforce(words, labels.map(kind));
      out.push(render(words, acts));
    }
    return out.join('\n');
  }

  // the first call is slow (graph setup), so make it now
  await clean('Warm up the cleanup model.');
  return { clean, dispose: () => session.release?.() };
}
