/** UI for mods that run code: status of the two switches, code and diff views, the "Runs code" badge. */
import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { diffHunks, lineDiff, scriptPatches, type ScriptChange } from '@/core/scripts';
import type { Mod } from '@/core/schema';
import { scriptsStatus, type ScriptsStatus } from '@/lib/registrations';

/**
 * Whether scripts can run: our own setting plus the browser's "Allow user
 * scripts" switch, which has no change event, so it is re-checked while shown.
 * When the browser switch turns on, registrations are synced right away.
 */
export function useScriptsStatus(allowScripts: boolean): ScriptsStatus {
  const [status, setStatus] = useState<ScriptsStatus>(() => scriptsStatus(allowScripts));
  const last = useRef(status);
  useEffect(() => {
    const check = () => {
      const next = scriptsStatus(allowScripts);
      if (next !== last.current) {
        last.current = next;
        setStatus(next);
        if (next === 'on') void browser.runtime.sendMessage({ type: 'sync' }).catch(() => {});
      }
    };
    check();
    if (!allowScripts) return;
    const t = setInterval(check, 1500);
    window.addEventListener('focus', check);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', check);
    };
  }, [allowScripts]);
  return status;
}

/** Opens the extension's details page, where the browser's "Allow User Scripts" switch is. */
export function openExtensionDetails() {
  const scheme = navigator.userAgent.includes('Edg/') ? 'edge' : 'chrome';
  void browser.tabs.create({ url: `${scheme}://extensions/?id=${browser.runtime.id}` });
}

export const browserName = () => (navigator.userAgent.includes('Edg/') ? 'Edge' : 'Chrome');

export function RunsCodeBadge() {
  return (
    <span className="code-badge" title="This mod runs its own JavaScript on its sites">
      Runs code
    </span>
  );
}

export function CodeView({ code, maxLines }: { code: string; maxLines?: number }) {
  const lines = code.split('\n');
  return (
    <div className="code-view" style={maxLines ? { maxHeight: `${maxLines * 1.5 + 1}em` } : undefined}>
      <pre>
        {lines.map((l, i) => (
          <span className="code-line" key={i}>
            <span className="code-ln" aria-hidden="true">
              {i + 1}
            </span>
            {l || ' '}
            {'\n'}
          </span>
        ))}
      </pre>
    </div>
  );
}

export function DiffView({ before, after }: { before: string; after: string }) {
  const hunks = diffHunks(lineDiff(before, after));
  const added = hunks.filter((h) => h.op === '+').length;
  const removed = hunks.filter((h) => h.op === '-').length;
  return (
    <>
      <p className="small muted diff-stat">
        <span className="diff-add">+{added}</span> <span className="diff-del">−{removed}</span> lines
      </p>
      <div className="code-view diff">
        <pre>
          {hunks.map((h, i) =>
            h.op === 'gap' ? (
              <span className="code-line gap" key={i}>
                {`… ${h.count} unchanged line${h.count === 1 ? '' : 's'}\n`}
              </span>
            ) : (
              <span className={h.op === '+' ? 'code-line add' : h.op === '-' ? 'code-line del' : 'code-line'} key={i}>
                <span className="code-ln" aria-hidden="true">
                  {h.op === ' ' ? '' : h.op === '+' ? '+' : '−'}
                </span>
                {h.text || ' '}
                {'\n'}
              </span>
            ),
          )}
        </pre>
      </div>
    </>
  );
}

const STATUS_TEXT: Record<ScriptChange['status'], string> = {
  added: 'new',
  removed: 'removed',
  changed: 'changed',
  same: 'unchanged',
};

/** Each script of a mod being installed or updated: full code when new, a diff when changed. */
export function ScriptReview({ changes }: { changes: ScriptChange[] }) {
  return (
    <div className="script-review">
      {changes.map((c) => (
        <details key={c.id} className="script-item" open={c.status === 'added' || c.status === 'changed'}>
          <summary>
            <strong>{c.label}</strong> <span className={`script-status ${c.status}`}>{STATUS_TEXT[c.status]}</span>
            {c.settingsChanged && <span className="small muted"> · where or when it runs changed</span>}
          </summary>
          {c.status === 'changed' && c.before !== undefined && c.after !== undefined ? (
            c.before === c.after ? (
              <p className="small muted">Same code; only where or when it runs changed.</p>
            ) : (
              <DiffView before={c.before} after={c.after} />
            )
          ) : (
            <CodeView code={(c.status === 'removed' ? c.before : c.after) ?? ''} maxLines={18} />
          )}
        </details>
      ))}
    </div>
  );
}

/** The code of an installed mod, collapsed (report view, permission list). */
export function ScriptCode({ mod }: { mod: Mod }) {
  return (
    <>
      {scriptPatches(mod).map(([id, p]) => (
        <details key={id} className="script-item">
          <summary>View code: {p.label}</summary>
          <CodeView code={p.code} maxLines={18} />
        </details>
      ))}
    </>
  );
}
