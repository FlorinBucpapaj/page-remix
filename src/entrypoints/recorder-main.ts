/**
 * Runs in the page's own JavaScript world (registered only on sites you turned
 * learning on for, or that an installed mod observes). Wraps fetch/XHR to
 * copy JSON responses and hand them to the isolated bridge script. It never
 * changes requests or responses.
 */
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';

export default defineUnlistedScript(() => {
  const w = window as unknown as Record<string, unknown>;
  if (w.__sitemodsRecorder) return;
  w.__sitemodsRecorder = true;

  const TAG = '__sitemods_rec__';
  const MAX = 2_000_000;
  const isJsonish = (ct: string) => /json|graphql/i.test(ct);

  // time spent in this script's own code, reported with each entry (Settings → Resource use)
  let busy = 0;
  const timed = <T,>(fn: () => T): T => {
    const t = performance.now();
    try {
      return fn();
    } finally {
      busy += performance.now() - t;
    }
  };

  function post(entry: Record<string, unknown>) {
    window.postMessage({ [TAG]: true, entry, busy }, location.origin);
  }

  function headersToObject(h: HeadersInit | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    try {
      new Headers(h).forEach((v, k) => (out[k] = v));
    } catch {
      /* ignore */
    }
    return out;
  }

  // ---------------------------------------------------------------- fetch
  const origFetch = window.fetch;
  window.fetch = async function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    const started = Date.now();
    const res = await origFetch.call(this, input, init);
    timed(() => { try {
      const ct = res.headers.get('content-type') ?? '';
      const len = Number(res.headers.get('content-length') ?? 0);
      if (isJsonish(ct) && len <= MAX) {
        const isReq = typeof Request !== 'undefined' && input instanceof Request;
        const url = new URL(isReq ? (input as Request).url : String(input), location.href).href;
        const method = (init?.method ?? (isReq ? (input as Request).method : 'GET')).toUpperCase();
        const requestHeaders = headersToObject(init?.headers ?? (isReq ? (input as Request).headers : undefined));
        const requestBody = typeof init?.body === 'string' ? init.body.slice(0, 20_000) : null;
        res
          .clone()
          .text()
          .then((text) => timed(() => {
            if (text.length > MAX) return;
            post({ url, method, status: res.status, contentType: ct, requestHeaders, requestBody, responseBody: text, ts: started });
          }))
          .catch(() => {});
      }
    } catch {
      /* never break the page */
    } });
    return res;
  };

  // ---------------------------------------------------------------- XHR
  type Meta = { method: string; url: string; headers: Record<string, string>; body: string | null; ts: number };
  const metas = new WeakMap<XMLHttpRequest, Meta>();
  const P = XMLHttpRequest.prototype;
  const origOpen = P.open;
  const origSetHeader = P.setRequestHeader;
  const origSend = P.send;

  P.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    try {
      metas.set(this, { method: String(method).toUpperCase(), url: new URL(String(url), location.href).href, headers: {}, body: null, ts: 0 });
    } catch {
      /* ignore */
    }
    return (origOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof P.open;

  P.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string) {
    const m = metas.get(this);
    if (m) m.headers[name.toLowerCase()] = value;
    return origSetHeader.call(this, name, value);
  };

  P.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const m = metas.get(this);
    if (m) {
      m.ts = Date.now();
      m.body = typeof body === 'string' ? body.slice(0, 20_000) : null;
      this.addEventListener('loadend', () => timed(() => {
        try {
          const ct = this.getResponseHeader('content-type') ?? '';
          if (!isJsonish(ct)) return;
          let text: string | null = null;
          if (this.responseType === '' || this.responseType === 'text') text = this.responseText;
          else if (this.responseType === 'json') text = JSON.stringify(this.response);
          if (!text || text.length > MAX) return;
          post({ url: m.url, method: m.method, status: this.status, contentType: ct, requestHeaders: m.headers, requestBody: m.body, responseBody: text, ts: m.ts });
        } catch {
          /* ignore */
        }
      }));
    }
    return origSend.call(this, body);
  };
});
