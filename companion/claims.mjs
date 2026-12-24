/**
 * Local claim detector for live fact-check: a small text classifier
 * (mDeBERTa v3 base trained on claim detection, MIT, int8 ONNX) that says how
 * likely a sentence is to be a factual claim. Runs in the speech worker with
 * the onnxruntime that voice input already uses.
 *
 * Folder: claims.int8.onnx and tokenizer.json (a SentencePiece unigram model).
 */
import fs from 'node:fs';
import path from 'node:path';

const SPACE = '\u2581';
const MAX_TOKENS = 128;
const UNKNOWN_PENALTY = 10;

/** SentencePiece unigram: the split of the text with the best total score. */
export function unigramTokenizer(json) {
  const t = JSON.parse(json);
  if (t.model?.type !== 'Unigram') throw new Error('Unsupported claim tokenizer');
  const pieces = new Map();
  let longest = 1;
  let lowest = 0;
  t.model.vocab.forEach(([piece, score], id) => {
    pieces.set(piece, { id, score });
    longest = Math.max(longest, piece.length);
    lowest = Math.min(lowest, score);
  });
  const special = (s) => {
    const a = t.added_tokens.find((x) => x.content === s);
    if (!a) throw new Error(`Claim tokenizer has no ${s}`);
    return a.id;
  };
  const cls = special('[CLS]');
  const sep = special('[SEP]');
  const unknown = { id: t.model.unk_id, score: lowest - UNKNOWN_PENALTY };
  return (text) => {
    const words = text.normalize('NFKC').trim().split(/\s+/).filter(Boolean);
    const s = words.map((w) => SPACE + w).join('');
    const best = new Array(s.length + 1).fill(null);
    best[0] = { score: 0 };
    for (let i = 0; i < s.length; i++) {
      if (!best[i]) continue;
      const step = s.codePointAt(i) > 0xffff ? 2 : 1;
      let whole = false;
      for (let n = step; n <= longest && i + n <= s.length; n++) {
        const p = pieces.get(s.slice(i, i + n));
        if (!p) continue;
        if (n === step) whole = true;
        const score = best[i].score + p.score;
        if (!best[i + n] || score > best[i + n].score) best[i + n] = { score, from: i, id: p.id };
      }
      if (whole) continue;
      const score = best[i].score + unknown.score;
      if (!best[i + step] || score > best[i + step].score) best[i + step] = { score, from: i, id: unknown.id };
    }
    const ids = [];
    for (let i = s.length; i > 0; i = best[i].from) if (best[i].id !== unknown.id || ids.at(-1) !== unknown.id) ids.push(best[i].id);
    return [cls, ...ids.reverse().slice(0, MAX_TOKENS - 2), sep];
  };
}

/** @returns {Promise<(texts: string[]) => Promise<number[]>>} probability that each text is a claim */
export async function loadClaims(dir, ort) {
  const tokenize = unigramTokenizer(fs.readFileSync(path.join(dir, 'tokenizer.json'), 'utf8'));
  const session = await ort.InferenceSession.create(path.join(dir, 'claims.int8.onnx'), { intraOpNumThreads: 4 });
  return async (texts) => {
    const out = [];
    // one at a time: padding changes int8 results slightly, and it's fast enough
    for (const text of texts) {
      const ids = tokenize(text);
      const tensor = (v) => new ort.Tensor('int64', BigInt64Array.from(v, BigInt), [1, ids.length]);
      const { logits } = await session.run({ input_ids: tensor(ids), attention_mask: tensor(ids.map(() => 1)) });
      const [no, yes] = logits.data;
      out.push(1 / (1 + Math.exp(no - yes)));
    }
    return out;
  };
}
