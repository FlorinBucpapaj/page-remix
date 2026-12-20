/**
 * Voice input on every page: a mic button in the text box you're in (search
 * boxes, inputs, text areas, rich editors). Click it, or press Ctrl+Shift+D
 * (hold to talk, or tap to start and tap again to stop), and speak; the words
 * appear as you talk and are cleaned up when you stop. Esc discards.
 *
 * Speech is turned into text on this computer by the companion's local model.
 * Registered on all sites only while Settings → Voice input is on.
 */
import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { dictationDraft, dictationText, removeFillers, spliceDictation } from '@/core/voiceText';
import { extensionAlive, sendToExtension } from '@/lib/context';
import { LEVEL_HISTORY, openMicSetup, startVoice, type VoiceControl } from '@/lib/voice/client';
import { errorText, silentMicText, type VoiceError, type VoicePhase } from '@/lib/voice/protocol';
import { drawWave } from '@/lib/voice/wave';

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

const TEXT_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', '']);
const HOLD_MS = 400;
const MIC_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>';
const STOP_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor"/></svg>';
const SEND_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
const X_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
const ALERT_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>';

const CSS = `
:host { all: initial; }
.root { position: fixed; inset: 0 auto auto 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;
  font: 500 13px/1.3 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #fafafa; }
button { all: unset; box-sizing: border-box; cursor: pointer; display: grid; place-items: center; pointer-events: auto; }
button:focus-visible { outline: 2px solid #60a5fa; outline-offset: 1px; }
svg { width: 100%; height: 100%; display: block; }
.mic { pointer-events: none; position: fixed; border-radius: 999px; background: rgba(24,24,27,.86); color: #fafafa; padding: 5px;
  box-shadow: 0 1px 4px rgba(0,0,0,.25); opacity: 0; transform: scale(.9);
  transition: opacity .14s ease-out, transform .14s ease-out, background .12s; }
.mic.show { pointer-events: auto; opacity: .92; transform: scale(1); }
.mic:hover { opacity: 1; background: rgba(39,39,42,.96); }
.mic.busy { animation: pr-pulse 1s ease-in-out infinite; }
@keyframes pr-pulse { 50% { opacity: .55; } }
.pill { position: fixed; display: flex; align-items: center; gap: 4px; height: 32px; padding: 2px; box-sizing: border-box;
  border-radius: 999px; background: rgba(24,24,27,.94); border: 1px solid rgba(255,255,255,.08);
  box-shadow: 0 4px 18px rgba(0,0,0,.28); pointer-events: auto; white-space: nowrap;
  transform-origin: right center; animation: pr-in .26s ease-out; }
@keyframes pr-in { from { opacity: 0; transform: scale(.94) translateY(-3px); } }
@media (prefers-reduced-motion: reduce) { .pill, .mic { animation: none !important; transition: none !important; } }
.wave { display: block; width: 112px; height: 22px; margin: 0 6px; color: #fafafa; }
.pill .icon.send { background: #fafafa; color: #18181b; padding: 6px; }
.pill .icon.send:hover { background: #e4e4e7; }
.pill .icon.send.queued { opacity: .55; pointer-events: none; }
.pill .icon { width: 26px; height: 26px; border-radius: 999px; padding: 6px; color: #fafafa; }
.pill .icon:hover { background: rgba(255,255,255,.12); }
.pill .stop { padding: 7px; }
.spin { width: 26px; height: 26px; display: grid; place-items: center; }
.spin::after { content: ''; width: 14px; height: 14px; border-radius: 50%; border: 2px solid rgba(255,255,255,.25);
  border-top-color: #fafafa; animation: pr-spin .7s linear infinite; }
@keyframes pr-spin { to { transform: rotate(360deg); } }
.msg { padding: 0 6px 0 10px; color: #d4d4d8; max-width: 320px; overflow: hidden; text-overflow: ellipsis; }
.err .lead { width: 16px; height: 16px; margin-left: 8px; color: #f87171; flex: none; }
.act { padding: 0 10px; height: 26px; border-radius: 999px; background: rgba(255,255,255,.12); font-weight: 600; }
.act:hover { background: rgba(255,255,255,.2); }
.bubble { position: fixed; max-width: min(520px, calc(100vw - 24px)); padding: 6px 10px; border-radius: 10px; box-sizing: border-box;
  background: rgba(24,24,27,.94); border: 1px solid rgba(255,255,255,.08); box-shadow: 0 4px 18px rgba(0,0,0,.28);
  white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.4; }
.bubble .tent { opacity: .55; }
.bubble .warn { color: #fbbf24; }
.hint { position: fixed; padding: 3px 8px; border-radius: 6px; background: rgba(24,24,27,.94); color: #d4d4d8; font-size: 12px; }
`;

interface Recording {
  el: Field;
  kind: 'value' | 'rich';
  ctl: VoiceControl;
  phase: VoicePhase;
  levels: number[];
  draft: ReturnType<typeof dictationDraft>;
  finalized: boolean;
  /** rich editors: where the text goes */
  range: Range | null;
  committed: string;
  tentative: string;
  /** shown above the box: the microphone sends only silence */
  warning: string;
  /** started by holding the shortcut */
  pressAt: number;
  /** the send arrow was clicked: press Enter in the box once the text is in */
  sendAfter: boolean;
}

export default defineUnlistedScript(() => {
  const g = window as unknown as Record<symbol, unknown>;
  const KEY = Symbol.for('page-remix-voice');
  if (g[KEY]) return;
  g[KEY] = true;

  // ------------------------------------------------------------ UI
  document.querySelectorAll('[data-page-remix-voice]').forEach((n) => n.remove()); // left by a previous version
  const host = document.createElement('div');
  host.setAttribute('data-page-remix-voice', '');
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `<style>${CSS}</style><div class="root"></div>`;
  const root = shadow.querySelector('.root') as HTMLDivElement;
  const mic = document.createElement('button');
  mic.className = 'mic';
  mic.innerHTML = MIC_SVG;
  mic.setAttribute('aria-label', 'Start voice input');
  mic.title = 'Voice input (Ctrl+Shift+D): click, or hold the keys to talk';
  root.append(mic);
  let pill: HTMLDivElement | null = null;
  let wave: HTMLCanvasElement | null = null;
  let bubble: HTMLDivElement | null = null;
  let pillTimer: ReturnType<typeof setTimeout> | undefined;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  const mount = () => {
    if (!host.isConnected) document.documentElement.append(host);
  };

  let focused: Field | null = null;
  let hovered: Field | null = null;
  let rec: Recording | null = null;
  /** what the pill is attached to while it shows an error or a notice */
  let noticeFor: Field | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let raf = 0;
  let layoutTimer: ReturnType<typeof setTimeout> | undefined;
  let alive = true;

  function teardown() {
    if (!alive) return;
    alive = false;
    delete g[KEY];
    if (extensionAlive()) browser.storage.onChanged.removeListener(onStorage);
    discard();
    clearTimeout(layoutTimer);
    clearTimeout(pillTimer);
    clearTimeout(hideTimer);
    cancelAnimationFrame(raf);
    host.remove();
    for (const [type, fn, opts] of listeners) window.removeEventListener(type, fn, opts);
  }

  // ------------------------------------------------------------ which box
  function fieldOf(node: EventTarget | null | undefined): Field | null {
    if (!(node instanceof HTMLElement)) return null;
    if (node instanceof HTMLTextAreaElement) return node.disabled || node.readOnly ? null : node;
    if (node instanceof HTMLInputElement) {
      const type = (node.getAttribute('type') ?? '').toLowerCase();
      return TEXT_INPUTS.has(type) && !node.disabled && !node.readOnly ? node : null;
    }
    if (node.isContentEditable) {
      // the editing host, not a paragraph inside it
      let el: HTMLElement = node;
      while (el.parentElement?.isContentEditable) el = el.parentElement;
      return el;
    }
    return null;
  }
  const fromEvent = (e: Event) => fieldOf(e.composedPath()[0] ?? e.target);
  const usable = (el: Field) => {
    if (!el.isConnected || fieldOf(el) !== el) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 60 && r.height >= 16 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  };
  const isValueBox = (el: Field): el is HTMLInputElement | HTMLTextAreaElement => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;

  // ------------------------------------------------------------ layout
  function place() {
    raf = 0;
    if (!alive) return;
    const target = rec?.el ?? noticeFor ?? focused ?? hovered;
    if (!extensionAlive()) return teardown();
    if (!target || !target.isConnected || fieldOf(target) !== target) {
      if (rec) discard();
      mic.classList.remove('show');
      return;
    }
    const r = target.getBoundingClientRect();
    const tall = r.height > 60;
    const s = tall ? 28 : Math.max(20, Math.min(28, r.height - 8));
    const x = Math.min(innerWidth - s - 4, r.right - s - 6);
    const y = tall ? r.bottom - s - 6 : r.top + (r.height - s) / 2;
    const showMic = !pill && usable(target);
    mic.style.cssText = `left:${x}px;top:${y}px;width:${s}px;height:${s}px;`;
    mic.classList.toggle('show', showMic);

    if (pill) {
      // just under the box, right-aligned, so it never covers what you're dictating (above if there's no room)
      const pw = pill.offsetWidth;
      const right = Math.min(innerWidth - 4, r.right);
      const below = r.bottom + 6;
      const pillTop = below + 32 <= innerHeight - 4 ? below : Math.max(4, r.top - 38);
      pill.style.left = `${Math.max(4, right - pw)}px`;
      pill.style.top = `${pillTop}px`;
      if (bubble) {
        const bw = bubble.offsetWidth;
        const bh = bubble.offsetHeight;
        const above = r.top - bh - 6;
        bubble.style.left = `${Math.max(4, Math.min(innerWidth - bw - 4, r.left))}px`;
        bubble.style.top = `${above > 4 && pillTop > r.top ? above : pillTop > r.top ? pillTop + 38 : r.bottom + 6}px`;
      }
    }
    // Scroll/resize are immediate. Poll only for otherwise unobservable layout shifts.
    layoutTimer = setTimeout(schedule, 250);
  }
  const schedule = () => {
    if (!alive) return;
    if (!rec && !noticeFor && !focused && !hovered && !host.isConnected) return;
    clearTimeout(layoutTimer);
    mount();
    if (!raf) raf = requestAnimationFrame(place);
  };

  // ------------------------------------------------------------ pill
  function closePill() {
    clearTimeout(pillTimer);
    pill?.remove();
    bubble?.remove();
    pill = bubble = null;
    wave = null;
    noticeFor = null;
    schedule();
  }
  function button(cls: string, label: string, svg: string, onClick: () => void) {
    const b = document.createElement('button');
    b.className = cls;
    b.innerHTML = svg;
    b.setAttribute('aria-label', label);
    b.title = label;
    b.addEventListener('pointerdown', (e) => e.preventDefault()); // keep focus in the text box
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted) onClick();
    });
    return b;
  }
  function renderPill() {
    if (!rec) return;
    clearTimeout(pillTimer);
    if (!pill) {
      pill = document.createElement('div');
      pill.className = 'pill';
      pill.setAttribute('role', 'group');
      pill.setAttribute('aria-label', 'Voice input');
      root.append(pill);
    }
    pill.className = 'pill';
    pill.replaceChildren();
    // [stop] [waveform] [send]: stop puts the text in the box; send also sends it (presses Enter)
    if (rec.phase === 'transcribing') {
      const s = document.createElement('span');
      s.className = 'spin';
      s.setAttribute('role', 'status');
      s.setAttribute('aria-label', 'Transcribing');
      pill.append(s);
    } else {
      pill.append(button('icon stop', 'Stop (Esc discards)', STOP_SVG, () => rec?.ctl.stop()));
    }
    wave = document.createElement('canvas');
    wave.className = 'wave';
    pill.append(wave);
    const send = button(`icon send${rec.sendAfter ? ' queued' : ''}`, 'Stop and send', SEND_SVG, () => {
      if (!rec) return;
      rec.sendAfter = true;
      rec.ctl.stop();
      renderPill();
    });
    pill.append(send);
    drawWave(wave, rec.levels, reducedMotion.matches);
    schedule();
  }
  function notice(el: Field, text: string, ms = 1800) {
    closePill();
    noticeFor = el;
    pill = document.createElement('div');
    pill.className = 'pill';
    const m = document.createElement('span');
    m.className = 'msg';
    m.setAttribute('role', 'status');
    m.textContent = text;
    pill.append(m);
    root.append(pill);
    pillTimer = setTimeout(closePill, ms);
    schedule();
  }
  function showError(el: Field, error: VoiceError | undefined) {
    closePill();
    noticeFor = el;
    const e = error ?? { code: 'failed', message: '' };
    pill = document.createElement('div');
    pill.className = 'pill err';
    pill.setAttribute('role', 'alert');
    const lead = document.createElement('span');
    lead.className = 'lead';
    lead.innerHTML = ALERT_SVG;
    const m = document.createElement('span');
    m.className = 'msg';
    m.textContent = errorText(e);
    m.title = e.message;
    pill.append(lead, m);
    if (e.code === 'mic-permission') {
      const a = button('act', 'Allow microphone', '', () => {
        openMicSetup();
        closePill();
      });
      a.textContent = 'Allow microphone';
      pill.append(a);
    } else if (e.code !== 'companion' && e.code !== 'companion-old' && e.code !== 'model' && e.code !== 'no-mic') {
      const a = button('act', 'Retry', '', () => {
        closePill();
        begin(el);
      });
      a.textContent = 'Retry';
      pill.append(a);
    }
    pill.append(button('icon', 'Dismiss', X_SVG, closePill));
    root.append(pill);
    pillTimer = setTimeout(closePill, 10_000);
    schedule();
  }
  function renderBubble() {
    if (!rec) return;
    const rich = rec.kind === 'rich';
    const text = rich ? dictationText(rec.committed) : '';
    const tent = rich ? rec.tentative.trim() : '';
    if (!text && !tent && !rec.warning) {
      bubble?.remove();
      bubble = null;
      return;
    }
    if (!bubble) {
      bubble = document.createElement('div');
      bubble.className = 'bubble';
      bubble.setAttribute('aria-live', 'polite');
      root.append(bubble);
    }
    const t = document.createElement('span');
    t.className = 'tent';
    t.textContent = (text ? ' ' : '') + tent;
    const parts: Node[] = [];
    if (rec.warning) {
      const w = document.createElement('div');
      w.className = 'warn';
      w.setAttribute('role', 'alert');
      w.textContent = rec.warning;
      parts.push(w);
    }
    bubble.replaceChildren(...parts, document.createTextNode(text), t);
    schedule();
  }

  // ------------------------------------------------------------ writing into the box
  function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string, caret: number) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    // the native setter, so frameworks that track the value (React) see a real change
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText' }));
    try {
      if (document.activeElement === el || el.getRootNode() !== document) el.setSelectionRange(caret, caret);
    } catch {
      /* email/url inputs have no selection */
    }
  }
  function writeLive(r: Recording, text: string) {
    const el = r.el as HTMLInputElement | HTMLTextAreaElement;
    if (!el.isConnected || fieldOf(el) !== el) return;
    const next = r.draft(el.value, text, el.selectionStart ?? el.value.length);
    if (next && next.value !== el.value) setValue(el, next.value, next.caret);
  }
  function insertRich(r: Recording, text: string) {
    const el = r.el;
    el.focus({ preventScroll: true });
    if (fieldOf(el) !== el || (el.getRootNode() as Document | ShadowRoot).activeElement !== el) return;
    const sel = getSelection();
    let range = r.range;
    if (!range || !el.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }
    sel?.removeAllRanges();
    sel?.addRange(range);
    // The text before the cursor decides the joining space and the capital, as in text boxes.
    // (zero-width characters are editors' placeholders for empty lines, not text)
    // Placeholders ("Send a message") sit inside the editor as non-editable nodes: they aren't text.
    let before = '';
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (range.comparePoint(n, 0) > 0) break; // after the cursor
      const locked = n.parentElement?.closest('[contenteditable="false"]');
      if (locked && el.contains(locked)) continue;
      const s = n.textContent ?? '';
      before += n === range.startContainer ? s.slice(0, range.startOffset) : s;
    }
    before = before.replace(/[\uFEFF\u200B]/g, '');
    const t = spliceDictation(before, '', text).value.slice(before.length);
    // Editors that keep their own model (Slate, which Twitch chat uses, Lexical, …) only accept
    // text through beforeinput, like real typing; text put straight into their DOM is invisible to
    // them (the placeholder stays, sending posts nothing, and the next key can crash the editor).
    // An editor that takes it cancels the event and inserts the text itself.
    const typed = new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      composed: true,
      inputType: 'insertText',
      data: t,
      targetRanges: [new StaticRange({ startContainer: range.startContainer, startOffset: range.startOffset, endContainer: range.endContainer, endOffset: range.endOffset })],
    });
    if (!el.dispatchEvent(typed)) return;
    // Plain contenteditable and editors that watch the DOM (ProseMirror, Draft.js): the browser's own insert.
    if (!document.execCommand('insertText', false, t)) {
      range.deleteContents();
      const node = document.createTextNode(t);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel?.removeAllRanges();
      sel?.addRange(range);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: t }));
    }
  }

  // ------------------------------------------------------------ recording
  function begin(el: Field, pressAt = 0) {
    if (!alive || !usable(el)) return;
    if (!extensionAlive()) return teardown();
    closePill();
    rec?.ctl.cancel();
    const valueBox = isValueBox(el);
    let range: Range | null = null;
    if (!valueBox) {
      const sel = getSelection();
      if (sel?.rangeCount && el.contains(sel.getRangeAt(0).commonAncestorContainer)) range = sel.getRangeAt(0).cloneRange();
    }
    const v = valueBox ? el.value : '';
    const s = valueBox ? (el.selectionStart ?? v.length) : 0;
    const e = valueBox ? (el.selectionEnd ?? v.length) : 0;
    const r: Recording = {
      el,
      kind: valueBox ? 'value' : 'rich',
      ctl: { stop() {}, cancel() {} },
      phase: 'starting',
      levels: [],
      draft: dictationDraft(v, s, e),
      finalized: false,
      range,
      committed: '',
      tentative: '',
      warning: '',
      pressAt,
      sendAfter: false,
    };
    rec = r;
    let drawPending = false;
    r.ctl = startVoice({
      phase(phase, error) {
        if (rec !== r) return;
        r.phase = phase;
        if ((phase === 'idle' || phase === 'error') && !r.finalized && valueBox) writeLive(r, '');
        if (phase === 'idle') {
          rec = null;
          if (!noticeFor) closePill();
        } else if (phase === 'error') {
          rec = null;
          showError(el, error);
        } else renderPill();
      },
      level(v) {
        if (rec !== r) return;
        r.levels.push(v);
        if (r.levels.length > LEVEL_HISTORY) r.levels.splice(0, r.levels.length - LEVEL_HISTORY);
        if (!drawPending) {
          drawPending = true;
          requestAnimationFrame(() => {
            drawPending = false;
            if (wave && rec === r) drawWave(wave, r.levels, reducedMotion.matches);
          });
        }
      },
      mic(silent, device) {
        if (rec !== r) return;
        r.warning = silent ? silentMicText(device) : '';
        renderBubble();
      },
      preview(committed, tentative) {
        if (rec !== r) return;
        r.committed = committed;
        r.tentative = tentative;
        if (r.kind === 'value') writeLive(r, dictationText(committed, tentative));
        else renderBubble();
      },
      final(text, heard) {
        if (rec !== r) return;
        if (!el.isConnected || fieldOf(el) !== el) return discard();
        r.finalized = true;
        const clean = removeFillers(text);
        bubble?.remove();
        bubble = null;
        if (!clean) {
          if (valueBox) writeLive(r, '');
          rec = null;
          notice(el, heard ? 'Nothing to add' : 'No speech heard');
          return;
        }
        if (valueBox) writeLive(r, clean);
        else insertRich(r, clean);
        // let the page's framework take in the text before "pressing" Enter
        if (r.sendAfter) setTimeout(() => pressEnter(el), 80);
      },
    });
    renderPill();
  }
  /**
   * What pressing Enter in the box does: chat boxes send on the Enter key, search
   * boxes submit their form. A page that handled the key cancels it; otherwise the
   * box's form is submitted the way the browser would.
   */
  function pressEnter(el: Field) {
    if (!el.isConnected || fieldOf(el) !== el) return;
    el.focus({ preventScroll: true });
    const key = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
    const handled = !el.dispatchEvent(new KeyboardEvent('keydown', key));
    if (!handled) el.dispatchEvent(new KeyboardEvent('keypress', { ...key, charCode: 13 }));
    el.dispatchEvent(new KeyboardEvent('keyup', key));
    if (!handled && el instanceof HTMLInputElement && el.form) el.form.requestSubmit();
  }

  /** Esc: throw the recording away and put the box back as it was. */
  function discard() {
    const r = rec;
    if (!r) return;
    rec = null;
    r.ctl.cancel();
    if (r.kind === 'value' && !r.finalized) writeLive(r, '');
    closePill();
  }

  // ------------------------------------------------------------ events
  const listeners: [string, (e: any) => void, boolean | AddEventListenerOptions][] = [];
  type Events = WindowEventMap & Pick<DocumentEventMap, 'visibilitychange'>;
  const on = <K extends keyof Events>(type: K, fn: (e: Events[K]) => void, opts: boolean | AddEventListenerOptions = true) => {
    const wrapped = (e: Events[K]) => {
      if (!alive) return;
      if (!extensionAlive()) return teardown();
      fn(e);
    };
    window.addEventListener(type, wrapped as EventListener, opts);
    listeners.push([type, wrapped, opts]);
  };

  on('scroll', schedule, { capture: true, passive: true });
  on('resize', schedule);
  on('blur', (e) => {
    if (e.target === window && rec?.pressAt) rec.ctl.stop();
  });
  on('pagehide', discard);
  on('visibilitychange', () => {
    if (document.hidden) rec?.ctl.stop();
  });
  on('focusin', (e) => {
    if (!e.isTrusted) return;
    const f = fromEvent(e);
    focused = f;
    if (f) {
      clearTimeout(hideTimer);
      schedule();
    }
  });
  on('focusout', () => {
    // focus may move into a shadow root or our own button; check on the next tick
    setTimeout(() => {
      let a: Element | null = document.activeElement;
      while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
      focused = fieldOf(a);
      schedule();
    }, 0);
  });
  on('pointerover', (e) => {
    if (!e.isTrusted) return;
    const f = fromEvent(e);
    if (f) {
      clearTimeout(hideTimer);
      hovered = f;
      schedule();
    } else if (hovered && e.composedPath()[0] !== host && !e.composedPath().includes(host)) {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        hovered = null;
        schedule();
      }, 600);
    }
  }, { capture: true, passive: true });

  mic.addEventListener('pointerdown', (e) => e.preventDefault());
  mic.addEventListener('pointerenter', () => clearTimeout(hideTimer));
  mic.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const el = focused ?? hovered;
    if (!e.isTrusted || !el || !mic.classList.contains('show')) return;
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    begin(el);
  });

  on('keydown', (e) => {
    if (!e.isTrusted || e.isComposing) return;
    if (e.key === 'Escape' && rec) {
      e.preventDefault();
      e.stopImmediatePropagation();
      discard();
      return;
    }
    const isShortcut = (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyD';
    if (!isShortcut) return;
    const f = rec?.el ?? fromEvent(e);
    if (!f) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (rec) {
      if (rec.phase === 'starting' || rec.phase === 'recording') rec.ctl.stop();
    } else begin(f, performance.now());
  });
  on('keyup', (e) => {
    // holding the shortcut: let go to stop (push to talk). A short tap keeps recording.
    if (!e.isTrusted || !rec?.pressAt) return;
    if (e.code !== 'KeyD' && e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Meta') return;
    const held = performance.now() - rec.pressAt;
    rec.pressAt = 0;
    if (held >= HOLD_MS) rec.ctl.stop();
  });

  // turned off in Settings: leave this page alone from now on
  const onStorage: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area !== 'local') return;
    if (changes.accessRevision) {
      void sendToExtension<boolean>({ type: 'voice:enabled' }).then((enabled) => { if (!enabled) teardown(); });
    }
    if (!changes.prefs) return;
    const p = changes.prefs.newValue as { voiceEverywhere?: boolean } | undefined;
    if (!p?.voiceEverywhere) teardown();
  };
  browser.storage.onChanged.addListener(onStorage);
  // A queued injection may finish after the toggle was turned off.
  void browser.storage.local.get('prefs').then(({ prefs }) => {
    if ((prefs as { voiceEverywhere?: boolean } | undefined)?.voiceEverywhere === false) teardown();
  });
});
