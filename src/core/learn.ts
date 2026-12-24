/**
 * Prompt building for turning a recording into a mod with an AI model.
 * Used by scripts/learn.ts today, and by the companion app later.
 */
import { APP_OVERVIEW } from './appInfo';
import type { RecordingExport } from './recording';

export interface LearnInput {
  goal: string;
  recording: RecordingExport;
  formatDoc: string;
  /** docs/mod-design.md: how a mod should look inside the extension */
  designDoc: string;
  exampleMod: string;
  agentName: string;
}

export function buildLearnPrompt(i: LearnInput): string {
  return `You are generating a "site mod" for a browser extension. A mod is one JSON document (format "sitemod/1") describing data sources on a website, transform pipelines, and a report view. It contains no code; the extension interprets it.

# Format reference
${i.formatDoc}

${i.designDoc}

# Example of a complete, valid mod
${i.exampleMod}

# The user's goal
${i.goal}

# Recording of the site
The user recorded the JSON traffic of ${i.recording.site} while browsing. It is redacted: secret header values are replaced by "<secret: required by the site>", sensitive fields by "<redacted>", and long strings and arrays are truncated (e.g. "<… 47 more>"). Endpoints, most frequent first:

${JSON.stringify(i.recording.endpoints, null, 1)}

# Rules
- Reply with ONLY the mod JSON. No prose, no markdown fences.
- Use only endpoints that appear in the recording. Never invent endpoints or fields.
- "sites" must contain the origin where the user browses (${i.recording.site}/*).
- Choose source kinds carefully:
  - "http": only for GET JSON endpoints on the same origin as the site (${i.recording.site}) that need no secret headers. The extension re-requests them as the logged-in user.
  - "captured": everything else (POST, GraphQL, other hosts such as API subdomains, requests with secret headers). Set match.urlRegex (escape dots, anchor with ^ when you include the host), match.method, and match.operationName for GraphQL operations. Add "setup" steps telling the user which pages to visit so the data gets loaded.
- Never copy values that identify the user (ids, usernames, emails, tokens) into the mod. Use variables (cookie/json/url/dom/input resolvers) instead.
- Every captured source needs a "key" field so repeated responses are not counted twice.
- Field paths must match the response samples exactly. Use arrays of fallback paths where shapes vary.
- For http sources keep limits modest: maxPages ≤ 10, delayMs ≥ 1000.
- Prefer data from the recorded responses (http or captured sources) over collectors. Use a collector only when the data is not in any response, and only with selectors you can justify.
- Only tell the user to press Refresh if the mod has http sources.
- Make the report serve the goal, and follow "How a mod looks in Page Remix" above for its name, icon and page.
- id: lowercase-with-dashes. version "0.1.0". author "Generated with ${i.agentName}".`;
}

export function buildRepairPrompt(original: string, previousOutput: string, errors: string[]): string {
  return `${original}

# Your previous answer failed validation
Previous answer:
${previousOutput.slice(0, 60_000)}

Errors:
${errors.map((e) => `- ${e}`).join('\n')}

Reply with the corrected, complete mod JSON only.`;
}

/** Pull the JSON object out of a model reply (tolerates fences and chatter). */
export function extractJsonObject(text: string): unknown | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- chat (Ask AI tab)

export interface ChatContext {
  site: string;
  agentName: string;
  formatDoc: string;
  /** docs/mod-design.md: how a mod should look inside the extension */
  designDoc: string;
  exampleMod: string;
  /** Redacted recording (only the endpoints the user ticked), if any. */
  recording: RecordingExport | null;
  /** Compact outline of the current page, for page changes. */
  page: { url: string; title: string; outline: string } | null;
  /** Mods the user has installed for this site (full JSON, so the AI can change or extend them). */
  installed: unknown[];
  /** Mods available in the gallery for this site (to avoid rebuilding what exists). */
  available: { id: string; name: string; description: string }[];
  /** Browser tools offered to the agent: none, reading only, or reading and acting. */
  tools?: 'none' | 'read' | 'act';
  /** The agent can ask the user questions with the ask_user tool (a card in the panel). */
  askUser?: boolean;
  /** The chat so far, when the user switched to this agent mid-chat (see transcriptOf). */
  earlier?: string;
  /** Whether the user allows mods that run code (Settings). */
  scriptsAllowed?: boolean;
  /** How many mods the user has for other sites (list_mods shows them). */
  otherSiteMods?: number;
}

const ASK_RULE =
  "- When you need a decision or a detail only the user knows, call ask_user (from the \"browser\" MCP server) with one short question and a few short options instead of ending your reply with a question. Don't use it for things you can find out yourself, and don't ask again what they already answered.";

const PLAN_RULE =
  '- For a task with several steps (building or fixing a mod, a multi-page task on the site), first call update_plan with 3–7 short steps, then call it again as you go: exactly one step in_progress, finished ones completed. Skip it for quick questions and one-step tasks.';

function toolsSection(tools: ChatContext['tools'], askUser?: boolean): string {
  // askUser means the panel's own tools are offered: ask_user always, update_plan with the browser tools
  const ask = askUser ? `\n${ASK_RULE}` : '';
  const plan = askUser ? `\n${PLAN_RULE}` : '';
  if (!tools || tools === 'none') {
    return (askUser ? '- You cannot browse. Your only tools are ask_user and the extension tools (list_mods, get_mod, extension_info).' : '- You cannot browse or run tools.') + ' Use only what is in this message: the recording, the page outline, the installed mods, and any images the user attached.' + ask;
  }
  return `- You have browser tools (from the "browser" MCP server) that work in the user's real tab, where they are signed in.${tools === 'read' ? ' Right now you may only read: page_snapshot, read_text, screenshot, scroll, hover, wait, list_tabs, network_log, fetch_json, test_mod.' : ' You can read the page and also click, type, press keys, choose options, navigate and open or switch tabs.'}
- When the user asks you to do something on the site, do it with the tools instead of explaining how. Start with page_snapshot, act using its [ref] numbers, and check the result (a new snapshot, or a screenshot when the look matters). Keep going until the task is done or you need the user.
- Use the tools to check selectors and page structure before writing page changes for a mod.
- Data tools for building mods: network_log lists the JSON responses the site loads (seen in the tab since you started, plus the user's recording) and shows any of them; reload or ${tools === 'read' ? 'ask the user to open' : 'open'} the pages whose data you need, then look again. fetch_json makes a GET request on the tab's site as the user, to check an http source's endpoint and paths. test_mod dry-runs a complete mod in the tab (nothing is saved).
- Before you propose a mod, run test_mod on it and fix what it reports (empty fields, unmatched selectors, sources with no rows). Tell the user briefly what the test showed, e.g. how many rows each source found. If a captured source has no data yet, say which page the user should visit.
- Never type passwords, payment or identity details, and never solve CAPTCHAs: ask the user to do that part. Before anything that is hard to undo or visible to others (buying, posting, sending messages, deleting, following, changing settings), make sure the user asked for exactly that.
- Call the tools directly; never ask for permission in chat first. When the user wants to confirm actions, the panel shows them each action and they allow or decline it there.
- The user may stop you or decline an action; then ask what they want instead.
- Some sites need extra access: if a tool says so, tell the user it is waiting for their OK in the panel.${plan}${ask}`;
}

function dataRule(tools: ChatContext['tools']): string {
  return tools && tools !== 'none'
    ? 'use only endpoints that appear in the recording or network_log, or that you checked with fetch_json; never invent endpoints or fields'
    : 'use only endpoints that appear in the recording; never invent endpoints or fields';
}

/** First message of a chat: everything the agent needs, then the user's request. */
export function buildChatPrompt(c: ChatContext, userMessage: string): string {
  // the extension tools come with the panel's own tools (companion v2)
  const about = c.askUser ? `\n${APP_OVERVIEW}\n` : '';
  return `You are the assistant inside "Page Remix", a browser extension. You chat with the user in a side panel next to ${c.site}. You help them get things done on the site, and build "mods": JSON documents (format "sitemod/1") that add reports to the site or change its page. Mods contain no code; the extension interprets them.

# How to answer
- Be brief and plain. Ask one short question when the request is unclear${c.askUser ? ' (with ask_user)' : ''}.
- Before building something, check "Mods that already exist" below. If one already does what the user wants, say which one instead of building it again.
- When you create or change a mod, reply with one or two sentences, then the complete mod JSON in a single \`\`\`json block. Never send partial mods.
- To change one of the user's installed mods, keep its id and raise its version. To build on an installed mod without changing it, write an add-on ("extends").
${toolsSection(c.tools, c.askUser)}
${about}
# Rules for mods
- Default to exact sites including ${c.site}/*. Only when the user explicitly wants all websites or is extending an existing global mod, use "sites": ["*://*/*"] alone. Explain the broad permission. Global mods share local collector history across websites and support page patches. No HTTP or captured sources, variables, embeds, report links or setup links. A global add-on needs a global parent.
- Data sources: ${dataRule(c.tools)}. "http" only for GET JSON endpoints on ${c.site} without secret headers; "captured" for everything else (POST, GraphQL, API subdomains, secret headers), with a "key" and "setup" steps saying which pages to visit. Keep http limits modest (maxPages ≤ 10, delayMs ≥ 1000).
- Page changes ("patches"): only use selectors you can see in the page outline${c.tools && c.tools !== 'none' ? ' or in page_snapshot / test_mod results' : ''}. Prefer stable attributes (data-*, aria-label, ids) over generated class names. The outline skips uninteresting wrapper elements, so never use the child combinator (>) or :nth-child; use descendant selectors (e.g. "section:has(a[data-x])"). Give several fallback selectors when unsure. Embedded content must come from the site or an origin listed in "embeds".
- Scripts ("type": "script" patches) are the last resort: only when no declarative patch, source or collector can do it, and say so in your reply. Keep them short and readable (the user reviews every line), never minified, with no eval, no requests to other origins and nothing that reads passwords or cookies. ${c.scriptsAllowed ? 'This user allows mods that run code.' : 'This user has mods that run code turned off: if a script is the only way, explain why and tell them it needs Settings → Mods that run code.'}
- Never put values that identify the user (ids, usernames, emails, tokens) in a mod.
- Looks: every mod's name, icon and page in the side panel follow "How a mod looks in Page Remix" below, unless the user asks for something else. How a mod changes the website itself is up to the user and you.
- id: lowercase-with-dashes. New mods: version "0.1.0", author "Generated with ${c.agentName}". Add a few "tags".

# Format reference
${c.formatDoc}

${c.designDoc}

# Example of a complete mod
${c.exampleMod}

# Mods that already exist for ${c.site}
${c.available.length ? c.available.map((m) => `- ${m.id}: ${m.name}. ${m.description}`).join('\n') : '(none)'}

# The user's installed mods for ${c.site}
${c.installed.length ? c.installed.map((m) => JSON.stringify(m)).join('\n\n') : '(none)'}${
  c.otherSiteMods ? `\n(The user also has ${c.otherSiteMods} mod${c.otherSiteMods === 1 ? '' : 's'} installed for other sites${c.askUser ? '; list_mods shows them' : ''}.)` : ''
}

# Recording of ${c.site}
${
  c.recording && c.recording.endpoints.length
    ? `Redacted JSON traffic the user recorded (secret header values replaced by "<secret: required by the site>", sensitive fields by "<redacted>", long values cut):\n${JSON.stringify(c.recording.endpoints, null, 1)}`
    : c.tools && c.tools !== 'none'
      ? 'No recording. Use network_log to see the responses the site loads while you work (reload or open the pages with the data first).'
      : 'No recording. If a report needs data, ask the user to turn on Learn (in the Learn tab), use the pages with that data, and come back.'
}

# Page outline (${c.page ? `${c.page.title} — ${c.page.url}` : 'not available'})
${c.page?.outline || '(not available)'}
${
  c.earlier
    ? `
# Earlier in this chat
The user started this chat with another assistant and switched to you. Continue from here; don't repeat what was already done.
${c.earlier}
`
    : ''
}
# The user's message
${userMessage}`;
}

/**
 * The end of a chat as plain text, for an agent that takes over a chat
 * (switching agents starts a new session that hasn't seen it). Newest
 * messages are kept; long ones are cut.
 */
export function transcriptOf(messages: { role: string; text: string }[], maxChars = 8000, perMessage = 1500): string {
  const lines: string[] = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if ((m.role !== 'user' && m.role !== 'assistant') || !m.text.trim()) continue;
    const body = m.text.trim();
    const cut = body.length > perMessage ? `${body.slice(0, perMessage)} […]` : body;
    const line = `${m.role === 'user' ? 'User' : 'Assistant'}: ${cut}`;
    if (used + line.length > maxChars) break;
    lines.unshift(line);
    used += line.length;
  }
  return lines.join('\n\n');
}

export function buildFixMessage(errors: string[]): string {
  return `That mod failed validation in the extension:\n${errors.map((e) => `- ${e}`).join('\n')}\nPlease send the corrected, complete mod JSON.`;
}

/** Mod JSON blocks in a reply (fenced ```json blocks that look like mods). */
export function modsInReply(text: string): unknown[] {
  const out: unknown[] = [];
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) {
    try {
      const v = JSON.parse(m[1]);
      if (v && typeof v === 'object' && (v as { format?: unknown }).format === 'sitemod/1') out.push(v);
    } catch {
      /* not JSON */
    }
  }
  return out;
}
