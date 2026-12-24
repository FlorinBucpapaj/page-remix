/**
 * Does a mod look like the others in the extension? Advice for whoever makes it
 * (test_mod shows it to the AI, `npm run validate` to people), never a reason to
 * refuse a mod. The rules are explained in docs/mod-design.md.
 */
import { isGlobal } from './scope';
import type { Mod } from './schema';

const EMOJI = /\p{Extended_Pictographic}/u;
const quote = (s: string) => `"${s.length > 60 ? `${s.slice(0, 57)}…` : s}"`;

export function designHints(mod: Mod): string[] {
  const out: string[] = [];
  if (!mod.icon) out.push('Set an "icon", or the mod shows an empty box.');
  if (mod.name.length > 60) out.push(`The name is ${mod.name.length} characters and gets cut off in lists. Keep it under 60.`);
  if (!isGlobal(mod) && !mod.extends && !/^[^:]{1,30}: \S/.test(mod.name)) out.push('Name it "Site: what it does", like the other mods.');
  if (EMOJI.test(mod.name) || EMOJI.test(mod.view?.title ?? '')) out.push('Leave emoji out of the name and title. The icon does that job.');

  const sections = mod.view?.sections ?? [];
  const widgets = sections.flatMap((s) => s.widgets);
  const numbers = widgets.flatMap((w) => (w.type === 'kpis' ? [w] : []));
  const charts = widgets.flatMap((w) => (w.type === 'bar' || w.type === 'columns' || w.type === 'table' ? [w] : []));
  if (!mod.extends && charts.length > 1) {
    if (!mod.view?.title) out.push('Give the view a "title" that says what the page answers.');
    if (!numbers.length) out.push('Start the page with a "kpis" widget: 2 or 3 key numbers.');
    else if (sections[0].widgets[0].type !== 'kpis') out.push('Move the "kpis" widget to the top of the page.');
  }
  for (const w of numbers) {
    if (w.items.length > 5) out.push(`${w.items.length} key numbers are too many to take in. Keep the best 5.`);
    for (const k of w.items) if (k.label.length > 28) out.push(`Shorten the label ${quote(k.label)}: it sits under a small tile.`);
  }
  sections.slice(1).forEach((s, i) => {
    if (!s.title && s.widgets.some((w) => w.type !== 'text' && w.type !== 'kpis')) out.push(`Section ${i + 2} needs a "title".`);
    if (s.widgets.some((w) => 'title' in w && w.title.toLowerCase() === s.title?.toLowerCase())) out.push(`In section ${quote(s.title!)}, a widget repeats the section's title. Say what it counts instead.`);
  });
  for (const w of charts) {
    if (w.type === 'table' && w.columns.length > 4) out.push(`The table ${quote(w.title)} has ${w.columns.length} columns. Only 4 fit in the side panel.`);
    if (w.type === 'bar') {
      const d = mod.datasets[w.dataset];
      // a ranking by something open-ended can get very long
      if (d?.pipeline?.some((o) => o.op === 'groupBy') && !d.pipeline.some((o) => o.op === 'limit')) out.push(`Add a "limit" of 8 to 15 to the dataset of the bar chart ${quote(w.title)}, unless it can only have a few rows.`);
    }
  }
  const silent = charts.filter((w) => !w.empty);
  if (silent.length) out.push(`${silent.length === 1 ? `${quote(silent[0].title)} has` : `${silent.length} widgets have`} no "empty" text. Say how to fill ${silent.length === 1 ? 'it' : 'them'}.`);
  return out;
}
