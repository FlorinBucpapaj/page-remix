/** Grouping of saved Ask AI chats for "Recent chats": site, then mod, then add-on. */

/** The mod a chat is about: the last one the AI proposed in it. */
export interface ChatMod {
  id: string;
  name: string;
  /** set when the mod is an add-on: the mod it extends */
  base?: { id: string; name: string };
}

export interface GroupableChat {
  origin: string;
  mod?: ChatMod;
}

export interface AddonGroup<C> {
  mod: { id: string; name: string };
  chats: C[];
}
export interface ModGroup<C> {
  mod: { id: string; name: string };
  /** chats about the mod itself */
  chats: C[];
  addons: AddonGroup<C>[];
}
export interface SiteGroup<C> {
  origin: string;
  /** chats not about any mod */
  chats: C[];
  mods: ModGroup<C>[];
}

/**
 * Groups chats by site, then mod, then add-on. Input is most-recent-first,
 * and every level keeps that order (a group sorts by its newest chat).
 */
export function groupChats<C extends GroupableChat>(chats: C[]): SiteGroup<C>[] {
  const sites = new Map<string, SiteGroup<C>>();
  for (const c of chats) {
    let site = sites.get(c.origin);
    if (!site) sites.set(c.origin, (site = { origin: c.origin, chats: [], mods: [] }));
    if (!c.mod) {
      site.chats.push(c);
      continue;
    }
    const baseRef = c.mod.base ?? { id: c.mod.id, name: c.mod.name };
    let mod = site.mods.find((m) => m.mod.id === baseRef.id);
    if (!mod) site.mods.push((mod = { mod: baseRef, chats: [], addons: [] }));
    if (!c.mod.base) {
      if (!mod.chats.length) mod.mod = { id: c.mod.id, name: c.mod.name }; // its own newest chat has the best name
      mod.chats.push(c);
      continue;
    }
    let addon = mod.addons.find((a) => a.mod.id === c.mod!.id);
    if (!addon) mod.addons.push((addon = { mod: { id: c.mod.id, name: c.mod.name }, chats: [] }));
    addon.chats.push(c);
  }
  return [...sites.values()];
}
