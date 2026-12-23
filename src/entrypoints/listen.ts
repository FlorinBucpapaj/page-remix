/**
 * Live fact-check on videos: a Listen button on each video, and cards for the
 * claims and questions heard in it. Every video has its own button, cards and
 * session, so two streams (in one tab or in two) stay apart.
 *
 * Speech is turned into text by the companion on this computer. Registered only
 * where an enabled mod has a `listen` change.
 */
import { browser, type Browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { extensionAlive, sendToExtension } from '@/lib/context';
import { aboutVideo, VideoPictures } from '@/lib/listen/about';
import { VideoSound } from '@/lib/listen/capture';
import { meter } from '@/lib/usage';
import { LISTEN_PORT, VERDICT_LABEL, type ListenItem, type PageSettings, type VideoEvent, type VideoRequest } from '@/lib/listen/protocol';

const MIN_W = 240;
const MIN_H = 135;
/** starting by itself: real players only, not thumbnails that play on hover */
const AUTO_MIN_W = 400;
const AUTO_AFTER_S = 3;
const CARD_W = 300;
const MAX_CARDS = 3;
const BUTTON_MS = 2500;
/** a check usually takes about 10 seconds */
const SLOW_S = 25;

const svg = (body: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const EAR = svg('<path d="M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0"/><path d="M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4"/>');
const PIN = svg('<path d="M12 17v5"/><path d="M9 10.8V4h6v6.8l3 3.2v3H6v-3z"/>');
const X = svg('<path d="M18 6 6 18M6 6l12 12"/>');

const CSS = `
:host { all: initial; }
.ui { position: fixed; display: flex; flex-direction: column; gap: 6px; box-sizing: border-box; pointer-events: none;
  font: 400 13px/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #fafafa; }
.ui[hidden] { display: none; }
.ui.right { align-items: flex-end; }
.ui.bottom { flex-direction: column-reverse; }
button { all: unset; box-sizing: border-box; cursor: pointer; pointer-events: auto; }
button:focus-visible, a:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
svg { width: 14px; height: 14px; display: block; flex: none; }
.listen { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border-radius: 999px; background: rgba(24,24,27,.86);
  border: 1px solid rgba(255,255,255,.12); font-weight: 600; font-size: 12px; opacity: 0; visibility: hidden; transition: opacity .15s, visibility .15s; }
.listen.show { opacity: 1; visibility: visible; }
/* where the page can't follow the pointer, the button's own corner notices it */
.listen.sense { visibility: visible; }
.listen:hover { background: rgba(39,39,42,.96); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #34d399; animation: pulse 1.6s ease-in-out infinite; }
.dot.wait { background: #a1a1aa; }
.dot.bad { background: #fbbf24; animation: none; }
@keyframes pulse { 50% { opacity: .35; } }
.card, .note { width: ${CARD_W}px; max-width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px; pointer-events: auto;
  background: rgba(24,24,27,.93); border: 1px solid rgba(255,255,255,.12); box-shadow: 0 4px 18px rgba(0,0,0,.35); animation: in .2s ease-out; }
.note { color: #e4e4e7; font-size: 12px; }
@keyframes in { from { opacity: 0; transform: translateY(-4px); } }
.head { display: flex; align-items: center; gap: 8px; min-height: 18px; }
.kind { flex: 1; font-size: 12px; font-weight: 600; color: #a1a1aa; }
.verdict { flex: 1; font-size: 13px; font-weight: 700; }
.failed { border-color: rgba(252,211,77,.55); } .failed .verdict { color: #fcd34d; }
.v-true, .v-mostly { color: #6ee7b7; } .v-false { color: #fca5a5; } .v-misleading, .v-unclear { color: #fcd34d; }
.x { padding: 3px; margin: -3px; border-radius: 6px; color: #a1a1aa; } .x:hover { color: #fff; background: rgba(255,255,255,.12); }
.pin { display: flex; align-items: center; gap: 4px; padding: 2px 6px; margin: -2px -4px; border-radius: 6px; font-size: 12px; color: #a1a1aa; font-variant-numeric: tabular-nums; }
.pin svg { width: 13px; height: 13px; }
.pin:hover, .pin:focus-visible { color: #fff; background: rgba(255,255,255,.12); }
/* the seconds left; pointing at them offers the pin instead */
.pin .offer { display: none; align-items: center; gap: 4px; }
.pin:hover .offer, .pin:focus-visible .offer, .pin.on .offer, .left:empty + .offer { display: flex; }
.pin:hover .left, .pin:focus-visible .left, .pin.on .left { display: none; }
.pin.on { color: #fcd34d; } .pin.on svg { fill: currentColor; }
.text { margin-top: 3px; overflow-wrap: anywhere; }
.text.old { color: #a1a1aa; font-size: 12px; }
.answer { margin-top: 6px; overflow-wrap: anywhere; }
.foot { display: flex; align-items: center; gap: 10px; margin-top: 8px; font-size: 12px; color: #a1a1aa; }
.act { padding: 4px 10px; border-radius: 999px; background: #fafafa; color: #18181b; font-weight: 600; } .act:hover { background: #d4d4d8; }
a { color: #93c5fd; pointer-events: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.err { margin-top: 6px; overflow-wrap: anywhere; }
@media (prefers-reduced-motion: reduce) { .card, .note, .dot { animation: none; } .listen { transition: none; } }
`;

interface Card {
  item: ListenItem;
  el: HTMLElement;
  /** ticks once a second until the card goes */
  timer?: ReturnType<typeof setInterval>;
  /** says so when a check takes long */
  slow?: ReturnType<typeof setTimeout>;
  /** shows the seconds left */
  left: HTMLElement;
  pin: HTMLElement;
  /** stays until the user unpins or dismisses it */
  pinned: boolean;
  hovered: boolean;
  /** the user clicked Fact-check or Answer on it, so a failure stays until they have seen it */
  asked: boolean;
}

/** Sites like Twitch and YouTube change the address without loading a new page. */
const pageId = () => location.pathname + (location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : '');

/** Whether two videos fill the same place on the page: players keep a second one for ads and for switching. */
function sameSpot(a: HTMLVideoElement, b: HTMLVideoElement): boolean {
  const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
  const both = Math.max(0, Math.min(p.right, q.right) - Math.max(p.left, q.left)) * Math.max(0, Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top));
  return both > 0.6 * (p.width * p.height + q.width * q.height - both);
}

/**
 * A clip that only decorates the page, like the background of Kick's reward window. Those can have a
 * sound track, but the site mutes them and hides them from screen readers, or loops them without
 * offering picture-in-picture. Unmuted, it counts as a real video.
 */
function decorative(v: HTMLVideoElement): boolean {
  return v.muted && !v.controls && (v.getAttribute('aria-hidden') === 'true' || (v.loop && v.disablePictureInPicture));
}

/** It played for a while without any sound in it, not even silence: an animation without a sound track. */
function soundless(v: HTMLVideoElement): boolean {
  const { webkitAudioDecodedByteCount: audio, webkitVideoDecodedByteCount: picture } = v as HTMLVideoElement & { webkitAudioDecodedByteCount?: number; webkitVideoDecodedByteCount?: number };
  return audio === 0 && !!picture && v.played.length > 0 && v.played.end(0) - v.played.start(0) > 2;
}

/**
 * What lies over the middle of this video. 'window': a window or dimmed layer of the site, so something
 * fixed to the screen that isn't the player. 'frame': another page inside the player, like a Twitch
 * extension; it keeps the pointer's movements to itself.
 */
function whatCovers(v: HTMLVideoElement, own: Element): 'window' | 'frame' | null {
  const r = v.getBoundingClientRect();
  const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2;
  const y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2;
  const top = document.elementsFromPoint(x, y).find((e) => e !== own) ?? null;
  for (let n = top; n && !n.contains(v); n = n.parentElement) if (getComputedStyle(n).position === 'fixed') return 'window';
  return top?.tagName === 'IFRAME' ? 'frame' : null;
}

function el(tag: string, cls: string, text = ''): HTMLElement {
  const n = document.createElement(tag);
  n.className = cls;
  if (text) n.textContent = text;
  return n;
}

export default defineUnlistedScript(() => {
  const g = window as unknown as Record<symbol, unknown>;
  const KEY = Symbol.for('page-remix-listen');
  if (g[KEY]) return;
  g[KEY] = true;

  /** time spent in this script (Settings → Resource use) */
  const m = meter('Live fact-check');
  let settings: PageSettings | null = null;
  let alive = true;
  let pointer = { x: -1, y: -1, at: 0 };

  document.querySelectorAll('[data-page-remix-listen]').forEach((n) => n.remove()); // left by a previous version
  const host = document.createElement('div');
  host.setAttribute('data-page-remix-listen', '');
  // In the browser's top layer, so cards also show over a fullscreen video.
  host.setAttribute('popover', 'manual');
  for (const [k, v] of Object.entries({ position: 'fixed', inset: '0', width: '100vw', height: '100vh', margin: '0', padding: '0', border: '0', background: 'none', overflow: 'visible', 'pointer-events': 'none', 'z-index': '2147483646' }))
    host.style.setProperty(k, v, 'important');
  const root = host.attachShadow({ mode: import.meta.env.MODE === 'e2e' ? 'open' : 'closed' });
  root.innerHTML = `<style>${CSS}</style>`;
  /**
   * In fullscreen the browser ignores clicks on everything outside the fullscreen
   * element, so the cards move into the site's player. A bare <video> can't hold
   * them: there they show, but can't be clicked.
   */
  function raise() {
    const full = document.fullscreenElement;
    const parent = full && !/^(VIDEO|IFRAME|CANVAS|IMG)$/.test(full.tagName) ? full : document.documentElement;
    if (host.parentNode !== parent) parent.append(host);
    try {
      if (host.matches(':popover-open')) host.hidePopover();
      host.showPopover();
    } catch {
      /* no popover support: the z-index has to do */
    }
  }

  const click = (b: HTMLElement, fn: () => void) =>
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted) fn(); // never a page's script
    });

  class VideoUi {
    readonly ui = el('div', 'ui');
    private readonly button = el('button', 'listen');
    private note: HTMLElement | null = null;
    private noteTimer?: ReturnType<typeof setTimeout>;
    private cards: Card[] = [];
    private port: Browser.runtime.Port | null = null;
    private state: 'off' | 'starting' | 'on' = 'off';
    private problem = '';
    /** playing, but no sound arrives */
    private deaf = false;
    /** the page listening started on, and whether the player loaded something else since */
    private page = '';
    private swapped = false;
    private sound: VideoSound;
    private pictures: VideoPictures;
    /** the video's details, as last sent */
    private about = '';
    /** seconds since the address changed while the same video played on */
    private away = 0;
    /** stopped by the user: don't start this one by itself again */
    private declined = false;
    /** another video in the same place has the button, or there is nothing to hear in this one */
    covered = false;
    /** what the site shows over the video */
    under: 'window' | 'frame' | null = null;

    constructor(public video: HTMLVideoElement) {
      [this.sound, this.pictures] = this.attach(video);
      click(this.button, () => {
        if (!this.button.classList.contains('show')) return; // a tap on a button nobody can see
        if (this.state === 'off') this.start();
        else {
          this.declined = true;
          this.stop();
        }
      });
      this.ui.append(this.button);
      root.append(this.ui);
      this.render();
    }

    private attach(video: HTMLVideoElement): [VideoSound, VideoPictures] {
      for (const t of ['playing', 'loadeddata'] as const) video.addEventListener(t, this.onPlay);
      for (const t of ['pause', 'seeking'] as const) video.addEventListener(t, this.onBreak);
      video.addEventListener('emptied', this.onSwap);
      const sound = new VideoSound(
        video,
        (pcm, flush) => this.post({ type: 'audio', pcm, flush }),
        (message) => this.stop(message),
        m.time,
      );
      return [sound, new VideoPictures(video)];
    }

    private detach() {
      for (const t of ['playing', 'loadeddata'] as const) this.video.removeEventListener(t, this.onPlay);
      for (const t of ['pause', 'seeking'] as const) this.video.removeEventListener(t, this.onBreak);
      this.video.removeEventListener('emptied', this.onSwap);
    }

    /** The site plays on in another video in the same place (an ad ended, say): listening goes along. */
    moveTo(video: HTMLVideoElement) {
      this.detach();
      this.sound.swapped();
      this.video = video;
      [this.sound, this.pictures] = this.attach(video);
      this.swapped = true;
      this.onPlay();
    }

    get listening(): boolean {
      return this.state !== 'off';
    }

    /** Which of the videos in one place gets the button: the one in use, else the one that plays. 0: nothing to hear in it. */
    get claim(): number {
      const v = this.video;
      const loaded = v.readyState > 0 || v.networkState === HTMLMediaElement.NETWORK_IDLE || v.networkState === HTMLMediaElement.NETWORK_LOADING;
      return (this.listening ? 16 : 0) + (this.cards.length ? 8 : 0) + (loaded && !decorative(v) && !soundless(v) ? 1 + (v.paused ? 0 : 4) + (v.muted ? 0 : 2) : 0);
    }

    private onPlay = () => {
      if (this.state === 'off') return;
      if (this.swapped && this.page !== pageId()) this.startOver();
      this.swapped = false;
      this.sound.start();
    };
    private onBreak = () => {
      if (this.state !== 'off') this.sound.flush();
    };

    private onSwap = () => {
      this.swapped = true;
      this.sound.swapped();
    };

    /** Another stream or video opened in the same player: what was said before doesn't belong to it. */
    private startOver() {
      this.page = pageId();
      this.state = 'starting';
      this.problem = '';
      for (const c of [...this.cards]) if (c.item.state === 'new' && !c.pinned) this.drop(c); // the side panel keeps them
      this.pictures.clear();
      this.post({ type: 'stop' });
      this.post({ type: 'start' });
      this.render();
    }

    /** Once a second: is this video still being heard? */
    checkSound() {
      if (this.state === 'off') return;
      this.describe();
      if (settings?.pictures) void this.pictures.take();
      const deaf = !this.sound.check();
      if (deaf === this.deaf) return;
      this.deaf = deaf;
      this.render();
    }

    /**
     * Tells the background what is playing, when that changed. Sites change the address and title
     * a moment before the player follows; the last words still belong to the old video.
     */
    private describe() {
      this.away = this.page === pageId() ? 0 : this.away + 1;
      if (this.away && this.away < 10) return;
      const about = aboutVideo();
      const key = JSON.stringify(about);
      if (key === this.about) return;
      this.about = key;
      this.post({ type: 'about', about });
    }

    /** What the video showed when this was said. The words took about a second to become text. */
    private async sendPicture(id: string, ago: number) {
      const jpeg = await this.pictures.at(Date.now() - ago - 1000);
      if (jpeg) this.post({ type: 'picture', id, jpeg });
    }

    private post(m: VideoRequest) {
      try {
        this.port?.postMessage(m);
      } catch {
        /* the extension was reloaded; the port's onDisconnect says so */
      }
    }

    private connect(): boolean {
      if (this.port) return true;
      try {
        const port = browser.runtime.connect({ name: LISTEN_PORT });
        port.onMessage.addListener((ev: VideoEvent) => this.port === port && m.time(() => this.onEvent(ev)));
        port.onDisconnect.addListener(() => {
          if (extensionAlive()) void browser.runtime.lastError;
          if (this.port !== port) return;
          this.port = null;
          for (const c of this.cards) if (c.item.state === 'checking') this.failed(c, 'The connection was lost.');
          if (this.state !== 'off') this.stop('Listening stopped. Click Listen to start again.');
        });
        this.port = port;
        return true;
      } catch {
        this.say('Page Remix was updated. Reload this page to use Listen.');
        return false;
      }
    }

    start() {
      if (this.state !== 'off' || !this.connect()) return;
      this.state = 'starting';
      this.problem = '';
      this.page = pageId();
      this.swapped = false;
      this.say('');
      this.about = '';
      this.describe();
      this.post({ type: 'start' });
      this.sound.start();
      this.render();
    }

    /** The port stays open, so cards on screen can still be checked. */
    stop(message = '') {
      const was = this.state;
      this.state = 'off';
      this.sound.stop();
      this.pictures.clear();
      this.problem = '';
      this.deaf = false;
      if (was !== 'off') {
        // closing the port would lose the answers still on their way
        const p = this.port;
        if (this.cards.some((c) => c.item.state !== 'done')) this.post({ type: 'stop' });
        else {
          this.port = null;
          p?.disconnect();
        }
      }
      if (message) this.say(message);
      this.render();
    }

    /** Starts by itself where the user asked for that. */
    maybeAuto() {
      const v = this.video;
      if (this.state !== 'off' || this.declined || this.covered || !settings?.auto) return;
      if (v.paused || v.muted || !v.volume || v.currentTime < AUTO_AFTER_S || v.getBoundingClientRect().width < AUTO_MIN_W) return;
      this.start();
      // it can't be heard (protected, or no sound): don't try every second
      if (this.state === 'off') this.declined = true;
    }

    private onEvent(ev: VideoEvent) {
      if (ev.type === 'ready') {
        if (this.state === 'starting') this.state = 'on';
      } else if (ev.type === 'item') {
        if (ev.ago !== undefined && settings?.pictures) void this.sendPicture(ev.item.id, ev.ago);
        this.showItem(ev.item);
      } else if (ev.type === 'gone') {
        const card = this.cards.find((c) => c.item.id === ev.id);
        if (card) this.failed(card, 'This one is no longer known, because the list was cleared or is full.');
      } else if (ev.type === 'problem') {
        if (ev.message !== this.problem) this.say(ev.message);
        this.problem = ev.message;
      } else if (ev.type === 'stopped') {
        this.declined = true;
        this.stop(ev.message);
      }
      this.render();
    }

    private say(message: string) {
      clearTimeout(this.noteTimer);
      this.note?.remove();
      this.note = null;
      if (!message) return;
      this.note = el('div', 'note', message);
      this.note.setAttribute('role', 'status');
      this.button.after(this.note);
      this.noteTimer = setTimeout(() => this.say(''), 9000);
    }

    // ---------------------------------------------------------- cards
    private failed(card: Card, error: string) {
      card.item = { ...card.item, state: 'failed', error };
      this.fill(card);
    }

    private showItem(item: ListenItem) {
      const known = this.cards.find((c) => c.item.id === item.id);
      if (item.state === 'dismissed') return known && this.drop(known);
      if (known) {
        known.item = item;
        this.fill(known);
        return;
      }
      if (settings?.show === 'panel') return;
      // an answer to a card that already faded comes back; a new item is always shown
      const card: Card = { item, el: el('div', 'card'), left: el('span', 'left'), pin: el('button', 'pin'), pinned: false, hovered: false, asked: false };
      card.left.setAttribute('aria-hidden', 'true'); // or a screen reader would read out every second
      click(card.pin, () => {
        card.pinned = !card.pinned;
        this.showPin(card);
        this.fade(card);
        this.fit();
      });
      this.showPin(card);
      card.el.setAttribute('role', 'status');
      card.el.addEventListener('pointerenter', () => {
        card.hovered = true;
        this.fade(card);
      });
      card.el.addEventListener('pointerleave', () => {
        card.hovered = false;
        this.fade(card);
      });
      this.cards.push(card);
      this.ui.append(card.el);
      this.fill(card);
    }

    /**
     * Cards make room when there are too many, or none is left above the player's controls:
     * the ones nobody asked about first, then answers, oldest first. Pinned cards always stay, so
     * when they fill the video a new card has to wait in the side panel, which keeps them all.
     */
    private fit() {
      const room = Math.max(160, Math.min(innerHeight, this.video.getBoundingClientRect().bottom) - Math.max(0, this.video.getBoundingClientRect().top) - 76);
      const unasked = (c: Card) => c.item.state === 'new' || (c.item.state === 'failed' && !c.asked);
      for (;;) {
        const loose = this.cards.filter((c) => !c.pinned);
        if (loose.length <= MAX_CARDS && (this.cards.length < 2 || this.ui.offsetHeight <= room)) return;
        const newest = this.cards[this.cards.length - 1];
        const others = loose.filter((c) => c !== newest);
        const goes = others.find(unasked) ?? others.find((c) => c.item.state === 'done' || c.item.state === 'failed') ?? others[0] ?? loose.find(unasked);
        if (!goes) return;
        this.drop(goes);
      }
    }

    private drop(card: Card) {
      clearInterval(card.timer);
      clearTimeout(card.slow);
      card.el.remove();
      this.cards = this.cards.filter((c) => c !== card);
    }

    private showPin(card: Card) {
      const offer = el('span', 'offer');
      offer.innerHTML = PIN;
      offer.append(card.pinned ? 'Pinned' : 'Pin');
      card.pin.replaceChildren(card.left, offer);
      card.pin.classList.toggle('on', card.pinned);
      card.pin.title = card.pinned ? 'Unpin: let this card go again' : 'Keep this card on screen';
      card.pin.setAttribute('aria-label', 'Pin this card');
      card.pin.setAttribute('aria-pressed', String(card.pinned));
    }

    /**
     * Starts the card's countdown from the top. It waits while the card is being checked, the pointer
     * is on it or the tab is hidden. A failed check the user asked for stays until they deal with it.
     */
    private fade(card: Card) {
      clearInterval(card.timer);
      const s = settings?.cardSeconds ?? 10;
      const counts = s > 0 && !card.pinned && card.item.state !== 'checking' && !(card.item.state === 'failed' && card.asked);
      card.left.textContent = counts ? `${s}s` : '';
      if (!counts || card.hovered) return;
      let left = s;
      card.timer = setInterval(() => {
        if (document.hidden) return;
        if (--left <= 0) this.drop(card);
        else card.left.textContent = `${left}s`;
      }, 1000);
    }

    private fill(card: Card) {
      const { item } = card;
      const question = item.kind === 'question';
      const done = item.state === 'done';
      const head = el('div', 'head');
      const failed = item.state === 'failed';
      const verdict = failed ? (question ? "Couldn't answer this" : "Couldn't check this") : done && item.verdict ? VERDICT_LABEL[item.verdict] : '';
      card.el.classList.toggle('failed', failed);
      head.append(verdict ? el('span', failed ? 'verdict' : `verdict v-${item.verdict!.split(' ')[0]}`, verdict) : el('span', 'kind', question ? 'Question' : 'Claim'));
      const x = el('button', 'x');
      x.innerHTML = X;
      x.setAttribute('aria-label', 'Dismiss');
      click(x, () => {
        this.post({ type: 'dismiss', id: item.id });
        this.drop(card);
      });
      head.append(card.pin, x);
      const parts = [head, el('div', done || failed ? 'text old' : 'text', item.text)];
      if (done) parts.push(el('div', 'answer', item.answer));
      if (failed) parts.push(el('div', 'err', item.error || 'That did not work.'));
      const foot = el('div', 'foot');
      const progress = item.state === 'checking' ? el('span', '', question ? 'Looking up the answer…' : 'Checking…') : null;
      if (progress) foot.append(el('span', 'dot wait'), progress);
      else if (!done) {
        const b = el('button', 'act', failed ? 'Try again' : question ? 'Answer' : 'Fact-check');
        click(b, () => {
          if (!this.connect()) return;
          card.asked = true;
          this.post({ type: 'check', id: item.id });
        });
        foot.append(b);
      } else if (item.source) {
        const a = el('a', '') as HTMLAnchorElement;
        a.href = item.source;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = new URL(item.source).host.replace(/^www\./, '');
        a.addEventListener('click', (e) => e.stopPropagation());
        foot.append(a);
      }
      if (foot.childNodes.length) parts.push(foot);
      card.el.replaceChildren(...parts);
      this.fade(card);
      clearTimeout(card.slow);
      if (progress) card.slow = setTimeout(() => (progress.textContent = 'Still working on it…'), SLOW_S * 1000);
      this.fit();
    }

    // ---------------------------------------------------------- layout
    private render() {
      const b = this.button;
      b.replaceChildren();
      if (this.state === 'off') {
        b.innerHTML = EAR;
        b.append('Listen');
        b.title = 'Find claims and questions in this video';
      } else {
        b.append(el('span', `dot${this.problem || this.deaf ? ' bad' : this.state === 'starting' ? ' wait' : ''}`), this.state === 'starting' ? 'Starting…' : this.deaf ? 'No sound' : 'Listening');
        b.title = this.problem || (this.deaf ? 'No sound is coming from this video. Click to stop listening' : 'Click to stop listening');
      }
      b.setAttribute('aria-pressed', String(this.state !== 'off'));
      this.place();
    }

    get visible(): boolean {
      const r = this.video.getBoundingClientRect();
      return this.video.isConnected && r.width >= MIN_W && r.height >= MIN_H && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    }

    place() {
      const show = !!settings && !this.covered && this.visible;
      this.ui.hidden = !show;
      if (!show || !settings) return;
      const r = this.video.getBoundingClientRect();
      const box = { l: Math.max(0, r.left), t: Math.max(0, r.top), r: Math.min(innerWidth, r.right), b: Math.min(innerHeight, r.bottom) };
      const s = this.ui.style;
      s.cssText = '';
      let bottom = settings.corner.startsWith('bottom');
      let right = settings.corner.endsWith('right');
      const beside = settings.show === 'beside' && !document.fullscreenElement;
      if (beside && innerWidth - box.r >= CARD_W + 16) {
        [bottom, right] = [false, false];
        s.left = `${box.r + 8}px`;
        s.top = `${box.t}px`;
        s.width = `${CARD_W}px`;
      } else if (beside && box.l >= CARD_W + 16) {
        [bottom, right] = [false, true];
        s.right = `${innerWidth - box.l + 8}px`;
        s.top = `${box.t}px`;
        s.width = `${CARD_W}px`;
      } else if (beside && innerHeight - box.b >= 120) {
        [bottom, right] = [false, false];
        s.left = `${box.l}px`;
        s.top = `${box.b + 8}px`;
        s.width = `${CARD_W}px`;
      } else {
        s.width = `${Math.min(CARD_W, box.r - box.l - 24)}px`;
        if (right) s.right = `${innerWidth - box.r + 12}px`;
        else s.left = `${box.l + 12}px`;
        // clear of the player's own controls
        if (bottom) s.bottom = `${innerHeight - box.b + 64}px`;
        else s.top = `${box.t + 12}px`;
      }
      this.ui.classList.toggle('bottom', bottom);
      this.ui.classList.toggle('right', right);
      const over = pointer.x >= box.l && pointer.x <= box.r && pointer.y >= box.t && pointer.y <= box.b && Date.now() - pointer.at < BUTTON_MS;
      this.button.classList.toggle('show', this.state !== 'off' || !!this.note || (this.under !== 'window' && (over || beside)));
      this.button.classList.toggle('sense', this.under === 'frame');
    }

    remove() {
      this.stop();
      this.port?.disconnect();
      this.port = null;
      clearTimeout(this.noteTimer);
      for (const c of this.cards) clearInterval(c.timer);
      this.ui.remove();
      this.detach();
    }
  }

  // ------------------------------------------------------------ all videos of this page
  const videos = new Map<HTMLVideoElement, VideoUi>();

  /** One button per place, on the video that is really playing there. */
  function settle() {
    for (const ui of [...videos.values()]) {
      if (!ui.listening || !ui.video.paused) continue;
      const next = [...videos.values()].find((o) => !o.listening && !o.video.paused && !decorative(o.video) && (!o.video.muted || ui.video.muted) && sameSpot(o.video, ui.video));
      if (!next) continue;
      videos.delete(ui.video);
      next.remove();
      ui.moveTo(next.video);
      videos.set(ui.video, ui);
    }
    const all = [...videos.values()];
    const claims = new Map(all.map((ui) => [ui, ui.claim]));
    const kept: VideoUi[] = [];
    for (const ui of all.sort((a, b) => claims.get(b)! - claims.get(a)!)) {
      ui.covered = !claims.get(ui) || kept.some((k) => sameSpot(k.video, ui.video));
      ui.under = !ui.covered && !ui.listening && ui.visible ? whatCovers(ui.video, host) : null;
      if (!ui.covered) kept.push(ui);
    }
  }

  function scan() {
    if (!extensionAlive()) return teardown();
    for (const [v, ui] of videos)
      if (!v.isConnected || !settings) {
        ui.remove();
        videos.delete(v);
      }
    if (!settings) return;
    for (const v of document.querySelectorAll('video')) {
      if (videos.has(v)) continue;
      const r = v.getBoundingClientRect();
      if (r.width >= MIN_W && r.height >= MIN_H) videos.set(v, new VideoUi(v));
    }
    if (videos.size && !host.isConnected) raise();
    settle();
    for (const ui of videos.values()) {
      ui.maybeAuto();
      ui.checkSound();
      ui.place();
    }
  }

  let frame = 0;
  const layout = () => {
    if (!frame && videos.size)
      frame = requestAnimationFrame(() => {
        frame = 0;
        m.time(() => {
          for (const ui of videos.values()) ui.place();
        });
      });
  };
  const onPointer = (e: PointerEvent) => {
    pointer = { x: e.clientX, y: e.clientY, at: Date.now() };
    layout();
  };
  const onFullscreen = () => {
    if (videos.size) raise();
    layout();
  };

  async function refresh() {
    const s = await sendToExtension<PageSettings | null>({ type: 'listen:get' });
    if (!alive) return;
    settings = s && 'corner' in s ? s : null;
    scan();
  }
  const onStorage = (changes: Record<string, unknown>, area: string) => {
    if (area === 'local' && ('prefs' in changes || 'mods' in changes || 'accessRevision' in changes)) void refresh();
  };

  const timer = setInterval(() => m.time(scan), 1000);
  function teardown() {
    alive = false;
    delete g[KEY];
    clearInterval(timer);
    cancelAnimationFrame(frame);
    for (const ui of videos.values()) ui.remove();
    videos.clear();
    host.remove();
    window.removeEventListener('pointermove', onPointer, true);
    window.removeEventListener('scroll', layout, true);
    window.removeEventListener('resize', layout);
    document.removeEventListener('fullscreenchange', onFullscreen);
    if (extensionAlive()) browser.storage.onChanged.removeListener(onStorage);
  }

  window.addEventListener('pointermove', onPointer, { capture: true, passive: true });
  window.addEventListener('scroll', layout, { capture: true, passive: true });
  window.addEventListener('resize', layout);
  document.addEventListener('fullscreenchange', onFullscreen);
  browser.storage.onChanged.addListener(onStorage);
  void refresh();
});
