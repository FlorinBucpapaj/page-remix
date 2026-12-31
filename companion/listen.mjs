/**
 * Live fact-check for the companion: listens to one or more videos, picks out
 * claims and questions, and checks or answers them.
 *
 *   sound ─▶ local speech model ─▶ sentences ─▶ detector ─▶ items ─▶ (on request) fact-check
 *
 * Speech becomes text on this computer. The sentences then go to the detector
 * the user chose: a local model (claims.mjs or decision.mjs), a small model of their own Claude or
 * ChatGPT login, or TypeSafe's decision model with their API key. Transcripts
 * are never written to disk.
 *
 * Protocol (on the same native port as everything else):
 *   -> {type:'listenStart', id, options: {detector, chosen, model, effort, everySeconds, claims, questions}}
 *        chosen: false when the user never picked a detector: a preferred local model is used then (decision.mjs)
 *        <- {type:'listen', id, event:'ready'}
 *   -> {type:'listenOptions', id, options}         change them while listening
 *   -> {type:'listenAudio', id, pcm, flush?}       pcm: base64 of 16 kHz mono Int16; flush: the video paused or jumped
 *        <- {type:'listen', id, event:'heard', text}
 *        <- {type:'listen', id, event:'items', items: [{id, kind, text, said, context, ago}]}   ago: ms since it was heard
 *        <- {type:'listen', id, event:'language', english}   false: this doesn't sound like English, so nothing is picked
 *        <- {type:'listen', id, event:'problem', message}    a detector call failed; '' when it works again
 *        <- {type:'listen', id, event:'error', code, message}   listening stopped
 *   -> {type:'listenStop', id}
 *   -> {type:'listenCheck', id, kind, text, said, context, about?, picture?, agent, model, effort, web}
 *        about: {title, channel, topic, site, published} of the video; picture: base64 JPEG of it at that moment
 *        <- {type:'listenAnswer', id, ok:true, verdict?, answer, source} or {…, ok:false, message}
 *   -> {type:'listenCheckCancel', id}
 *   <- {type:'listenUse', purpose: 'find'|'check', agent, input, output}   tokens of one AI call (null when not reported)
 *   -> {type:'listenKey', key}   saves (or, empty, removes) the TypeSafe API key   <- {type:'listenInfo', …listenInfo()}
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  around, checkPrompt, checkSystem, explainFailure, maskSwearing, NoAnswer, ENGLISH_SHARE, ENGLISH_WORDS, englishShare, decisionPicks, decisionRequest, isQuestion, jevPicks, jevRequest, parseCheck, parsePicks,
  localPicks, PICK_SYSTEM, pickPrompt, sameItem, splitSentences, wordCount,
} from './listen-text.mjs';
import { askDecision, decisionInfo, stopDecision, warmDecision } from './decision.mjs';
import { claimsDir } from './speech.mjs';

const KEY_FILE = path.join(os.homedir(), '.page-remix', 'typesafe-key');
const JEV_URL = 'https://api.typesafe.ai/v1/systemone';
const isWin = process.platform === 'win32';

function jevKey() {
  try {
    const k = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (k) return k;
  } catch {}
  return process.env.TYPESAFE_API_KEY?.trim() || '';
}

/** For hello: what the detectors need. Says where a key was found, never the key. */
export function listenInfo() {
  const decision = decisionInfo();
  return { local: !!claimsDir(), decision: decision?.name ?? null, preferred: decision?.preferred ? 'decision' : null, jevKey: fs.existsSync(KEY_FILE) ? 'saved' : process.env.TYPESAFE_API_KEY ? 'environment' : null };
}

function saveKey(key) {
  const k = String(key ?? '').trim();
  if (!k) return fs.rmSync(KEY_FILE, { force: true });
  if (!/^[\x21-\x7e]{8,400}$/.test(k)) throw new Error("That doesn't look like an API key.");
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  fs.writeFileSync(KEY_FILE, k, { mode: 0o600 });
}

// ------------------------------------------------------------ one question to a CLI

const NAME = /^[A-Za-z0-9._:-]{1,80}$/;
const EFFORT = /^(minimal|low|medium|high|xhigh|max|ultra)$/;

/** Arguments for one answer without history, tools (other than web search) or the user's own settings. */
export function onceArgs({ agent, model, effort, web, systemFile, pictureFile }) {
  if (model && !NAME.test(model)) throw new Error('Bad model name');
  if (effort && !EFFORT.test(effort)) throw new Error('Bad reasoning level');
  if (agent === 'claude')
    return [
      // a picture can only be sent as a JSON message, and that needs a stream of JSON back
      '-p', ...(pictureFile ? ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'] : ['--output-format', 'json']), '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '',
      '--system-prompt-file', systemFile,
      '--tools', web ? 'WebSearch' : '', ...(web ? ['--allowedTools', 'WebSearch'] : []),
      ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []),
    ];
  if (agent === 'codex')
    return [
      'exec', '--json', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', ...(pictureFile ? ['-i', pictureFile] : []), '--color', 'never',
      ...(model ? ['-m', model] : []), ...(effort ? ['-c', `model_reasoning_effort='${effort}'`] : []),
      '-c', `web_search='${web ? 'live' : 'disabled'}'`, '-',
    ];
  throw new Error(`Unknown agent "${agent}"`);
}

/** The last message in Codex's event stream. */
export function codexReply(out) {
  let text = '';
  let error = '';
  for (const line of out.split('\n')) {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') text = ev.item.text;
    else if (ev.type === 'turn.failed' || ev.type === 'error') error = ev.error?.message ?? ev.message ?? 'The agent failed.';
  }
  if (!text && error) throw new Error(error);
  return text;
}

/** The answer in Claude's JSON. */
export function claudeReply(out) {
  for (const line of out.split('\n').reverse()) {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type !== 'result') continue;
    if (ev.is_error || typeof ev.result !== 'string') throw new Error(String(ev.result || 'The agent failed.'));
    return ev.result;
  }
  return '';
}

/** Tokens a call used, as reported by the CLI: everything read (also from its cache) and written. */
export function tokensUsed(agent, out) {
  let input = 0;
  let output = 0;
  let known = false;
  for (const line of out.split('\n')) {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (agent === 'codex' && ev.type === 'turn.completed' && ev.usage) {
      known = true;
      input += ev.usage.input_tokens ?? 0; // includes what came from the cache
      output += ev.usage.output_tokens ?? 0;
    } else if (agent === 'claude' && ev.type === 'result') {
      // per model, because a web search is a call of its own
      for (const u of Object.values(ev.modelUsage ?? {})) {
        known = true;
        input += (u.inputTokens ?? 0) + (u.cacheReadInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0);
        output += u.outputTokens ?? 0;
      }
    }
  }
  return known ? { input, output } : { input: null, output: null };
}

/** Base64 of a JPEG of a sensible size, or ''. */
const jpeg = (b64) => (typeof b64 === 'string' && b64.length < 2_000_000 && /^\/9j\/[A-Za-z0-9+/]+=*$/.test(b64) ? b64 : '');

const TEMP_FILE = /^listen-[0-9a-f]{8}\.(txt|jpg)$/;
/** Removes files of calls that never finished because the companion was closed. No call takes this long. */
export function sweep(workdir, olderThanMs = 5 * 60_000) {
  try {
    for (const f of fs.readdirSync(workdir)) {
      const file = path.join(workdir, f);
      if (TEMP_FILE.test(f) && Date.now() - fs.statSync(file).mtimeMs >= olderThanMs) fs.rmSync(file, { force: true });
    }
  } catch {
    /* no folder yet, or a file still in use: next time */
  }
}

/**
 * @param deps shellArgs, kill, workdir: from host.mjs; ready: waits until the CLIs can be found; worker: {start, request} from speech.mjs;
 *   ask, fetch, decide, decision, warm: replaced in tests (the real warm loads the model)
 */
export function createListener({ send, shellArgs, kill, workdir, worker, ready = async () => {}, ask, fetch: doFetch = globalThis.fetch, decide = askDecision, decision = decisionInfo, warm = warmDecision, now = Date.now }) {
  /** running CLI calls: child -> what it is for */
  const children = new Map();
  /** removes the files of a running call */
  const cleaners = new Set();
  sweep(workdir);
  const askCli = ask ?? (async (opts) => {
    await ready();
    return runOnce(opts);
  });

  function runOnce({ agent, model, effort, web, system, prompt, picture, owner, purpose, timeoutMs = 60_000 }) {
    return new Promise((resolve, reject) => {
      fs.mkdirSync(workdir, { recursive: true });
      const name = `listen-${randomUUID().slice(0, 8)}`;
      let systemFile;
      /** only Codex reads the picture from a file; its name is relative to workdir */
      const pictureFile = picture ? `${name}.jpg` : undefined;
      const clean = () => {
        cleaners.delete(clean);
        if (systemFile) fs.rmSync(systemFile, { force: true });
        if (pictureFile) fs.rmSync(path.join(workdir, pictureFile), { force: true });
      };
      cleaners.add(clean);
      let child;
      try {
        if (agent === 'claude') {
          systemFile = path.join(workdir, `${name}.txt`);
          fs.writeFileSync(systemFile, system);
        } else if (pictureFile) fs.writeFileSync(path.join(workdir, pictureFile), Buffer.from(picture, 'base64'));
        child = spawn(agent, shellArgs(onceArgs({ agent, model, effort, web, systemFile, pictureFile })), { cwd: workdir, shell: isWin, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        clean();
        return reject(e);
      }
      children.set(child, owner);
      let out = '';
      let err = '';
      let timedOut = false;
      child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
      child.stderr.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-2000)));
      const timer = setTimeout(() => {
        timedOut = true;
        kill(child);
      }, timeoutMs);
      const done = () => {
        clearTimeout(timer);
        children.delete(child);
        clean();
      };
      child.on('error', (e) => {
        done();
        reject(new Error(`Could not start ${agent}: ${e.message}`));
      });
      child.on('close', (code) => {
        done();
        const used = tokensUsed(agent, out);
        // a call that never reached the model (signed out, say) used nothing
        if (used.input || used.output || code === 0) send({ type: 'listenUse', purpose, agent, ...used });
        if (timedOut) return reject(new Error('The model took too long to answer.'));
        try {
          const text = agent === 'codex' ? codexReply(out) : claudeReply(out) || out;
          if (code !== 0) throw new Error((text || err).trim().split('\n').pop() || `${agent} exited with code ${code}`);
          resolve(text);
        } catch (e) {
          reject(e);
        }
      });
      child.stdin.on('error', () => {});
      // Codex has no option for a system prompt, so its instructions come first
      if (agent === 'codex') child.stdin.end(`${system}\n\n${prompt}`);
      else if (!picture) child.stdin.end(prompt);
      else {
        const content = [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: picture } }, { type: 'text', text: prompt }];
        child.stdin.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
      }
    });
  }

  // ------------------------------------------------------------ picking

  async function pickJev(lines, before) {
    const key = jevKey();
    if (!key) throw new Error('The decision model needs a TypeSafe API key. Add it in the mod’s settings.');
    const res = await doFetch(JEV_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(jevRequest(lines, before)),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401 || res.status === 403) throw new Error('TypeSafe refused the API key. Check it in the mod’s settings.');
    if (res.status === 429) throw new Error('TypeSafe is limiting requests right now.');
    if (!res.ok) throw new Error(`TypeSafe answered with an error (${res.status}).`);
    send({ type: 'listenUse', purpose: 'find', agent: 'jev', input: null, output: null });
    return jevPicks((await res.json()).answers, lines);
  }

  /**
   * Asks only about what the user wants to see. That can change while the model answers: what was turned
   * off is ignored then, and what was turned on is asked too, or these sentences would be skipped.
   * @returns the picks, or null when there was nothing to ask
   */
  async function pickDecision(v, lines, before) {
    const answers = {};
    const asked = { claims: false, questions: false };
    let calls = 0;
    // at most two rounds: each one asks a kind that wasn't asked yet
    while (!calls || (videos.get(v.id) === v && v.options.detector === 'decision')) {
      const kinds = { claims: v.options.claims && !asked.claims, questions: v.options.questions && !asked.questions };
      if (!kinds.claims && !kinds.questions) break;
      asked.claims ||= kinds.claims;
      asked.questions ||= kinds.questions;
      const request = decisionRequest(lines, before, kinds);
      if (!Object.keys(request.questions).length) break;
      calls++;
      Object.assign(answers, await decide(request));
    }
    if (!calls) return null;
    return decisionPicks(answers, lines, decision()?.claimCutoff, { claims: asked.claims && v.options.claims, questions: asked.questions && v.options.questions });
  }

  /** @returns the picks, or null when no detector had to be asked */
  async function pick(v, lines, before) {
    const { detector, model, effort } = v.options;
    if (detector === 'jev') return pickJev(lines, before);
    if (detector === 'decision') return pickDecision(v, lines, before);
    if (detector === 'local') {
      const dir = claimsDir();
      if (!dir) throw new Error('The local claim model isn’t installed. Choose another detector in the mod’s settings.');
      const r = await inTurn(() => worker.request({ kind: 'claims', dir, texts: lines }));
      return localPicks(r.chances, lines);
    }
    const reply = await askCli({ agent: detector, model, effort, web: false, system: PICK_SYSTEM, prompt: pickPrompt(lines, before), owner: v.id, purpose: 'find' });
    const picks = parsePicks(reply, lines);
    if (!picks) throw new Error('The model’s reply could not be read.');
    return picks;
  }

  // ------------------------------------------------------------ videos

  const videos = new Map();
  /**
   * item id -> where it was said: the video's transcript, which keeps growing, and the sentence's
   * place in it. Outlives the video's session, so a card can still be checked after listening stopped.
   */
  const places = new Map();
  const MAX_PLACES = 300;
  /** The speech model does one thing at a time, for all videos. */
  let chain = Promise.resolve();
  const inTurn = (fn) => {
    const p = chain.then(fn);
    chain = p.catch(() => {});
    return p;
  };
  const tell = (v, event, more = {}) => {
    if (videos.get(v.id) === v) send({ type: 'listen', id: v.id, event, ...more });
  };

  const OPTIONS = { detector: 'claude', model: null, effort: null, everySeconds: 20, claims: true, questions: true };
  function readOptions(o = {}) {
    const x = { ...OPTIONS, ...o };
    if (!['claude', 'codex', 'jev', 'local', 'decision'].includes(x.detector)) throw new Error('Unknown detector');
    if (x.chosen === false && decision()?.preferred) x.detector = 'decision';
    x.everySeconds = Math.min(120, Math.max(5, Number(x.everySeconds) || 20));
    return x;
  }

  /** A question or a full batch goes out early, but calls to a subscription stay this far apart. */
  const MIN_GAP_MS = 8000;
  const MAX_LINES = 20;
  /** The local decision model reads the whole batch again for every sentence, so small batches are much faster. */
  const DECISION_LINES = 6;
  /** Sentences waiting while the detector is slow or failing: older ones are dropped. */
  const MAX_WAITING = 60;

  function schedule(v) {
    clearTimeout(v.timer);
    if (v.busy || !v.waiting.length || !v.english || videos.get(v.id) !== v) return;
    let wait = 0;
    if (v.options.detector === 'claude' || v.options.detector === 'codex') {
      const since = now() - v.lastPick;
      const early = v.waiting.length >= MAX_LINES || v.waiting.some((l) => isQuestion(l.text) && wordCount(l.text) >= 4);
      wait = Math.max(early ? 0 : v.options.everySeconds * 1000 - (now() - v.waiting[0].at), MIN_GAP_MS - since, 0);
    }
    if (v.failures) wait = Math.max(wait, Math.min(120_000, 5000 * 2 ** v.failures) - (now() - v.lastPick));
    v.timer = setTimeout(() => void detect(v), Math.max(0, wait));
    v.timer.unref?.();
  }

  async function detect(v) {
    if (v.busy || videos.get(v.id) !== v) return;
    const lines = v.waiting.splice(0, v.options.detector === 'decision' ? DECISION_LINES : MAX_LINES);
    const batch = lines.map((l) => l.text);
    if (!batch.length) return;
    v.busy = true;
    const lastPick = v.lastPick;
    v.lastPick = now();
    const before = v.done.slice(-4);
    try {
      // a couple of words can't be a claim, and asking about them only costs time
      const worth = batch.some((s) => wordCount(s) >= 4);
      const picks = worth ? await pick(v, batch, before) : [];
      if (!picks) {
        // no call was made: that neither proves a failing detector works again nor restarts its pause
        v.lastPick = lastPick;
        return;
      }
      if (v.failures) tell(v, 'problem', { message: '' });
      v.failures = 0;
      const items = [];
      for (const p of picks) {
        if (p.kind === 'claim' ? !v.options.claims : !v.options.questions) continue;
        if (v.recent.some((r) => sameItem(r, p.text))) continue;
        v.recent = [...v.recent, p.text].slice(-40);
        const at = batch.indexOf(p.said);
        const context = [...before, ...batch].slice(Math.max(0, before.length + at - 3), before.length + at + 3).join(' ');
        const id = `${v.id}:${randomUUID().slice(0, 8)}`;
        const line = lines[at] ?? lines[lines.length - 1];
        places.set(id, { log: v.log, n: line.n });
        if (places.size > MAX_PLACES) places.delete(places.keys().next().value);
        items.push({ id, kind: p.kind, text: p.text, said: p.said, context: context.slice(0, 1200), ago: Math.max(0, now() - line.heard) });
      }
      if (items.length) tell(v, 'items', { items });
    } catch (e) {
      v.failures++;
      // tried once more with the next batch; after that these sentences are old news
      if (v.failures === 1) v.waiting.unshift(...lines.map((l) => ({ ...l, at: v.lastPick })));
      const { detector } = v.options;
      tell(v, 'problem', { message: detector === 'claude' || detector === 'codex' ? explainFailure(e?.message ?? e, detector) : String(e?.message ?? e) });
    } finally {
      v.done = [...v.done, ...batch].slice(-12);
      v.busy = false;
      schedule(v);
    }
  }

  function heard(v, phrase) {
    tell(v, 'heard', { text: phrase });
    v.words = `${v.words} ${phrase}`.split(' ').slice(-150).join(' ');
    if (wordCount(v.words) >= ENGLISH_WORDS) {
      const english = englishShare(v.words) >= ENGLISH_SHARE;
      if (english !== v.english) {
        v.english = english;
        if (!english) v.waiting = [];
        tell(v, 'language', { english });
      }
    }
    if (!v.english) return;
    for (const text of splitSentences(phrase)) v.waiting.push({ text, at: now(), heard: now(), n: v.log.push(text) - 1 });
    v.waiting = v.waiting.slice(-MAX_WAITING);
    schedule(v);
  }

  function stop(id) {
    const v = videos.get(id);
    if (!v) return;
    videos.delete(id);
    clearTimeout(v.timer);
    for (const [child, owner] of children) if (owner === id) kill(child);
    void inTurn(() => worker.request({ kind: 'phraseClose', sid: id })).catch(() => {});
  }

  function fail(v, e) {
    if (videos.get(v.id) !== v) return;
    tell(v, 'error', { code: e?.code ?? 'failed', message: String(e?.message ?? e) });
    stop(v.id);
  }

  const usesDecision = (o) => o.detector === 'decision' && (o.claims || o.questions);
  /** Loads the model before the first sentences. A failure is reported with them. */
  const warmUp = () => void warm().catch(() => {});

  function start(id, options) {
    stop(id);
    const v = { id, options: readOptions(options), waiting: [], done: [], log: [], recent: [], words: '', english: true, busy: false, failures: 0, lastPick: 0, queued: 0, timer: undefined };
    videos.set(id, v);
    inTurn(async () => {
      if (videos.get(id) !== v) return;
      await worker.start();
      await worker.request({ kind: 'phraseOpen', sid: id });
      if (usesDecision(v.options)) warmUp(); // not while claims and questions are both off
      tell(v, 'ready');
    }).catch((e) => fail(v, e));
  }

  /** Sound waiting for the speech model, in messages. More than this means the computer can't keep up. */
  const MAX_QUEUED = 60;

  function audio(id, pcm, flush) {
    const v = videos.get(id);
    if (!v) return;
    if (v.queued >= MAX_QUEUED) return; // skips ahead instead of falling further behind
    v.queued++;
    inTurn(async () => {
      if (videos.get(id) !== v) return;
      const buf = Buffer.from(String(pcm ?? ''), 'base64');
      const f = new Float32Array(buf.length >> 1);
      for (let i = 0; i < f.length; i++) f[i] = buf.readInt16LE(i * 2) / 32768;
      const r = await worker.request({ kind: 'phraseFeed', sid: id, pcm: f, flush: !!flush });
      if (videos.get(id) === v) for (const p of r.phrases) heard(v, p);
    })
      .catch((e) => fail(v, e))
      .finally(() => v.queued--);
  }

  // ------------------------------------------------------------ checking

  const checks = new Map();
  const line = [];
  let running = 0;
  const MAX_CHECKS = 2;

  function nextCheck() {
    while (running < MAX_CHECKS && line.length) {
      const m = line.shift();
      if (checks.get(m.id) !== m) continue;
      running++;
      void check(m).finally(() => {
        running--;
        nextCheck();
      });
    }
  }

  async function check(m) {
    const answer = (r) => {
      if (checks.get(m.id) !== m) return; // cancelled
      checks.delete(m.id);
      send({ type: 'listenAnswer', id: m.id, ...r });
    };
    try {
      const kind = m.kind === 'question' ? 'question' : 'claim';
      const str = (s, n) => String(s ?? '').slice(0, n);
      const place = places.get(m.id);
      const words = place ? around(place.log, place.n) : { context: str(m.context, 1500) };
      const picture = jpeg(m.picture);
      const prompt = checkPrompt(kind, { text: str(m.text, 400), said: str(m.said, 600), ...words, about: m.about, picture: !!picture });
      const attempt = async (prompt) => {
        try {
          return parseCheck(kind, await askCli({
            agent: m.agent, model: m.model, effort: m.effort, web: m.web !== false, owner: `check:${m.id}`, purpose: 'check', timeoutMs: 90_000, picture,
            system: checkSystem(kind, m.web !== false), prompt,
          }));
        } catch (e) {
          // a refusal by the provider comes as an error
          throw /usage polic|content polic|violat/i.test(e?.message) ? new NoAnswer(e.message) : e;
        }
      };
      const result = await attempt(prompt).catch((e) => {
        if (!(e instanceof NoAnswer) || checks.get(m.id) !== m) throw e;
        return attempt(maskSwearing(prompt));
      });
      answer({ ok: true, ...result });
    } catch (e) {
      const name = m.agent === 'codex' ? 'ChatGPT' : 'Claude';
      answer({
        ok: false,
        message: !(e instanceof NoAnswer) ? explainFailure(e?.message ?? e, m.agent)
          : e.said ? `${name} didn’t give an answer. It said: “${e.said}”` : `${name} gave no usable answer, twice.`,
      });
    }
  }

  return {
    handle(m) {
      const id = String(m.id ?? '');
      switch (m.type) {
        case 'listenStart':
          return start(id, m.options);
        case 'listenOptions': {
          const v = videos.get(id);
          if (v) {
            const old = v.options;
            v.options = readOptions(m.options);
            v.failures = 0;
            // it wasn't loaded at the start, because nothing was wanted from it
            if (old.detector === 'decision' && !usesDecision(old) && usesDecision(v.options)) warmUp();
            schedule(v);
          }
          return;
        }
        case 'listenAudio':
          return audio(id, m.pcm, m.flush);
        case 'listenStop':
          return stop(id);
        case 'listenCheck':
          checks.set(id, m);
          line.push(m);
          return nextCheck();
        case 'listenCheckCancel':
          checks.delete(id);
          for (const [child, owner] of children) if (owner === `check:${id}`) kill(child);
          return;
        case 'listenKey':
          saveKey(m.key);
          return send({ type: 'listenInfo', ...listenInfo() });
      }
    },
    /** the browser is gone */
    quit() {
      stopDecision();
      for (const child of children.keys()) kill(child);
      for (const clean of [...cleaners]) {
        try {
          clean();
        } catch {
          /* still in use: swept at the next start */
        }
      }
    },
  };
}
