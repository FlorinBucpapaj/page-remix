import { useContext, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { likelyPatchOverlaps } from '@/core/conflicts';
import type { Mod } from '@/core/schema';
import { isGlobal } from '@/core/scope';
import { codeHash, runsCode, scriptChanges } from '@/core/scripts';
import { fingerprint } from '@/core/share';
import { accessOrigins, checkMod, siteOrigins, summarizePermissions } from '@/core/validate';
import { getInstalled, saveInstalled, type InstalledMod } from '@/lib/storage';
import { usePrefs } from './hooks';
import { RequestRefresh } from './RefreshCard';
import { browserName, RunsCodeBadge, ScriptCode, ScriptReview, useScriptsStatus } from './Scripts';
import { hostOf } from './util';

interface Props {
  mod: Mod;
  from: InstalledMod['from'];
  warnings?: string[];
  existing?: InstalledMod;
  onDone: (id: string) => void;
  onCancel: () => void;
}

/** What a mod can do, shown before installing. Derived from the mod itself. */
export function PermissionList({ mod, hideCode }: { mod: Mod; hideCode?: boolean }) {
  const s = summarizePermissions(mod);
  const code = runsCode(mod);
  const listens = Object.values(mod.patches ?? {}).some((p) => p.type === 'listen');
  return (
    <ul className="perm-list">
      <li>
        <strong>Sites:</strong> {s.sites.map(hostOf).join(', ')}
      </li>
      {s.extends && (
        <li>
          <strong>Add-on for:</strong> <code>{s.extends}</code> (uses its data, adds to its report)
        </li>
      )}
      {s.changes.length > 0 && (
        <li>
          <strong>Changes the page:</strong>
          <ul>
            {s.changes.map((c) => (
              <li key={c.id}>
                {c.label} <span className="muted">({c.what})</span>
              </li>
            ))}
          </ul>
        </li>
      )}
      {s.embeds.length > 0 && (
        <li>
          <strong>Shows content from:</strong> {s.embeds.map(hostOf).join(', ')} <span className="muted">(inside the page)</span>
        </li>
      )}
      {s.reads.length > 0 && (
        <li>
          <strong>Reads, as you (read-only):</strong>
          <ul>
            {s.reads.map((r) => (
              <li key={r.source}>
                {r.label} <code>{r.url}</code>
              </li>
            ))}
          </ul>
        </li>
      )}
      {s.observes.length > 0 && (
        <li>
          <strong>Watches what the site loads while you browse (no extra requests):</strong>
          <ul>
            {s.observes.map((o) => (
              <li key={o.source}>{o.label}</li>
            ))}
          </ul>
        </li>
      )}
      {s.collects.length > 0 && (
        <li>
          <strong>Records on this device:</strong>
          <ul>
            {s.collects.map((c) => (
              <li key={c.id}>
                {c.description}
                {isGlobal(mod) && (
                  <details className="small muted">
                    <summary>Review fields saved every {c.everySeconds}s</summary>
                    <code style={{ overflowWrap: 'anywhere' }}>{JSON.stringify(mod.collectors?.[c.id].fields)}</code>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </li>
      )}
      {s.variables.length > 0 && (
        <li>
          <strong>Works out:</strong>
          <ul>
            {s.variables.map((v) => (
              <li key={v.name}>
                {v.name}: {v.how}
              </li>
            ))}
          </ul>
        </li>
      )}
      {code && !hideCode && (
        <li className="perm-code">
          <ScriptCode mod={mod} />
        </li>
      )}
      {listens && (
        <li>
          <strong>Sends to AI:</strong> the transcript of a video, only while you listen to it, to the model you choose in the mod's settings
          (your Claude or ChatGPT login, or TypeSafe). A detector that runs on this computer is there too. Claims you check, and questions, go
          to the model that answers them, with the video's title and channel, and a picture of the video if you turn that on. The sound itself
          stays on this computer.
        </li>
      )}
      <li className="perm-always">
        {code
          ? 'Its code can do anything you can do on the sites above: read what you see, act as you, and send data elsewhere. The rest of the mod follows the usual rules.'
          : listens
            ? "Always: nothing else leaves this device, and mods can't run code."
          : "Always: data stays on this device, requests can only go to the sites above, and mods can't run code."}
      </li>
    </ul>
  );
}

export function InstallPreview({ mod, from, warnings = [], existing, onDone, onCancel }: Props) {
  const requestRefresh = useContext(RequestRefresh);
  const [fp, setFp] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [completed, setCompleted] = useState<'Installed' | 'Updated' | null>(null);
  const [installed, setInstalled] = useState<Record<string, InstalledMod> | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const [trusted, setTrusted] = useState(false);
  const [prefs] = usePrefs();
  const scripts = useScriptsStatus(prefs.allowScripts);
  useEffect(() => {
    void fingerprint(mod).then(setFp);
    void getInstalled().then(setInstalled);
    void codeHash(mod).then(setHash);
    setTrusted(false);
  }, [mod]);

  const code = runsCode(mod);
  const changes = code ? scriptChanges(existing?.mod, mod) : [];
  // new code, or code that differs from what the user approved before, needs their OK
  const needsReview = code && hash !== null && hash !== existing?.approvedCode;
  const codeBlocked = code && (hash === null || (needsReview && !trusted));

  const base = mod.extends ? installed?.[mod.extends] : undefined;
  const addonErrors = mod.extends && base ? checkMod(mod, { base: base.mod }).errors : [];
  const blocked = !installed || (!!mod.extends && (!base || addonErrors.length > 0));
  const overlaps = installed
    ? likelyPatchOverlaps(
        mod,
        Object.values(installed)
          .map((i) => i.mod)
          .filter((m) => m.id !== mod.id),
      )
    : [];

  async function install() {
    // Must be the first await so Chrome still sees the click.
    const granted = await browser.permissions.request({ origins: accessOrigins(mod).map((o) => `${o}/*`) }).catch(() => false);
    if (!granted) return setError(`Site access to ${accessOrigins(mod).map(hostOf).join(', ')} is needed to run this mod.`);
    await saveInstalled({
      mod,
      installedAt: existing?.installedAt ?? Date.now(),
      enabled: existing?.enabled ?? true,
      inputs: existing?.inputs ?? {},
      from,
      // the checkbox above approved exactly this code
      ...(code && hash ? { approvedCode: hash } : {}),
    });
    await browser.runtime.sendMessage({ type: 'sync' });
    requestRefresh(siteOrigins(mod));
    setCompleted(existing ? 'Updated' : 'Installed');
  }

  if (completed) {
    return (
      <div className="card">
        <h3>{completed} “{mod.name}”</h3>
        <button onClick={() => onDone(mod.id)}>Open report</button>
      </div>
    );
  }

  return (
    <div className="card install">
      <h3>
        {mod.name} {code && <RunsCodeBadge />}
      </h3>
      <p className="muted small">
        v{mod.version}
        {mod.author ? ` · by ${mod.author}` : ''}
        {existing ? ` · installed: v${existing.mod.version}` : ''}
      </p>
      <p>{mod.description}</p>
      {isGlobal(mod) && (
        <p className="warn small"><strong>All websites</strong> · This mod applies to every HTTP and HTTPS site the browser allows, including private pages where you’re signed in. One switch controls it everywhere.</p>
      )}
      <PermissionList mod={mod} hideCode={code} />
      {code && (
        <div className="code-warning">
          <p>
            <strong>{needsReview && existing?.approvedCode ? 'This update changes code that runs on ' : 'This mod runs its own code on '}
            {siteOrigins(mod).map(hostOf).join(', ')}.</strong>{' '}
            Only install it if you trust whoever wrote it. Code from a share code or file can be changed by anyone who passed it on:
            compare the fingerprint below with the author's.
          </p>
          <ScriptReview changes={changes} />
          {needsReview ? (
            <label className="toggle code-trust">
              <input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
              <span>I've looked at this code and trust it to run on these sites</span>
            </label>
          ) : (
            hash !== null && <p className="small muted">You approved this code before; it hasn't changed.</p>
          )}
          {scripts !== 'on' && (
            <p className="small muted">
              {scripts === 'off'
                ? 'Mods that run code are off (Settings → Mods that run code). The rest of this mod works; its code waits until you turn them on.'
                : `${browserName()}'s "Allow User Scripts" switch is off for Page Remix (Settings → Mods that run code). Its code waits until you turn it on.`}
            </p>
          )}
        </div>
      )}
      {warnings.length > 0 && (
        <details className="warnings">
          <summary>{warnings.length} note(s) from validation</summary>
          <ul>
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </details>
      )}
      <p className="muted small">
        Fingerprint <code>{fp}</code>. Compare it with the author's to make sure the mod wasn't changed.
      </p>
      {mod.extends && installed && !base && (
        <p className="error">
          This is an add-on for <code>{mod.extends}</code>. Install that mod first (see the Gallery).
        </p>
      )}
      {addonErrors.length > 0 && (
        <div className="error">
          <p>This add-on doesn't fit the installed version of {mod.extends}:</p>
          <ul>
            {addonErrors.slice(0, 6).map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </div>
      )}
      {overlaps.length > 0 && (
        <p className="warn small">
          Changes the same part of the page as {[...new Set(overlaps.map((o) => `“${o.otherMod.name}”`))].join(', ')}. After
          installing, you'll choose which change to keep.
        </p>
      )}
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button className="primary" onClick={install} disabled={blocked || codeBlocked}>
          {existing ? 'Update' : 'Install'}
        </button>
        <button onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
