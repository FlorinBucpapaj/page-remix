/**
 * Applies page patches (hover previews, added buttons, hidden elements) of the
 * installed mods for this site. Patches are data; this script is the only code
 * that touches the page, and it only does these three things.
 *
 * Conflicts: when patches from different mods touch the same element, the
 * user's choice (or, until they choose, the mod installed first) wins, and the
 * conflict is reported to the side panel.
 */
import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { decidePagePatches, patchKey, type Conflict, type PatchRef, type Resolutions } from '@/core/conflicts';
import { asList, buttonUrl, previewUrl, urlMatches } from '@/core/patch';
import { applyRegex } from '@/core/resolve';
import type { ElementParam, Patch } from '@/core/schema';
import { sendToExtension } from '@/lib/context';
import { meter } from '@/lib/usage';

interface Assignment {
  modId: string;
  modName: string;
  order: number;
  sites: string[];
  embeds: string[];
  patchId: string;
  patch: Patch;
}
type Active = Assignment & { key: string; ref: PatchRef };

const MARK = 'data-sitemod-patch';
const TWITCH_PLAYER = 'https://player.twitch.tv';
const ICONS: Record<string, string> = {
  muted: '<path d="M3 9h4l5-4v14l-5-4H3z M16 9l6 6m0-6-6 6"/>',
  sound: '<path d="M3 9h4l5-4v14l-5-4H3z M16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
  // a clapperboard, like the clip control of video players
  clip: '<path d="M3.5 11h17v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" /><path d="m3.2 7.4 15.9-4.6.9 3.2-15.9 4.6z" /><path d="m8.2 5.9 2.4 2.9M13.2 4.5l2.4 2.9" />',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" />',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z" />',
  bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10 21a2 2 0 0 0 4 0" />',
};

function iconSvg(name: string, size = 20): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  // ICONS is a fixed table in this file, never mod data.
  svg.innerHTML = ICONS[name] ?? '';
  return svg;
}

function queryFirst(selectors: string | string[], root: ParentNode = document): Element | null {
  for (const s of asList(selectors)) {
    try {
      const el = root.querySelector(s);
      if (el) return el;
    } catch {
      /* invalid selector */
    }
  }
  return null;
}

function queryAll(selectors: string | string[]): Element[] {
  const out = new Set<Element>();
  for (const s of asList(selectors)) {
    try {
      document.querySelectorAll(s).forEach((el) => !el.closest(`[${MARK}]`) && out.add(el));
    } catch {
      /* invalid selector */
    }
  }
  return [...out];
}

function closestMatch(el: Element, selectors: string | string[]): Element | null {
  for (const s of asList(selectors)) {
    try {
      const m = el.closest(s);
      if (m && !m.closest(`[${MARK}]`)) return m;
    } catch {
      /* invalid selector */
    }
  }
  return null;
}

function readParam(el: Element, p: ElementParam): string | null {
  const target = p.selector ? el.querySelector(p.selector) : el;
  if (!target) return null;
  const raw = p.from === 'attr' ? target.getAttribute(p.attr) : (target.textContent ?? '').trim();
  if (!raw) return null;
  try {
    return applyRegex(raw, p.regex) || null;
  } catch {
    return null;
  }
}

function up(el: Element, n = 0): Element | null {
  let cur: Element | null = el;
  for (let i = 0; i < n && cur; i++) cur = cur.parentElement;
  return cur;
}

/** Elements a patch touches right now (for conflict detection). */
function touched(a: Active): Element[] {
  const p = a.patch;
  if (p.type === 'script' || p.type === 'listen') return []; // never sent here (see background patchesFor)
  if (p.type === 'button') {
    return queryAll(p.anchor.selector)
      .map((el) => up(el, p.anchor.up))
      .filter((x): x is Element => !!x);
  }
  return queryAll(p.target);
}

export default defineUnlistedScript(() => {
  // time spent in this script's own work (Settings → Resource use)
  const m = meter('Page changes');
  let active: Active[] = [];
  let resolutions: Resolutions = {};
  let disabled = new Set<string>();
  let lastConflicts = '';
  const inserted = new Map<string, Map<Element, HTMLElement>>();
  let hideStyle: HTMLStyleElement | null = null;

  let revision = 0;
  async function load() {
    const current = ++revision;
    const r = ((await sendToExtension({ type: 'patch:get' })) ?? null) as {
      patches: Assignment[];
      resolutions: Resolutions;
    } | null;
    if (current !== revision) return;
    teardown();
    resolutions = r?.resolutions ?? {};
    active = (r?.patches ?? []).map((a) => {
      const key = patchKey(a.modId, a.patchId);
      return {
        ...a,
        key,
        ref: { key, modId: a.modId, modName: a.modName, label: a.patch.label, type: a.patch.type, order: a.order },
      };
    });
    observer.disconnect();
    // Static hides apply to future elements through CSS. Only rescan for
    // changing URLs, buttons, previews or potential cross-mod conflicts.
    if (active.some(a => a.patch.type !== 'hide' || a.patch.urlRegex || a.modId !== active[0].modId)) {
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    m.time(scan);
  }

  function teardown() {
    for (const m of inserted.values()) for (const el of m.values()) el.remove();
    inserted.clear();
    hideStyle?.remove();
    hideStyle = null;
    hidePreview();
  }

  const live = () => active.filter((a) => urlMatches(a.patch, location.href));
  const enabled = () => live().filter((a) => !disabled.has(a.key));

  // ------------------------------------------------------------ scan (throttled, re-run on DOM changes)
  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      m.time(scan);
    }, 250);
  }

  function scan() {
    const current = live();
    // which elements are touched by more than one patch?
    const claims = new Map<Element, PatchRef[]>();
    for (const a of current) {
      for (const el of touched(a)) {
        const list = claims.get(el) ?? [];
        list.push(a.ref);
        claims.set(el, list);
      }
    }
    const groups = [...claims.values()].filter((g) => g.length > 1);
    const d = decidePagePatches(groups, resolutions);
    if ([...d.disabled].sort().join() !== [...disabled].sort().join()) {
      disabled = d.disabled;
      teardown();
    }
    reportConflicts(d.conflicts);
    applyHides();
    for (const a of enabled()) if (a.patch.type === 'button') applyButton(a, a.patch);
  }

  function reportConflicts(conflicts: Conflict[]) {
    const sig = JSON.stringify(conflicts.map((c) => [c.key, c.chosen, c.resolved]));
    if (sig === lastConflicts) return;
    lastConflicts = sig;
    void sendToExtension({ type: 'patch:conflicts', conflicts });
  }

  // ------------------------------------------------------------ hide
  function applyHides() {
    const css = enabled()
      .flatMap((a) => (a.patch.type === 'hide' ? asList(a.patch.target) : []))
      .filter((s) => {
        try {
          document.querySelector(s);
          return !/[{}]/.test(s);
        } catch {
          return false;
        }
      })
      .map((s) => `${s}{display:none!important}`)
      .join('\n');
    if (!css) {
      hideStyle?.remove();
      hideStyle = null;
      return;
    }
    if (!hideStyle) {
      hideStyle = document.createElement('style');
      hideStyle.setAttribute(MARK, 'hide');
    }
    if (hideStyle.textContent !== css) hideStyle.textContent = css;
    if (!hideStyle.isConnected) document.head.append(hideStyle);
  }

  // ------------------------------------------------------------ buttons
  function applyButton(a: Active, p: Extract<Patch, { type: 'button' }>) {
    let mine = inserted.get(a.key);
    if (!mine) inserted.set(a.key, (mine = new Map()));
    for (const [anchor, el] of mine) if (!anchor.isConnected) (el.remove(), mine.delete(anchor));
    for (const found of queryAll(p.anchor.selector)) {
      const anchor = up(found, p.anchor.up);
      if (!anchor || anchor === document.body) continue;
      const existing = mine.get(anchor);
      if (existing?.isConnected) {
        upgradeIcon(existing, p);
        continue;
      }
      const el = buildButton(a, p);
      const wrap = document.createElement('div');
      wrap.setAttribute(MARK, a.key);
      wrap.style.cssText = 'display:inline-flex;align-items:center;margin:0 8px 0 0;';
      wrap.append(el);
      if (p.anchor.position === 'before') anchor.before(wrap);
      else if (p.anchor.position === 'after') anchor.after(wrap);
      else if (p.anchor.position === 'prepend') anchor.prepend(wrap);
      else anchor.append(wrap);
      mine.set(anchor, wrap);
    }
  }

  function buildButton(a: Active, p: Extract<Patch, { type: 'button' }>): HTMLElement {
    const model = p.look ? queryFirst(p.look.copyFrom) : null;
    let btn: HTMLElement;
    if (model instanceof HTMLElement) {
      // Copy the site's own button (structure + classes), then swap label and icon.
      btn = model.cloneNode(true) as HTMLElement;
      for (const el of [btn, ...btn.querySelectorAll('*')]) {
        for (const attr of [...el.attributes]) {
          if (/^(id|data-a-target|data-test-selector|data-testid|aria-.*|href|disabled|name|value)$/i.test(attr.name)) {
            el.removeAttribute(attr.name);
          }
        }
      }
      // Keep the copied button itself (colours, height, corners, hover) but lay
      // out icon + text ourselves: the site's inner layouts differ per button
      // (icon-only, text with a dropdown slot…) and would make ours change size.
      const first = btn.querySelector('svg');
      const icon = buttonIcon(p, Math.min(Number(first?.getAttribute('width')) || 20, 20));
      const label = document.createElement('span');
      label.textContent = p.text;
      btn.replaceChildren(...(icon ? [icon] : []), label);
      Object.assign(btn.style, {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        width: 'auto',
        minWidth: '0',
        padding: icon ? '0 10px 0 8px' : '0 10px',
        fontWeight: '600',
      });
    } else {
      btn = document.createElement('button');
      btn.style.cssText =
        'display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:4px;border:0;font:inherit;font-weight:600;cursor:pointer;background:rgba(127,127,127,.22);color:inherit';
      const icon = buttonIcon(p, 18);
      if (icon) btn.append(icon);
      btn.append(p.text);
    }
    btn.setAttribute('type', 'button');
    btn.setAttribute('aria-label', p.title ?? p.text);
    btn.title = p.title ?? p.text;
    btn.addEventListener(
      'click',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        runAction(a, p, btn);
      },
      true,
    );
    return btn;
  }

  /** The icon of a page control named in `iconFrom` (e.g. the player's own Clip button), as a fresh copy. */
  function pageIcon(p: Extract<Patch, { type: 'button' }>, size: number): SVGElement | null {
    if (!p.iconFrom) return null;
    for (const el of queryAll(p.iconFrom)) {
      const svg = el instanceof SVGSVGElement ? el : el.querySelector('svg');
      if (!svg) continue;
      const copy = svg.cloneNode(true) as SVGElement;
      copy.querySelectorAll('title, script, foreignObject').forEach((n) => n.remove());
      for (const n of [copy, ...copy.querySelectorAll('*')]) {
        for (const attr of [...n.attributes]) if (/^(id|on.*|aria-.*|class|style)$/i.test(attr.name)) n.removeAttribute(attr.name);
      }
      copy.setAttribute('width', String(size));
      copy.setAttribute('height', String(size));
      copy.setAttribute('aria-hidden', 'true');
      if (!copy.getAttribute('fill')) copy.setAttribute('fill', 'currentColor');
      copy.setAttribute('data-sitemod-icon', 'page');
      return copy;
    }
    return null;
  }

  function buttonIcon(p: Extract<Patch, { type: 'button' }>, size: number): SVGElement | null {
    return pageIcon(p, size) ?? (p.icon ? iconSvg(p.icon, size) : null);
  }

  /** The page's control can appear after our button (players load late): switch to its icon then. */
  function upgradeIcon(wrap: HTMLElement, p: Extract<Patch, { type: 'button' }>) {
    if (!p.iconFrom || wrap.querySelector('svg[data-sitemod-icon="page"]')) return;
    const current = wrap.querySelector('svg');
    const icon = pageIcon(p, Number(current?.getAttribute('width')) || 20);
    if (!icon) return;
    if (current) current.replaceWith(icon);
  }

  function runAction(a: Active, p: Extract<Patch, { type: 'button' }>, btn: HTMLElement) {
    if (p.action.kind === 'open') {
      const url = buttonUrl({ sites: a.sites }, p.action.url, location.origin);
      if (!url) return;
      if (p.action.newTab) window.open(url, '_blank', 'noopener');
      else location.assign(url);
      return;
    }
    const selectors = p.action.selector;
    const nativeControl = () => queryAll(selectors).find(el => el instanceof HTMLElement && !el.matches(':disabled,[aria-disabled="true"]'));
    const target = nativeControl();
    if (target instanceof HTMLElement && !target.closest(`[${MARK}]`)) {
      target.click();
      return;
    }
    if (a.modId === 'twitch-ui-tweaks' && location.hostname === 'www.twitch.tv') {
      const player = document.querySelector('[data-a-target="video-player"], .video-player');
      // Some player controls are mounted only while the controls are visible.
      player?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      window.setTimeout(() => {
        if (!btn.isConnected) return;
        const control = nativeControl();
        if (control instanceof HTMLElement) control.click();
        else toast(btn, document.querySelector('[data-a-target="login-button"]')?.getClientRects().length
          ? 'Sign in to Twitch in this tab to create clips.'
          : (p.action.kind === 'click' && p.action.missing) || 'Clipping is unavailable on this stream.');
      }, 200);
      return;
    }
    toast(btn, p.action.missing ?? 'That control is not available on this page.');
  }

  function toast(near: HTMLElement, text: string) {
    const r = near.getBoundingClientRect();
    const t = document.createElement('div');
    t.setAttribute(MARK, 'toast');
    t.textContent = text;
    t.style.cssText = `position:fixed;z-index:2147483647;left:${Math.max(8, r.left)}px;top:${r.bottom + 8}px;max-width:320px;padding:8px 12px;border-radius:6px;background:#18181b;color:#efeff1;font:13px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.4)`;
    document.body.append(t);
    setTimeout(() => t.remove(), 3500);
  }

  // ------------------------------------------------------------ hover previews (event delegation)
  let host: HTMLElement | null = null;
  let timer: number | undefined;
  let current: Element | null = null;
  let surface: Element | null = null;
  let closeTimer: number | undefined;
  let soundEvents: AbortController | undefined;
  let lifted: HTMLElement | null = null;
  const keepOpen = () => clearTimeout(closeTimer);

  // A preview mounted in the site's own popup makes it taller, and the site
  // doesn't reposition it, so near the bottom of the window it runs off-screen.
  // Move the popup up with the CSS `translate` property: sites position popups
  // with `transform` or top/left, which `translate` adds to without replacing.
  function keepMountOnScreen(mount: Element) {
    const overflow = mount.getBoundingClientRect().bottom - (window.innerHeight - 8);
    if (overflow <= 0) return;
    let box: HTMLElement | null = mount instanceof HTMLElement ? mount : null;
    while (box && !['absolute', 'fixed'].includes(getComputedStyle(box).position)) box = box.parentElement;
    if (!box || box === document.body) return;
    const shift = Math.min(overflow, box.getBoundingClientRect().top - 8);
    if (shift <= 0) return;
    box.style.translate = `0 -${Math.round(shift)}px`;
    lifted = box;
  }
  const closeSoon = () => {
    keepOpen();
    closeTimer = window.setTimeout(hidePreview, 350);
  };

  function hidePreview() {
    soundEvents?.abort();
    soundEvents = undefined;
    clearTimeout(timer);
    keepOpen();
    surface?.removeEventListener('mouseenter', keepOpen);
    surface?.removeEventListener('mouseleave', closeSoon);
    surface = null;
    current = null;
    host?.remove();
    host = null;
    lifted?.style.removeProperty('translate');
    lifted = null;
  }

  function showPreview(a: Active, p: Extract<Patch, { type: 'hoverPreview' }>, target: Element, attempt = 0) {
    const mount = p.mountIn ? queryAll(p.mountIn).find(el => el.getClientRects().length) : null;
    if (p.mountIn && !mount && attempt < 15) {
      timer = window.setTimeout(() => current === target && m.time(() => showPreview(a, p, target, attempt + 1)), 80);
      return;
    }
    const params = Object.fromEntries(Object.entries(p.params ?? {}).map(([k, v]) => [k, readParam(target, v)]));
    const url = previewUrl({ sites: a.sites, embeds: a.embeds }, p, params, {
      origin: location.origin,
      host: location.hostname,
    });
    if (!url) return;
    m.count('previews');
    const { width, height } = p.content;
    const r = target.getBoundingClientRect();
    const place = p.placement ?? 'right';
    let left = place === 'below' ? r.left : r.right + 8;
    let top = place === 'right' ? r.top : r.bottom + 6;
    if (place === 'right-below') top = r.bottom + 6;
    left = Math.min(left, window.innerWidth - width - 8);
    if (top + height > window.innerHeight - 8) top = Math.max(8, (place === 'right' ? r.bottom : r.top) - height - 6);

    host = document.createElement('div');
    host.setAttribute(MARK, a.key);
    host.style.cssText = `position:fixed;z-index:2147483647;left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
    if (mount) host.style.cssText = `display:block;width:${width}px;max-width:80vw;height:${height}px;margin-top:6px`;
    host.style.pointerEvents = 'auto';
    surface = mount ?? host;
    surface.addEventListener('mouseenter', keepOpen);
    surface.addEventListener('mouseleave', closeSoon);
    const shadow = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.style.cssText =
      'width:100%;height:100%;border-radius:6px;overflow:hidden;background:#000;box-shadow:0 6px 24px rgba(0,0,0,.5);outline:1px solid rgba(255,255,255,.12)';
    if (p.content.kind === 'embed') {
      const video = document.createElement('div');
      video.style.cssText = `position:relative;width:100%;height:${p.content.height}px`;
      const f = document.createElement('iframe');
      f.src = url;
      f.allow = 'autoplay; encrypted-media';
      f.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      f.setAttribute('referrerpolicy', 'origin');
      f.style.cssText = 'width:100%;height:100%;border:0;display:block';
      video.append(f);
      box.append(video);
      const playerUrl = new URL(url);
      soundEvents = new AbortController();
      const signal = soundEvents.signal;
      const playerEvents = (fn: (msg: any) => void) =>
        window.addEventListener('message', (event) => {
          if (event.origin !== playerUrl.origin || event.source !== f.contentWindow) return;
          fn(event.data);
        }, { signal });

      if (playerUrl.origin === TWITCH_PLAYER) {
        // Twitch puts ads into the stream itself. While one plays the player
        // reports duration 0; the live stream reports Infinity. Twitch stops
        // the player if anything is drawn over it during an ad (even a 32px
        // button), so ads play as they are, always muted, and the mute button
        // only goes over the video once live video is playing.
        // Checked on twitch.tv, 2026-12-02.
        // Same mute command and state acknowledgement used by Twitch.Player.setMuted.
        const namespace = 'twitch-embed-player-proxy';
        const setMuted = (on: boolean) => f.contentWindow?.postMessage({ namespace, eventName: 10, params: on }, playerUrl.origin);
        let inAd = false;
        let muted = true;
        let unmuteAfterAd = false;
        let sound: HTMLButtonElement | null = null;
        let render = () => {};
        let liveTimer: number | undefined;
        signal.addEventListener('abort', () => clearTimeout(liveTimer), { once: true });

        playerEvents((msg) => {
          if (msg?.namespace !== namespace || msg.eventName !== 'UPDATE_STATE') return;
          const { playback, duration } = msg.params ?? {};
          if (typeof msg.params?.muted === 'boolean' && msg.params.muted !== muted) {
            muted = msg.params.muted;
            render();
          }
          if (playback !== 'Playing') return;
          if (duration === 0 && !inAd) {
            inAd = true;
            clearTimeout(liveTimer);
            liveTimer = undefined;
            sound?.remove();
            if (!muted) {
              unmuteAfterAd = true;
              setMuted(true);
            }
          } else if (duration === Infinity) {
            if (inAd) {
              inAd = false;
              if (unmuteAfterAd) setMuted(false);
              unmuteAfterAd = false;
            }
            // A pre-roll can follow a moment of live video, so wait before
            // putting the mute button over it.
            if (sound && !sound.isConnected && liveTimer === undefined) {
              liveTimer = window.setTimeout(() => {
                liveTimer = undefined;
                if (!inAd && sound) video.append(sound);
              }, 2500);
            }
          }
        });

        if (playerUrl.searchParams.get('controls') === 'false') {
          // Hovering the video must not wake the full embedded player's toolbar.
          f.inert = true;
          f.tabIndex = -1;
          f.style.pointerEvents = 'none';
          const btn = document.createElement('button');
          sound = btn;
          btn.type = 'button';
          btn.style.cssText = 'position:absolute;bottom:8px;right:8px;width:32px;height:32px;display:grid;place-items:center;border:0;border-radius:5px;background:rgba(0,0,0,.72);color:white;cursor:pointer';
          render = () => {
            btn.title = muted ? 'Unmute preview' : 'Mute preview';
            btn.setAttribute('aria-label', btn.title);
            btn.replaceChildren(iconSvg(muted ? 'muted' : 'sound', 19));
          };
          render();
          btn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            setMuted(!muted);
          });
        }
      }
    } else {
      const img = document.createElement('img');
      img.src = url;
      img.referrerPolicy = 'no-referrer';
      img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block';
      box.append(img);
    }
    shadow.append(box);
    (mount ?? document.body).append(host);
    if (mount) keepMountOnScreen(mount);
  }

  document.addEventListener(
    'mouseover',
    (e) => m.time(() => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el) return;
      for (const a of enabled()) {
        const p = a.patch;
        if (p.type !== 'hoverPreview') continue;
        const target = closestMatch(el, p.target);
        if (!target) continue;
        if (target === current) { keepOpen(); return; }
        hidePreview();
        current = target;
        timer = window.setTimeout(() => current === target && m.time(() => showPreview(a, p, target)), p.delayMs ?? 350);
        return;
      }
    }),
    true,
  );
  document.addEventListener(
    'mouseout',
    (e) => {
      if (!current) return;
      const to = e.relatedTarget instanceof Node ? e.relatedTarget : null;
      if (to && (current.contains(to) || surface?.contains(to))) { keepOpen(); return; }
      if (host) closeSoon();
      else hidePreview();
    },
    true,
  );
  // Hide when the hovered element moves (its page or a container around it scrolls),
  // not when something unrelated scrolls, like a live chat.
  window.addEventListener(
    'scroll',
    (e) => {
      if (!current) return;
      const t = e.target;
      if (t === document || t === window || (t instanceof Node && t.contains(current))) hidePreview();
    },
    { capture: true, passive: true },
  );

  // ------------------------------------------------------------ start
  const observer = new MutationObserver(() => m.time(schedule));
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && ('resolutions' in changes || 'mods' in changes || 'accessRevision' in changes)) void load();
  });
  void load();
});
