import type { Mod } from './schema';

// A match pattern for ordinary web pages only. Never treat it as a URL.
export const GLOBAL_ORIGIN = '*://*';
export const GLOBAL_PATTERN = GLOBAL_ORIGIN + '/*';
type Scope = Pick<Mod, 'sites'>;

export function isGlobal(mod: Scope): boolean {
  return mod.sites.includes(GLOBAL_PATTERN);
}

export function matchesOrigin(mod: Scope, origin: string): boolean {
  return isGlobal(mod) ? /^https?:\/\/[^/]+$/.test(origin) : mod.sites.includes(origin + '/*');
}

export function scopesOverlap(a: Scope, b: Scope): boolean {
  return isGlobal(a) || isGlobal(b) || a.sites.some(s => b.sites.includes(s));
}
