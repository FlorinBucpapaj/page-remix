/**
 * Redaction for recordings. Two levels:
 *  - at capture time: secret-looking headers are split off so they are never
 *    exported (the browser never exposes cookies to page JS in the first place)
 *  - at export time (what an AI model sees): sensitive keys and values are
 *    replaced, long strings and arrays are truncated.
 */

const SENSITIVE_KEYS = new Set([
  'authorization',
  'auth',
  'authtoken',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'token',
  'session',
  'sessionid',
  'sid',
  'cookie',
  'cookies',
  'csrf',
  'csrftoken',
  'xsrf',
  'xsrftoken',
  'apikey',
  'secret',
  'clientsecret',
  'password',
  'passwd',
  'privatekey',
  'email',
  'emailaddress',
  'phone',
  'phonenumber',
  'ssn',
  'iban',
  'cardnumber',
  'cvv',
  'otp',
  'ip',
  'ipaddress',
]);

export function isSensitiveKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[-_\s]/g, '');
  return SENSITIVE_KEYS.has(k) || k.endsWith('token') || k.endsWith('secret') || k.endsWith('password');
}

export function isSecretHeader(name: string): boolean {
  return /auth|token|csrf|xsrf|api-?key|secret|session|signature|integrity|cookie|transaction/i.test(name);
}

export function splitHeaders(h: Record<string, string>): {
  headers: Record<string, string>;
  secretHeaders: Record<string, string>;
} {
  const headers: Record<string, string> = {};
  const secretHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    if (/^cookie$/i.test(k)) continue; // never keep
    (isSecretHeader(k) ? secretHeaders : headers)[k.toLowerCase()] = v;
  }
  return { headers, secretHeaders };
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g;

function redactString(s: string, maxString: number): string {
  let out = s.replace(JWT_RE, '<token>').replace(EMAIL_RE, '<email>');
  if (out.length > maxString) out = `${out.slice(0, maxString)}…`;
  return out;
}

export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) {
      if (isSensitiveKey(k)) u.searchParams.set(k, '<redacted>');
      else {
        const v = u.searchParams.get(k) ?? '';
        // keep JSON params (GraphQL variables) readable but redacted
        if (/^[[{]/.test(v)) {
          try {
            u.searchParams.set(k, JSON.stringify(redactJson(JSON.parse(v), { maxArray: 50, maxString: 300 })));
            continue;
          } catch {
            /* not JSON */
          }
        }
        u.searchParams.set(k, redactString(v, 300));
      }
    }
    return u.href;
  } catch {
    return redactString(url, 500);
  }
}

export interface RedactOptions {
  maxArray?: number;
  maxString?: number;
  maxDepth?: number;
}

export function redactJson(value: unknown, opts: RedactOptions = {}, depth = 0): unknown {
  const { maxArray = 3, maxString = 120, maxDepth = 14 } = opts;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return redactString(value, maxString);
  if (depth >= maxDepth) return '<…>';
  if (Array.isArray(value)) {
    const head = value.slice(0, maxArray).map((v) => redactJson(v, opts, depth + 1));
    if (value.length > maxArray) head.push(`<… ${value.length - maxArray} more>`);
    return head;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSensitiveKey(k) && v !== null && typeof v !== 'object' ? '<redacted>' : redactJson(v, opts, depth + 1);
    }
    return out;
  }
  return null;
}
