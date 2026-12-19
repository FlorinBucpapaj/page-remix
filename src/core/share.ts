/**
 * Sharing: a mod travels as a JSON file (*.sitemod.json) or as a compact
 * share code ("sitemod1." + base64url(deflate(json))). Both contain only the
 * mod definition, never collected data, cookies or variable values.
 */

export const SHARE_PREFIX = 'sitemod1.';
const MAX_DECODED_BYTES = 512 * 1024;

/** JSON.stringify with sorted keys, so the same mod always has the same fingerprint. */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const keys = Object.keys(v as object)
    .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(',')}}`;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function readAll(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new Error('Share code is too large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export async function encodeShareCode(mod: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(stableStringify(mod));
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return SHARE_PREFIX + toBase64Url(await readAll(stream, Infinity));
}

export async function decodeShareCode(code: string): Promise<unknown> {
  const trimmed = code.trim();
  if (!trimmed.startsWith(SHARE_PREFIX)) throw new Error(`Share codes start with "${SHARE_PREFIX}"`);
  let compressed: Uint8Array<ArrayBuffer>;
  try {
    compressed = fromBase64Url(trimmed.slice(SHARE_PREFIX.length));
  } catch {
    throw new Error('Share code is not valid');
  }
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  let bytes: Uint8Array;
  try {
    bytes = await readAll(stream, MAX_DECODED_BYTES);
  } catch (e) {
    throw new Error((e as Error).message === 'Share code is too large' ? 'Share code is too large' : 'Share code is damaged');
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('Share code does not contain a mod');
  }
}

/** Short, human-comparable fingerprint, e.g. "3f9a-12c0-88be-04d1". */
export async function fingerprint(mod: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stableStringify(mod)));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex.slice(0, 16).match(/.{4}/g)!.join('-');
}
