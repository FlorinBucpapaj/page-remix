import { browser, type Browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { rowsFromResponse } from '@/core/capture';
import type { Conflict } from '@/core/conflicts';
import type { Patch } from '@/core/schema';
import { isNoise } from '@/core/recording';
import { splitHeaders } from '@/core/redact';
import { matchesOrigin } from '@/core/scope';
import { browserFamily, uninstallUrl } from '@/core/site';
import { addCapture, addSample, captureStats, notifyDataChanged, pruneCaptures, upsertItems } from '@/lib/db';
import { rememberLoadedFingerprint } from '@/lib/build';
import { runnableMods, syncRegistrations, voiceEnabled } from '@/lib/registrations';
import { saveSiteIcon } from '@/lib/siteIcons';
import {
  getInstalled,
  getLearningSessions,
  getLearnLimits,
  getPrefs,
  getResolutions,
  installGlobalStarters,
  onStorageChanged,
  setLearning,
  setPageConflicts,
  type InstalledMod,
  type LearnLimits,
  type LearnSession,
  type LearnStop,
} from '@/lib/storage';
import { jsHeapBytes, meter } from '@/lib/usage';
import { setupVoice } from '@/lib/voice/background';
import { setupListen } from '@/lib/listen/background';
import { setupSpeechDownload } from '@/lib/speechDownload';
import type { PageSettings } from '@/lib/listen/protocol';
import { lookOf } from '@/kit/theme';
import { urlMatches } from '@/core/patch';

const DAY_MS = 24 * 60 * 60 * 1000;
const PRUNE_ALARM = 'prune-captures';
const MAX_BODY = 2_000_000;

type Sender = Browser.runtime.MessageSender;

export default defineBackground(() => {
  setupVoice();
  const speechDownload = setupSpeechDownload();
  const listen = setupListen(async (sender) => !!(await listenFor(sender)));
  const init = async () => {
    await browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
    // Release builds only: after removal, the browser opens a short optional "why did you leave?" page.
    if (import.meta.env.MODE === 'production') {
      const ua = navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } };
      const url = uninstallUrl(browser.runtime.getManifest().version, browserFamily(ua.userAgentData?.brands, navigator.userAgent));
      await browser.runtime.setUninstallURL(url).catch((e) => console.warn('Could not set the uninstall survey', e));
    }
    await syncRegistrations().catch((e) => console.warn('sync failed', e));
    await pruneOldCaptures();
    await browser.alarms.create(PRUNE_ALARM, { periodInMinutes: 360 }).catch(() => {});
    await scheduleLearnLimits();
  };
  // Recordings are deleted after Settings → Learning → "Delete recordings after" days.
  async function pruneOldCaptures() {
    await pruneCaptures((await limits()).keepDays * DAY_MS).catch(() => {});
  }
  // time spent in our own work here (Settings → Resource use)
  const m = meter('Background');
  void rememberLoadedFingerprint().catch((e) => console.warn('fingerprint failed', e));
  browser.runtime.onUpdateAvailable.addListener(({ version }) => {
    void browser.storage.session.set({ pendingUpdate: version });
  });
  /**
   * The browser closes the sidebar when the extension restarts, and only reopens it
   * after a new click. Nothing is opened for the user: the toolbar icon just shows a
   * badge until they open the sidebar again.
   */
  async function markUpdated() {
    const stored = await browser.storage.local.get('updatedFromSidebar');
    if (!stored.updatedFromSidebar) return;
    await browser.storage.local.remove('updatedFromSidebar');
    if ((await browser.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] })).length) return;
    await browser.action.setBadgeText({ text: '↻' }).catch(() => {});
    await browser.action.setBadgeBackgroundColor({ color: '#5b4bdb' }).catch(() => {});
    await browser.action.setTitle({ title: 'Page Remix was updated. Click to open it.' }).catch(() => {});
  }
  browser.runtime.onInstalled.addListener(async ({ reason }) => {
    if (reason === 'install') {
      await installGlobalStarters().catch((e) => console.warn('Could not install global mods', e));
    }
    if (reason === 'update') {
      void browser.storage.local.set({ refreshAfterUpdate: true });
      void markUpdated().catch((e) => console.warn('Could not mark the update', e));
    }
    void browser.storage.session.remove('pendingUpdate');
    await init();
  });
  browser.runtime.onStartup.addListener(init);

  // In-memory caches, invalidated on change.
  let installedCache: Promise<Record<string, InstalledMod>> | null = null;
  let learningCache: Promise<Record<string, LearnSession>> | null = null;
  let limitsCache: Promise<LearnLimits> | null = null;
  const installed = () => (installedCache ??= getInstalled());
  const sessions = () => (learningCache ??= getLearningSessions());
  const limits = () => (limitsCache ??= getLearnLimits());
  const learning = async () => Object.keys(await sessions());
  onStorageChanged(['mods', 'learning'], () => {
    installedCache = null;
    learningCache = null;
    void syncRegistrations().catch((e) => console.warn('sync failed', e));
    void refreshBadgeForActiveTab();
    void scheduleLearnLimits();
    void listen.recheck();
  });
  onStorageChanged(['prefs'], () => {
    limitsCache = null;
    void listen.settingsChanged();
    void scheduleLearnLimits(true);
    void pruneOldCaptures();
    // "Allow mods that run code" registers or removes user scripts
    void syncRegistrations().catch((e) => console.warn('sync failed', e));
  });

  // ------------------------------------------------------------ learning limits
  // Learning stops by itself after the limits in Settings (time, responses, size), and says so.
  const stats = new Map<string, Promise<{ count: number; bytes: number }>>();
  const ALARM = 'learn-limit:';

  /** `reschedule`: the time limit changed, so move existing alarms too. */
  async function scheduleLearnLimits(reschedule = false) {
    const all = await sessions();
    const { minutes } = await limits();
    const alarms = await browser.alarms.getAll();
    for (const a of alarms) {
      if (a.name.startsWith(ALARM) && !all[a.name.slice(ALARM.length)]) await browser.alarms.clear(a.name);
    }
    for (const [origin, s] of Object.entries(all)) {
      const when = s.startedAt + minutes * 60_000;
      if (when <= Date.now()) await stopLearning(origin, 'time');
      else if (reschedule || !alarms.some((a) => a.name === ALARM + origin)) await browser.alarms.create(ALARM + origin, { when });
    }
    for (const origin of stats.keys()) if (!all[origin]) stats.delete(origin);
  }
  browser.alarms.onAlarm.addListener((a) => {
    if (a.name.startsWith(ALARM)) void stopLearning(a.name.slice(ALARM.length), 'time');
    if (a.name === PRUNE_ALARM) void pruneOldCaptures();
  });

  async function stopLearning(origin: string, reason: LearnStop['reason']) {
    if (!(await sessions())[origin]) return;
    const { count } = await (stats.get(origin) ?? captureStats(origin));
    stats.delete(origin);
    await setLearning(origin, false, { reason, at: Date.now(), responses: count });
    await browser.alarms.clear(ALARM + origin);
    const lim = await limits();
    const why = {
      time: `it ran for ${lim.minutes} minutes`,
      responses: `it recorded ${lim.responses.toLocaleString()} responses`,
      size: `it recorded ${lim.megabytes} MB`,
    }[reason];
    await browser.notifications
      .create(`learn-stopped:${origin}`, {
        type: 'basic',
        iconUrl: browser.runtime.getURL('/icon/128.png'),
        title: `Stopped learning ${new URL(origin).host}`,
        message: `Recording stopped automatically because ${why}. Your ${count.toLocaleString()} recorded responses are kept. Open Page Remix → Learn to use them or start again.`,
      })
      .catch(() => {});
  }

  async function countCapture(origin: string, size: number) {
    const p = stats.get(origin);
    if (!p) {
      // a fresh count from the database already includes the response just stored
      stats.set(origin, captureStats(origin));
    }
    const s = await stats.get(origin)!;
    if (p) {
      s.count++;
      s.bytes += size;
    }
    const lim = await limits();
    if (s.count >= lim.responses) await stopLearning(origin, 'responses');
    else if (s.bytes >= lim.megabytes * 1_000_000) await stopLearning(origin, 'size');
  }
  browser.permissions.onAdded.addListener(() => void syncRegistrations());
  browser.permissions.onRemoved.addListener(() => {
    void syncRegistrations();
    // Unregistering scripts affects future navigations. Let loaded pages
    // drop any global assignments that no longer have permission.
    void browser.storage.local.set({ accessRevision: Date.now() });
    void listen.recheck();
  });

  // ------------------------------------------------------------ "REC" badge while learning
  async function updateBadge(tabId: number, url?: string) {
    let on = false;
    try {
      on = !!url && (await learning()).includes(new URL(url).origin);
    } catch {
      /* non-URL tabs */
    }
    await browser.action.setBadgeText({ tabId, text: on ? 'REC' : '' }).catch(() => {});
    if (on) await browser.action.setBadgeBackgroundColor({ tabId, color: '#d93025' }).catch(() => {});
  }
  async function refreshBadgeForActiveTab() {
    const tabs = await browser.tabs.query({ active: true });
    for (const t of tabs) if (t.id !== undefined) await updateBadge(t.id, t.url);
  }
  browser.tabs.onActivated.addListener(async ({ tabId }) => {
    const t = await browser.tabs.get(tabId).catch(() => null);
    if (t) await updateBadge(tabId, t.url);
  });
  browser.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (info.url || info.status === 'complete') void updateBadge(tabId, tab.url);
    // keep the icons of sites you chat about (Ask AI's recent chats)
    if (info.favIconUrl || info.status === 'complete') void saveSiteIcon(tab, { onlyKnown: true }).catch(() => {});
  });

  // ------------------------------------------------------------ messages from our content scripts
  browser.runtime.onMessage.addListener((msg: any, sender: Sender, sendResponse: (r: unknown) => void) => {
    if (sender.id !== browser.runtime.id) return false;
    handle(msg, sender).then(sendResponse, (e) => sendResponse({ error: String(e) }));
    return true;
  });

  function senderOrigin(sender: Sender): string | null {
    try {
      return sender.origin ?? new URL(sender.url!).origin;
    } catch {
      return null;
    }
  }

  async function modsForOrigin(origin: string) {
    const mods = await runnableMods(await installed());
    return m.time(() => mods.filter(im => matchesOrigin(im.mod, origin)));
  }

  async function handle(msg: any, sender: Sender): Promise<unknown> {
    switch (msg?.type) {
      case 'sync':
        await syncRegistrations();
        return { ok: true };
      case 'rec:entry':
        return onCapture(msg.entry, sender);
      case 'collector:get':
        return collectorsFor(sender);
      case 'collector:sample':
        return onSample(msg, sender);
      case 'patch:get':
        return patchesFor(sender);
      case 'patch:conflicts':
        return onPageConflicts(msg, sender);
      case 'listen:get':
        return listenFor(sender);
      case 'listen:check':
        if (!sender.tab) void listen.check(Number(msg.tabId), String(msg.id));
        return { ok: true };
      case 'listen:clear':
        if (!sender.tab) await listen.clear(Number(msg.tabId));
        return { ok: true };
      case 'speech:download':
      case 'speech:cancel':
        // only the extension's own pages, never a website's content script
        if (!sender.url?.startsWith(browser.runtime.getURL('/'))) return { ok: false };
        if (msg.type === 'speech:download') speechDownload.start();
        else speechDownload.cancel();
        return { ok: true };
      case 'voice:enabled':
        return voiceEnabled();
      case 'voice:inject':
        return injectVoice();
      case 'usage:bg':
        return { now: performance.now(), timeOrigin: performance.timeOrigin, busyMs: m.usage.busyMs, heap: jsHeapBytes(), listen: listen.usage() };
      default:
        return { error: 'unknown message' };
    }
  }

  /** Live fact-check for this page (or player frame): its settings, or null when no enabled mod asks for it here. */
  async function listenFor(sender: Sender): Promise<PageSettings | null> {
    const origin = senderOrigin(sender);
    if (!origin || !sender.tab) return null;
    // an embedded player counts as part of the page it is on
    const page = sender.tab.url ?? sender.url ?? '';
    let pageOrigin = origin;
    try { pageOrigin = new URL(page).origin; } catch { /* no tab url */ }
    const on = (await modsForOrigin(pageOrigin)).some((im) => Object.values(im.mod.patches ?? {}).some((p) => p.type === 'listen' && urlMatches(p, page)));
    if (!on) return null;
    const prefs = await getPrefs();
    const l = prefs.listen;
    return { look: lookOf(prefs), show: l.show, corner: l.corner, cardSeconds: l.cardSeconds, pictures: l.picture !== 'never', auto: l.start === 'auto' || l.autoSites.includes(new URL(pageOrigin).host) };
  }

  /** Voice input was just turned on: add the mic to pages that are already open. */
  async function injectVoice() {
    if (!(await voiceEnabled())) return { ok: false };
    const tabs = await browser.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    await Promise.all(tabs.map((t) => t.id === undefined ? null : browser.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['/voice.js'] }).catch(() => null)));
    return { ok: true };
  }

  async function onCapture(entry: any, sender: Sender) {
    const origin = senderOrigin(sender);
    if (!origin || !sender.tab || typeof entry?.url !== 'string' || typeof entry.responseBody !== 'string') return;
    if (entry.responseBody.length > MAX_BODY) return;
    const method = String(entry.method ?? 'GET').toUpperCase();

    if ((await learning()).includes(origin) && !isNoise(entry.url)) {
      const { headers, secretHeaders } = m.time(() => splitHeaders(entry.requestHeaders ?? {}));
      const requestBody = typeof entry.requestBody === 'string' ? entry.requestBody.slice(0, 20_000) : null;
      await addCapture({
        origin,
        pageUrl: sender.url ?? '',
        ts: Number(entry.ts) || Date.now(),
        method,
        url: entry.url,
        status: Number(entry.status) || 0,
        contentType: String(entry.contentType ?? ''),
        requestHeaders: headers,
        // keep only the names; values are never stored
        secretHeaders: Object.fromEntries(Object.keys(secretHeaders).map((k) => [k, ''])),
        requestBody,
        responseBody: entry.responseBody,
      });
      await countCapture(origin, entry.responseBody.length + (requestBody?.length ?? 0));
    }

    // Feed `captured` sources of enabled mods for this site.
    const observed = {
      url: entry.url as string,
      method,
      requestBody: typeof entry.requestBody === 'string' ? entry.requestBody : null,
      responseBody: entry.responseBody as string,
    };
    for (const im of await modsForOrigin(origin)) {
      let changed = false;
      for (const [sourceId, s] of Object.entries(im.mod.sources)) {
        if (s.kind !== 'captured') continue;
        const rows = m.time(() => rowsFromResponse(s, observed));
        if (rows.length) {
          await upsertItems(im.mod.id, sourceId, rows, s.key);
          changed = true;
        }
      }
      if (changed) notifyDataChanged(im.mod.id);
    }
  }

  async function collectorsFor(sender: Sender) {
    const origin = senderOrigin(sender);
    if (!origin) return [];
    return (await modsForOrigin(origin)).flatMap((im) =>
      Object.entries(im.mod.collectors ?? {}).map(([collectorId, collector]) => ({
        modId: im.mod.id,
        collectorId,
        collector,
      })),
    );
  }

  // ------------------------------------------------------------ page patches
  async function patchesFor(sender: Sender) {
    const origin = senderOrigin(sender);
    if (!origin) return { patches: [], resolutions: {} };
    // An embedded frame (e.g. a video player) only gets the hide patches aimed
    // at its origin, and only from mods for the page it is embedded in.
    const inFrame = (sender.frameId ?? 0) !== 0;
    let topOrigin: string | null = null;
    try { topOrigin = sender.tab?.url ? new URL(sender.tab.url).origin : null; } catch { /* no tab url */ }
    const mods = inFrame ? (topOrigin ? await modsForOrigin(topOrigin) : []) : await modsForOrigin(origin);
    // scripts are registered with chrome.userScripts (lib/registrations.ts), not run by the patcher
    const wanted = (patch: Patch, embeds: string[]) =>
      patch.type !== 'script' && patch.type !== 'listen' &&
      (inFrame
        ? patch.type === 'hide' && patch.inEmbed === origin && embeds.includes(origin)
        : !(patch.type === 'hide' && patch.inEmbed));
    const patches = m.time(() => mods.flatMap((im) =>
      Object.entries(im.mod.patches ?? {}).filter(([, patch]) => wanted(patch, im.mod.embeds ?? [])).map(([patchId, patch]) => ({
        modId: im.mod.id,
        modName: im.mod.name,
        order: im.installedAt,
        sites: im.mod.sites,
        embeds: im.mod.embeds ?? [],
        patchId,
        patch,
      })),
    ));
    return { patches, resolutions: await getResolutions() };
  }

  async function onPageConflicts(msg: any, sender: Sender) {
    const origin = senderOrigin(sender);
    if (!origin || !Array.isArray(msg.conflicts) || (sender.frameId ?? 0) !== 0) return;
    // Only keep conflicts between patches that really exist for this site.
    const valid = new Set((await patchesFor(sender)).patches.map((p) => `${p.modId}/${p.patchId}`));
    const conflicts = (msg.conflicts as Conflict[]).filter(
      (c) => typeof c?.key === 'string' && Array.isArray(c.options) && c.options.every((o) => valid.has(o.id)),
    );
    await setPageConflicts(origin, conflicts.slice(0, 20));
  }

  async function onSample(msg: any, sender: Sender) {
    const origin = senderOrigin(sender);
    if (!origin) return;
    const im = (await modsForOrigin(origin)).find((m) => m.mod.id === msg.modId);
    const collector = im?.mod.collectors?.[msg.collectorId];
    if (!im || !collector) return;
    const seconds = Math.max(0, Math.min(Number(msg.seconds) || 0, collector.everySeconds * 2));
    if (!seconds) return;
    // Only store fields the collector declares.
    const fields: Record<string, string | null> = {};
    for (const name of Object.keys(collector.fields)) {
      const v = msg.fields?.[name];
      fields[name] = typeof v === 'string' ? v.slice(0, 300) : null;
    }
    await addSample({ modId: im.mod.id, collectorId: msg.collectorId, ts: Date.now(), seconds, fields });
    notifyDataChanged(im.mod.id);
  }
});
