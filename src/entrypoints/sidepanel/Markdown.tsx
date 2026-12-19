/**
 * A small, dependency-free Markdown renderer for the Ask AI chat.
 * The parser builds a plain tree (see parseMarkdown), and the component turns it into React elements,
 * so raw HTML in the input is never interpreted: it shows up as text.
 */
import { createElement, useEffect, useMemo, useState, type ReactNode } from 'react';
import './markdown.css';

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'br' }
  | { t: 'code'; v: string }
  | { t: 'strong' | 'em' | 'del'; c: Inline[] }
  | { t: 'link'; href: string; c: Inline[] };
export type Align = 'left' | 'center' | 'right' | null;
export type ListItem = { checked: boolean | null; c: Block[] };
export type Block =
  | { t: 'p'; c: Inline[] }
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'quote'; c: Block[] }
  | { t: 'hr' }
  | { t: 'code'; lang: string; code: string; open: boolean }
  | { t: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] };
export interface ParseOptions {
  /** The text is still arriving: unfinished markers at the very end are completed or hidden instead of shown raw. */
  streaming?: boolean;
}

// ---------------------------------------------------------------- blocks

const FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const LIST = /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const TASK = /^\[([ xX])\](?:[ \t]+|$)/;
const DELIM_CELL = /^:?-+:?$/;

const indentOf = (l: string) => l.length - l.trimStart().length;
const isOrdered = (marker: string) => marker[0] >= '0' && marker[0] <= '9';

/** Split a table row on unescaped pipes, dropping the optional outer ones. */
function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '\\' && s[k + 1] === '|') (cur += '|'), k++;
    else if (s[k] === '|') cells.push(cur.trim()), (cur = '');
    else cur += s[k];
  }
  cells.push(cur.trim());
  return cells;
}

const isDelimRow = (l: string) => l.includes('|') && l.includes('-') && splitRow(l).every((c) => DELIM_CELL.test(c));
const isTableStart = (lines: string[], i: number) => i + 1 < lines.length && lines[i].includes('|') && isDelimRow(lines[i + 1]);
const alignOf = (c: string): Align =>
  c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : null;

/** Can line i interrupt a paragraph? (Ordered lists only when they start at 1, so "2024. was…" stays text.) */
function startsBlock(lines: string[], i: number): boolean {
  const l = lines[i];
  if (FENCE.test(l) || HEADING.test(l) || HR.test(l) || QUOTE.test(l) || isTableStart(lines, i)) return true;
  const m = LIST.exec(l);
  return !!m && !!m[3]?.trim() && (!isOrdered(m[2]) || parseInt(m[2], 10) === 1);
}

function stripClosingHashes(s: string): string {
  s = s.trimEnd();
  let j = s.length;
  while (j > 0 && s[j - 1] === '#') j--;
  return j === 0 || s[j - 1] === ' ' || s[j - 1] === '\t' ? s.slice(0, j).trimEnd() : s;
}

/** `tail`: this run of lines ends the (streaming) message, so its last block may be unfinished. */
function parseBlocks(lines: string[], tail: boolean): Block[] {
  const out: Block[] = [];
  let last = lines.length - 1;
  while (last >= 0 && !lines[last].trim()) last--;
  const isTail = (next: number) => tail && next > last;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = FENCE.exec(line))) {
      const [, ind, fence, lang] = m;
      const body: string[] = [];
      let open = true;
      for (i++; i < lines.length; i++) {
        const l = lines[i];
        const t = l.trim();
        if (t.length >= fence.length && t[0] === fence[0] && /^(?:`+|~+)$/.test(t) && indentOf(l) < 4) {
          open = false;
          i++;
          break;
        }
        body.push(l.slice(Math.min(ind.length, indentOf(l))));
      }
      out.push({ t: 'code', lang: lang.toLowerCase(), code: body.join('\n'), open });
    } else if ((m = HEADING.exec(line))) {
      i++;
      out.push({ t: 'h', level: m[1].length, c: parseInline(stripClosingHashes(m[2] ?? ''), isTail(i)) });
    } else if (HR.test(line)) {
      i++;
      out.push({ t: 'hr' });
    } else if (QUOTE.test(line)) {
      const body: string[] = [];
      // quoted lines, plus "lazy" plain lines that continue the quote's paragraph
      while (i < lines.length && lines[i].trim() && (QUOTE.test(lines[i]) || !startsBlock(lines, i))) body.push(lines[i++].replace(QUOTE, ''));
      out.push({ t: 'quote', c: parseBlocks(body, isTail(i)) });
    } else if (isTableStart(lines, i)) {
      const head = splitRow(lines[i]);
      const delim = splitRow(lines[i + 1]);
      const align = head.map((_, k) => (delim[k] ? alignOf(delim[k]) : null));
      const raw: string[][] = [];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes('|'); i++) raw.push(splitRow(lines[i]));
      const end = isTail(i);
      out.push({
        t: 'table',
        align,
        head: head.map((c) => parseInline(c)),
        rows: raw.map((r, ri) => head.map((_, k) => parseInline(r[k] ?? '', end && ri === raw.length - 1))),
      });
    } else if ((m = LIST.exec(line))) {
      const ordered = isOrdered(m[2]);
      const block: Block = { t: 'list', ordered, start: ordered ? parseInt(m[2], 10) : 1, items: [] };
      while (i < lines.length && (m = LIST.exec(lines[i])) && isOrdered(m[2]) === ordered && !HR.test(lines[i])) {
        const ind = m[1].length;
        const contentCol = ind + m[2].length + 1;
        const body = [m[3] ?? ''];
        let lazy = true;
        for (i++; i < lines.length; ) {
          const l = lines[i];
          if (!l.trim()) {
            // a blank line stays in the item only if indented content follows it
            let k = i + 1;
            while (k < lines.length && !lines[k].trim()) k++;
            if (k >= lines.length || indentOf(lines[k]) <= ind) break;
            while (i < k) body.push(''), i++;
            lazy = false;
          } else if (indentOf(l) > ind) {
            body.push(l.slice(Math.min(indentOf(l), contentCol)));
            lazy = true;
            i++;
          } else if (lazy && !LIST.test(l) && !startsBlock(lines, i)) {
            body.push(l.trim());
            i++;
          } else break;
        }
        const task = TASK.exec(body[0]);
        if (task) body[0] = body[0].slice(task[0].length);
        block.items.push({ checked: task ? task[1] !== ' ' : null, c: parseBlocks(body, isTail(i)) });
        while (i < lines.length && !lines[i].trim()) {
          // blank lines between items (a "loose" list): keep going if the next item follows
          let k = i;
          while (k < lines.length && !lines[k].trim()) k++;
          const nx = k < lines.length ? LIST.exec(lines[k]) : null;
          if (!nx || isOrdered(nx[2]) !== ordered) break;
          i = k;
        }
      }
      out.push(block);
    } else {
      const para = [line.trim()];
      for (i++; i < lines.length && lines[i].trim() && !startsBlock(lines, i); i++) para.push(lines[i].trim());
      out.push({ t: 'p', c: parseInline(para.join('\n'), isTail(i)) });
    }
  }
  return out;
}

/** Parse Markdown into a plain block tree. Pure: no DOM, no React. */
export function parseMarkdown(text: string, opts: ParseOptions = {}): Block[] {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/^\t+/, (t) => '    '.repeat(t.length)));
  return parseBlocks(lines, !!opts.streaming);
}

// ---------------------------------------------------------------- inline

interface InlineState {
  s: string;
  i: number;
  tail: boolean;
  noLink: boolean;
}
const SPECIAL = /[\\\n`*_~[h]/g;
const PUNCT = /[!-/:-@[-`{-~]/;
const SAFE_URL = /^(?:https?:\/\/|mailto:)/i;
const isWs = (ch: string | undefined) => ch === undefined || /\s/.test(ch);
const isAlnum = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);
const runAt = (s: string, i: number, ch: string) => {
  let n = 0;
  while (s[i + n] === ch) n++;
  return n;
};

function canClose(s: string, i: number, d: string): boolean {
  if (!s.startsWith(d, i) || isWs(s[i - 1])) return false;
  const n = runAt(s, i, d[0]);
  if (n > d.length && !isWs(s[i + n])) return false; // "*a**b**c*": the "**" opens, it doesn't close
  return d[0] !== '_' || !isAlnum(s[i + n]);
}

function merge(nodes: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const n of nodes) {
    const prev = out[out.length - 1];
    if (n.t === 'text' && prev?.t === 'text') out[out.length - 1] = { t: 'text', v: prev.v + n.v };
    else if (n.t !== 'text' || n.v) out.push(n);
  }
  return out;
}

/** Index of the "]" matching the "[" at i (searched within a bounded window), or -1. */
function bracketEnd(s: string, i: number): number {
  for (let j = i + 1, depth = 0; j < s.length && j < i + 1000; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === '[') depth++;
    else if (s[j] === ']' && depth-- === 0) return j;
  }
  return -1;
}

/** Index of the ")" closing a link target starting at k; -1 = ran off the end, -2 = invalid. */
function parenEnd(s: string, k: number): number {
  for (let j = k, depth = 0; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') j++;
    else if (c === '\n') return -2;
    else if (c === '(') depth++;
    else if (c === ')' && depth-- === 0) return j;
  }
  return -1;
}

/** Recursive-descent span parser. `stops` are the closing delimiters of the enclosing emphasis, innermost last. */
function span(st: InlineState, stops: string[]): { nodes: Inline[]; closed: boolean } {
  const { s } = st;
  const out: Inline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ t: 'text', v: buf });
    buf = '';
  };
  while (st.i < s.length) {
    const i = st.i;
    SPECIAL.lastIndex = i;
    const next = SPECIAL.exec(s)?.index ?? s.length;
    if (next > i) {
      buf += s.slice(i, next);
      st.i = next;
      continue;
    }
    const ch = s[i];
    if (ch === '*' || ch === '_' || ch === '~') {
      for (let k = stops.length - 1; k >= 0; k--) {
        if (!canClose(s, i, stops[k])) continue;
        flush();
        if (k < stops.length - 1) return { nodes: out, closed: false }; // an outer span closes here
        st.i += stops[k].length;
        return { nodes: out, closed: true };
      }
      const n = runAt(s, i, ch);
      if (st.tail && i + n >= s.length) {
        st.i = s.length; // a marker that was just typed: hide it until more arrives
        continue;
      }
      const d = ch === '~' ? '~~' : ch.repeat(n);
      const opens = n <= 3 && (ch !== '~' || n === 2) && !isWs(s[i + n]) && (ch !== '_' || !isAlnum(s[i - 1]));
      if (!opens || stops.length >= 16) {
        buf += s.slice(i, i + n);
        st.i += n;
        continue;
      }
      flush();
      st.i += n;
      const inner = span(st, [...stops, d]);
      if (inner.closed || (st.tail && st.i >= s.length)) {
        const c = merge(inner.nodes);
        out.push(d === '~~' ? { t: 'del', c } : n === 1 ? { t: 'em', c } : n === 2 ? { t: 'strong', c } : { t: 'em', c: [{ t: 'strong', c }] });
      } else out.push({ t: 'text', v: d }, ...inner.nodes);
    } else if (ch === '\\') {
      const nx = s[i + 1];
      if (nx === '\n') flush(), out.push({ t: 'br' });
      else buf += nx && PUNCT.test(nx) ? nx : '\\' + (nx ?? '');
      st.i += 2;
    } else if (ch === '\n') {
      flush();
      out.push({ t: 'br' });
      st.i++;
    } else if (ch === '`') {
      const n = runAt(s, i, '`');
      const tick = '`'.repeat(n);
      let j = s.indexOf(tick, i + n);
      while (j >= 0 && s[j + n] === '`') j = s.indexOf(tick, j + runAt(s, j, '`'));
      if (j < 0 && !st.tail) {
        buf += tick;
        st.i += n;
        continue;
      }
      let v = (j >= 0 ? s.slice(i + n, j) : s.slice(i + n)).replace(/\n/g, ' ');
      if (v.length > 1 && v[0] === ' ' && v[v.length - 1] === ' ' && v.trim()) v = v.slice(1, -1);
      flush();
      if (v) out.push({ t: 'code', v });
      st.i = j >= 0 ? j + n : s.length;
    } else if (ch === '[' && !st.noLink) {
      const close = bracketEnd(s, i);
      const pe = close > 0 && s[close + 1] === '(' ? parenEnd(s, close + 2) : -2;
      if (pe >= 0 || (pe === -1 && st.tail)) {
        const url = pe >= 0 ? (s.slice(close + 2, pe).trim().split(/\s+/)[0] ?? '').replace(/^<(.*)>$/, '$1') : '';
        const c = merge(span({ s: s.slice(i + 1, close), i: 0, tail: false, noLink: true }, []).nodes);
        flush();
        if (pe >= 0 && SAFE_URL.test(url)) out.push({ t: 'link', href: url, c });
        else out.push(...c); // unsafe scheme (or a link still being typed): the text alone
        st.i = pe >= 0 ? pe + 1 : s.length;
      } else {
        buf += ch;
        st.i++;
      }
    } else if (ch === 'h' && !st.noLink && /^https?:\/\/[^\s/]/.test(s.slice(i, i + 9)) && !/[\w/]/.test(s[i - 1] ?? '')) {
      let j = i;
      while (j < s.length && !/[\s<>"`]/.test(s[j])) j++;
      for (;;) {
        const c = s[j - 1];
        const url = s.slice(i, j);
        if (/[.,:;!?'*_~\]]/.test(c)) j--;
        else if (c === ')' && url.split('(').length < url.split(')').length) j--;
        else break;
      }
      flush();
      out.push({ t: 'link', href: s.slice(i, j), c: [{ t: 'text', v: s.slice(i, j) }] });
      st.i = j;
    } else {
      buf += ch;
      st.i++;
    }
  }
  flush();
  return { nodes: out, closed: false };
}

/** Parse one span of inline Markdown. `tail`: the span ends a streaming message. */
export function parseInline(text: string, tail = false): Inline[] {
  return merge(span({ s: text, i: 0, tail, noLink: false }, []).nodes);
}

// ---------------------------------------------------------------- syntax highlighting

export type Token = [cls: string, text: string];
type Step = (s: string, i: number, st: { depth: number; inTag: boolean }) => Token | Token[] | null;

function at(re: RegExp, s: string, i: number): string | null {
  re.lastIndex = i;
  return re.exec(s)?.[0] || null;
}
const COMMENT = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y;
const BLOCK_COMMENT = /\/\*[\s\S]*?(?:\*\/|$)/y;
const STRING = /"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\]|\\[\s\S])*`?/y;
const SIMPLE_STRING = /"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?/y;
const NUMBER = /0[xX][\da-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const IDENT = /[A-Za-z_$][\w$]*/y;
const KEY_AFTER = /[ \t]*:(?!:)/y;
const FALLBACK = /[\w$]+|[\s\S]/y;
const words = (s: string) => new Set(s.split(' '));
const JS_KW = words(
  'as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in instanceof interface keyof let new null of private protected public readonly return set static super switch this throw true try type typeof undefined var void while with yield',
);
const SH_KW = words('if then else elif fi for while until do done case esac in function select return exit export local readonly declare unset source alias set echo cd sudo');

const cLike =
  (kw: Set<string>): Step =>
  (s, i) => {
    let t: string | null;
    if ((t = at(COMMENT, s, i))) return ['com', t];
    if ((t = at(STRING, s, i))) return [at(KEY_AFTER, s, i + t.length) ? 'key' : 'str', t];
    if ((t = at(NUMBER, s, i))) return ['num', t];
    if ((t = at(IDENT, s, i))) return [kw.has(t) ? 'kw' : at(KEY_AFTER, s, i + t.length) ? 'key' : '', t];
    return null;
  };

const css: Step = (s, i, st) => {
  let t: string | null;
  if (s[i] === '{' || s[i] === '}') {
    st.depth = Math.max(0, st.depth + (s[i] === '{' ? 1 : -1));
    return ['', s[i]];
  }
  if ((t = at(BLOCK_COMMENT, s, i))) return ['com', t];
  if ((t = at(SIMPLE_STRING, s, i))) return ['str', t];
  if ((t = at(/@[\w-]+|!important/y, s, i))) return ['kw', t];
  if (st.depth === 0) return (t = at(/[#.]?-?[A-Za-z_][\w-]*/y, s, i)) ? ['tag', t] : null;
  if ((t = at(/#[\da-fA-F]{3,8}\b|(?:\d+\.?\d*|\.\d+)(?:%|[a-zA-Z]+)?/y, s, i))) return ['num', t];
  if ((t = at(/-{0,2}[A-Za-z_][\w-]*/y, s, i))) return [at(KEY_AFTER, s, i + t.length) ? 'key' : '', t];
  return null;
};

const html: Step = (s, i, st) => {
  let t: string | null;
  if (!st.inTag) {
    if ((t = at(/<!--[\s\S]*?(?:-->|$)/y, s, i))) return ['com', t];
    if ((t = at(/<![^>]*>?|<\?[\s\S]*?(?:\?>|$)/y, s, i))) return ['kw', t];
    if ((t = at(/<\/?[A-Za-z][\w:.-]*/y, s, i))) return (st.inTag = true), ['tag', t];
    return (t = at(/[^<]+/y, s, i)) ? ['', t] : null;
  }
  if ((t = at(/\/?>/y, s, i))) return (st.inTag = false), ['tag', t];
  if ((t = at(/"[^"]*"?|'[^']*'?/y, s, i))) return ['str', t];
  if ((t = at(/=[^\s"'>=]+/y, s, i))) return [['', '='], ['str', t.slice(1)]];
  return (t = at(/[^\s"'>/=]+/y, s, i)) ? ['attr', t] : null;
};

const sh: Step = (s, i) => {
  let t: string | null;
  const boundary = i === 0 || /[\s;&|(]/.test(s[i - 1]);
  if (s[i] === '#' && boundary) return ['com', at(/#[^\n]*/y, s, i)!];
  if ((t = at(/"(?:[^"\\]|\\[\s\S])*"?|'[^']*'?/y, s, i))) return ['str', t];
  if ((t = at(/\$\{[^}\n]*\}?|\$[A-Za-z_]\w*|\$[\d@#?$!*-]/y, s, i))) return ['key', t];
  if (boundary && (t = at(/--?[A-Za-z][\w-]*/y, s, i))) return ['attr', t];
  if (boundary && (t = at(/\d+(?:\.\d+)?\b/y, s, i))) return ['num', t];
  if ((t = at(/[A-Za-z_][\w-]*/y, s, i))) return [boundary && SH_KW.has(t) ? 'kw' : '', t];
  return null;
};

const LANGS: Record<string, Step> = {};
const js = cLike(JS_KW);
const json = cLike(words('true false null'));
for (const k of 'js javascript jsx mjs cjs ts typescript tsx'.split(' ')) LANGS[k] = js;
for (const k of 'json jsonc json5'.split(' ')) LANGS[k] = json;
for (const k of 'css scss less'.split(' ')) LANGS[k] = css;
for (const k of 'html htm xml svg xhtml'.split(' ')) LANGS[k] = html;
for (const k of 'bash sh shell zsh console'.split(' ')) LANGS[k] = sh;

/** Tokenize code for display. Unknown languages (and huge inputs) come back as one plain token. */
export function highlight(lang: string, code: string): Token[] {
  const step = LANGS[lang.toLowerCase()];
  if (!step || code.length > 100_000) return [['', code]];
  const out: Token[] = [];
  const st = { depth: 0, inTag: false };
  for (let i = 0; i < code.length; ) {
    const r = step(code, i, st) ?? ['', at(FALLBACK, code, i)!];
    for (const [c, v] of (Array.isArray(r[0]) ? r : [r]) as Token[]) {
      const prev = out[out.length - 1];
      if (prev && prev[0] === c) prev[1] += v;
      else out.push([c, v]);
      i += v.length;
    }
  }
  return out;
}

// ---------------------------------------------------------------- React

type HideCode = (lang: string, code: string) => boolean;

function renderInline(nodes: Inline[]): ReactNode[] {
  return nodes.map((n, k) => {
    switch (n.t) {
      case 'text':
        return n.v;
      case 'br':
        return <br key={k} />;
      case 'code':
        return <code key={k}>{n.v}</code>;
      case 'link':
        return (
          <a key={k} href={n.href} target="_blank" rel="noreferrer">
            {renderInline(n.c)}
          </a>
        );
      default:
        return createElement(n.t, { key: k }, renderInline(n.c));
    }
  });
}

function CodeBlock({ lang, code, open }: { lang: string; code: string; open: boolean }) {
  const [copiedAt, setCopiedAt] = useState(0);
  useEffect(() => {
    if (!copiedAt) return;
    const t = setTimeout(() => setCopiedAt(0), 1500);
    return () => clearTimeout(t);
  }, [copiedAt]);
  const tokens = useMemo(() => highlight(lang, code), [lang, code]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedAt(Date.now());
    } catch {
      // clipboard unavailable (no permission or no focus): leave the label alone
    }
  };
  return (
    <div className={open ? 'md-code md-open' : 'md-code'}>
      <div className="md-code-head">
        <span className="md-lang">{lang || 'text'}</span>
        <button type="button" onClick={copy}>
          {copiedAt ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        <code>{tokens.map(([c, v], k) => (c ? <span key={k} className={`tk-${c}`}>{v}</span> : v))}</code>
      </pre>
    </div>
  );
}

function renderBlocks(blocks: Block[], streaming: boolean, hideCode?: HideCode): ReactNode[] {
  return blocks.map((b, k) => {
    switch (b.t) {
      case 'p':
        return <p key={k}>{renderInline(b.c)}</p>;
      case 'h':
        return createElement(`h${b.level}`, { key: k }, renderInline(b.c));
      case 'hr':
        return <hr key={k} />;
      case 'quote':
        return <blockquote key={k}>{renderBlocks(b.c, streaming, hideCode)}</blockquote>;
      case 'code':
        return hideCode?.(b.lang, b.code) ? null : <CodeBlock key={k} lang={b.lang} code={b.code} open={b.open && streaming} />;
      case 'table':
        return (
          <div key={k} className="md-table">
            <table>
              <thead>
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j} style={b.align[j] ? { textAlign: b.align[j]! } : undefined}>
                      {renderInline(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, ri) => (
                  <tr key={ri}>
                    {r.map((c, j) => (
                      <td key={j} style={b.align[j] ? { textAlign: b.align[j]! } : undefined}>
                        {renderInline(c)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'list': {
        const items = b.items.map((it, j) => {
          if (it.checked === null) return <li key={j}>{renderBlocks(it.c, streaming, hideCode)}</li>;
          const box = <input type="checkbox" checked={it.checked} readOnly tabIndex={-1} onClick={(e) => e.preventDefault()} />;
          const [first, ...rest] = it.c;
          return (
            <li key={j} className="md-task">
              {first?.t === 'p' ? (
                <>
                  <p>
                    {box}
                    {renderInline(first.c)}
                  </p>
                  {renderBlocks(rest, streaming, hideCode)}
                </>
              ) : (
                <>
                  {box}
                  {renderBlocks(it.c, streaming, hideCode)}
                </>
              )}
            </li>
          );
        });
        return b.ordered ? (
          <ol key={k} start={b.start !== 1 ? b.start : undefined}>
            {items}
          </ol>
        ) : (
          <ul key={k}>{items}</ul>
        );
      }
    }
  });
}

/** Render chat Markdown. `hideCode` can drop fenced blocks (e.g. JSON shown as a card elsewhere). */
export function Markdown({ text, streaming, hideCode }: { text: string; streaming?: boolean; hideCode?: HideCode }) {
  const blocks = useMemo(() => parseMarkdown(text, { streaming }), [text, streaming]);
  return <div className="md">{renderBlocks(blocks, !!streaming, hideCode)}</div>;
}
