#!/usr/bin/env node
/**
 * Page Remix companion: a Chrome/Edge "native messaging host" that lets the
 * extension's side panel talk to the AI agent CLI you are already logged in
 * to on this computer (Codex with your ChatGPT plan, or Claude Code).
 *
 * - Only the Page Remix extension can start it (allowed_origins in its manifest).
 * - The agent runs in an empty folder. Its only tools are the browser tools the
 *   side panel offers (see mcp.mjs); the panel runs them in your tab, and asks
 *   you first unless you chose "Act without asking".
 * - No network server and no ports, except that live fact-check can run a local
 *   model server for this computer only (decision.mjs). Tool calls travel over a private local pipe
 *   with a random name and token that live only as long as one reply.
 *
 * Protocol (JSON, Chrome's 4-byte length prefix):
 *   -> {type:'hello'}                               <- {type:'hello', version, agents:[...]}
 *   -> {type:'chat', id, agent, prompt, sessionId?, model?, effort?, fast?, images?, tools?}
 *        images: [{mime, data(base64)}]   tools: MCP tool definitions, or omitted for none
 *        <- {type:'status', id, text} / {type:'delta', id, text}
 *        <- {type:'tool', id, callId, name, args}   -> {type:'toolResult', callId, result}
 *        <- {type:'done', id, sessionId, text} or {type:'error', id, message}
 *   -> {type:'cancel', id}
 *   -> {type:'memoryStart'} (dedicated port, Windows only)
 *        <- {type:'memoryProbe', bytes} or {type:'memory', bytes}
 *   -> {type:'memoryNext'} after each resize or when the next reading is due
 *   -> {type:'usage'}: what the host and everything it started use, see usage.mjs
 *   -> {type:'listenStart' | 'listenAudio' | 'listenCheck' | …}: live fact-check, see listen.mjs
 *   -> {type:'speechDownload' | 'speechDownloadCancel'}: gets the speech model, see speech-download.mjs
 *   -> {type:'speechStart' | 'speechAudio' | 'speechStop' | 'speechCancel', id, ...}: voice input, see speech.mjs
 */
import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMemory } from './memory.mjs';
import { useShellPath } from './shell-path.mjs';
import { createUsage } from './usage.mjs';
import { createListener, listenInfo } from './listen.mjs';
import { handleSpeech, handleSpeechDownload, request, speechInfo, startWorker, stopWorker } from './speech.mjs';

const VERSION = 4;
// The agent's (empty) working folder. Builds from before the Page Remix name used
// ~/.sitemods/agent; keep using it where it exists, because Claude Code finds
// earlier chats by their folder, so Ask AI can still continue them.
const OLD_WORKDIR = path.join(os.homedir(), '.sitemods', 'agent');
const WORKDIR = fs.existsSync(OLD_WORKDIR) ? OLD_WORKDIR : path.join(os.homedir(), '.page-remix', 'agent');
const TIMEOUT_MS = 20 * 60_000;
/** How the agent CLI starts the browser-tools MCP server: node + mcp.mjs, or the packaged exe with --mcp. */
let MCP = { command: process.execPath, args: [] };
let memory;
const isWin = process.platform === 'win32';

// ------------------------------------------------------------ native messaging framing
function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}

/** Starts answering the browser on stdin/stdout. `mcp` says how to start the MCP server. */
export function startHost(mcp) {
  MCP = mcp;
  let buf = Buffer.alloc(0);
  process.stdin.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (buf.length < 4 + len) break;
      const raw = buf.subarray(4, 4 + len).toString('utf8');
      buf = buf.subarray(4 + len);
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        continue;
      }
      handle(msg).catch((e) => send({ type: 'error', id: msg?.id, message: String(e?.message ?? e) }));
    }
  });
  // The browser is gone: stop the agents and exit. A pipe can end with 'end',
  // 'close' or an error depending on how the browser closed it.
  const quit = () => {
    memory?.stop();
    usage.stop();
    stopWorker();
    listener.quit();
    for (const c of running.values()) kill(c);
    process.exit(0);
  };
  process.stdin.on('end', quit);
  process.stdin.on('close', quit);
  process.stdin.on('error', quit);
  process.stdout.on('error', quit);
}

// ------------------------------------------------------------ agents
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const AGENTS = {
  codex: { name: 'Codex', plan: 'your ChatGPT plan', cmd: 'codex' },
  claude: { name: 'Claude Code', plan: 'your Claude Code login', cmd: 'claude' },
};
// Claude Code has no command that lists models; these are the current ones (full ids, so names match).
const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
].map((m) => ({ ...m, efforts: CLAUDE_EFFORTS, defaultEffort: null, fast: false }));

/**
 * On Windows the CLIs are npm .cmd shims, so they must run through cmd.exe,
 * and Node passes the command line to cmd.exe as is. Arguments with spaces or
 * cmd's special characters are wrapped in double quotes (cmd keeps them
 * literal and the program strips the quotes). Double quotes inside arguments
 * can't be passed safely, so they are refused.
 */
function shellArgs(args) {
  if (!isWin) return args;
  return args.map((a) => {
    if (a.includes('"') || a.includes('%')) throw new Error('Unsupported character in an argument');
    return a === '' || /[\s&|<>^(),;=!]/.test(a) ? `"${a}"` : a;
  });
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, shellArgs(args), { shell: isWin, timeout: 20_000, windowsHide: true, maxBuffer: 64 << 20, ...opts }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: `${stdout ?? ''}`.trim(), all: `${stdout ?? ''}${stderr ?? ''}`.trim() }),
    );
  });
}

/** Codex lists the models your plan can use, with their reasoning levels and speed tiers. */
async function codexModels() {
  const r = await run('codex', ['debug', 'models']);
  if (!r.ok) return [];
  try {
    return JSON.parse(r.out.slice(r.out.indexOf('{')))
      .models.filter((m) => m.visibility === 'list')
      .map((m) => ({
        id: m.slug,
        name: m.display_name ?? m.slug,
        efforts: (m.supported_reasoning_levels ?? []).map((l) => l.effort),
        defaultEffort: m.default_reasoning_level ?? null,
        fast: (m.service_tiers ?? []).some((t) => t.id === 'priority'),
        fastLabel: (m.service_tiers ?? []).find((t) => t.id === 'priority')?.description ?? null,
      }));
  } catch {
    return [];
  }
}

export async function detect() {
  await useShellPath();
  return Promise.all(
    Object.entries(AGENTS).map(async ([id, a]) => {
      const v = await run(a.cmd, ['--version']);
      let loggedIn = null;
      let models = [];
      if (v.ok && id === 'codex') [loggedIn, models] = await Promise.all([run('codex', ['login', 'status']).then((r) => r.ok), codexModels()]);
      if (v.ok && id === 'claude') models = CLAUDE_MODELS;
      return { id, name: a.name, plan: a.plan, available: v.ok, version: v.ok ? v.all.split('\n')[0] : null, loggedIn, models };
    }),
  );
}

const running = new Map();
const chats = new Map();

function kill(child) {
  if (!child || child.exitCode !== null) return;
  if (isWin) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
  else child.kill('SIGTERM');
}

// ------------------------------------------------------------ browser tools bridge

/** Calls waiting for the side panel, by callId. */
const pendingCalls = new Map();
let callSeq = 0;

/**
 * A private pipe the agent's MCP server (mcp.mjs) connects to. It relays tool
 * calls to the side panel and results back. Random name + token, one per reply.
 */
async function openBridge(chatId, tools) {
  const token = crypto.randomBytes(24).toString('hex');
  const name = `page-remix-${crypto.randomBytes(8).toString('hex')}`;
  const pipe = isWin ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
  const sockets = new Set();
  const server = net.createServer((sock) => {
    let authed = false;
    let partial = '';
    sockets.add(sock);
    sock.setEncoding('utf8');
    sock.on('data', (d) => {
      partial += d;
      const parts = partial.split('\n');
      partial = parts.pop() ?? '';
      for (const l of parts) {
        let m;
        try {
          m = JSON.parse(l);
        } catch {
          continue;
        }
        if (!authed) {
          const ok = m.type === 'hello' && typeof m.token === 'string' && m.token.length === token.length &&
            crypto.timingSafeEqual(Buffer.from(m.token), Buffer.from(token));
          if (!ok) return sock.destroy();
          authed = true;
          sock.write(`${JSON.stringify({ type: 'tools', tools })}\n`);
        } else if (m.type === 'call') {
          const callId = `c${++callSeq}`;
          pendingCalls.set(callId, { sock, localId: m.callId, chatId });
          send({ type: 'tool', id: chatId, callId, name: String(m.name), args: m.args ?? {} });
        }
      }
    });
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => {});
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(pipe, resolve));
  return {
    pipe,
    token,
    close() {
      for (const [callId, p] of pendingCalls) if (p.chatId === chatId) pendingCalls.delete(callId);
      for (const s of sockets) s.destroy();
      server.close();
      if (!isWin) fs.rmSync(pipe, { force: true });
    },
  };
}

function toolResult(msg) {
  const p = pendingCalls.get(msg.callId);
  if (!p) return;
  pendingCalls.delete(msg.callId);
  const r = msg.result;
  const result =
    r && Array.isArray(r.content)
      ? { content: r.content.filter((c) => c && (c.type === 'text' || c.type === 'image')), isError: !!r.isError }
      : { content: [{ type: 'text', text: 'The panel sent no result.' }], isError: true };
  if (!p.sock.destroyed) p.sock.write(`${JSON.stringify({ type: 'result', callId: p.localId, result })}\n`);
}

// ------------------------------------------------------------ running a reply

const tomlStr = (s) => {
  if (s.includes("'")) throw new Error(`Unsupported path: ${s}`);
  return `'${s.replaceAll('\\', '/')}'`;
};

function argsFor(agent, { sessionId, model, effort, fast }, extra) {
  if (agent === 'codex') {
    const common = [
      '--json',
      '--skip-git-repo-check',
      ...(model ? ['-m', model] : []),
      ...(effort ? ['-c', `model_reasoning_effort='${effort}'`] : []),
      ...(fast ? ['-c', `service_tier='priority'`] : []),
      ...extra.images.map((f) => `--image=${f}`),
      ...(extra.bridge
        ? [
            '-c', `mcp_servers.browser.command=${tomlStr(MCP.command)}`,
            '-c', `mcp_servers.browser.args=[${MCP.args.map(tomlStr).join(',')}]`,
            '-c', `mcp_servers.browser.env_vars=['PAGE_REMIX_PIPE','PAGE_REMIX_TOKEN']`,
            '-c', 'mcp_servers.browser.startup_timeout_sec=30',
            '-c', 'mcp_servers.browser.tool_timeout_sec=900',
            '-c', `mcp_servers.browser.default_tools_approval_mode='approve'`,
          ]
        : []),
    ];
    return sessionId
      ? ['exec', 'resume', sessionId, ...common, '-c', `sandbox_mode='read-only'`, '-']
      : ['exec', ...common, '--sandbox', 'read-only', '--color', 'never', '-'];
  }
  return [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--tools',
    '',
    '--strict-mcp-config',
    ...(extra.mcpConfig ? ['--mcp-config', extra.mcpConfig, '--allowedTools', 'mcp__browser'] : []),
    ...(sessionId ? ['--resume', sessionId] : []),
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
  ];
}

/** Turns one line of the agent's JSON event stream into messages for the panel. */
function parser(agent, id, state) {
  const add = (text) => {
    if (!text) return;
    state.text += text;
    send({ type: 'delta', id, text });
  };
  return (line) => {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (agent === 'codex') {
      if (ev.type === 'thread.started') state.sessionId = ev.thread_id;
      else if (ev.type === 'turn.started') send({ type: 'status', id, text: 'Thinking…' });
      else if (ev.type === 'item.started' && ev.item?.type === 'reasoning') send({ type: 'status', id, text: 'Thinking…' });
      else if (ev.type === 'item.started' && ev.item?.type === 'mcp_tool_call') send({ type: 'status', id, text: 'Using the browser…' });
      else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') add((state.text ? '\n\n' : '') + ev.item.text);
      // Codex's own plan tool: the panel shows it like update_plan
      else if (/^item\.(started|updated|completed)$/.test(ev.type) && ev.item?.type === 'todo_list' && Array.isArray(ev.item.items))
        send({ type: 'plan', id, steps: ev.item.items.slice(0, 12).map((t) => ({ text: String(t?.text ?? '').slice(0, 140), completed: t?.completed === true })) });
      else if (ev.type === 'turn.failed' || ev.type === 'error') state.error = ev.error?.message ?? ev.message ?? 'The agent failed.';
      return;
    }
    // claude stream-json
    if (ev.session_id) state.sessionId = ev.session_id;
    if (ev.type === 'stream_event') {
      const e = ev.event;
      if (e?.type === 'content_block_start' && e.content_block?.type === 'text' && state.text && !state.text.endsWith('\n')) add('\n\n');
      else if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') add(e.delta.text);
      else if (e?.type === 'content_block_start' && e.content_block?.type === 'thinking') send({ type: 'status', id, text: 'Thinking…' });
    } else if (ev.type === 'result') {
      if (ev.is_error || ev.subtype !== 'success') state.error = ev.result || ev.subtype || 'The agent failed.';
      else if (!state.text && typeof ev.result === 'string') add(ev.result);
    }
  };
}

const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

async function chat(msg) {
  const { id, agent, prompt } = msg;
  const a = AGENTS[agent];
  if (!a) throw new Error(`Unknown agent "${agent}"`);
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Empty prompt');
  if (msg.sessionId && !/^[A-Za-z0-9-]{8,80}$/.test(msg.sessionId)) throw new Error('Bad session id');
  if (msg.model && !/^[A-Za-z0-9._:-]{1,80}$/.test(msg.model)) throw new Error('Bad model name');
  if (msg.effort && !/^(minimal|low|medium|high|xhigh|max|ultra)$/.test(msg.effort)) throw new Error('Bad reasoning level');
  const images = Array.isArray(msg.images) ? msg.images.slice(0, 10) : [];
  for (const im of images) if (!IMAGE_TYPES[im?.mime] || typeof im.data !== 'string') throw new Error('Unsupported image');
  const tools = Array.isArray(msg.tools) && msg.tools.length ? msg.tools : null;
  fs.mkdirSync(WORKDIR, { recursive: true });

  send({ type: 'status', id, text: `Starting ${a.name}…` });
  await useShellPath();
  if (msg.cancelled) return send({ type: 'error', id, message: 'Stopped.' });
  const temp = [];
  const bridge = tools ? await openBridge(id, tools) : null;
  const extra = { bridge, images: [], mcpConfig: null };
  if (agent === 'codex') {
    for (const [i, im] of images.entries()) {
      const f = path.join(WORKDIR, `image-${id.slice(0, 8)}-${i}.${IMAGE_TYPES[im.mime]}`);
      fs.writeFileSync(f, Buffer.from(im.data, 'base64'));
      temp.push(f);
      extra.images.push(f);
    }
  }
  if (agent === 'claude' && bridge) {
    extra.mcpConfig = path.join(WORKDIR, `mcp-${id.slice(0, 8)}.json`);
    const config = { mcpServers: { browser: { type: 'stdio', command: MCP.command, args: MCP.args, env: { PAGE_REMIX_PIPE: bridge.pipe, PAGE_REMIX_TOKEN: bridge.token } } } };
    fs.writeFileSync(extra.mcpConfig, JSON.stringify(config));
    temp.push(extra.mcpConfig);
  }
  const cleanup = () => {
    bridge?.close();
    for (const f of temp) fs.rmSync(f, { force: true });
  };

  let args;
  try {
    args = shellArgs(argsFor(agent, msg, extra));
  } catch (e) {
    cleanup();
    throw e;
  }
  const env = { ...process.env, ...(bridge ? { PAGE_REMIX_PIPE: bridge.pipe, PAGE_REMIX_TOKEN: bridge.token, MCP_TOOL_TIMEOUT: '900000' } : {}) };
  // shell on Windows so npm's .cmd shims are found; arguments are fixed, validated or quoted above
  const child = spawn(a.cmd, args, { cwd: WORKDIR, shell: isWin, windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'] });
  running.set(id, child);
  const state = { sessionId: msg.sessionId ?? null, text: '', error: null };
  const onLine = parser(agent, id, state);
  let partial = '';
  let stderr = '';
  child.stdout.on('data', (d) => {
    partial += d;
    const lines = partial.split('\n');
    partial = lines.pop() ?? '';
    lines.forEach((l) => l.trim() && onLine(l));
  });
  child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
  const timer = setTimeout(() => kill(child), TIMEOUT_MS);
  child.on('error', (e) => send({ type: 'error', id, message: `Could not start ${a.cmd}: ${e.message}` }));
  child.on('close', (code) => {
    clearTimeout(timer);
    running.delete(id);
    chats.delete(id);
    cleanup();
    if (partial.trim()) onLine(partial);
    if (msg.cancelled) return send({ type: 'error', id, message: 'Stopped.' });
    if (state.error || (code !== 0 && !state.text)) {
      const hint = /log ?in|auth|unauthori[sz]ed|credential/i.test(stderr + (state.error ?? ''))
        ? ` You may need to log in: run "${a.cmd} login" in a terminal.`
        : '';
      return send({ type: 'error', id, message: `${state.error ?? (stderr.split('\n').filter(Boolean).pop() || `${a.cmd} exited with code ${code}`)}${hint}` });
    }
    send({ type: 'done', id, sessionId: state.sessionId, text: state.text });
  });

  if (agent === 'claude') {
    const content = [
      ...images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.data } })),
      { type: 'text', text: prompt },
    ];
    child.stdin.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
  } else {
    child.stdin.end(prompt);
  }
}

const listener = createListener({ send, shellArgs, kill, workdir: WORKDIR, ready: useShellPath, worker: { start: startWorker, request } });

const usage = createUsage(send);

async function handle(msg) {
  if (typeof msg?.type === 'string' && msg.type.startsWith('listen')) return listener.handle(msg);
  switch (msg?.type) {
    case 'usage':
      return usage.read();
    case 'memoryStart':
      if (!memory) memory = startMemory(send);
      return;
    case 'memoryNext':
      return memory?.next();
    case 'hello':
      return send({ type: 'hello', version: VERSION, agents: msg.speechOnly ? [] : await detect(), speech: speechInfo(), listen: listenInfo() });
    case 'speechStart':
    case 'speechAudio':
    case 'speechStop':
    case 'speechCancel':
      return handleSpeech(msg, send);
    case 'speechDownload':
    case 'speechDownloadCancel':
      return handleSpeechDownload(msg, send);
    case 'chat':
      chats.set(msg.id, msg);
      return chat(msg);
    case 'toolResult':
      return toolResult(msg);
    case 'cancel': {
      const m = chats.get(msg.id);
      if (m) m.cancelled = true;
      return kill(running.get(msg.id));
    }
    default:
      return send({ type: 'error', id: msg?.id, message: 'Unknown message' });
  }
}

// Run directly (node host.mjs, the dev install). The packaged exe calls startHost itself.
if (!globalThis.__pageRemixPackaged) {
  startHost({ command: process.execPath, args: [path.join(path.dirname(fileURLToPath(import.meta.url)), 'mcp.mjs')] });
}
