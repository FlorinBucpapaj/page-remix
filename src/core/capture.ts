/**
 * Matching observed network responses to `captured` sources, including
 * GraphQL endpoints where every query goes to the same URL (Twitch, GitHub…)
 * and requests may be batched as arrays.
 */
import { extractRows } from './extract';
import type { CapturedSource, Row } from './schema';

export interface ObservedResponse {
  url: string;
  method: string;
  requestBody: string | null;
  responseBody: string;
}

function parse(s: string | null): unknown {
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/** GraphQL operation names in a request body (object or batched array). */
export function graphqlOperations(requestBody: string | null): string[] {
  const body = parse(requestBody);
  const ops = Array.isArray(body) ? body : [body];
  return ops.flatMap((op) =>
    op && typeof op === 'object' && typeof (op as { operationName?: unknown }).operationName === 'string'
      ? [(op as { operationName: string }).operationName]
      : [],
  );
}

/** The response payload(s) a captured source should read from this response. */
export function payloadsFor(source: CapturedSource, r: ObservedResponse): unknown[] {
  if (source.match.method && source.match.method !== r.method.toUpperCase()) return [];
  if (!new RegExp(source.match.urlRegex).test(r.url)) return [];
  const json = parse(r.responseBody);
  if (json === undefined) return [];
  const op = source.match.operationName;
  if (!op) return [json];

  const body = parse(r.requestBody);
  if (Array.isArray(body)) {
    // Batched: responses line up with requests by index.
    const responses = Array.isArray(json) ? json : [];
    return body.flatMap((req, i) => ((req as { operationName?: string })?.operationName === op && responses[i] !== undefined ? [responses[i]] : []));
  }
  return (body as { operationName?: string } | undefined)?.operationName === op ? [json] : [];
}

export function rowsFromResponse(source: CapturedSource, r: ObservedResponse): Row[] {
  return payloadsFor(source, r).flatMap((p) => extractRows(p, source));
}
