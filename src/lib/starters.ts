import type { Mod } from '@/core/schema';
import { parseMod } from '@/core/validate';

const files = import.meta.glob('../../mods/*.sitemod.json', { eager: true, import: 'default' });

/** Mods bundled with the extension (validated like any import). */
export const starterMods: Mod[] = Object.values(files).flatMap((json) => {
  const r = parseMod(json);
  if (!r.ok) {
    console.error('Invalid starter mod', r.errors);
    return [];
  }
  return [r.mod];
});

/** -1, 0 or 1, comparing dotted version numbers ("0.1.10" > "0.1.9"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/** The newer bundled version of an installed mod, if there is one. */
export function starterUpdateFor(mod: Mod, starters: Mod[] = starterMods): Mod | null {
  const next = starters.find((s) => s.id === mod.id);
  return next && compareVersions(next.version, mod.version) > 0 ? next : null;
}
