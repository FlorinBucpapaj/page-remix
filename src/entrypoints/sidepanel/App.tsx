import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { siteOrigins } from '@/core/validate';
import { loadedFingerprint, runtimeFingerprint } from '@/lib/build';
import { starterUpdateFor } from '@/lib/starters';
import { RefreshCard, RequestRefresh } from './RefreshCard';
import { ChatPanel } from './Chat';
import { applyTheme, useActiveTab, useInstalled, usePrefs, useResolutions, useSiteTheme } from './hooks';
import { GalleryPanel, ImportPanel, LearnPanel, SitePanel } from './panels';
import { ReportView } from './ReportView';
import { IconGrid, IconImport, IconLearn, IconSettings, IconSite, IconSpark } from './icons';
import { SettingsPanel } from './Settings';
import { useLiveUsage, type LiveUsage } from './useUsage';
import { markPanelRender } from './panelTiming';
import { memoryMeter, plus } from './processUsage';
import { formatBytes, formatPercent } from '@/lib/usage';
import type { MeterId, Prefs } from '@/lib/storage';

type Tab = 'site' | 'ai' | 'gallery' | 'import' | 'learn' | 'settings';
const TABS: [Tab, string, typeof IconSite][] = [
  ['site', 'This site', IconSite],
  ['ai', 'Ask AI', IconSpark],
  ['gallery', 'Gallery', IconGrid],
  ['learn', 'Learn', IconLearn],
  ['import', 'Import', IconImport],
];

/** The usage meters pinned in Settings, always visible at the bottom of the sidebar. */
function Meters({ prefs, usage, onOpen }: { prefs: Prefs; usage: LiveUsage | null; onOpen: () => void }) {
  const t = usage?.traffic;
  const proc = usage?.process;
  const memory = memoryMeter(proc?.memory, usage?.memory.total, usage?.windowsBytes);
  const listen = usage?.listen?.load;
  const also = listen ? ` · Includes live fact-check in the companion: CPU ${formatPercent(listen.cpu)}, RAM ${formatBytes(listen.memory)}` : '';
  const all: [MeterId, string, string, string][] = [
    proc?.cpu != null
      ? ['cpu', 'CPU', formatPercent(plus(proc.cpu, listen?.cpu)), 'Chrome Task Manager · Page Remix process' + also]
      : usage?.estimatedCPU != null
      ? ['cpu', 'Est. CPU', formatPercent(plus(usage.estimatedCPU, listen?.cpu)), 'Estimated process CPU · excludes scripts running in tabs' + also]
      : ['cpu', 'Busy', formatPercent(usage?.cpu.total), 'Estimated script activity in Page Remix and your mods'],
    // the JS heap is another kind of reading, so nothing is added to it
    memory.source === 'heap'
      ? ['memory', memory.short, formatBytes(memory.bytes), memory.hint]
      : ['memory', memory.short, formatBytes(plus(memory.bytes, listen?.memory)), memory.hint + also],
    ['storage', 'Disk', formatBytes(usage?.storage), 'Stored on this device'],
    ['data', 'Fetch', formatBytes(t ? t.mods.bytes + t.ai.bytes : null), 'Response bodies read by mods and AI tools since reset'],
  ];
  const shown = all.filter(([id]) => prefs.meters[id]);
  if (!shown.length) return null;
  return (
    <button className="meters" onClick={onOpen} title="Resource use: open Settings">
      {shown.map(([id, label, value, hint]) => (
        <span key={id} className="meter" title={hint}>
          <span className="meter-label">{label}</span>
          <span className="meter-value">{value}</span>
        </span>
      ))}
    </button>
  );
}

type UpdateKind = null | { kind: 'panel'; version: string } | { kind: 'restart' };

function ReloadUpdate() {
  const [update, setUpdate] = useState<UpdateKind>(null);
  useEffect(() => {
    let mounted = true;
    const running = browser.runtime.getManifest();
    const check = async () => {
      const stored = await browser.storage.session.get(['pendingUpdate', 'appliedVersion']);
      let next: UpdateKind = null;
      if (stored.pendingUpdate && stored.pendingUpdate !== running.version) next = { kind: 'restart' };
      else if (!running.update_url) {
        // Unpacked rebuilds have no browser update event, even for changed files.
        try {
          const response = await fetch(new URL('/manifest.json', location.href), { cache: 'no-store' });
          const disk = await response.json();
          const current = (stored.appliedVersion as string | undefined) ?? running.version_name;
          if (disk.version_name && disk.version_name !== current) {
            // Only the sidebar changed? Then reloading this page is enough and the sidebar stays open.
            const [loaded, onDisk] = await Promise.all([loadedFingerprint(), runtimeFingerprint()]);
            next = loaded && loaded === onDisk ? { kind: 'panel', version: disk.version_name } : { kind: 'restart' };
          }
        } catch { /* build output may be temporarily unavailable */ }
      }
      if (mounted) setUpdate(next);
    };
    const changed = (changes: Record<string, unknown>, area: string) => {
      if (area === 'session' && 'pendingUpdate' in changes) void check();
    };
    void check();
    const timer = window.setInterval(check, 10000);
    browser.storage.onChanged.addListener(changed);
    return () => {
      mounted = false;
      clearInterval(timer);
      browser.storage.onChanged.removeListener(changed);
    };
  }, []);
  if (!update) return null;
  if (update.kind === 'panel') {
    return (
      <div className="extension-update">
        <span>A new version of this panel is ready.</span>
        <button
          onClick={async () => {
            await browser.storage.session.set({ appliedVersion: update.version });
            location.reload();
          }}
        >
          Update
        </button>
      </div>
    );
  }
  return (
    <div className="extension-update">
      <button onClick={async () => {
        await browser.storage.local.set({ refreshAfterUpdate: true, updatedFromSidebar: true });
        browser.runtime.reload();
      }}>Update</button>
    </div>
  );
}

export function App() {
  markPanelRender();
  useEffect(() => {
    // the sidebar is open again: drop the "updated" hint on the toolbar icon
    void browser.action.setBadgeText({ text: '' }).catch(() => {});
    void browser.action.setTitle({ title: 'Open Page Remix' }).catch(() => {});
  }, []);
  const [refreshNotice, setRefreshNotice] = useState(false);
  const [pending, setPending] = useState({ revision: 0, origins: [] as string[] });
  const requestRefresh = useCallback((origins: string[]) => {
    setPending(prev => ({
      revision: prev.revision + 1,
      origins: [...new Set([...prev.origins, ...origins])],
    }));
  }, []);
  useEffect(() => {
    const load = () => void browser.storage.local.get('refreshAfterUpdate').then(r => setRefreshNotice(!!r.refreshAfterUpdate));
    const changed = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && 'refreshAfterUpdate' in changes) load();
    };
    browser.storage.onChanged.addListener(changed);
    load();
    return () => browser.storage.onChanged.removeListener(changed);
  }, []);
  const active = useActiveTab();
  const installed = useInstalled();
  const resolutions = useResolutions();
  const [prefs, setPrefs] = usePrefs();
  const theme = useSiteTheme(active, prefs.matchSiteStyle);
  const [tab, setTab] = useState<Tab>('site');
  const [openId, setOpenId] = useState<string | null>(null);
  // resource use is only measured while it's expanded in Settings or a meter is pinned
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const usage = useLiveUsage(tab === 'settings' && !openId && resourcesOpen, prefs.meters);

  useLayoutEffect(() => {
    const site = prefs.matchSiteStyle ? theme : null;
    const mode = site ? (site.dark ? 'dark' : 'light') : prefs.panelTheme;
    if (mode !== 'system') {
      applyTheme(site, mode);
      return;
    }
    const computer = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => applyTheme(null, computer.matches ? 'dark' : 'light');
    sync();
    computer.addEventListener('change', sync);
    return () => computer.removeEventListener('change', sync);
  }, [theme, prefs.matchSiteStyle, prefs.panelTheme]);

  if (!installed) return null;
  let open = openId ? installed[openId] : undefined;
  // Opening an add-on opens the report of the mod it extends.
  if (open?.mod.extends && installed[open.mod.extends]) open = installed[open.mod.extends];
  const addons = open
    ? Object.values(installed)
        .filter((a) => a.mod.extends === open!.mod.id)
        .sort((a, b) => a.installedAt - b.installedAt)
    : [];
  const updates = Object.values(installed).filter((im) => starterUpdateFor(im.mod)).length;
  const openMod = (id: string) => {
    setOpenId(id);
    setTab('site');
  };

  function openVoiceSettings() {
    setTab('settings');
    requestAnimationFrame(() => document.querySelector('.set-section[aria-label="Voice input"]')?.scrollIntoView());
  }

  function selectTab(next: Tab) {
    setOpenId(null);
    setTab(next);
  }
  const pendingOrigins = refreshNotice
    ? [...pending.origins, ...Object.values(installed).filter(im => im.enabled).flatMap(im => siteOrigins(im.mod))]
    : pending.origins;
  function dismissRefresh() {
    setPending(prev => ({ ...prev, origins: [] }));
    if (refreshNotice) {
      setRefreshNotice(false);
      void browser.storage.local.remove('refreshAfterUpdate');
    }
  }

  return (
    <div className="app">
      <header className="panel-top">
        <div className="brand"><img src="/page-remix.svg" width="24" height="24" alt="" />Page Remix</div>
        {(refreshNotice || pendingOrigins.length > 0) && (
          <RefreshCard active={active} key={pending.revision} origins={pendingOrigins} onDismiss={dismissRefresh} />
        )}
        <button
          aria-pressed={tab === 'settings'}
          aria-label="Settings"
          title="Settings"
          className="tab-settings"
          onClick={() => selectTab(tab === 'settings' ? 'site' : 'settings')}
        >
          <IconSettings size={19} />
        </button>
        <nav className="tabs" role="tablist">
          {TABS.map(([id, label, Icon]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => selectTab(id)}>
              <Icon size={18} strokeWidth={1.7} />
              {label}
              {id === 'site' && updates > 0 && (
                <span className="tab-dot" title={`${updates} update${updates === 1 ? '' : 's'} available`} aria-label={`${updates} update${updates === 1 ? '' : 's'} available`} />
              )}
            </button>
          ))}
        </nav>
      </header>
      <RequestRefresh.Provider value={requestRefresh}>
        {open ? (
          <ReportView
            key={open.mod.id}
            im={open}
            addons={addons}
            resolutions={resolutions}
            active={active}
            onBack={() => setOpenId(null)}
          />
        ) : (
          <main>
            {tab === 'site' && (
              <SitePanel key={active?.origin} active={active} installed={installed} onOpen={openMod} onBrowseGallery={() => setTab('gallery')} onCreate={() => setTab('ai')} onVoiceSettings={openVoiceSettings} />
            )}
            {tab === 'ai' && <ChatPanel active={active} installed={installed} onOpen={openMod} />}
            {tab === 'gallery' && <GalleryPanel active={active} installed={installed} onOpen={openMod} />}
            {tab === 'import' && <ImportPanel installed={installed} onOpen={openMod} />}
            {tab === 'learn' && <LearnPanel active={active} />}
            {tab === 'settings' && (
              <SettingsPanel
                prefs={prefs}
                setPrefs={setPrefs}
                usage={usage}
                installed={installed}
                resourcesOpen={resourcesOpen}
                onResourcesToggle={setResourcesOpen}
              />
            )}
          </main>
        )}
      </RequestRefresh.Provider>
      <footer className="footer small muted">
        <Meters
          prefs={prefs}
          usage={usage}
          onOpen={() => {
            setOpenId(null);
            setTab('settings');
            setResourcesOpen(true);
          }}
        />
        <ReloadUpdate />
      </footer>
    </div>
  );
}
