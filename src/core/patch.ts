/** Pure helpers for page patches (the DOM side lives in entrypoints/patcher.ts). */
import type { Mod, Patch } from './schema';
import { renderUrl } from './template';
import { isGlobal } from './scope';
import { siteOrigins } from './validate';

/**
 * Builds the URL of a hover preview. Returns null if a value is missing or the
 * result would leave the mod's sites and declared embeds (checked again here,
 * at run time, not only at install).
 */
export function previewUrl(
  mod: Pick<Mod, 'sites' | 'embeds'>,
  patch: Extract<Patch, { type: 'hoverPreview' }>,
  params: Record<string, string | null>,
  page: { origin: string; host: string },
): string | null {
  const r = renderUrl(patch.content.url, { origin: page.origin, host: page.host, param: params });
  if (r.missing.length) return null;
  try {
    const u = new URL(r.text);
    const allowed = isGlobal(mod) ? [page.origin] : [...siteOrigins(mod), ...(mod.embeds ?? [])];
    return u.protocol === 'https:' && allowed.includes(u.origin) ? u.href : null;
  } catch {
    return null;
  }
}

/** Link for an "open" button: only the mod's own sites. */
export function buttonUrl(mod: Pick<Mod, 'sites'>, template: string, origin: string): string | null {
  const r = renderUrl(template, { origin });
  if (r.missing.length) return null;
  try {
    const u = new URL(r.text);
    return u.protocol === 'https:' && (isGlobal(mod) ? u.origin === origin : siteOrigins(mod).includes(u.origin)) ? u.href : null;
  } catch {
    return null;
  }
}

export const asList = (x: string | string[]) => (Array.isArray(x) ? x : [x]);

export function urlMatches(patch: Patch, url: string): boolean {
  if (!patch.urlRegex) return true;
  try {
    return new RegExp(patch.urlRegex).test(url);
  } catch {
    return false;
  }
}
