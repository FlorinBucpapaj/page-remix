import { useContext, useEffect, useMemo, useState } from 'react';
import { browser } from 'wxt/browser';
import { summarizeCaptures, type EndpointKind, type RecordingExport } from '@/core/recording';
import type { Mod } from '@/core/schema';
import { GLOBAL_ORIGIN, GLOBAL_PATTERN, isGlobal, matchesOrigin } from '@/core/scope';
import { codeSignature, runsCode } from '@/core/scripts';
import { modSearchDoc, searchMods } from '@/core/search';
import { communityListing, LIBRARY_REPO_URL, libraryPageUrl, librarySearchDoc, verifyLibraryMod, type LibraryEntry } from '@/core/library';
import { decodeShareCode, encodeShareCode, SHARE_PREFIX } from '@/core/share';
import { accessOrigins, parseMod, siteOrigins } from '@/core/validate';
import { captureStats, capturesFor, clearCaptures } from '@/lib/db';
import { readIcon } from '@/lib/siteIcons';
import { compareVersions, starterMods, starterUpdateFor } from '@/lib/starters';
import { fetchLibraryMod, loadLibrary, type LibraryState } from '@/lib/library';
import {
  dismissLearnStop,
  saveInstalled,
  getLearningSessions,
  getLearnStops,
  onStorageChanged,
  setLearning,
  type InstalledMod,
  type LearnSession,
  type LearnStop,
} from '@/lib/storage';
import { ConflictCard } from './Conflicts';
import { usePageConflicts, usePrefs, type ActiveTab } from './hooks';
import {
  IconBolt, IconBox, IconChart, IconCheck, IconChevronDown, IconCopy, IconDownload, IconEye,
  IconGlobe, IconGrid, IconHistory, IconLayers, IconLink, IconPencil, IconPin, IconPlay, IconSpark, IconStar, IconStore,
} from './icons';
import { InstallPreview } from './InstallPreview';
import { RequestRefresh } from './RefreshCard';
import { RunsCodeBadge } from './Scripts';
import { downloadJson, hostOf, timeAgo } from './util';

const modsForOrigin = (mods: Mod[], origin: string | null) =>
  origin ? mods.filter((m) => matchesOrigin(m, origin)) : [];

const symbols = {
  eye: IconEye, chart: IconChart, clock: IconHistory, layers: IconLayers, bolt: IconBolt, globe: IconGlobe,
  star: IconStar, link: IconLink, play: IconPlay, pin: IconPin, pencil: IconPencil, grid: IconGrid,
};

function ModIcon({ name }: { name?: Mod['icon'] }) {
  const Icon = name && Object.hasOwn(symbols, name) ? symbols[name] : IconBox;
  return <span className="mod-symbol" data-icon={name ?? 'default'}><Icon size={19} strokeWidth={1.7} /></span>;
}

function SiteIcon({ active }: { active: ActiveTab }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void readIcon(active.url, active.favIconUrl ?? '').then(icon => {
      if (!cancelled) setSrc(icon);
    });
    return () => { cancelled = true; };
  }, [active.url, active.favIconUrl]);
  return (
    <span className="site-icon">
      {src ? <img src={src} width="26" height="26" alt="" onError={() => setSrc(null)} /> : <IconGlobe size={22} />}
    </span>
  );
}

function ModCard({ mod, onOpen, badge }: { mod: Mod; onOpen: () => void; badge?: string }) {
  return (
    <button className="mod-card" onClick={onOpen}>
      <span className="mod-name">
        <ModIcon name={mod.icon} />
        <span className="mod-title" title={mod.name}>{mod.name}</span>
        {runsCode(mod) && <RunsCodeBadge />}
      </span>
      <span className="mod-desc">{mod.description}</span>
      <span className="mod-meta">
        {siteOrigins(mod).map(hostOf).join(', ')}
        {badge ? ` · ${badge}` : ''}
      </span>
    </button>
  );
}

/** An installed mod or add-on in "This site": opens on click, with update and sharing shortcuts. */
function InstalledCard({
  im,
  onOpen,
  onReview,
}: {
  im: InstalledMod;
  onOpen: () => void;
  /** opens the install screen for an update that must be reviewed first */
  onReview: (update: Mod) => void;
}) {
  const update = starterUpdateFor(im.mod);
  const requestRefresh = useContext(RequestRefresh);
  // Always preview global access and any new or changed code.
  const reviewFirst = !!update && (isGlobal(update) || (runsCode(update) && codeSignature(update) !== codeSignature(im.mod)));
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  async function runUpdate() {
    if (!update) return;
    if (reviewFirst) return onReview(update);
    setError('');
    // Must be the first await so Chrome still sees the click.
    const origins = accessOrigins(update);
    const granted = await browser.permissions.request({ origins: origins.map((o) => `${o}/*`) }).catch(() => false);
    if (!granted) return setError(`Site access to ${origins.map(hostOf).join(', ')} is needed for this update.`);
    setBusy(true);
    try {
      await saveInstalled({ ...im, mod: update });
      await browser.runtime.sendMessage({ type: 'sync' });
      requestRefresh(siteOrigins(update));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggle() {
    setBusy(true);
    setError('');
    try {
      await saveInstalled({ ...im, enabled: !im.enabled });
      requestRefresh(siteOrigins(im.mod));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(await encodeShareCode(im.mod));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError('Could not copy. Open the mod and use Share instead.');
    }
  }

  return (
    <div className="installed-card">
      <button className="mod-open" onClick={onOpen} title={im.mod.name + '\n' + im.mod.description}>
        <ModIcon name={im.mod.icon ?? (im.from === 'starter' ? starterMods.find(m => m.id === im.mod.id)?.icon : undefined)} />
        <span className="mod-title" title={im.mod.name}>{im.mod.name}</span>
        {runsCode(im.mod) && <RunsCodeBadge />}
      </button>
      <div className="mod-actions">
        <button className="icon-btn mini" title={copied ? 'Copied' : 'Copy share code'} aria-label="Copy share code" onClick={() => void copy()}>
          {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
        </button>
        <button
          className="icon-btn mini"
          title="Download mod file"
          aria-label="Download mod file"
          onClick={() => downloadJson(`${im.mod.id}.sitemod.json`, im.mod)}
        >
          <IconDownload size={14} />
        </button>
        <button className="mod-switch" role="switch" aria-label={im.mod.name} aria-checked={im.enabled}
          title={`${im.enabled ? 'Pause' : 'Enable'} ${im.mod.name}`} disabled={busy} onClick={toggle} />
      </div>
      {update && (
        <div className="mod-update small muted">
          <span>v{update.version} available</span>
          <button className="primary mini-btn" disabled={busy} onClick={() => void runUpdate()}>
            {busy ? 'Updating…' : reviewFirst ? 'Review update' : 'Update'}
          </button>
        </div>
      )}
      {error && <p className="small warn">{error}</p>}
    </div>
  );
}

function GlobalAccess() {
  const [granted, setGranted] = useState<boolean | null>(null);
  const requestRefresh = useContext(RequestRefresh);
  useEffect(() => {
    const check = () => void browser.permissions.contains({ origins: [GLOBAL_PATTERN] }).then(setGranted);
    check();
    browser.permissions.onAdded.addListener(check);
    browser.permissions.onRemoved.addListener(check);
    return () => {
      browser.permissions.onAdded.removeListener(check);
      browser.permissions.onRemoved.removeListener(check);
    };
  }, []);
  if (granted !== false) return null;
  return <div className="warn small">
    Global mods need access to all HTTP and HTTPS websites.
    <button onClick={async () => {
      if (await browser.permissions.request({ origins: [GLOBAL_PATTERN] }).catch(() => false)) {
        await browser.runtime.sendMessage({ type: 'sync' });
        requestRefresh([GLOBAL_ORIGIN]);
      }
    }}>Allow all websites</button>
  </div>;
}

// ---------------------------------------------------------------- This site

export function SitePanel({
  active,
  installed,
  onOpen,
  onBrowseGallery,
  onCreate,
}: {
  active: ActiveTab | null;
  installed: Record<string, InstalledMod>;
  onOpen: (id: string) => void;
  onBrowseGallery: () => void;
  onCreate: () => void;
}) {
  const [preview, setPreview] = useState<Mod | null>(null);
  const pageConflicts = usePageConflicts(active?.origin ?? null);
  const [filter, setFilter] = useState<'All' | 'Enabled' | 'Paused'>('All');
  const matches = (im: InstalledMod) => filter === 'All' || im.enabled === (filter === 'Enabled');
  const all = Object.values(installed);
  // add-ons are listed under the mod they extend
  const addonsOf = (id: string) => all.filter((a) => a.mod.extends === id);
  // Only AI creations and bundled gallery installs have known provenance.
  const rank: Record<InstalledMod['from'], number> = { ai: 0, import: 1, file: 1, community: 1, starter: 2 };
  const top = all.filter(im => !im.mod.extends || !installed[im.mod.extends])
    .sort((a, b) => rank[a.from] - rank[b.from]);
  const globalMods = top.filter(im => isGlobal(im.mod));
  const here = top.filter(im => active?.origin && !isGlobal(im.mod) && matchesOrigin(im.mod, active.origin));
  const local = here.flatMap(im => [im, ...addonsOf(im.mod.id)]);
  const visible = here.filter(im => matches(im) || addonsOf(im.mod.id).some(matches));
  const others = new Map<string, InstalledMod[]>();
  for (const im of top) {
    if (here.includes(im) || isGlobal(im.mod)) continue;
    const site = siteOrigins(im.mod).map(hostOf).join(', ');
    if (!others.has(site)) others.set(site, []);
    others.get(site)!.push(im);
  }
  const card = (im: InstalledMod, filtered = false, divider = false) => (
    <div key={im.mod.id} className={divider ? 'mod-divider' : undefined}>
      {filtered && !matches(im) ? <div className="small muted mod-title" title={im.mod.name}>Add-ons for {im.mod.name}</div> : <InstalledCard
        im={im}
        onReview={setPreview}
        onOpen={() => onOpen(im.mod.id)}
      />}
      {addonsOf(im.mod.id).filter(a => !filtered || matches(a)).map((a) => (
        <div className="addon-branch" key={a.mod.id}>
          <InstalledCard im={a} onReview={setPreview} onOpen={() => onOpen(a.mod.id)} />
        </div>
      ))}
    </div>
  );
  const suggestions = modsForOrigin(starterMods, active?.origin ?? null).filter(m => !installed[m.id] && (!isGlobal(m) || !m.extends || installed[m.extends]));

  if (preview) {
    return <InstallPreview mod={preview} from="starter" existing={installed[preview.id]} onCancel={() => setPreview(null)} onDone={(id) => (setPreview(null), onOpen(id))} />;
  }

  return (
    <div className="site-panel">
      {active?.origin ? (
        <div className="site-heading">
          <SiteIcon active={active} />
          <div>
            <h2 title={active.origin}>{hostOf(active.origin)}</h2>
            <span className="muted small">{local.length ? local.filter(im => im.enabled).length + ' of ' + local.length + ' enabled' : globalMods.length ? 'No site-specific mods' : 'No installed mods'}</span>
          </div>
        </div>
      ) : <p className="muted small">Open a website to see mods for it.</p>}
      {pageConflicts.map(c => <ConflictCard key={c.key} conflict={c} />)}
      {active?.origin && (here.length ? (
        <details className="mod-group installed-group" open>
          <summary>Installed mods <span>{local.length}</span><IconChevronDown /></summary>
          <div className="mod-filters" role="group" aria-label="Filter installed mods">
            {(['All', 'Enabled', 'Paused'] as const).map(value => (
              <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value}</button>
            ))}
          </div>
          {visible.map((im, i) => card(im, true, i > 0 && im.from === 'starter' && visible[i - 1].from !== 'starter'))}
          {!visible.length && <p className="small muted">No mods match this filter.</p>}
        </details>
      ) : !globalMods.length && (
        <div className="card site-empty">
          <IconBox size={23} />
          <strong>Make this site yours</strong>
          <p>Find a mod in the gallery or describe what you’d like to change.</p>
          <button onClick={onCreate}><IconSpark />Create with AI</button>
        </div>
      ))}
      {globalMods.length > 0 && (
        <details className="mod-group installed-group" open>
          <summary><IconGlobe />All websites <span>{globalMods.reduce((n, im) => n + 1 + addonsOf(im.mod.id).length, 0)}</span><IconChevronDown /></summary>
          <GlobalAccess />
          {globalMods.map(im => card(im))}
        </details>
      )}
      {suggestions.length > 0 && (
        <details className="mod-group">
          <summary><IconStore />Available for this site <span>{suggestions.length}</span><IconChevronDown /></summary>
          <div className="stack">
            {suggestions.map(m => <ModCard key={m.id} mod={m} onOpen={() => setPreview(m)} badge="not installed" />)}
          </div>
        </details>
      )}
      {others.size > 0 && (
        <details className="mod-group">
          <summary><IconGlobe />Other sites <span>{others.size}</span><IconChevronDown /></summary>
          {Array.from(others, ([site, mods]) => (
            <details className="mod-group other-site" key={site}>
              <summary>{site} <span>{mods.length}</span><IconChevronDown /></summary>
              {mods.map(im => card(im))}
            </details>
          ))}
        </details>
      )}
      <button className="browse-gallery" onClick={onBrowseGallery}><IconGrid size={15} />Browse gallery</button>
    </div>
  );
}

// ---------------------------------------------------------------- Gallery

/** The public mod library (a GitHub repository): cached index, manual refresh. */
function useLibrary() {
  const [state, setState] = useState<LibraryState | null>(null);
  const [loading, setLoading] = useState(false);
  async function load(force: boolean) {
    setLoading(true);
    try {
      setState(await loadLibrary({ force }));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(false); }, []);
  return { state, loading, refresh: () => void load(true) };
}

function LibraryCard({ entry, badge, busy, onOpen }: { entry: LibraryEntry; badge?: string; busy?: boolean; onOpen: () => void }) {
  return (
    <button className="mod-card" onClick={onOpen} disabled={busy} aria-busy={busy || undefined}>
      <span className="mod-name">
        <ModIcon />
        <span className="mod-title" title={entry.name}>{entry.name}</span>
      </span>
      <span className="mod-desc">{entry.description}</span>
      <span className="mod-meta">
        {entry.sites.map(hostOf).join(', ')}
        {entry.author ? ` · by ${entry.author}` : ''}
        {badge ? ` · ${badge}` : ''}
        {busy ? ' · checking…' : ''}
      </span>
    </button>
  );
}

export function GalleryPanel({
  active,
  installed,
  onOpen,
}: {
  active: ActiveTab | null;
  installed: Record<string, InstalledMod>;
  onOpen: (id: string) => void;
}) {
  const [preview, setPreview] = useState<{ mod: Mod; from: InstalledMod['from']; warnings?: string[] } | null>(null);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'All' | 'This site' | 'Global'>('All');
  const library = useLibrary();
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState<{ id: string; message: string } | null>(null);
  useEffect(() => { if (!active?.origin && scope === 'This site') setScope('All'); }, [active?.origin, scope]);
  const community = useMemo(
    () => communityListing(library.state?.entries ?? [], starterMods, compareVersions),
    [library.state],
  );
  const docs = useMemo(() => starterMods.filter(m => !community.replaces.has(m.id)).map(m => ({ ...modSearchDoc(m), mod: m }))
    .sort((a, b) => Number(!!a.mod.extends) - Number(!!b.mod.extends)), [community]);
  const libraryDocs = useMemo(() => community.installable.map(librarySearchDoc)
    .sort((a, b) => Number(!!a.entry.extends) - Number(!!b.entry.extends)), [community]);
  const inScope = <T extends { sites: string[] }>(list: T[]) => scope === 'Global' ? list.filter(d => d.sites.includes(GLOBAL_ORIGIN)) : list;
  const searchOpts = { origin: scope === 'This site' ? active?.origin : null };
  const hits = searchMods(inScope(docs), query, searchOpts);
  const libraryHits = searchMods(inScope(libraryDocs), query, searchOpts);
  const codeHits = searchMods(inScope(community.runsCode.map(librarySearchDoc)), query, searchOpts);
  const nameOf = (id: string) => starterMods.find((b) => b.id === id)?.name ?? library.state?.entries.find((e) => e.id === id)?.name ?? id;

  async function openLibraryMod(entry: LibraryEntry) {
    setOpenError(null);
    setOpening(entry.id);
    try {
      const r = await verifyLibraryMod(entry, await fetchLibraryMod(entry));
      if (!r.ok) return setOpenError({ id: entry.id, message: r.error });
      setPreview({ mod: r.mod, from: 'community', warnings: r.warnings });
    } catch (e) {
      setOpenError({ id: entry.id, message: `Couldn't download it from GitHub: ${(e as Error).message}` });
    } finally {
      setOpening(null);
    }
  }

  if (preview) {
    return (
      <InstallPreview
        mod={preview.mod}
        from={preview.from}
        warnings={preview.warnings}
        existing={installed[preview.mod.id]}
        onCancel={() => setPreview(null)}
        onDone={(id) => (setPreview(null), onOpen(id))}
      />
    );
  }
  const st = library.state;
  return (
    <div className="stack">
      <input
        type="search"
        className="search"
        placeholder="Search: what do you want to see or change?"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="Search mods"
      />
      <div className="mod-filters" role="group" aria-label="Filter gallery by site">
        {(['All', 'This site', 'Global'] as const).map(value => (
          <button key={value} aria-pressed={scope === value} disabled={value === 'This site' && !active?.origin}
            onClick={() => setScope(value)}>{value}</button>
        ))}
      </div>
      {hits.length === 0 && libraryHits.length === 0 && (
        <p className="muted small">
          Nothing matches yet. You can build it: describe it in <strong>Ask AI</strong>.
        </p>
      )}
      {hits.map(({ doc: { mod: m } }) => {
        const im = installed[m.id];
        const badge = [
          m.extends && `add-on for ${nameOf(m.extends)}`,
          !im ? undefined : starterUpdateFor(im.mod) ? 'update available' : 'installed',
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <ModCard
            key={m.id}
            mod={m}
            badge={badge || undefined}
            onOpen={() => (im && !badge.includes('update') ? onOpen(m.id) : setPreview({ mod: m, from: 'starter' }))}
          />
        );
      })}
      <details className="mod-group community" open>
        <summary><IconStore />Community library <span>{community.installable.length}</span><IconChevronDown /></summary>
        <div className="stack">
          <p className="muted small library-status">
            {library.loading ? 'Loading the library from GitHub…'
              : st?.fetchedAt ? `Updated ${timeAgo(st.fetchedAt)}.` : 'Not loaded yet.'}{' '}
            <button className="link" onClick={library.refresh} disabled={library.loading}>Refresh</button>
          </p>
          {st?.error && (
            <p className="error small">Couldn't load the library: {st.error}.{st.fetchedAt ? ' Showing the copy from before.' : ''}</p>
          )}
          {libraryHits.map(({ doc: { entry: e } }) => {
            const im = installed[e.id];
            const badge = [
              e.extends && `add-on for ${nameOf(e.extends)}`,
              community.replaces.has(e.id) && 'newer than the built-in version',
              !im ? undefined : compareVersions(e.version, im.mod.version) > 0 ? 'update available' : 'installed',
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <div key={e.id}>
                <LibraryCard
                  entry={e}
                  badge={badge || undefined}
                  busy={opening === e.id}
                  onOpen={() => (im && compareVersions(e.version, im.mod.version) <= 0 ? onOpen(e.id) : void openLibraryMod(e))}
                />
                {openError?.id === e.id && <p className="error small">{openError.message}</p>}
              </div>
            );
          })}
          {st && !library.loading && libraryDocs.length === 0 && !st.error && (
            <p className="muted small">
              {community.bundled ? `All ${community.bundled} mods in the library are already built in above. ` : ''}
              No community mods yet: be the first with <strong>Share → Submit to the library</strong> in a report.
            </p>
          )}
          {codeHits.length > 0 && (
            <div className="card small">
              <strong>Mods that run code</strong>
              <p>
                These aren't installed from the gallery, because extensions may not download code to run. Read the code on GitHub;
                if you trust it, download the file and open it in <strong>Import</strong>.
              </p>
              <ul className="plain">
                {codeHits.map(({ doc: { entry: e } }) => (
                  <li key={e.id}>
                    <a href={libraryPageUrl(e)} target="_blank" rel="noreferrer">{e.name}</a>{' '}
                    <span className="muted">({e.sites.map(hostOf).join(', ')})</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="card small">
            <strong>About the library</strong>
            <p>
              Community mods live in a public GitHub repository. Anyone can suggest changes or submit a mod with a pull request; each
              one is checked by the same validator the extension uses and reviewed by a person. Before installing, the extension
              checks the file against the library's fingerprint and shows you what the mod can access.
            </p>
            <p className="muted">
              Loading the library downloads its list from GitHub (github.io), which sees your IP address like any website. Nothing
              about you is sent. <a href={LIBRARY_REPO_URL} target="_blank" rel="noreferrer">Open the library on GitHub</a>
            </p>
          </div>
        </div>
      </details>
    </div>
  );
}

// ---------------------------------------------------------------- Import

export function ImportPanel({ installed, onOpen }: { installed: Record<string, InstalledMod>; onOpen: (id: string) => void }) {
  const [text, setText] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [candidate, setCandidate] = useState<{ mod: Mod; warnings: string[]; from: InstalledMod['from'] } | null>(null);

  async function check(raw: string, from: InstalledMod['from']) {
    setErrors([]);
    let data: unknown;
    try {
      data = raw.trim().startsWith(SHARE_PREFIX) ? await decodeShareCode(raw) : JSON.parse(raw);
    } catch (e) {
      return setErrors([(e as Error).message.includes('JSON') ? 'That is not a share code or a mod file.' : (e as Error).message]);
    }
    const r = parseMod(data);
    if (!r.ok) return setErrors(r.errors);
    setCandidate({ mod: r.mod, warnings: r.warnings, from });
  }

  if (candidate) {
    return (
      <InstallPreview
        mod={candidate.mod}
        from={candidate.from}
        warnings={candidate.warnings}
        existing={installed[candidate.mod.id]}
        onCancel={() => setCandidate(null)}
        onDone={(id) => (setCandidate(null), onOpen(id))}
      />
    );
  }

  return (
    <div className="stack">
      <label className="field">
        <span>Paste a share code or mod JSON</span>
        <textarea className="code" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={`${SHARE_PREFIX}…`} />
      </label>
      <div className="row">
        <button className="primary" disabled={!text.trim()} onClick={() => void check(text, 'import')}>
          Check
        </button>
        <label className="button">
          Open file…
          <input
            type="file"
            accept=".json,application/json"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) await check(await f.text(), 'file');
              e.target.value = '';
            }}
          />
        </label>
      </div>
      <p className="muted small">You'll see exactly what the mod can access before anything is installed.</p>
      {errors.length > 0 && (
        <div className="error">
          <p>This mod can't be installed:</p>
          <ul>
            {errors.slice(0, 12).map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Learn

const KIND_NOTE: Record<EndpointKind, string> = {
  data: '',
  action: 'something you did (e.g. sent a message)',
  thirdParty: 'another company (e.g. consent or analytics)',
};

export type IncludeFn = (key: string, kind: EndpointKind) => boolean;

/** Which endpoints go into exports and AI prompts (unticked ones never leave the device). */
export function useEndpointChoice(origin: string | null) {
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const storageKey = `endpoints:${origin}`;
  useEffect(() => {
    setOverrides({});
    if (!origin) return;
    void browser.storage.session.get(storageKey).then((r) => setOverrides((r[storageKey] as Record<string, boolean>) ?? {}));
  }, [origin, storageKey]);
  const include: IncludeFn = (key, kind) => overrides[key] ?? kind === 'data';
  const toggle = (key: string, value: boolean) =>
    setOverrides((o) => {
      const next = { ...o, [key]: value };
      void browser.storage.session.set({ [storageKey]: next });
      return next;
    });
  return { include, toggle };
}

export function LearnPanel({ active }: { active: ActiveTab | null }) {
  const origin = active?.origin ?? null;
  const [sessions, setSessions] = useState<Record<string, LearnSession>>({});
  const [stops, setStops] = useState<Record<string, LearnStop>>({});
  const [stats, setStats] = useState({ count: 0, bytes: 0 });
  const [summary, setSummary] = useState<RecordingExport | null>(null);
  const [justEnabled, setJustEnabled] = useState(false);
  const [now, setNow] = useState(Date.now());
  const { include, toggle: toggleEndpoint } = useEndpointChoice(origin);
  const [{ learn: limits }] = usePrefs();
  const session = origin ? sessions[origin] : undefined;
  const on = !!session;
  const stop = origin ? stops[origin] : undefined;

  useEffect(() => {
    const load = () => {
      void getLearningSessions().then(setSessions);
      void getLearnStops().then(setStops);
    };
    load();
    return onStorageChanged(['learning', 'learnStops'], load);
  }, []);

  useEffect(() => {
    if (!origin) return;
    let cancelled = false;
    const tick = async () => {
      const st = await captureStats(origin);
      if (cancelled) return;
      setStats(st);
      setNow(Date.now());
      setSummary(st.count ? summarizeCaptures(origin, await capturesFor(origin), { examplesPerEndpoint: 0, include: () => true }) : null);
    };
    void tick();
    const t = setInterval(() => void tick(), 3000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [origin]);

  if (!origin || !active) return <p className="muted">Open a website to learn how it works.</p>;

  async function toggle() {
    if (!on) {
      const granted = await browser.permissions.request({ origins: [`${origin}/*`] });
      if (!granted) return;
      await setLearning(origin!, true);
      setJustEnabled(true);
    } else {
      await setLearning(origin!, false);
      setJustEnabled(false);
    }
    await browser.runtime.sendMessage({ type: 'sync' });
  }

  async function exportRecording() {
    const captures = await capturesFor(origin!);
    downloadJson(`recording-${hostOf(origin!)}-${new Date().toISOString().slice(0, 10)}.json`, summarizeCaptures(origin!, captures, { include }));
  }

  const minutesLeft = session ? Math.max(0, Math.ceil((session.startedAt + limits.minutes * 60_000 - now) / 60_000)) : 0;
  const mb = (n: number) => (n / 1_000_000).toFixed(1);
  const included = summary?.endpoints.filter((e) => include(e.key, e.kind)).length ?? 0;
  const stopWhy = stop
    ? {
        time: `it reached the ${limits.minutes}-minute limit`,
        responses: `it reached ${limits.responses.toLocaleString()} responses`,
        size: `it reached ${limits.megabytes} MB`,
      }[stop.reason]
    : '';

  return (
    <div className="stack">
      {stop && !on && (
        <div className="warn card" role="status">
          <p>
            <strong>Learning stopped automatically</strong> at {new Date(stop.at).toLocaleTimeString()} because {stopWhy}. The{' '}
            {stop.responses.toLocaleString()} recorded responses are kept.
          </p>
          <div className="row">
            <button onClick={toggle}>Start again</button>
            <button className="link" onClick={() => void dismissLearnStop(origin)}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      <div className="card">
        <label className="toggle">
          <input type="checkbox" checked={on} onChange={toggle} />
          <span>
            Learn <strong>{hostOf(origin)}</strong>
          </span>
        </label>
        <p className="small">
          While on, the extension keeps a copy of the JSON this site loads as you browse, so a mod can be built from it. It's stored
          only on this device, cookies and secret header values are never stored, and recordings are deleted after {limits.keepDays} {limits.keepDays === 1 ? 'day' : 'days'}. The
          toolbar icon shows <span className="rec">REC</span> while it's on.
        </p>
        <p className="small muted">
          It stops by itself after {limits.minutes} minutes, {limits.responses.toLocaleString()} responses or{' '}
          {limits.megabytes} MB, and tells you. Change these in Settings.
        </p>
        {on && (
          <p className="small learn-meter" aria-live="polite">
            Recording · {minutesLeft} min left · {stats.count.toLocaleString()} / {limits.responses.toLocaleString()} responses ·{' '}
            {mb(stats.bytes)} / {limits.megabytes} MB
          </p>
        )}
        {on && justEnabled && <button onClick={() => browser.tabs.reload(active.tabId)}>Reload this tab to start recording</button>}
      </div>

      <div className="card">
        <p>
          <strong className="rec-count">{stats.count.toLocaleString()}</strong> responses recorded on {hostOf(origin)}
        </p>
        {summary && (
          <>
            <p className="small muted">Ticked endpoints go into exports and to the AI. Unticked ones never leave this device.</p>
            <ul className="endpoints small">
              {summary.endpoints.slice(0, 40).map((e) => (
                <li key={e.key}>
                  <label className="choice">
                    <input type="checkbox" checked={include(e.key, e.kind)} onChange={(ev) => toggleEndpoint(e.key, ev.target.checked)} />
                    <span>
                      <code>
                        {e.method} {e.host !== hostOf(origin) ? e.host : ''}
                        {e.pattern}
                        {e.operations ? ` ${e.operations.join(', ')}` : ''}
                      </code>{' '}
                      <span className="muted">
                        ×{e.count}
                        {KIND_NOTE[e.kind] ? ` · ${KIND_NOTE[e.kind]}` : ''}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="row">
          <button className="primary" disabled={!included} onClick={exportRecording}>
            Export for AI
          </button>
          <button
            disabled={!stats.count}
            onClick={async () => {
              await clearCaptures(origin);
              setStats({ count: 0, bytes: 0 });
              setSummary(null);
            }}
          >
            Delete recording
          </button>
        </div>
        <p className="small muted">
          Exports are redacted (no cookies, secrets, emails or tokens; long values cut), but can still contain your username and what
          the pages showed. Check one before sharing it with a person.
        </p>
      </div>

      <div className="card small">
        <strong>Turn a recording into a mod</strong>
        <ol>
          <li>Turn on Learn, reload, and use the pages that show the data you care about.</li>
          <li>
            Open <strong>Ask AI</strong> and describe what you want. It sends the AI the ticked endpoints of this recording.
          </li>
          <li>
            Without the companion app: Export for AI, run <code>npm run learn -- recording.json --goal "…"</code>, and import the
            result.
          </li>
        </ol>
      </div>
    </div>
  );
}
