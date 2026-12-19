/**
 * Runs declarative collectors (e.g. Twitch watch time) on sites where an
 * installed mod asks for them. Samples go to the extension's local database.
 */
import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { resolveLocalList } from '@/core/resolve';
import type { Collector } from '@/core/schema';
import { extensionAlive, sendToExtension } from '@/lib/context';
import { meter } from '@/lib/usage';

interface Assignment {
  modId: string;
  collectorId: string;
  collector: Collector;
}

function queryDom(selector: string, attr?: string): string | null {
  let el: Element | null = null;
  try {
    el = document.querySelector(selector);
  } catch {
    return null;
  }
  if (!el) return null;
  if (!attr || attr === 'text') return (el.textContent ?? '').trim() || null;
  return el.getAttribute(attr);
}

function mediaPlaying(videoOnly = false): boolean {
  return [...document.querySelectorAll(videoOnly ? 'video' : 'video, audio')].some((m) => {
    const media = m as HTMLMediaElement;
    return !media.paused && !media.ended && media.readyState > 2;
  });
}

export default defineUnlistedScript(async () => {
  // time spent in this script's own work (Settings → Resource use)
  const m = meter('Collectors');
  const running = new Map<string, () => void>();
  let revision = 0;

  async function load() {
    const current = ++revision;
    const assignments = await sendToExtension<Assignment[]>({ type: 'collector:get' });
    if (current !== revision) return;
    const wanted = new Map((Array.isArray(assignments) ? assignments : []).map(a => [JSON.stringify(a), a]));
    for (const [key, stop] of running) {
      if (wanted.has(key)) continue;
      stop();
      running.delete(key);
    }
    for (const [key, a] of wanted) if (!running.has(key)) running.set(key, start(a));
  }

  function start(a: Assignment) {
    const { collector } = a;
    const urlRe = new RegExp(collector.urlRegex);
    let last = Date.now();
    // A throttled timer can wake up just after switching back to this tab.
    const resetElapsed = () => { last = Date.now(); };
    if (collector.when?.visible) document.addEventListener('visibilitychange', resetElapsed);
    const stop = () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', resetElapsed);
    };
    const timer = setInterval(() => m.time(() => {
      // the extension was disabled, reloaded or updated: this copy is orphaned, stop for good
      if (!extensionAlive()) return stop();
      const now = Date.now();
      // Real elapsed time (timers in background tabs can be throttled), capped.
      const elapsed = Math.min((now - last) / 1000, collector.everySeconds * 2);
      last = now;

      if (!urlRe.test(location.href)) return;
      const when = collector.when ?? {};
      if (when.visible && document.visibilityState !== 'visible') return;
      if (when.videoPlaying && !mediaPlaying(true)) return;
      if (when.mediaPlaying && !mediaPlaying()) return;
      if (when.selectorExists && !queryDom(when.selectorExists)) return;

      const env = { url: location.href, queryDom };
      const fields: Record<string, string | null> = {};
      for (const [name, spec] of Object.entries(collector.fields)) fields[name] = resolveLocalList(spec, env);
      if ((collector.require ?? []).some((f) => !fields[f])) return;

      void sendToExtension({ type: 'collector:sample', modId: a.modId, collectorId: a.collectorId, seconds: Math.round(elapsed), fields });
      m.count('samples');
    }), collector.everySeconds * 1000);
    return stop;
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && ('mods' in changes || 'accessRevision' in changes)) void load();
  });
  await load();
});
