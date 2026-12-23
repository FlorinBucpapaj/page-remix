/** Settings tab: appearance, resource use, stored data, learning, Ask AI, site access, about. */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { browser } from 'wxt/browser';
import { codeHash, runsCode } from '@/core/scripts';
import { siteOrigins, usesGrant } from '@/core/validate';
import { clearChats, trimChats } from '@/lib/chats';
import {
  KEEP_CHATS_OPTIONS,
  LEARN_RANGES,
  setPrefs as savePrefs,
  type InstalledMod,
  type LearnLimits,
  type MeterId,
  type Prefs,
  type PrefsPatch,
} from '@/lib/storage';
import { formatBytes, formatCount, formatPercent, resetTraffic, type AiUse } from '@/lib/usage';
import { memoryMeter, plus } from './processUsage';
import { IconChevronDown } from './icons';
import { openMicSetup } from '@/lib/voice/client';
import { connectCompanion } from '@/lib/companion';
import { browserName, openExtensionDetails, useScriptsStatus } from './Scripts';
import { hostOf } from './util';
import {
  clearAllModData,
  clearAllRecordings,
  installSize,
  storageBreakdown,
  type LiveUsage,
  type StorageBreakdown,
} from './useUsage';

// ---------------------------------------------------------------- small parts

function Section({
  title,
  children,
  aside,
  open,
  onToggle,
}: {
  title: string;
  children: ReactNode;
  aside?: ReactNode;
  /** given: the section can be collapsed */
  open?: boolean;
  onToggle?: (open: boolean) => void;
}) {
  const collapsible = open !== undefined && !!onToggle;
  const id = `set-${title.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <section className="set-section" aria-label={title}>
      <div className="set-head">
        {collapsible ? (
          <h3>
            <button className="set-toggle" aria-expanded={open} aria-controls={id} onClick={() => onToggle(!open)}>
              <IconChevronDown size={14} className={open ? 'set-chevron open' : 'set-chevron'} />
              {title}
            </button>
          </h3>
        ) : (
          <h3>{title}</h3>
        )}
        {aside}
      </div>
      {(!collapsible || open) && (
        <div className="set-body" id={id}>
          {children}
        </div>
      )}
    </section>
  );
}

/** A destructive button that asks for a second click instead of a dialog. */
function ConfirmButton({ label, confirm, onConfirm, disabled }: { label: string; confirm: string; onConfirm: () => Promise<void> | void; disabled?: boolean }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      className={armed ? 'danger set-confirm armed' : 'set-confirm'}
      disabled={disabled || busy}
      onClick={async () => {
        if (!armed) return setArmed(true);
        setBusy(true);
        try {
          await onConfirm();
        } finally {
          setBusy(false);
          setArmed(false);
        }
      }}
    >
      {armed ? confirm : label}
    </button>
  );
}

/** Number input that saves on blur or Enter, kept within range. */
function NumberSetting({ label, unit, value, range, onChange }: { label: string; unit: string; value: number; range: [number, number]; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Math.round(Number(text));
    if (!Number.isFinite(n) || text.trim() === '') return setText(String(value));
    const v = Math.min(range[1], Math.max(range[0], n));
    setText(String(v));
    if (v !== value) onChange(v);
  };
  return (
    <label className="set-number">
      <span>{label}</span>
      <span className="set-number-input">
        <input
          type="number"
          inputMode="numeric"
          min={range[0]}
          max={range[1]}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <span className="muted">{unit}</span>
      </span>
    </label>
  );
}

function PinToggle({ id, prefs, setPrefs }: { id: MeterId; prefs: Prefs; setPrefs: (p: PrefsPatch) => void }) {
  return (
    <label className="set-pin" title="Keep this visible at the bottom of the sidebar">
      <input type="checkbox" checked={prefs.meters[id]} onChange={(e) => setPrefs({ meters: { [id]: e.target.checked } })} />
      <span>In sidebar</span>
    </label>
  );
}

function Metric({ name, value, pin, children }: { name: string; value: ReactNode; pin?: ReactNode; children?: ReactNode }) {
  return (
    <div className="metric">
      <div className="metric-top">
        <span className="metric-name">{name}</span>
        <span className="metric-value">{value}</span>
        {pin}
      </div>
      {children && <div className="metric-detail small muted">{children}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- resource use

/** "Checking with Claude: 5 calls, 26k tokens" */
function aiLine(key: string, u: AiUse) {
  const [agent, purpose] = key.split(':');
  const name = { claude: 'Claude', codex: 'ChatGPT', jev: 'TypeSafe' }[agent] ?? agent;
  const tokens = u.unknown < u.calls ? `, ${formatCount(u.input + u.output)} tokens${u.unknown ? ` (${u.unknown} not reported)` : ''}` : '';
  return `${purpose === 'check' ? 'Checking' : 'Finding'} with ${name}: ${u.calls.toLocaleString()} ${u.calls === 1 ? 'call' : 'calls'}${tokens}`;
}

function TaskManagerAccess() {
  const [granted, setGranted] = useState<boolean | null>(null);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let live = true;
    const check = () => {
      void browser.permissions.contains({ permissions: ['processes'] }).then(
        value => { if (live) setGranted(value); },
        () => { if (live) setGranted(null); },
      );
    };
    check();
    browser.permissions.onAdded.addListener(check);
    browser.permissions.onRemoved.addListener(check);
    return () => {
      live = false;
      browser.permissions.onAdded.removeListener(check);
      browser.permissions.onRemoved.removeListener(check);
    };
  }, []);
  if (granted == null || (!granted && browserName() === 'Edge')) return null;
  const change = async () => {
    setMessage('');
    try {
      const permission = { permissions: ['processes' as const] };
      if (granted) await browser.permissions.remove(permission);
      else if (!await browser.permissions.request(permission)) setMessage('Access declined. Estimates remain active.');
    } catch {
      setMessage(granted ? 'Could not remove access.' : 'This browser does not offer Task Manager access. Estimates remain active.');
    }
  };
  return (
    <details className="small muted set-intro">
      <summary>Task Manager access{granted ? ' · On' : ' · Chrome Dev'}</summary>
      <p>On supported builds, Chrome shares process information for all tabs. Page Remix uses only its own CPU and memory readings and keeps them in memory.</p>
      <button className="link" onClick={change}>{granted ? 'Turn off Task Manager access' : 'Enable Task Manager readings'}</button>
      <div role="status">{message}</div>
    </details>
  );
}

function ResourceUse({
  usage,
  prefs,
  setPrefs,
  open,
  onToggle,
}: {
  usage: LiveUsage | null;
  prefs: Prefs;
  setPrefs: (p: PrefsPatch) => void;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const [install, setInstall] = useState<{ files: number; bytes: number } | null>(null);
  useEffect(() => {
    if (open && !install) void installSize().then(setInstall).catch(() => setInstall(null));
  }, [open, install]);
  if (!open) {
    const pinned = (Object.keys(prefs.meters) as MeterId[]).filter((id) => prefs.meters[id]).length;
    return (
      <Section
        title="Resource use"
        open={false}
        onToggle={onToggle}
        aside={pinned ? <span className="small muted">{pinned} in sidebar</span> : undefined}
      >
        {null}
      </Section>
    );
  }
  const t = usage?.traffic;
  const proc = usage?.process;
  const estimate = usage?.estimatedCPU;
  const cpu = proc?.cpu ?? estimate;
  const memory = memoryMeter(proc?.memory, usage?.memory.total, usage?.windowsBytes);
  const pages = usage?.cpu.pages ?? [];
  const listen = usage?.listen;
  const load = listen?.load;
  const aiUse = Object.entries(t?.listen ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const added = pages.reduce((a, p) => a + p.nodes, 0);
  const previews = pages.reduce((a, p) => a + p.scripts.reduce((b, s) => b + (s.counts.previews ?? 0), 0), 0);
  const copied = pages.reduce((a, p) => a + p.scripts.reduce((b, s) => b + (s.counts.bytes ?? 0), 0), 0);
  const pin = (id: MeterId) => <PinToggle id={id} prefs={prefs} setPrefs={setPrefs} />;

  return (
    <Section
      title="Resource use"
      open
      onToggle={onToggle}
      aside={
        <span className={usage ? 'set-live on small muted' : 'set-live small muted'}
          data-at={usage?.at} data-sidebar={usage?.cpu.sidebar} data-background={usage?.cpu.background}
          data-cpu={cpu} data-memory={proc?.memory ?? usage?.windowsBytes} data-memory-source={memory.source}
          data-activity={usage?.cpu.total} data-heap={usage?.memory.total}>
          {usage ? 'live' : 'measuring…'}
        </span>
      }
    >
      <p className="small muted set-intro">
        {memory.source === 'windows'
          ? 'The Windows companion measures private memory for the Page Remix process. Website tabs are excluded.'
          : proc?.cpu != null || proc?.memory != null
          ? 'Chrome Task Manager reports the Page Remix process. Scripts running in website tabs are estimated separately.'
          : 'For process CPU and memory, open the browser task manager (Shift + Esc on Windows).'}
      </p>
      <div className="metrics">
        <Metric name={proc?.cpu != null ? 'Process CPU' : estimate != null ? 'Est. CPU' : 'Script activity'} value={formatPercent(plus(cpu, load?.cpu) ?? usage?.cpu.total)} pin={pin('cpu')}>
          {proc?.cpu == null && estimate != null && <div>Based on panel and background activity, rendering and typical polling costs. Excludes website tabs.</div>}
          {cpu != null && load && <div>Browser {formatPercent(cpu)} · Live fact-check in the companion {formatPercent(load.cpu)}</div>}
          {cpu != null && <div>Tracked script activity including tabs {formatPercent(usage?.cpu.total)}</div>}
          <div>
            Sidebar {formatPercent(usage?.cpu.sidebar)} · Background {formatPercent(usage?.cpu.background)}
          </div>
          {pages.length ? (
            <ul className="metric-list">
              {pages.map((p) => (
                <li key={p.tabId} title={p.title}>
                  <span className="metric-list-name">{hostOf(p.origin)}</span>
                  <span>{formatPercent(p.cpu)}</span>
                  <span className="metric-list-sub">{p.scripts.map((s) => `${s.name} ${formatPercent(s.cpu)}`).join(' · ')}</span>
                </li>
              ))}
            </ul>
          ) : (
            <div>No tabs reported activity.</div>
          )}
          <div className="metric-note">
            Script activity measures time in tracked callbacks, report calculations and long sidebar tasks, divided by elapsed time.
            Some work is missed. Tabs can run in parallel, so the sum can exceed 100%.
          </div>
        </Metric>

        <Metric name={memory.label} value={formatBytes(memory.source === 'heap' ? memory.bytes : plus(memory.bytes, load?.memory))} pin={pin('memory')}>
          {memory.source !== 'heap' && load && <div>Browser {formatBytes(memory.bytes)} · Live fact-check in the companion {formatBytes(load.memory)}</div>}
          {memory.source !== 'heap' && <div>Reported JS heap {formatBytes(usage?.memory.total)}</div>}
          <div>
            Sidebar {usage?.memory.sidebar == null ? 'not reported' : formatBytes(usage.memory.sidebar)} · Background{' '}
            {usage?.memory.background == null ? 'not reported by the browser' : formatBytes(usage.memory.background)}
          </div>
          <div className="metric-note">
            JS heap covers only JavaScript memory and may be rounded.{' '}
            {pages.length
              ? `Scripts in ${pages.length === 1 ? 'your tab share the page’s' : `your ${pages.length} tabs share their pages’`} memory, so the browser can't measure them on their own. They added ${added.toLocaleString()} ${added === 1 ? 'element' : 'elements'} to the ${pages.length === 1 ? 'page' : 'pages'}.`
              : 'Scripts in pages share the page’s memory and can’t be measured on their own.'}
          </div>
        </Metric>

        <Metric name="Storage" value={formatBytes(usage?.storage)} pin={pin('storage')}>
          <div>On this device: recordings, mod data, saved chats and settings. See the breakdown below.</div>
        </Metric>

        <Metric name="Fetched data" value={formatBytes(t ? t.mods.bytes + t.ai.bytes : null)} pin={pin('data')}>
          {t && (
            <>
              <div>
                Mod refreshes: {t.mods.requests.toLocaleString()} {t.mods.requests === 1 ? 'request' : 'requests'}, {formatBytes(t.mods.bytes)}
              </div>
              <div>
                AI tools: {t.ai.requests.toLocaleString()} {t.ai.requests === 1 ? 'request' : 'requests'}, {formatBytes(t.ai.bytes)}
              </div>
              {(previews > 0 || copied > 0) && (
                <div>
                  In open tabs: {previews.toLocaleString()} {previews === 1 ? 'preview' : 'previews'} opened
                  {copied > 0 ? `, ${formatBytes(copied)} of site responses copied (no extra download)` : ''}
                </div>
              )}
              {!t.bodyBytes && <div className="metric-note">Includes older estimates. Reset to count only measured bytes.</div>}
              <div className="metric-note">
                Since {new Date(t.since).toLocaleDateString()} ·{' '}
                <button className="link" onClick={() => void resetTraffic()}>
                  Reset
                </button>
                . Counts response bodies after decompression. Excludes headers, uploads, hover previews and AI chat traffic.
              </div>
            </>
          )}
        </Metric>

        <Metric name="Live fact-check" value={listen?.videos ? `${listen.videos} ${listen.videos === 1 ? 'video' : 'videos'}` : <span className="muted">Not listening</span>}>
          {load ? (
            <div>
              CPU {formatPercent(load.cpu)} · RAM {formatBytes(load.memory)}
              {load.gpu != null && ` · GPU ${formatPercent(load.gpu)}`}
              {load.gpuMemory != null && ` · GPU memory ${formatBytes(load.gpuMemory)}`}
            </div>
          ) : (
            listen && <div>{navigator.userAgent.includes('Windows NT') ? 'Measuring the companion…' : 'The companion can only be measured on Windows.'}</div>
          )}
          {load && !listen?.videos && <div>Kept ready for 2 minutes after you stop, so starting again is quick. Then it closes and frees the memory.</div>}
          {aiUse.map(([key, u]) => (
            <div key={key}>{aiLine(key, u)}</div>
          ))}
          {!aiUse.length && <div>No AI calls counted yet.</div>}
          <div className="metric-note">
            {load && 'The companion runs the speech model, local AI models, and Claude or Codex. 100% CPU is one full core. '}
            Tokens are what Claude and Codex report, including text read from their cache.
            {aiUse.length > 0 && t && (
              <>
                {' '}Since {new Date(t.since).toLocaleDateString()} ·{' '}
                <button className="link" onClick={() => void resetTraffic()}>
                  Reset
                </button>
              </>
            )}
          </div>
        </Metric>

        <Metric name="GPU" value={load?.gpu != null ? formatPercent(load.gpu) : <span className="muted">Not reported</span>}>
          {load?.gpu != null && <div>Live fact-check only, in the companion.</div>}
          <div className="metric-note">
            Browsers don't report GPU use per extension. Mods don't draw with WebGL or canvas. Hover previews play the site's own video player.
          </div>
        </Metric>

        <Metric name="Install size" value={install ? formatBytes(install.bytes) : '…'}>
          {install && <div>{install.files.toLocaleString()} files</div>}
        </Metric>
      </div>
      <TaskManagerAccess />
    </Section>
  );
}

// ---------------------------------------------------------------- storage

function StorageSection() {
  const [b, setB] = useState<StorageBreakdown | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    setError('');
    void storageBreakdown().then(setB, (e) => setError(String(e)));
  }, []);
  useEffect(load, [load]);
  const row = (name: string, detail: string, bytes: number | null, action?: ReactNode) => (
    <div className="set-row">
      <div className="set-row-main">
        <span>{name}</span>
        <span className="small muted">{detail}</span>
      </div>
      <span className="set-row-value">{formatBytes(bytes)}</span>
      {action}
    </div>
  );
  return (
    <Section
      title="Stored on this device"
      aside={
        <button className="link small" onClick={load}>
          Recount
        </button>
      }
    >
      {error && <p className="warn small">{error}</p>}
      {!b ? (
        <p className="small muted">Counting…</p>
      ) : (
        <>
          {row(
            'Learn recordings',
            `${b.recordings.count.toLocaleString()} responses`,
            b.recordings.bytes,
            <ConfirmButton
              label="Delete"
              confirm="Delete all?"
              disabled={!b.recordings.count}
              onConfirm={async () => {
                await clearAllRecordings();
                load();
              }}
            />,
          )}
          {row(
            'Mod data',
            `${b.modData.count.toLocaleString()} rows and samples`,
            b.modData.bytes,
            <ConfirmButton
              label="Delete"
              confirm="Delete all?"
              disabled={!b.modData.count}
              onConfirm={async () => {
                await clearAllModData();
                load();
              }}
            />,
          )}
          {row(
            'Saved chats',
            `${b.chats.count.toLocaleString()} ${b.chats.count === 1 ? 'chat' : 'chats'}`,
            b.chats.bytes,
            <ConfirmButton
              label="Delete"
              confirm="Delete all?"
              disabled={!b.chats.count}
              onConfirm={async () => {
                await clearChats();
                load();
              }}
            />,
          )}
          {row('Settings and installed mods', 'storage.local', b.settings)}
          <p className="small muted set-foot">
            Record sizes are estimates based on UTF-8 JSON. The browser reports {formatBytes(b.database)} for the database including overhead. Watch-time and other collected
            data is part of Mod data. Deleting it empties reports until they collect again.
          </p>
        </>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- mods that run code

function CodeSection({ prefs, setPrefs, installed }: { prefs: Prefs; setPrefs: (p: PrefsPatch) => void; installed: Record<string, InstalledMod> }) {
  const status = useScriptsStatus(prefs.allowScripts);
  const withCode = Object.values(installed).filter((im) => runsCode(im.mod));
  const [approved, setApproved] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let live = true;
    void Promise.all(withCode.map(async (im) => [im.mod.id, !!im.approvedCode && im.approvedCode === (await codeHash(im.mod))] as const)).then(
      (pairs) => live && setApproved(Object.fromEntries(pairs)),
    );
    return () => {
      live = false;
    };
  }, [installed]); // eslint-disable-line react-hooks/exhaustive-deps
  const bname = browserName();
  const modStatus = (im: InstalledMod) => {
    if (!im.enabled) return 'Mod is turned off';
    if (approved[im.mod.id] === false) return 'Code not approved: reinstall or update it to review the code';
    if (status === 'off') return 'Waiting: mods that run code are off';
    if (status === 'browser-off') return `Waiting for ${bname}'s switch`;
    return `Runs on ${siteOrigins(im.mod).map(hostOf).join(', ')}`;
  };
  return (
    <Section title="Mods that run code">
      <label className="toggle">
        <input type="checkbox" checked={prefs.allowScripts} onChange={(e) => setPrefs({ allowScripts: e.target.checked })} />
        <span>Allow mods that run code</span>
      </label>
      <p className="small muted set-hint">
        Most mods are plain data and can't run code. Some include JavaScript for things the format can't do. That code can do anything you can
        do on its sites, so it only runs if you turn this on <em>and</em> approve each mod's code when you install or update it.
      </p>
      {prefs.allowScripts && status === 'browser-off' && (
        <div className="code-steps">
          <p>
            <strong>One more step:</strong> {bname} also needs its own switch for this.
          </p>
          <ol className="small">
            <li>
              <button className="mini-btn" onClick={openExtensionDetails}>
                Open extension details
              </button>
            </li>
            <li>Turn on <strong>Allow User Scripts</strong>.</li>
            <li>Come back here; this updates by itself.</li>
          </ol>
        </div>
      )}
      {prefs.allowScripts && status === 'on' && (
        <p className="small set-hint">
          <span className="set-live on">On.</span> Reload pages that are already open for code to start or stop there.
        </p>
      )}
      {withCode.length > 0 && (
        <div className="set-code-mods">
          {withCode.map((im) => (
            <div key={im.mod.id} className="set-row">
              <div className="set-row-main">
                <span>{im.mod.name}</span>
                <span className="small muted">{modStatus(im)}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- site access

type VoiceStatus = { state: 'checking' } | { state: 'missing' } | { state: 'old' } | { state: 'ready'; available: boolean; reason?: string; model?: string; cleanup?: boolean };

/** Asks the companion whether it can run the speech model, and the browser whether the microphone is allowed. */
export function useVoiceStatus() {
  const [status, setStatus] = useState<VoiceStatus>({ state: 'checking' });
  const [mic, setMic] = useState<PermissionState | 'unknown'>('unknown');
  const [micName, setMicName] = useState('');
  useEffect(() => {
    if (mic !== 'granted') return;
    // voice input records from the computer's default microphone (names are readable once it's allowed)
    void navigator.mediaDevices
      ?.enumerateDevices()
      .then((list) => {
        const d = list.find((x) => x.kind === 'audioinput' && x.deviceId === 'default') ?? list.find((x) => x.kind === 'audioinput');
        setMicName(d?.label.replace(/^Default - /, '') ?? '');
      })
      .catch(() => {});
  }, [mic]);
  useEffect(() => {
    let port: ReturnType<typeof connectCompanion> | null = null;
    try {
      port = connectCompanion();
      port.onMessage.addListener((m: any) => {
        if (m?.type !== 'hello') return;
        setStatus(m.speech ? { state: 'ready', ...m.speech } : { state: 'old' });
        port?.disconnect();
      });
      port.onDisconnect.addListener(() => {
        void browser.runtime.lastError;
        setStatus((s) => (s.state === 'checking' ? { state: 'missing' } : s));
      });
      port.postMessage({ type: 'hello', speechOnly: true });
    } catch {
      setStatus({ state: 'missing' });
    }
    let disposed = false;
    let perm: PermissionStatus | null = null;
    const update = () => perm && setMic(perm.state);
    navigator.permissions
      .query({ name: 'microphone' as PermissionName })
      .then((p) => {
        if (disposed) return;
        perm = p;
        update();
        p.addEventListener('change', update);
      })
      .catch(() => {});
    return () => {
      disposed = true;
      port?.disconnect();
      perm?.removeEventListener('change', update);
    };
  }, []);
  return { status, mic, micName };
}

function VoiceSection({ prefs, setPrefs }: { prefs: Prefs; setPrefs: (p: PrefsPatch) => void }) {
  const { status, mic, micName } = useVoiceStatus();
  const [note, setNote] = useState('');
  const toggle = async (on: boolean) => {
    setNote('');
    if (on) {
      // must be the first await: the browser only asks during a click
      const ok = await browser.permissions.request({ origins: ['*://*/*'] }).catch(() => false);
      if (!ok) return setNote('Page Remix needs access to all sites to add the mic to their text boxes.');
      await savePrefs({ voiceEverywhere: true });
      await browser.runtime.sendMessage({ type: 'sync' }).catch(() => {});
      await browser.runtime.sendMessage({ type: 'voice:inject' }).catch(() => {});
    } else setPrefs({ voiceEverywhere: false });
  };
  const engine =
    status.state === 'checking'
      ? 'Checking the companion app…'
      : status.state === 'missing'
        ? 'Needs the Page Remix companion app (set it up from Ask AI).'
        : status.state === 'old'
          ? 'Update the companion app to use voice input.'
          : status.available
            ? `${status.model}, running on this computer.`
            : status.reason === 'model'
              ? `Speech model not found. Download ${status.model} in T3 Code's voice settings.`
              : 'This companion has no speech engine. Install the latest companion again.';
  const ready = status.state === 'ready' && status.available;
  return (
    <Section title="Voice input">
      <label className="toggle">
        <input type="checkbox" checked={prefs.voiceEverywhere} onChange={(e) => void toggle(e.target.checked)} />
        <span>Mic button in text boxes on every site</span>
      </label>
      <p className="small muted set-hint">
        Click the mic in any search box or text field, or press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> (hold to talk, or tap to start and
        stop). <kbd>Esc</kbd> discards. Ask AI has the mic too. Your voice is turned into text on this computer and never saved.
      </p>
      {note && <p className="small set-hint">{note}</p>}
      <p className="small set-hint">
        <span className={`set-live${ready ? ' on' : ''}`}>{ready ? 'Ready.' : 'Not ready:'}</span> {engine}
      </p>
      {ready && (
        <p className="small muted set-hint">
          {status.state === 'ready' && status.cleanup
            ? 'Filler words, false starts and self-corrections are removed by a small local model.'
            : 'Filler words like "um" and "uh" are removed from a word list (the cleanup model from T3 Code\'s voice settings does more).'}
        </p>
      )}
      {mic === 'granted' && micName && (
        <p className="small muted set-hint">
          Microphone: {micName} (your computer's default; change it in its sound settings).
        </p>
      )}
      {mic !== 'granted' && (
        <p className="small set-hint">
          {mic === 'denied' ? 'The microphone is blocked for Page Remix.' : 'The browser will ask for the microphone once.'}{' '}
          <button className="mini-btn" onClick={openMicSetup}>
            Allow microphone
          </button>
        </p>
      )}
    </Section>
  );
}

function SiteAccess({ installed }: { installed: Record<string, InstalledMod> }) {
  const [origins, setOrigins] = useState<string[] | null>(null);
  const load = useCallback(() => void browser.permissions.getAll().then((p) => setOrigins((p.origins ?? []).sort())), []);
  useEffect(() => {
    load();
    browser.permissions.onAdded.addListener(load);
    browser.permissions.onRemoved.addListener(load);
    return () => {
      browser.permissions.onAdded.removeListener(load);
      browser.permissions.onRemoved.removeListener(load);
    };
  }, [load]);
  const usedBy = (pattern: string) => {
    return Object.values(installed)
      .filter((im) => usesGrant(im.mod, pattern))
      .map((im) => im.mod.name);
  };
  const label = (p: string) => (p === '<all_urls>' ? 'All sites' : p === 'https://*/*' ? 'All https sites' : hostOf(p.replace(/\/\*$/, '')));
  return (
    <Section title="Site access">
      {!origins ? null : origins.length === 0 ? (
        <p className="small muted">No sites yet. Access is requested when you install a mod or turn on Learn.</p>
      ) : (
        <>
          {origins.map((o) => {
            const mods = usedBy(o);
            const note = [
              ...(o === '<all_urls>' ? ['Screenshots in Ask AI'] : []),
              ...(mods.length ? ['Used by ' + mods.join(', ')] : []),
            ].join(' · ') || 'No installed mod uses it';
            return (
              <div key={o} className="set-row">
                <div className="set-row-main">
                  <span>{label(o)}</span>
                  <span className="small muted">{note}</span>
                </div>
                <ConfirmButton label="Remove" confirm="Remove?" onConfirm={async () => void (await browser.permissions.remove({ origins: [o] }).catch(() => false))} />
              </div>
            );
          })}
          <p className="small muted set-foot">All-websites permissions also cover individual sites. Removing a narrower grant may leave access in place.</p>
        </>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- the tab

export function SettingsPanel({
  prefs,
  setPrefs,
  usage,
  installed,
  resourcesOpen,
  onResourcesToggle,
}: {
  prefs: Prefs;
  setPrefs: (p: PrefsPatch) => void;
  usage: LiveUsage | null;
  installed: Record<string, InstalledMod>;
  /** Resource use starts collapsed; nothing is measured for it while closed */
  resourcesOpen: boolean;
  onResourcesToggle: (open: boolean) => void;
}) {
  const manifest = browser.runtime.getManifest();
  const learn = (k: keyof LearnLimits) => (n: number) => setPrefs({ learn: { [k]: n } });
  return (
    <div className="settings">
      <Section title="Appearance">
        <label className="toggle">
          <input type="checkbox" checked={prefs.matchSiteStyle} onChange={(e) => setPrefs({ matchSiteStyle: e.target.checked })} />
          <span>Match the site's style</span>
        </label>
        <p className="small muted set-hint">Use the current site's colours and font when available. Turn this off to choose your own theme.</p>
        <div className="panel-theme" role="radiogroup" aria-label="Panel theme" aria-disabled={prefs.matchSiteStyle}>
          <span>Panel theme</span>
          <div className="panel-theme-options">
            {(['system', 'dark', 'light'] as const).map((theme) => (
              <label key={theme}>
                <input type="radio" name="panel-theme" disabled={prefs.matchSiteStyle}
                  checked={prefs.panelTheme === theme} onChange={() => setPrefs({ panelTheme: theme })} />
                <span>{{ system: 'Computer', dark: 'Dark', light: 'Light' }[theme]}</span>
              </label>
            ))}
          </div>
        </div>
      </Section>

      <ResourceUse usage={usage} prefs={prefs} setPrefs={setPrefs} open={resourcesOpen} onToggle={onResourcesToggle} />

      <StorageSection />

      <Section title="Learning">
        <p className="small muted set-intro">Learn stops by itself when any limit is reached, and tells you.</p>
        <div className="set-grid">
          <NumberSetting label="Stop after" unit="minutes" value={prefs.learn.minutes} range={LEARN_RANGES.minutes} onChange={learn('minutes')} />
          <NumberSetting label="or after" unit="responses" value={prefs.learn.responses} range={LEARN_RANGES.responses} onChange={learn('responses')} />
          <NumberSetting label="or after" unit="MB" value={prefs.learn.megabytes} range={LEARN_RANGES.megabytes} onChange={learn('megabytes')} />
          <NumberSetting label="Delete recordings after" unit="days" value={prefs.learn.keepDays} range={LEARN_RANGES.keepDays} onChange={learn('keepDays')} />
        </div>
      </Section>

      <Section title="Ask AI">
        <label className="set-number">
          <span>Keep the most recent</span>
          <span className="set-number-input">
            <select
              value={prefs.keepChats}
              onChange={(e) => {
                // drop the extra chats once the new value is saved
                void savePrefs({ keepChats: Number(e.target.value) }).then(trimChats);
              }}
            >
              {KEEP_CHATS_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span className="muted">chats</span>
          </span>
        </label>
        <p className="small muted set-hint">Chats are saved on this device only. Lowering this deletes the oldest ones.</p>
      </Section>

      <VoiceSection prefs={prefs} setPrefs={setPrefs} />

      <CodeSection prefs={prefs} setPrefs={setPrefs} installed={installed} />

      <SiteAccess installed={installed} />

      <Section title="About">
        <dl className="set-about small">
          <dt>Version</dt>
          <dd>{manifest.version}</dd>
          {manifest.version_name && manifest.version_name !== manifest.version && (
            <>
              <dt>Build</dt>
              <dd>{manifest.version_name}</dd>
            </>
          )}
          <dt>Extension ID</dt>
          <dd>
            <code>{browser.runtime.id}</code>
          </dd>
          <dt>License</dt>
          <dd>Open source, Apache-2.0</dd>
        </dl>
      </Section>
    </div>
  );
}
