/**
 * When several mods (or add-ons) change the same thing, the user picks which
 * change wins, like resolving a merge conflict. Two kinds:
 *
 *  - widget: two add-ons replace or hide the same widget of a base report
 *  - page:   two mods change the same element of the site's page (found at
 *            run time, by looking at which elements each patch touches)
 *
 * Until the user decides, the change from the mod installed first wins and
 * the conflict is shown as unresolved.
 */
import { scopesOverlap } from './scope';
import type { Mod, Patch } from './schema';

export const KEEP_BOTH = '*both';
export type Resolutions = Record<string, string>;

export interface ConflictOption {
  /** modId for widget conflicts, modId/patchId for page conflicts. */
  id: string;
  modId: string;
  label: string;
}

export interface Conflict {
  key: string;
  kind: 'widget' | 'page';
  title: string;
  options: ConflictOption[];
  /** Both changes can be applied side by side (e.g. two added buttons). */
  canKeepBoth: boolean;
  /** Option id that currently wins, or KEEP_BOTH. */
  chosen: string;
  /** False until the user has chosen. */
  resolved: boolean;
}

/** Options are in install order: the first is the default winner. */
export function decide(
  key: string,
  options: ConflictOption[],
  resolutions: Resolutions,
  canKeepBoth: boolean,
): { chosen: string; resolved: boolean; losers: string[] } {
  const r = resolutions[key];
  if (r === KEEP_BOTH && canKeepBoth) return { chosen: KEEP_BOTH, resolved: true, losers: [] };
  if (r && options.some((o) => o.id === r)) {
    return { chosen: r, resolved: true, losers: options.filter((o) => o.id !== r).map((o) => o.id) };
  }
  const first = options[0].id;
  return { chosen: first, resolved: false, losers: options.slice(1).map((o) => o.id) };
}

// ---------------------------------------------------------------- page patches

export interface PatchRef {
  /** `${modId}/${patchId}` */
  key: string;
  modId: string;
  modName: string;
  label: string;
  type: Patch['type'];
  /** Install order of the mod (lower = earlier). */
  order: number;
}

export const patchKey = (modId: string, patchId: string) => `${modId}/${patchId}`;

/**
 * `groups` lists, for each page element touched by more than one patch, the
 * patches touching it. Returns the patches to switch off and the conflicts
 * to show. Patches from the same mod never conflict with each other.
 */
export function decidePagePatches(
  groups: PatchRef[][],
  resolutions: Resolutions,
): { disabled: Set<string>; conflicts: Conflict[] } {
  const disabled = new Set<string>();
  const seen = new Map<string, Conflict>();
  for (const group of groups) {
    const unique = [...new Map(group.map((p) => [p.key, p])).values()].sort((a, b) => a.order - b.order);
    if (new Set(unique.map((p) => p.modId)).size < 2) continue;
    const key = `page:${unique.map((p) => p.key).sort().join('|')}`;
    if (seen.has(key)) continue;
    const options = unique.map((p) => ({ id: p.key, modId: p.modId, label: `${p.label} (${p.modName})` }));
    const canKeepBoth = unique.every((p) => p.type === 'button');
    const d = decide(key, options, resolutions, canKeepBoth);
    d.losers.forEach((l) => disabled.add(l));
    seen.set(key, {
      key,
      kind: 'page',
      title: 'These change the same part of the page',
      options,
      canKeepBoth,
      chosen: d.chosen,
      resolved: d.resolved,
    });
  }
  return { disabled, conflicts: [...seen.values()] };
}

/** Every selector a patch targets (for static overlap checks). */
export function patchSelectors(p: Patch): string[] {
  const list = (x: string | string[]) => (Array.isArray(x) ? x : [x]);
  // scripts can touch anything; nothing to compare before they run
  if (p.type === 'script' || p.type === 'listen') return [];
  return p.type === 'button' ? list(p.anchor.selector) : list(p.target);
}

const normalizeSelector = (s: string) => s.replace(/\s+/g, ' ').replace(/"/g, "'").trim().toLowerCase();

/**
 * Before installing: which installed mods have patches aimed at the same
 * selectors as this one? (The run-time check catches the rest.)
 */
export function likelyPatchOverlaps(mod: Mod, others: Mod[]): { patch: string; otherMod: Mod; otherPatch: string }[] {
  const out: { patch: string; otherMod: Mod; otherPatch: string }[] = [];
  for (const [pid, p] of Object.entries(mod.patches ?? {})) {
    const mine = new Set(patchSelectors(p).map(normalizeSelector));
    for (const other of others) {
      if (other.id === mod.id || !scopesOverlap(mod, other)) continue;
      for (const [oid, op] of Object.entries(other.patches ?? {})) {
        if (patchSelectors(op).some((s) => mine.has(normalizeSelector(s)))) out.push({ patch: pid, otherMod: other, otherPatch: oid });
      }
    }
  }
  return out;
}
