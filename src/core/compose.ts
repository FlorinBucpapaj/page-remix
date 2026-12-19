/**
 * Add-ons: a mod with `extends` builds on another mod. The report shows the
 * base mod's sections (with the add-ons' overrides applied), then each
 * add-on's own sections. Data stays owned by the mod that declares the
 * source, so removing an add-on never touches the base's data.
 */
import { decide, type Conflict, type Resolutions } from './conflicts';
import type { Mod, Widget } from './schema';
import { checkMod } from './validate';

export interface ReportSection {
  title?: string;
  widgets: Widget[];
  /** The mod the section comes from. */
  from: string;
  fromName: string;
}

export interface ComposedReport {
  /** Base + add-ons merged, for evaluating datasets and resolving variables. */
  mod: Mod;
  /** Source id -> id of the mod whose stored data it reads. */
  owners: Record<string, string>;
  title: string;
  sections: ReportSection[];
  /** Add-ons that were used. */
  addons: Mod[];
  conflicts: Conflict[];
  /** Add-ons that could not be used, with why. */
  problems: { modId: string; errors: string[] }[];
}

/** `addons` must be in install order (earlier wins conflicts by default). */
export function composeReport(base: Mod, addons: Mod[], resolutions: Resolutions = {}): ComposedReport {
  const problems: ComposedReport['problems'] = [];
  const used: Mod[] = [];
  const owners: Record<string, string> = Object.fromEntries(Object.keys(base.sources).map((id) => [id, base.id]));
  const merged: Mod = {
    ...base,
    sources: { ...base.sources },
    datasets: { ...base.datasets },
    collectors: { ...base.collectors },
    variables: { ...base.variables },
  };

  for (const a of addons) {
    if (a.extends !== base.id) continue;
    // ids must not clash with the base, nor with add-ons already merged
    const { errors } = checkMod(a, { base: merged });
    if (errors.length) {
      problems.push({ modId: a.id, errors });
      continue;
    }
    used.push(a);
    Object.assign(merged.sources, a.sources);
    Object.assign(merged.datasets, a.datasets);
    Object.assign(merged.collectors!, a.collectors);
    Object.assign(merged.variables!, a.variables);
    for (const id of Object.keys(a.sources)) owners[id] = a.id;
  }

  // Overrides: who replaces which base widget
  const byWidget = new Map<string, { mod: Mod; with: Widget | null }[]>();
  for (const a of used) {
    for (const o of a.overrides ?? []) {
      const list = byWidget.get(o.widget) ?? [];
      list.push({ mod: a, with: o.with });
      byWidget.set(o.widget, list);
    }
  }
  const conflicts: Conflict[] = [];
  const replacement = new Map<string, Widget | null>();
  for (const [widgetId, list] of byWidget) {
    if (list.length === 1) {
      replacement.set(widgetId, list[0].with);
      continue;
    }
    const key = `widget:${base.id}:${widgetId}`;
    const options = list.map((l) => ({
      id: l.mod.id,
      modId: l.mod.id,
      label: `${l.with ? 'Replace' : 'Hide'} it (${l.mod.name})`,
    }));
    const d = decide(key, options, resolutions, false);
    replacement.set(widgetId, list.find((l) => l.mod.id === d.chosen)!.with);
    conflicts.push({
      key,
      kind: 'widget',
      title: `Add-ons change the same part of “${base.name}” (${widgetId})`,
      options,
      canKeepBoth: false,
      chosen: d.chosen,
      resolved: d.resolved,
    });
  }

  const sections: ReportSection[] = [];
  for (const sec of base.view?.sections ?? []) {
    const widgets = sec.widgets.flatMap((w) => {
      if (!w.id || !replacement.has(w.id)) return [w];
      const r = replacement.get(w.id);
      return r ? [{ ...r, id: w.id }] : [];
    });
    if (widgets.length) sections.push({ title: sec.title, widgets, from: base.id, fromName: base.name });
  }
  for (const a of used) {
    for (const sec of a.view?.sections ?? []) sections.push({ title: sec.title, widgets: sec.widgets, from: a.id, fromName: a.name });
  }

  return {
    mod: merged,
    owners,
    title: base.view?.title ?? base.name,
    sections,
    addons: used,
    conflicts,
    problems,
  };
}
