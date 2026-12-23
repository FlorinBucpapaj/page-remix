import { useContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { composeReport } from '@/core/compose';
import type { Resolutions } from '@/core/conflicts';
import { resolveVariables, runHttpSource, type InputRequest } from '@/core/runner';
import type { Row, Widget } from '@/core/schema';
import { encodeShareCode, fingerprint } from '@/core/share';
import { LIBRARY_REPO_URL, submissionFor, submissionJson } from '@/core/library';
import { cachedLibrary } from '@/lib/library';
import { starterMods } from '@/lib/starters';
import { renderUrl } from '@/core/template';
import { evaluateDatasets } from '@/core/transform';
import { isAllowedLink, siteOrigins, summarizePermissions } from '@/core/validate';
import { clearModData, getCache, itemsFor, onDataChanged, samplesFor, setCache } from '@/lib/db';
import { isGlobal, matchesOrigin } from '@/core/scope';
import { RequestRefresh } from './RefreshCard';
import { runsCode } from '@/core/scripts';
import { pageOps } from '@/lib/page';
import { timePanel } from './panelTiming';
import { removeInstalled, saveInstalled, type InstalledMod } from '@/lib/storage';
import { ConflictCard } from './Conflicts';
import type { ActiveTab } from './hooks';
import { PermissionList } from './InstallPreview';
import { ListenPanel } from './ListenPanel';
import { ModIcon } from './ModIcon';
import { RunsCodeBadge } from './Scripts';
import { Section } from './Section';
import { downloadJson, hostOf, timeAgo } from './util';
import { WidgetView, type LinkFor } from './Widgets';

interface Props {
  im: InstalledMod;
  /** Installed add-ons for this mod, in install order. */
  addons: InstalledMod[];
  resolutions: Resolutions;
  active: ActiveTab | null;
  onBack: () => void;
}

export function ReportView({ im, addons, resolutions, active, onBack }: Props) {
  const enabledAddons = useMemo(() => addons.filter((a) => a.enabled).map((a) => a.mod), [addons]);
  const report = useMemo(() => timePanel(() => composeReport(im.mod, enabledAddons, resolutions)), [im.mod, enabledAddons, resolutions]);
  /** Base and add-ons merged: used for data, variables and requests. */
  const mod = report.mod;
  const owners = report.owners;
  const requestRefresh = useContext(RequestRefresh);
  const origins = siteOrigins(mod);
  const onSite = !!active?.origin && matchesOrigin(mod, active.origin);
  const linkOrigin = onSite ? active!.origin! : origins[0];

  const [rows, setRows] = useState<Record<string, Row[]>>({});
  const [status, setStatus] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [needsInput, setNeedsInput] = useState<InputRequest[]>([]);
  const [inputs, setInputs] = useState<Record<string, string>>(im.inputs);
  const [panel, setPanel] = useState<null | 'share' | 'about' | 'remove'>(null);
  const abort = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const r: Record<string, Row[]> = {};
    const st: Record<string, string> = {};
    for (const [id, s] of Object.entries(mod.sources)) {
      const label = s.label ?? id;
      const owner = owners[id] ?? mod.id;
      if (s.kind === 'http') {
        const c = await getCache(owner, id);
        r[id] = c?.rows ?? [];
        st[id] = c
          ? `${label}: ${c.rows.length.toLocaleString()} items, fetched ${timeAgo(c.fetchedAt)}${c.ok ? '' : ` (${c.note})`}`
          : `${label}: not fetched yet`;
      } else if (s.kind === 'captured') {
        r[id] = await itemsFor(owner, id);
        st[id] = `${label}: ${r[id].length.toLocaleString()} seen so far`;
      } else {
        r[id] = await samplesFor(owner, s.collector);
        st[id] = `${label}: ${r[id].length.toLocaleString()} samples`;
      }
    }
    setRows(r);
    setStatus(st);
  }, [mod, owners]);

  useEffect(() => {
    void load();
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = onDataChanged((id) => {
      if (id !== mod.id && !Object.values(owners).includes(id)) return;
      clearTimeout(t);
      t = setTimeout(() => void load(), 800);
    });
    return () => {
      off();
      clearTimeout(t);
    };
  }, [load, mod.id, owners]);

  const { datasets, errors: dsErrors } = useMemo(() => timePanel(() => evaluateDatasets(mod, rows)), [mod, rows]);
  const data = useMemo(() => ({ ...rows, ...datasets }), [rows, datasets]);

  const linkFor: LinkFor = useCallback(
    (template, row) => {
      const { text, missing } = renderUrl(template, { origin: linkOrigin, row });
      return !missing.length && isAllowedLink(mod, text) ? text : null;
    },
    [linkOrigin, mod],
  );

  const httpSources = Object.entries(mod.sources).filter(([, s]) => s.kind === 'http');
  const listens = Object.values(im.mod.patches ?? {}).some((p) => p.type === 'listen');
  const hasData = Object.values(rows).some((r) => r.length > 0);

  async function refresh(currentInputs = inputs) {
    if (!active || !onSite) return;
    setErrors([]);
    setBusy('Starting…');
    const controller = new AbortController();
    abort.current = controller;
    const ops = pageOps(active.tabId, active.url);
    try {
      const v = await resolveVariables(mod, ops, currentInputs);
      if (v.needsInput.length) {
        setNeedsInput(v.needsInput);
        return;
      }
      setNeedsInput([]);
      if (v.errors.length) {
        setErrors(v.errors);
        return;
      }
      const failures = new Map<string, string[]>(); // message -> source labels
      for (const [id, s] of httpSources) {
        const label = s.label ?? id;
        setBusy(`${label}…`);
        const res = await runHttpSource(mod, id, ops, v.ctx, {
          signal: controller.signal,
          onProgress: (p) => setBusy(`${label}: page ${p.page}, ${p.rows.toLocaleString()} items`),
        });
        if (res.ok || res.rows.length) {
          await setCache({ modId: owners[id] ?? mod.id, sourceId: id, fetchedAt: Date.now(), rows: res.rows, pages: res.pages, note: res.note, ok: res.ok });
        }
        if (!res.ok) failures.set(res.note, [...(failures.get(res.note) ?? []), label]);
        if (controller.signal.aborted) break;
      }
      setErrors(
        [...failures].map(([note, labels]) =>
          labels.length === httpSources.length && labels.length > 1 ? note : `${labels.join(', ')}: ${note}`,
        ),
      );
    } catch (e) {
      setErrors([(e as Error).message]);
    } finally {
      setBusy(null);
      abort.current = null;
      await load();
    }
  }

  async function submitInputs(e: React.FormEvent) {
    e.preventDefault();
    await saveInstalled({ ...im, inputs });
    await refresh(inputs);
  }

  async function toggleEnabled() {
    await saveInstalled({ ...im, enabled: !im.enabled });
    requestRefresh(origins);
  }

  async function remove() {
    await removeInstalled(im.mod.id);
    await clearModData(im.mod.id);
    await browser.runtime.sendMessage({ type: 'sync' });
    requestRefresh(origins);
    onBack();
  }

  const setupSteps = (mod.setup ?? []).map((step) => {
    const url = step.url ? renderUrl(step.url, { origin: linkOrigin }).text : null;
    return { text: step.text, url: url && isAllowedLink(mod, url) ? url : null };
  });

  return (
    <div className="report">
      <header className="report-head">
        <button className="link back" onClick={onBack} aria-label="Back to list">
          ← Mods
        </button>
        <div className="report-title">
          <ModIcon name={im.mod.icon} />
          <h2>
            {report.title} {runsCode(im.mod) && <RunsCodeBadge />}
          </h2>
        </div>
        <div className="toolbar">
          {httpSources.length > 0 &&
            (busy ? (
              <button onClick={() => abort.current?.abort()}>Stop</button>
            ) : (
              <button className="primary" onClick={() => void refresh()} disabled={!onSite} title={onSite ? '' : `Open ${hostOf(origins[0])} in this tab to refresh`}>
                Refresh
              </button>
            ))}
          <button onClick={() => setPanel(panel === 'share' ? null : 'share')}>Share</button>
          <button onClick={() => setPanel(panel === 'about' ? null : 'about')}>About</button>
        </div>
        {busy && <p className="status">{busy}</p>}
        {!onSite && httpSources.length > 0 && (
          <p className="muted small">Open {hostOf(origins[0])} in this tab to refresh. Showing saved data.</p>
        )}
        {!im.enabled && <p className="warn small">Paused: not collecting new data.</p>}
      </header>

      {report.conflicts.map((c) => (
        <ConflictCard key={c.key} conflict={c} />
      ))}
      {report.problems.map((p) => (
        <div key={p.modId} className="warn small">
          Add-on “{p.modId}” can't be used with this version of the mod: {p.errors[0]}
        </div>
      ))}

      {panel === 'share' && <SharePanel im={im} />}
      {panel === 'about' && (
        <div className="card">
          <p>{im.mod.description}</p>
          <PermissionList mod={im.mod} />
          {addons.length > 0 && <AddonList addons={addons} />}
          <ul className="sources small muted">
            {Object.keys(mod.sources).map((id) => (
              <li key={id}>{status[id]}</li>
            ))}
          </ul>
          <div className="row">
            <button onClick={toggleEnabled}>{im.enabled ? 'Pause' : 'Resume'}</button>
            <button
              onClick={async () => {
                for (const id of new Set(Object.values(owners))) await clearModData(id);
                await load();
              }}
            >
              Clear collected data
            </button>
            <button className="danger" onClick={() => setPanel('remove')}>
              Remove…
            </button>
          </div>
        </div>
      )}
      {panel === 'remove' && (
        <div className="card">
          <p>Remove “{im.mod.name}” and delete its data from this device?</p>
          <div className="row">
            <button className="danger" onClick={remove}>
              Remove
            </button>
            <button onClick={() => setPanel(null)}>Cancel</button>
          </div>
        </div>
      )}

      {needsInput.length > 0 && (
        <form className="card" onSubmit={submitInputs}>
          {needsInput.map((n) => (
            <label key={n.name} className="field">
              <span>{n.label}</span>
              <input
                value={inputs[n.name] ?? ''}
                placeholder={n.placeholder}
                onChange={(e) => setInputs({ ...inputs, [n.name]: e.target.value })}
                autoFocus
              />
            </label>
          ))}
          <button className="primary" type="submit">
            Continue
          </button>
        </form>
      )}

      {errors.length > 0 && (
        <div className="error">
          {errors.map((e, i) => (
            <p key={i}>{e}</p>
          ))}
        </div>
      )}

      {!hasData && !listens && setupSteps.length > 0 && (
        <ol className="setup card">
          {setupSteps.map((s, i) => (
            <li key={i}>
              {s.text}{' '}
              {s.url && (
                <a href={s.url} target="_blank" rel="noreferrer noopener">
                  Open
                </a>
              )}
            </li>
          ))}
        </ol>
      )}

      {listens && <ListenPanel active={active} enabled={im.enabled} />}
      {report.sections.length === 0 && !listens && <PageChanges im={im} />}

      {report.sections.map((sec, i) => (
        <ReportSection key={i} title={sec.title} addon={sec.from !== im.mod.id ? sec.fromName : undefined} widgets={sec.widgets} data={data} linkFor={linkFor} />
      ))}

      {dsErrors.length > 0 && (
        <details className="warnings">
          <summary>Report problems</summary>
          <ul>
            {dsErrors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Every mod's report looks like this: the key numbers as tiles, everything else in one card per section. */
function ReportSection({ title, addon, widgets, data, linkFor }: { title?: string; addon?: string; widgets: Widget[]; data: Record<string, Row[]>; linkFor: LinkFor }) {
  const rest = widgets.filter((w) => w.type !== 'kpis');
  return (
    <div className="report-section">
      {widgets.map((w, i) => w.type === 'kpis' && <WidgetView key={i} widget={w} data={data} linkFor={linkFor} />)}
      {rest.length > 0 && (
        <Section title={title ?? (addon ? 'Details' : undefined)} aside={addon && <span className="small muted">Add-on: {addon}</span>}>
          {rest.map((w, i) => (
            <WidgetView key={i} widget={w} data={data} linkFor={linkFor} />
          ))}
        </Section>
      )}
    </div>
  );
}

/** For mods that only change the site's page. */
function PageChanges({ im }: { im: InstalledMod }) {
  const changes = summarizePermissions(im.mod).changes;
  if (!changes.length) return null;
  return (
    <Section title={`Changes on ${isGlobal(im.mod) ? 'all websites' : hostOf(siteOrigins(im.mod)[0])}`} aside={!im.enabled && <span className="small muted">Paused</span>}>
      <ul className="rows">
        {changes.map((c) => (
          <li key={c.id}>{c.label}</li>
        ))}
      </ul>
      <p className="muted small set-hint">Reload the site's tab after installing, pausing or resuming.</p>
    </Section>
  );
}

function AddonList({ addons }: { addons: InstalledMod[] }) {
  const requestRefresh = useContext(RequestRefresh);
  return (
    <div className="addons">
      <h4>Add-ons</h4>
      {addons.map((a) => (
        <div key={a.mod.id} className="row between small">
          <span>
            {a.mod.name} <span className="muted">v{a.mod.version}</span>
          </span>
          <span className="row">
            <button onClick={async () => { await saveInstalled({ ...a, enabled: !a.enabled }); requestRefresh(siteOrigins(a.mod)); }}>{a.enabled ? 'Turn off' : 'Turn on'}</button>
            <button
              className="danger"
              onClick={async () => {
                await removeInstalled(a.mod.id);
                await clearModData(a.mod.id);
                requestRefresh(siteOrigins(a.mod));
                await browser.runtime.sendMessage({ type: 'sync' });
              }}
            >
              Remove
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}

function SharePanel({ im }: { im: InstalledMod }) {
  const [code, setCode] = useState('');
  const [fp, setFp] = useState('');
  const [copied, setCopied] = useState(false);
  const [submitNote, setSubmitNote] = useState('');
  useEffect(() => {
    void encodeShareCode(im.mod).then(setCode);
    void fingerprint(im.mod).then(setFp);
  }, [im.mod]);

  // Same content as "Download file": the mod definition only, never im.inputs or collected data.
  async function submit() {
    const exists = starterMods.some((m) => m.id === im.mod.id) || (await cachedLibrary()).some((e) => e.id === im.mod.id);
    const s = submissionFor(im.mod, { exists });
    if (s.kind === 'upload') downloadJson(`${im.mod.id}.sitemod.json`, im.mod);
    if (s.kind === 'edit') await navigator.clipboard.writeText(submissionJson(im.mod)).catch(() => {});
    await browser.tabs.create({ url: s.url });
    setSubmitNote(
      s.kind === 'prefill'
        ? 'GitHub opened with your mod filled in. Press "Propose changes", then "Create pull request".'
        : s.kind === 'upload'
          ? `Your mod is too long to fill in, so the file ${im.mod.id}.sitemod.json was downloaded. Drag it onto GitHub's upload page, then press "Propose changes".`
          : 'The library already has a mod with this id, so GitHub opened its file for editing. Your version is on the clipboard: select all, paste, raise the "version", then press "Propose changes".',
    );
  }

  return (
    <div className="card">
      <p>
        Share this mod. Only the mod is shared: never your data, your inputs or anything the mod collected. Fingerprint{' '}
        <code>{fp}</code>.
      </p>
      <textarea className="code" readOnly value={code} rows={3} onFocus={(e) => e.currentTarget.select()} />
      <div className="row">
        <button
          className="primary"
          onClick={async () => {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? 'Copied' : 'Copy share code'}
        </button>
        <button onClick={() => downloadJson(`${im.mod.id}.sitemod.json`, im.mod)}>Download file</button>
        <button onClick={() => void submit()}>Submit to the library</button>
      </div>
      {submitNote ? (
        <p className="small">{submitNote}</p>
      ) : (
        <p className="muted small">
          <strong>Submit to the library</strong> opens a pull request on GitHub (free account needed) to add this mod to the public{' '}
          <a href={LIBRARY_REPO_URL} target="_blank" rel="noreferrer">community library</a>. A person reviews it before it appears in
          everyone's gallery.{runsCode(im.mod) ? " Because it runs code, it will be listed on GitHub but not installed from the gallery." : ''}
        </p>
      )}
    </div>
  );
}
