#!/usr/bin/env node
/**
 * Browser tools for the agent, as a tiny MCP server (stdio, JSON-RPC lines).
 *
 * The companion (host.mjs) starts the agent CLI with this server configured.
 * Each tool call is forwarded over a private local pipe to the companion,
 * which passes it to the Page Remix side panel. The panel runs it in the
 * user's tab (or asks the user first) and sends the result back.
 *
 * The tool list comes from the panel too, so the panel decides what the agent
 * may do (e.g. read-only mode lists no actions).
 *
 * Env: PAGE_REMIX_PIPE (pipe / socket path), PAGE_REMIX_TOKEN (shared secret).
 */
import net from 'node:net';


function out(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}
function lines(stream, onLine) {
  let partial = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    partial += d;
    const parts = partial.split('\n');
    partial = parts.pop() ?? '';
    for (const l of parts) {
      if (!l.trim()) continue;
      try {
        onLine(JSON.parse(l));
      } catch {
        /* ignore malformed lines */
      }
    }
  });
}

// ------------------------------------------------------------ pipe to the companion
let tools = [];
let toolsReady;
const toolsLoaded = new Promise((r) => (toolsReady = r));
const waiting = new Map();
let nextCall = 1;
let sock = null;

function errorResult(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

function callTool(name, args) {
  if (!sock) return Promise.resolve(errorResult('The Page Remix panel is not connected.'));
  const callId = nextCall++;
  return new Promise((resolve) => {
    waiting.set(callId, resolve);
    sock.write(`${JSON.stringify({ type: 'call', callId, name, args: args ?? {} })}\n`);
  });
}

/** Serves the browser tools on stdin/stdout, relaying calls over PAGE_REMIX_PIPE. */
export function startMcp() {
  const PIPE = process.env.PAGE_REMIX_PIPE;
  const TOKEN = process.env.PAGE_REMIX_TOKEN;
  if (PIPE && TOKEN) {
    sock = net.connect(PIPE, () => sock.write(`${JSON.stringify({ type: 'hello', token: TOKEN })}\n`));
    lines(sock, (m) => {
      if (m.type === 'tools') {
        tools = Array.isArray(m.tools) ? m.tools : [];
        toolsReady();
      } else if (m.type === 'result' && waiting.has(m.callId)) {
        waiting.get(m.callId)(m.result);
        waiting.delete(m.callId);
      }
    });
    const fail = () => {
      toolsReady();
      for (const r of waiting.values()) r(errorResult('The Page Remix panel is no longer connected.'));
      waiting.clear();
      sock = null;
    };
    sock.on('error', fail);
    sock.on('close', fail);
  } else {
    toolsReady();
  }

  // ------------------------------------------------------------ MCP over stdio
  lines(process.stdin, async (msg) => {
    const { id, method, params } = msg;
    const reply = (result) => id !== undefined && out({ jsonrpc: '2.0', id, result });
    const error = (code, message) => id !== undefined && out({ jsonrpc: '2.0', id, error: { code, message } });
    try {
      switch (method) {
        case 'initialize':
          return reply({
            protocolVersion: params?.protocolVersion ?? '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'page-remix-browser', version: '1.0.0' },
            instructions: "Tools that see and act in the user's browser tab, next to the Page Remix side panel.",
          });
        case 'ping':
          return reply({});
        case 'tools/list':
          await toolsLoaded;
          return reply({ tools });
        case 'tools/call': {
          await toolsLoaded;
          if (!tools.some((t) => t.name === params?.name)) return reply(errorResult(`Unknown tool "${params?.name}"`));
          return reply(await callTool(params.name, params.arguments));
        }
        default:
          if (method?.startsWith('notifications/')) return;
          return error(-32601, `Method not found: ${method}`);
      }
    } catch (e) {
      return error(-32603, String(e?.message ?? e));
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

// Run directly (node mcp.mjs, the dev install). The packaged exe calls startMcp itself.
if (!globalThis.__pageRemixPackaged) startMcp();
