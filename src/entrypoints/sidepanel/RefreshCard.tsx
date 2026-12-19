import { createContext, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { browser } from 'wxt/browser';
import { GLOBAL_ORIGIN } from '@/core/scope';
import type { ActiveTab } from './hooks';
import { hostOf } from './util';
import { trackTransition } from './panelTiming';

export const RequestRefresh = createContext<(origins: string[]) => void>(() => {});

export function RefreshCard({ origins, active, onDismiss }: { origins: string[]; active: ActiveTab | null; onDismiss: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [compact, setCompact] = useState(false);
  const card = useRef<HTMLElement>(null);
  const shortcut = useRef<HTMLButtonElement>(null);
  const sites = [...new Set(origins)];
  const global = sites.includes(GLOBAL_ORIGIN);
  const hasSites = global ? !!active?.origin : sites.length > 0;
  const hint = global ? 'Refresh this tab only. Other tabs will update on their next page load.' : sites.length ? `Refresh open tabs on ${sites.map(hostOf).join(', ')}` : 'No enabled mods need a page refresh.';
  useEffect(() => {
    if (busy || error || compact || !hasSites) return;
    const timer = window.setTimeout(() => {
      const focused = card.current?.contains(document.activeElement);
      const collapse = () => {
        flushSync(() => setCompact(true));
        if (focused) shortcut.current?.focus({ preventScroll: true });
      };
      if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        trackTransition(document.startViewTransition(collapse).finished);
      } else collapse();
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [busy, compact, error, hasSites]);
  async function refresh() {
    setBusy(true);
    setError('');
    try {
      if (global) {
        if (active?.origin) await browser.tabs.reload(active.tabId);
        onDismiss();
        return;
      }
      const tabs = await browser.tabs.query({ url: sites.map(site => `${site}/*`) });
      await Promise.all(tabs.flatMap(tab => tab.id === undefined ? [] : [browser.tabs.reload(tab.id)]));
      onDismiss();
    } catch {
      setCompact(false);
      setError('Some tabs could not be refreshed. Try again.');
    } finally {
      setBusy(false);
    }
  }
  if (compact && hasSites) {
    return (
      <button className="refresh-shortcut" ref={shortcut} aria-label="Refresh" title={hint}
        disabled={busy || !sites.length} onClick={refresh}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 10a9 9 0 0 0-16-4L3 9m0-6v6h6m-6 5a9 9 0 0 0 16 4l2-3m0 6v-6h-6" />
        </svg>
      </button>
    );
  }
  return (
    <section ref={card} className="card refresh-card" aria-label="Apply changes">
      <strong>{global ? 'This tab only' : 'Apply changes'}</strong>
      <button className="primary" title={hint} disabled={busy || !sites.length} onClick={refresh}>Refresh</button>
      <button disabled={busy} onClick={onDismiss}>Dismiss</button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
