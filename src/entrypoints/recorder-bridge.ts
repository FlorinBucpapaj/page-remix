/** Isolated-world relay: page recorder -> extension background. */
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { sendToExtension } from '@/lib/context';
import { meter } from '@/lib/usage';

export default defineUnlistedScript(() => {
  // registered on Learn sites, and also added by Ask AI while the agent works: relay once
  const w = window as unknown as Record<string, unknown>;
  if (w.__sitemodsBridge) return;
  w.__sitemodsBridge = true;
  // Settings → Resource use: the page-world recorder reports its own time with each entry
  const m = meter('Network copy');
  const encoder = new TextEncoder();
  let own = 0;
  let pageWorld = 0;
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window || !e.data || e.data.__sitemods_rec__ !== true) return;
    const t = performance.now();
    void sendToExtension({ type: 'rec:entry', entry: e.data.entry });
    m.count('responses');
    const body = e.data.entry?.responseBody;
    if (typeof body === 'string') m.count('bytes', encoder.encode(body).byteLength);
    own += performance.now() - t;
    if (Number.isFinite(e.data.busy) && e.data.busy >= 0) pageWorld = e.data.busy;
    m.usage.busyMs = own + pageWorld;
  });
});
