import { graphqlOperations } from './capture';
import { redactJson, redactUrl } from './redact';

/** One network response seen while learning a site (stored locally only). */
export interface CaptureEntry {
  id?: number;
  origin: string;
  pageUrl: string;
  ts: number;
  method: string;
  url: string;
  status: number;
  contentType: string;
  requestHeaders: Record<string, string>;
  /** Names of secret-looking headers the site sent. Values are never stored. */
  secretHeaders: Record<string, string>;
  requestBody: string | null;
  responseBody: string;
}

const ID_SEGMENT = [
  /^\d+$/, // numeric ids
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, // uuid
  /^[0-9a-f]{16,}$/i, // long hex
  /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_-]{16,}$/, // long mixed tokens (e.g. GraphQL query ids)
];

/** Group URLs like /api/users/123/posts and /api/users/456/posts together. */
export function endpointPattern(url: string): { host: string; pattern: string } {
  const u = new URL(url);
  const segs = u.pathname.split('/').map((s) => (ID_SEGMENT.some((re) => re.test(s)) ? '{id}' : s));
  return { host: u.host, pattern: segs.join('/') };
}

/** Bot checks and similar requests that are never useful and may carry tokens in the path. */
export function isNoise(url: string): boolean {
  try {
    const u = new URL(url);
    return u.pathname.startsWith('/cdn-cgi/') || /(^|\.)(recaptcha|hcaptcha|arkoselabs|datadome)\./.test(u.host);
  } catch {
    return true;
  }
}

/**
 * - data: the site loading information (what mods are made from)
 * - action: something the user did, e.g. sending a message (POST/PUT/DELETE, GraphQL mutations)
 * - thirdParty: another company's service (consent banners, analytics)
 * Only "data" endpoints are included in an export unless the user ticks the others.
 */
export type EndpointKind = 'data' | 'action' | 'thirdParty';

const baseDomain = (host: string) => host.replace(/^www\./, '').split('.').slice(-2).join('.');

export function endpointKind(site: string, method: string, host: string, requestBody: string | null): EndpointKind {
  const siteHost = new URL(site).host;
  if (host !== siteHost && baseDomain(host) !== baseDomain(siteHost)) return 'thirdParty';
  const ops = graphqlOperations(requestBody);
  if (ops.length) return /^\s*mutation\b/.test(graphqlQueryText(requestBody)) ? 'action' : 'data';
  return method === 'GET' ? 'data' : 'action';
}

function graphqlQueryText(body: string | null): string {
  try {
    const b = JSON.parse(body ?? '');
    const first = Array.isArray(b) ? b[0] : b;
    return typeof first?.query === 'string' ? first.query : '';
  } catch {
    return '';
  }
}

export interface RecordingExport {
  format: 'sitemod-recording/1';
  site: string;
  exportedAt: string;
  notes: string;
  endpoints: {
    /** Stable key of the endpoint within this recording. */
    key: string;
    kind: EndpointKind;
    method: string;
    host: string;
    pattern: string;
    /** GraphQL operation names, when the endpoint is GraphQL. */
    operations?: string[];
    count: number;
    contentType: string;
    pagesSeenOn: string[];
    examples: {
      url: string;
      status: number;
      requestHeaders: Record<string, string>;
      requestBody: unknown;
      response: unknown;
    }[];
  }[];
}

function parseMaybeJson(s: string | null): unknown {
  if (s === null) return null;
  try {
    return JSON.parse(s);
  } catch {
    return s.length > 400 ? `${s.slice(0, 400)}…` : s;
  }
}

/**
 * Turn raw captures into a compact, redacted summary that is safe to hand to
 * an AI model: grouped by endpoint, a couple of truncated examples each,
 * secret header values removed (names kept so the model knows they exist).
 */
/**
 * Batched GraphQL requests (an array of operations answered by an array of
 * results) are split so each operation becomes its own entry, with the
 * matching slice of the response.
 */
export function explodeGraphql(c: CaptureEntry): CaptureEntry[] {
  let body: unknown;
  let response: unknown;
  try {
    body = c.requestBody ? JSON.parse(c.requestBody) : undefined;
    response = JSON.parse(c.responseBody);
  } catch {
    return [c];
  }
  const ops = Array.isArray(body) ? body : [body];
  const named = ops.every((op) => op && typeof op === 'object' && typeof (op as { operationName?: unknown }).operationName === 'string');
  if (!ops.length || !named) return [c];
  if (ops.length === 1) {
    const res = Array.isArray(response) && response.length === 1 ? response[0] : response;
    return [{ ...c, requestBody: JSON.stringify(ops[0]), responseBody: JSON.stringify(res) }];
  }
  if (!Array.isArray(response) || response.length !== ops.length) return [c];
  return ops.map((op, i) => ({ ...c, requestBody: JSON.stringify(op), responseBody: JSON.stringify(response[i]) }));
}

export function summarizeCaptures(
  site: string,
  captures: CaptureEntry[],
  opts: {
    examplesPerEndpoint?: number;
    maxEndpoints?: number;
    /** Which endpoints to include. Default: only "data" endpoints. */
    include?: (key: string, kind: EndpointKind) => boolean;
  } = {},
): RecordingExport {
  const { examplesPerEndpoint = 2, maxEndpoints = 60, include = (_k: string, kind: EndpointKind) => kind === 'data' } = opts;
  const groups = new Map<string, CaptureEntry[]>();
  for (const c of captures.flatMap(explodeGraphql)) {
    if (isNoise(c.url)) continue;
    let key: string;
    try {
      const p = endpointPattern(c.url);
      // GraphQL: every query hits the same URL, so group by operation name too.
      const op = graphqlOperations(c.requestBody)[0];
      key = `${c.method} ${p.host}${p.pattern}${op ? ` ${op}` : ''}`;
    } catch {
      continue;
    }
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(c);
  }

  const endpoints = [...groups.entries()]
    .map(([key, g]) => ({ key, g, kind: endpointKind(site, g[0].method, endpointPattern(g[0].url).host, g[0].requestBody) }))
    .filter((e) => include(e.key, e.kind))
    .sort((a, b) => b.g.length - a.g.length)
    .slice(0, maxEndpoints)
    .map(({ key, g, kind }) => {
      const first = g[0];
      const p = endpointPattern(first.url);
      // prefer successful, larger responses as examples
      const examples = [...g]
        .sort((a, b) => Number(b.status === 200) - Number(a.status === 200) || b.responseBody.length - a.responseBody.length)
        .slice(0, examplesPerEndpoint)
        .map((c) => ({
          url: redactUrl(c.url),
          status: c.status,
          requestHeaders: {
            ...c.requestHeaders,
            ...Object.fromEntries(Object.keys(c.secretHeaders).map((k) => [k, '<secret: required by the site>'])),
          },
          requestBody: redactJson(parseMaybeJson(c.requestBody), { maxArray: 5, maxString: 200 }),
          response: redactJson(parseMaybeJson(c.responseBody), { maxArray: 3, maxString: 120 }),
        }));
      const operations = [...new Set(g.flatMap((c) => graphqlOperations(c.requestBody)))].sort();
      return {
        key,
        kind,
        method: first.method,
        host: p.host,
        pattern: p.pattern,
        ...(operations.length ? { operations } : {}),
        count: g.length,
        contentType: first.contentType,
        pagesSeenOn: [...new Set(g.map((c) => new URL(c.pageUrl).pathname))].slice(0, 5),
        examples,
      };
    });

  return {
    format: 'sitemod-recording/1',
    site,
    exportedAt: new Date().toISOString(),
    notes:
      'Redacted recording: cookies were never captured, secret header values and sensitive fields are removed, long strings and arrays are truncated.',
    endpoints,
  };
}
