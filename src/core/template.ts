/**
 * `{{name}}` / `{{name.sub}}` substitution. No expressions, no code.
 *
 * Context keys available to mods:
 *   origin        the current site origin, e.g. https://www.reddit.com
 *   var.<name>    a resolved mod variable
 *   cookie.<name> a (non-HttpOnly) cookie of the current site
 *   cursor        pagination cursor (empty on the first page)
 *   row.<field>   the current row (only in view links)
 */

const TEMPLATE_RE = /\{\{\s*([A-Za-z_][\w]*(?:\.[\w-]+)*)\s*\}\}/g;

export function templateRefs(template: string): string[] {
  return [...template.matchAll(TEMPLATE_RE)].map((m) => m[1]);
}

function lookup(ctx: Record<string, unknown>, ref: string): unknown {
  let cur: unknown = ctx;
  for (const part of ref.split('.')) {
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export interface RenderResult {
  text: string;
  missing: string[];
}

export function renderTemplate(
  template: string,
  ctx: Record<string, unknown>,
  encode?: (value: string, ref: string) => string,
): RenderResult {
  const missing: string[] = [];
  const text = template.replace(TEMPLATE_RE, (_m, ref: string) => {
    const v = lookup(ctx, ref);
    if (v === undefined || v === null || v === '') {
      if (ref !== 'cursor') missing.push(ref);
      return '';
    }
    const s = String(v);
    return encode ? encode(s, ref) : s;
  });
  return { text, missing };
}

/** URL rendering: substituted values are URL-encoded, except {{origin}}. */
export function renderUrl(template: string, ctx: Record<string, unknown>): RenderResult {
  return renderTemplate(template, ctx, (value, ref) => (ref === 'origin' ? value : encodeURIComponent(value)));
}
