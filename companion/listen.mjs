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
 *   -> {type:'listenStart', id, options: {detector, model, effort, everySeconds, claims, questions}}
 *        <- {type:'listen', id, event:'ready'}
 *   -> {type:'listenOptions', id, options}         change them while listening
 *   -> {type:'listenAudio', id, pcm, flush?}       pcm: base64 of 16 kHz mono Int16; flush: the video paused or jumped
 *        <- {type:'listen', id, event:'heard', text}
 *        <- {type:'listen', id, event:'items', items: [{id, kind, text, said, context}]}
 *        <- {type:'listen', id, event:'language', english}   false: this doesn't sound like English, so nothing is picked
 *        <- {type:'listen', id, event:'problem', message}    a detector call failed; '' when it works again
 *        <- {type:'listen', id, event:'error', code, message}   listening stopped
 *   -> {type:'listenStop', id}
 *   -> {type:'listenCheck', id, kind, text, said, context, agent, model, effort, web}
 *        <- {type:'listenAnswer', id, ok:true, verdict?, answer, source} or {…, ok:false, message}
 *   -> {type:'listenCheckCancel', id}
 *   -> {type:'listenKey', key}   saves (or, empty, removes) the TypeSafe API key   <- {type:'listenInfo', …listenInfo()}
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkPrompt, checkSystem, ENGLISH_SHARE, ENGLISH_WORDS, englishShare, decisionPicks, decisionRequest, isQuestion, jevPicks, jevRequest, parseCheck, parsePicks,
  localPicks, PICK_SYSTEM, pickPrompt, sameItem, splitSentences, wordCount,
} from './listen-text.mjs';
import { askDecision, decisionModel, stopDecision, warmDecision } from './decision.mjs';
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
  return { local: !!claimsDir(), decision: decisionModel(), jevKey: fs.existsSync(KEY_FILE) ? 'saved' : process.env.TYPESAFE_API_KEY ? 'environment' : null };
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
export function onceArgs({ agent, model, effort, web, systemFile }) {
  if (model && !NAME.test(model)) throw new Error('Bad model name');
  if (effort && !EFFORT.test(effort)) throw new Error('Bad reasoning level');
  if (agent === 'claude')
    return [
      '-p', '--output-format', 'text', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '',
      '--system-prompt-file', systemFile,
      '--tools', web ? 'WebSearch' : '', ...(web ? ['--allowedTools', 'WebSearch'] : []),
      ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []),
    ];
  if (agent === 'codex')
    return [
      'exec', '--json', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--color', 'never',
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

/**
 * @param deps shellArgs, kill, workdir: from host.mjs; worker: {start, request} from speech.mjs;
 *   ask, fetch, decide: replaced in tests
 */
export function createListener({ send, shellArgs, kill, workdir, worker, ask, fetch: doFetch = globalThis.fetch, decide = askDecision, now = Date.now }) {
  /** running CLI calls: child -> what it is for */
  const children = new Map();
  const askCli = ask ?? ((opts) => runOnce(opts));

  function runOnce({ agent, model, effort, web, system, prompt, owner, timeoutMs = 60_000 }) {
    return new Promise((resolve, reject) => {
      fs.mkdirSync(workdir, { recursive: true });
      let systemFile;
      let child;
      try {
        if (agent === 'claude') {
          systemFile = path.join(workdir, `listen-${randomUUID().slice(0, 8)}.txt`);
          fs.writeFileSync(systemFile, system);
        }
        child = spawn(agent, shellArgs(onceArgs({ agent, model, effort, web, systemFile })), { cwd: workdir, shell: isWin, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        if (systemFile) fs.rmSync(systemFile, { force: true });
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
        if (systemFile) fs.rmSync(systemFile, { force: true });
      };
      child.on('error', (e) => {
        done();
        reject(new Error(`Could not start ${agent}: ${e.message}`));
      });
      child.on('close', (code) => {
        done();
        if (timedOut) return reject(new Error('The model took too long to answer.'));
        try {
          const text = agent === 'codex' ? codexReply(out) : out;
          if (code !== 0) throw new Error((text || err).trim().split('\n').pop() || `${agent} exited with code ${code}`);
          resolve(text);
        } catch (e) {
          reject(e);
        }
      });
      child.stdin.on('error', () => {});
      // Codex has no option for a system prompt, so its instructions come first
      child.stdin.end(agent === 'codex' ? `${system}\n\n${prompt}` : prompt);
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
    return jevPicks((await res.json()).answers, lines);
  }

  async function pick(v, lines, before) {
    const { detector, model, effort } = v.options;
    if (detector === 'jev') return pickJev(lines, before);
    if (detector === 'decision') return decisionPicks(await decide(decisionRequest(lines, before)), lines);
    if (detector === 'local') {
      const dir = claimsDir();
      if (!dir) throw new Error('The local claim model isn’t installed. Choose another detector in the mod’s settings.');
      const r = await inTurn(() => worker.request({ kind: 'claims', dir, texts: lines }));
      return localPicks(r.chances, lines);
    }
    const reply = await askCli({ agent: detector, model, effort, web: false, system: PICK_SYSTEM, prompt: pickPrompt(lines, before), owner: v.id });
    const picks = parsePicks(reply, lines);
    if (!picks) throw new Error('The model’s reply could not be read.');
    return picks;
  }

  // ------------------------------------------------------------ videos

  const videos = new Map();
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
    const batch = v.waiting.splice(0, v.options.detector === 'decision' ? DECISION_LINES : MAX_LINES).map((l) => l.text);
    if (!batch.length) return;
    v.busy = true;
    v.lastPick = now();
    const before = v.done.slice(-4);
    try {
      // a couple of words can't be a claim, and asking about them only costs time
      const worth = batch.some((s) => wordCount(s) >= 4);
      const picks = worth ? await pick(v, batch, before) : [];
      if (v.failures) tell(v, 'problem', { message: '' });
      v.failures = 0;
      const items = [];
      for (const p of picks) {
        if (p.kind === 'claim' ? !v.options.claims : !v.options.questions) continue;
        if (v.recent.some((r) => sameItem(r, p.text))) continue;
        v.recent = [...v.recent, p.text].slice(-40);
        const at = batch.indexOf(p.said);
        const context = [...before, ...batch].slice(Math.max(0, before.length + at - 3), before.length + at + 3).join(' ');
        items.push({ id: `${v.id}:${randomUUID().slice(0, 8)}`, kind: p.kind, text: p.text, said: p.said, context: context.slice(0, 1200) });
      }
      if (items.length) tell(v, 'items', { items });
    } catch (e) {
      v.failures++;
      // tried once more with the next batch; after that these sentences are old news
      if (v.failures === 1) v.waiting.unshift(...batch.map((text) => ({ text, at: v.lastPick })));
      tell(v, 'problem', { message: String(e?.message ?? e) });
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
    for (const text of splitSentences(phrase)) v.waiting.push({ text, at: now() });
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

  function start(id, options) {
    stop(id);
    const v = { id, options: readOptions(options), waiting: [], done: [], recent: [], words: '', english: true, busy: false, failures: 0, lastPick: 0, queued: 0, timer: undefined };
    videos.set(id, v);
    inTurn(async () => {
      if (videos.get(id) !== v) return;
      await worker.start();
      await worker.request({ kind: 'phraseOpen', sid: id });
      if (v.options.detector === 'decision') void warmDecision().catch(() => {}); // a failure is reported with the first sentences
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
      const reply = await askCli({
        agent: m.agent, model: m.model, effort: m.effort, web: m.web !== false, owner: `check:${m.id}`, timeoutMs: 120_000,
        system: checkSystem(kind, m.web !== false),
        prompt: checkPrompt(kind, str(m.text, 400), str(m.said, 600), str(m.context, 1500)),
      });
      answer({ ok: true, ...parseCheck(kind, reply) });
    } catch (e) {
      answer({ ok: false, message: String(e?.message ?? e) });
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
            v.options = readOptions(m.options);
            v.failures = 0;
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
    },
  };
}
