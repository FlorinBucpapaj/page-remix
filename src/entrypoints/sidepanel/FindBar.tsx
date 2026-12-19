/**
 * "Find in chat" bar for the Ask AI chat.
 *
 * API
 * ---
 *   findMatches(text, query): Array<[start, end]>
 *     Pure matcher. Case-insensitive, ignores diacritics ("cafe" finds "Café"),
 *     treats any run of whitespace as one space, never returns overlapping
 *     matches. Offsets are UTF-16 indices into `text`, end exclusive.
 *     An empty or whitespace-only query returns [].
 *
 *   <FindBar root open onClose version focusKey? />
 *     root     - element whose text is searched (e.g. the messages list). null = nothing to search.
 *     open     - false renders nothing and clears the highlights.
 *     onClose  - called on Esc or the close button. The parent sets open=false.
 *     version  - any value; change it whenever the content under `root` changes
 *                (e.g. a message count + streaming length). Matches are recomputed,
 *                debounced ~80ms (at most ~300ms apart while it keeps changing).
 *     focusKey - optional number; whenever it changes while open, the input is
 *                focused and its text selected (used for Ctrl+F on an open bar).
 *
 *   useFindShortcut(onOpen)
 *     Listens for Ctrl+F / Cmd+F on `document`, prevents the browser default and
 *     calls onOpen. Typical wiring:
 *
 *       const [find, setFind] = useState({ open: false, key: 0 });
 *       useFindShortcut(() => setFind((f) => ({ open: true, key: f.key + 1 })));
 *       <FindBar root={listEl} open={find.open} focusKey={find.key}
 *                version={`${messages.length}:${streamingText.length}`}
 *                onClose={() => setFind((f) => ({ ...f, open: false }))} />
 *
 * Highlights use the CSS Custom Highlight API ('chat-find' for all matches,
 * 'chat-find-current' for the current one), so the React-owned DOM is never
 * mutated. Without that API the bar still counts and scrolls.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import './findbar.css';

/* ------------------------------------------------------------------ matcher */

interface Folded {
  text: string;
  /** For each folded char: [start, end) of the original chars it came from. */
  starts: number[];
  ends: number[];
}

const MARKS = /\p{M}+/gu;
const WS = /\s/;

function foldChar(ch: string): string {
  return ch.toLowerCase().normalize('NFD').replace(MARKS, '');
}

function fold(text: string): Folded {
  let out = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = 0; i < text.length; ) {
    const c = text.charCodeAt(i);
    let len = 1;
    let f: string;
    if (c < 128) {
      // ASCII fast path
      if (c === 32 || (c >= 9 && c <= 13)) f = ' ';
      else f = c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : text[i];
    } else {
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
        const d = text.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) len = 2;
      }
      const ch = text.slice(i, i + len);
      f = WS.test(ch) ? ' ' : foldChar(ch);
    }
    const end = i + len;
    if (f === ' ' && out.endsWith(' ')) f = ''; // collapse whitespace runs
    if (f === '') {
      // combining marks / collapsed spaces belong to the previous char
      if (ends.length) ends[ends.length - 1] = end;
    } else {
      out += f;
      for (let k = 0; k < f.length; k++) {
        starts.push(i);
        ends.push(end);
      }
    }
    i = end;
  }
  return { text: out, starts, ends };
}

// The bar searches the same chat text for every keystroke; fold it once.
let lastText: string | null = null;
let lastFolded: Folded | null = null;
function foldCached(text: string): Folded {
  if (text !== lastText || !lastFolded) {
    lastFolded = fold(text);
    lastText = text;
  }
  return lastFolded;
}

/**
 * Case- and diacritic-insensitive, non-overlapping matches of `query` in `text`
 * as [start, end) UTF-16 offsets. Whitespace runs match any whitespace run.
 */
export function findMatches(text: string, query: string): Array<[number, number]> {
  if (!query || !query.trim() || !text) return [];
  const q = fold(query).text;
  if (!q.trim()) return [];
  const t = foldCached(text);
  const out: Array<[number, number]> = [];
  for (let at = t.text.indexOf(q); at !== -1; at = t.text.indexOf(q, at + q.length)) {
    out.push([t.starts[at], t.ends[at + q.length - 1]]);
  }
  return out;
}

/* ------------------------------------------------------------- DOM search */

/** Inserted between blocks so a match never spans two paragraphs. A noncharacter: never typed. */
const SEP = String.fromCharCode(0xffff);
const SKIP = 'button, textarea, input, select, svg, script, style, noscript, template, [aria-hidden="true"], [data-find-skip]';

function blockOf(el: Element, root: Element, cache: Map<Element, Element>): Element {
  const hit = cache.get(el);
  if (hit) return hit;
  let block: Element;
  if (el === root) block = root;
  else {
    const d = getComputedStyle(el).display;
    block = d === 'inline' || d === 'contents' ? (el.parentElement ? blockOf(el.parentElement, root, cache) : root) : el;
  }
  cache.set(el, block);
  return block;
}

/** Every match of `query` among the rendered text nodes under `root`, as live Ranges. */
function collectRanges(root: HTMLElement, query: string): Range[] {
  if (!query.trim()) return [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      const el = node as Element;
      if (el.matches(SKIP)) return NodeFilter.FILTER_REJECT;
      if (el.getClientRects().length === 0 && getComputedStyle(el).display !== 'contents') return NodeFilter.FILTER_REJECT;
      return el.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  const nodes: Text[] = [];
  const offsets: number[] = [];
  const blocks = new Map<Element, Element>();
  let text = '';
  let prevBlock: Element | null = null;
  let breakNext = false;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType !== Node.TEXT_NODE) {
      breakNext = true; // <br>
      continue;
    }
    const t = n as Text;
    if (!t.data) continue;
    const block = blockOf(t.parentElement ?? root, root, blocks);
    if (text && (breakNext || block !== prevBlock)) text += SEP;
    breakNext = false;
    prevBlock = block;
    nodes.push(t);
    offsets.push(text.length);
    text += t.data;
  }
  if (!nodes.length) return [];

  // last node whose start offset is <= pos
  const nodeAt = (pos: number) => {
    let lo = 0;
    let hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offsets[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  return findMatches(text, query).map(([s, e]) => {
    const a = nodeAt(s);
    const b = nodeAt(e - 1);
    const r = document.createRange();
    r.setStart(nodes[a], s - offsets[a]);
    r.setEnd(nodes[b], e - offsets[b]);
    return r;
  });
}

function scrollableY(el: Element) {
  const o = getComputedStyle(el).overflowY;
  return (o === 'auto' || o === 'scroll' || o === 'overlay') && el.scrollHeight > el.clientHeight;
}
function scrollableX(el: Element) {
  const o = getComputedStyle(el).overflowX;
  return (o === 'auto' || o === 'scroll' || o === 'overlay') && el.scrollWidth > el.clientWidth;
}

/** Centers the range vertically in its scroll container(s); horizontally only when it's out of view. */
function scrollRangeIntoView(range: Range) {
  let el: Element | null = range.startContainer.parentElement;
  let scrolledY = false;
  while (el && el !== document.documentElement && el !== document.body) {
    const y = scrollableY(el);
    const x = scrollableX(el);
    if (y || x) {
      const r = range.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      let dy = 0;
      let dx = 0;
      if (y && !scrolledY) {
        dy = r.top + r.height / 2 - (box.top + box.height / 2);
        scrolledY = true;
      }
      if (x && (r.left < box.left || r.right > box.right)) {
        dx = r.left + r.width / 2 - (box.left + box.width / 2);
      }
      if (dx || dy) el.scrollBy({ left: dx, top: dy });
    }
    el = el.parentElement;
  }
  if (!scrolledY) {
    const r = range.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) window.scrollBy({ top: r.top + r.height / 2 - window.innerHeight / 2 });
  }
}

/** Nearest vertical scroll container of `el`, used to start at the first visible match. */
function scrollerOf(el: Element | null): Element | null {
  for (let p = el; p && p !== document.documentElement; p = p.parentElement) if (scrollableY(p)) return p;
  return null;
}

/* ------------------------------------------------------------- highlights */

const HL_ALL = 'chat-find';
const HL_CURRENT = 'chat-find-current';
const hasHighlights = () => typeof Highlight !== 'undefined' && typeof CSS !== 'undefined' && 'highlights' in CSS;

function paint(ranges: Range[], index: number) {
  if (!hasHighlights()) return;
  if (!ranges.length) {
    clearHighlights();
    return;
  }
  CSS.highlights.set(HL_ALL, new Highlight(...ranges));
  if (index >= 0 && ranges[index]) {
    const cur = new Highlight(ranges[index]);
    cur.priority = 1;
    CSS.highlights.set(HL_CURRENT, cur);
  } else CSS.highlights.delete(HL_CURRENT);
}

function clearHighlights() {
  if (!hasHighlights()) return;
  CSS.highlights.delete(HL_ALL);
  CSS.highlights.delete(HL_CURRENT);
}

/* -------------------------------------------------------------- shortcut */

/** True for Ctrl+F (Cmd+F on macOS), any keyboard layout. */
export function isFindShortcut(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
  return e.key.toLowerCase() === 'f' || e.code === 'KeyF';
}

/** Calls `onOpen` on Ctrl+F / Cmd+F anywhere in the document (and stops the browser's own find). */
export function useFindShortcut(onOpen: () => void) {
  const ref = useRef(onOpen);
  useLayoutEffect(() => {
    ref.current = onOpen;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || !isFindShortcut(e)) return;
      e.preventDefault();
      ref.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, []);
}

/* ------------------------------------------------------------------ icons */

const svg = {
  width: 14,
  height: 14,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2.2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};
const IconSearch = () => (
  <svg {...svg}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
);
const IconUp = () => (
  <svg {...svg}><path d="m6 15 6-6 6 6" /></svg>
);
const IconDown = () => (
  <svg {...svg}><path d="m6 9 6 6 6-6" /></svg>
);
const IconClose = () => (
  <svg {...svg}><path d="M18 6 6 18M6 6l12 12" /></svg>
);

/* ------------------------------------------------------------------- bar */

export interface FindBarProps {
  root: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  /** Bump when the content under `root` changes. */
  version: unknown;
  /** Change it to refocus and select the input of an already open bar. */
  focusKey?: number;
}

type Reason = 'query' | 'refresh';
const DEBOUNCE = 80;
const MAX_WAIT = 300;

export function FindBar({ root, open, onClose, version, focusKey }: FindBarProps) {
  const [query, setQuery] = useState('');
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(-1);
  const [searched, setSearched] = useState(''); // the query the current count belongs to

  const inputRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const rangesRef = useRef<Range[]>([]);
  const indexRef = useRef(-1);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<Reason | null>(null);
  const pendingSinceRef = useRef(0);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  // latest props/state for the imperative helpers
  const live = useRef({ root, query, open });
  useLayoutEffect(() => {
    live.current = { root, query, open };
  });

  const select = useCallback((i: number, scroll: boolean) => {
    const ranges = rangesRef.current;
    indexRef.current = i;
    setIndex(i);
    paint(ranges, i);
    if (scroll && i >= 0 && ranges[i] && !ranges[i].collapsed) scrollRangeIntoView(ranges[i]);
  }, []);

  const compute = useCallback(
    (reason: Reason) => {
      const { root: r, query: q, open: o } = live.current;
      const ranges = o && r ? collectRanges(r, q) : [];
      rangesRef.current = ranges;
      setCount(ranges.length);
      setSearched(q);
      let i = -1;
      if (ranges.length) {
        if (reason === 'query') {
          // start at the first match that isn't above the visible area
          const sc = scrollerOf(r);
          const top = sc ? sc.getBoundingClientRect().top : 0;
          i = ranges.findIndex((x) => x.getBoundingClientRect().bottom >= top);
          if (i < 0) i = 0;
        } else i = Math.min(Math.max(indexRef.current, 0), ranges.length - 1);
      }
      select(i, reason === 'query');
    },
    [select],
  );

  const cancel = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    pendingRef.current = null;
    pendingSinceRef.current = 0;
  }, []);

  const flush = useCallback(() => {
    const reason = pendingRef.current;
    cancel();
    if (reason) compute(reason);
  }, [cancel, compute]);

  const schedule = useCallback(
    (reason: Reason) => {
      if (reason === 'query' || !pendingRef.current) pendingRef.current = reason;
      const now = performance.now();
      if (!pendingSinceRef.current) pendingSinceRef.current = now;
      if (timerRef.current) clearTimeout(timerRef.current);
      // streaming bumps `version` constantly: don't let a trailing debounce starve the refresh
      const wait = Math.max(0, Math.min(DEBOUNCE, pendingSinceRef.current + MAX_WAIT - now));
      timerRef.current = setTimeout(flush, wait);
    },
    [flush],
  );

  // query typed (or bar reopened): search, then jump to the first visible match
  useEffect(() => {
    if (!open) return;
    if (!query.trim()) {
      cancel();
      compute('query');
    } else schedule('query');
  }, [open, query, cancel, compute, schedule]);

  // content changed: recount, keep the current index, don't scroll
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (open) schedule('refresh');
  }, [root, version]); // eslint-disable-line react-hooks/exhaustive-deps

  // closing clears everything
  useEffect(() => {
    if (open) return;
    cancel();
    rangesRef.current = [];
    indexRef.current = -1;
    setCount(0);
    setIndex(-1);
    setSearched('');
    clearHighlights();
    const prev = prevFocusRef.current;
    prevFocusRef.current = null;
    if (prev && prev.isConnected && (!document.activeElement || document.activeElement === document.body)) {
      prev.focus({ preventScroll: true });
    }
  }, [open, cancel]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      clearHighlights();
    };
  }, []);

  // focus + select on open and whenever focusKey changes
  useLayoutEffect(() => {
    if (!open) return;
    const input = inputRef.current;
    if (!input) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && !barRef.current?.contains(active)) prevFocusRef.current = active;
    input.focus();
    input.select();
  }, [open, focusKey]);

  const step = useCallback(
    (dir: 1 | -1) => {
      if (pendingRef.current) flush();
      const n = rangesRef.current.length;
      if (!n) return;
      const cur = indexRef.current;
      const next = cur < 0 ? (dir === 1 ? 0 : n - 1) : (cur + dir + n) % n;
      select(next, true);
    },
    [flush, select],
  );

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === 'Enter' && e.target === inputRef.current && !e.nativeEvent.isComposing) {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    }
  };

  if (!open) return null;

  const blank = !query.trim();
  const noResults = !blank && !count && searched === query; // not while the debounce is pending
  const status = blank ? '' : count ? `${index + 1} of ${count}` : noResults ? 'No results' : '';

  return (
    <div ref={barRef} className="find-bar" role="search" data-find-skip="" onKeyDown={onKeyDown}>
      <div className={`find-field${noResults ? ' none' : ''}`}>
        <span className="find-icon">
          <IconSearch />
        </span>
        <input
          ref={inputRef}
          className="find-input"
          type="text"
          value={query}
          placeholder="Find in chat"
          aria-label="Find in chat"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="find-count" aria-live="polite" aria-atomic="true">
          {status}
        </span>
      </div>
      <button type="button" className="find-btn" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!count} onClick={() => step(-1)}>
        <IconUp />
      </button>
      <button type="button" className="find-btn" aria-label="Next match" title="Next match (Enter)" disabled={!count} onClick={() => step(1)}>
        <IconDown />
      </button>
      <button type="button" className="find-btn" aria-label="Close find" title="Close (Esc)" onClick={onClose}>
        <IconClose />
      </button>
    </div>
  );
}
