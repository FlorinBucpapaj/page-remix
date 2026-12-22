/**
 * The "sitemod/1" format: a mod is plain data (no code). It describes
 *   - where data comes from (sources: http fetches, passively observed responses, local collectors)
 *   - how to shape it (datasets: small transform pipelines)
 *   - how to show it (view: KPIs, bar lists, column charts, tables)
 *
 * Because a mod is data, it can be shared safely: the extension enforces what
 * it is allowed to touch (see validate.ts), and the permission summary shown on
 * import is derived from the same data.
 *
 * The one exception is the `script` patch: JavaScript the user has to allow
 * (Settings, plus the browser's own "Allow User Scripts" switch) and approve
 * per mod, after seeing the code. See core/scripts.ts.
 */
import { GLOBAL_PATTERN } from './scope';
import { z } from 'zod';

const obj = z.strictObject;
const str = (max = 500) => z.string().max(max);

export const idSchema = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/, 'ids must start with a letter and use letters, digits, - or _');
export const fieldName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'field names must be identifiers (letters, digits, _)');

export const sitePattern = z
  .string()
  .regex(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+\/\*$/, 'sites must look like https://www.example.com/*')
  .or(z.literal(GLOBAL_PATTERN));

function isValidRegex(s: string): boolean {
  try {
    new RegExp(s);
    return true;
  } catch {
    return false;
  }
}
const regexStr = z.string().max(300).refine(isValidRegex, 'invalid regular expression');

/** A JSON path such as `data.children[*].data` or `**.entries[*].content`. */
const pathStr = z.string().min(1).max(300);
/** One path, or several to try in order (first non-empty wins / union for item paths). */
const paths = z.union([pathStr, z.array(pathStr).min(1).max(8)]);
const template = z.string().max(1000);
const primitive = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);

// ---------------------------------------------------------------- resolvers

export const resolverSchema = z.discriminatedUnion('from', [
  obj({
    from: z.literal('cookie'),
    name: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
    regex: regexStr.optional(),
  }),
  obj({ from: z.literal('json'), url: template, path: pathStr, regex: regexStr.optional() }),
  obj({ from: z.literal('url'), regex: regexStr, exclude: z.array(str(100)).max(200).optional() }),
  obj({ from: z.literal('dom'), selector: str(300), attr: str(50).optional(), regex: regexStr.optional() }),
  obj({ from: z.literal('value'), value: str(500) }),
  obj({ from: z.literal('input'), label: str(200), placeholder: str(200).optional() }),
]);
const resolverOrList = z.union([resolverSchema, z.array(resolverSchema).min(1).max(4)]);

// ---------------------------------------------------------------- sources

const extractShape = {
  /** Path(s) to the item objects in a response. Multiple paths are unioned. */
  items: paths,
  /** Output field -> path(s) inside each item (first non-empty wins). */
  fields: z.record(fieldName, paths),
  /** Field that uniquely identifies an item (used to de-duplicate). */
  key: fieldName.optional(),
  /** Keep only items where each path equals the given value. */
  where: z.record(pathStr, primitive).optional(),
};

const cursorSpec = z.union([
  pathStr,
  obj({ path: pathStr, where: z.record(pathStr, primitive).optional(), pick: pathStr }),
]);

const headerName = z.string().regex(/^[A-Za-z0-9-]{1,100}$/);

export const httpSourceSchema = obj({
  kind: z.literal('http'),
  label: str(100).optional(),
  request: obj({
    /** Must start with {{origin}}/ or one of the mod's site origins. GET only. */
    url: template,
    query: z.record(z.string().max(100), template).optional(),
    headers: z.record(headerName, template).optional(),
  }),
  ...extractShape,
  paginate: obj({ cursor: cursorSpec }).optional(),
  limits: obj({
    maxPages: z.number().int().min(1).max(50).optional(),
    maxItems: z.number().int().min(1).max(20000).optional(),
    delayMs: z.number().int().min(250).max(60000).optional(),
  }).optional(),
});

export const capturedSourceSchema = obj({
  kind: z.literal('captured'),
  label: str(100).optional(),
  /** Responses the site itself loads while you browse; nothing is re-requested. */
  match: obj({
    urlRegex: regexStr,
    method: z.enum(['GET', 'POST']).optional(),
    /** For GraphQL POSTs: only responses to this operation (batched requests are split). */
    operationName: z.string().regex(/^[A-Za-z0-9_]{1,100}$/).optional(),
  }),
  ...extractShape,
});

export const collectedSourceSchema = obj({
  kind: z.literal('collected'),
  label: str(100).optional(),
  collector: idSchema,
});

export const sourceSchema = z.discriminatedUnion('kind', [
  httpSourceSchema,
  capturedSourceSchema,
  collectedSourceSchema,
]);

// ---------------------------------------------------------------- collectors

const localResolver = z.discriminatedUnion('from', [
  obj({ from: z.literal('url'), regex: regexStr, exclude: z.array(str(100)).max(200).optional() }),
  obj({ from: z.literal('dom'), selector: str(300), attr: str(50).optional(), regex: regexStr.optional() }),
  obj({ from: z.literal('value'), value: str(500) }),
]);

export const collectorSchema = obj({
  label: str(100),
  /** Shown to the user in the permission summary. */
  description: str(300),
  /** Only sample on pages whose URL matches. */
  urlRegex: regexStr,
  everySeconds: z.number().int().min(10).max(600),
  when: obj({
    visible: z.boolean().optional(),
    mediaPlaying: z.boolean().optional(),
    videoPlaying: z.boolean().optional(),
    selectorExists: str(300).optional(),
  }).optional(),
  fields: z.record(fieldName, z.union([localResolver, z.array(localResolver).min(1).max(4)])),
  /** Skip a sample when any of these fields is empty. */
  require: z.array(fieldName).max(10).optional(),
});

// ---------------------------------------------------------------- datasets

const whereSchema = obj({
  field: fieldName,
  eq: primitive.optional(),
  ne: primitive.optional(),
  in: z.array(primitive).max(200).optional(),
  exists: z.boolean().optional(),
  gt: z.number().optional(),
  gte: z.number().optional(),
  lt: z.number().optional(),
  lte: z.number().optional(),
  contains: str(200).optional(),
});

export const aggSchema = z.discriminatedUnion('fn', [
  obj({ fn: z.literal('count') }),
  obj({ fn: z.enum(['sum', 'min', 'max', 'avg', 'countDistinct', 'first']), field: fieldName }),
]);

export const deriveFns = [
  'month',
  'date',
  'year',
  'weekday',
  'weekdayNum',
  'hour',
  'lower',
  'upper',
  'length',
  'bool',
  'ageDays',
] as const;

export const opSchema = z.discriminatedUnion('op', [
  obj({ op: z.literal('filter'), where: z.union([whereSchema, z.array(whereSchema).min(1).max(10)]) }),
  obj({ op: z.literal('derive'), field: fieldName, fn: z.enum(deriveFns), of: fieldName }),
  obj({
    op: z.literal('groupBy'),
    by: z.union([fieldName, z.array(fieldName).min(1).max(4)]),
    agg: z.record(fieldName, aggSchema),
  }),
  obj({ op: z.literal('sort'), by: fieldName, dir: z.enum(['asc', 'desc']).optional() }),
  obj({ op: z.literal('limit'), n: z.number().int().min(1).max(20000) }),
  obj({ op: z.literal('antiJoin'), dataset: idSchema, on: fieldName, otherOn: fieldName.optional() }),
  obj({ op: z.literal('select'), fields: z.array(fieldName).min(1).max(50) }),
  obj({ op: z.literal('dedupe'), by: fieldName }),
]);

export const datasetSchema = obj({
  /** A source id or dataset id, or several (rows are concatenated with a `_source` field). */
  from: z.union([idSchema, z.array(idSchema).min(1).max(10)]),
  pipeline: z.array(opSchema).max(30).optional(),
});

// ---------------------------------------------------------------- view

export const formatSchema = z.enum(['number', 'duration', 'date', 'datetime', 'month', 'percent', 'text']);

const kpiSchema = obj({ label: str(100), dataset: idSchema, value: aggSchema, format: formatSchema.optional() });

export const widgetSchema = z.discriminatedUnion('type', [
  obj({ type: z.literal('kpis'), id: idSchema.optional(), items: z.array(kpiSchema).min(1).max(8) }),
  obj({
    type: z.literal('bar'),
    id: idSchema.optional(),
    title: str(150),
    dataset: idSchema,
    label: fieldName,
    value: fieldName,
    format: formatSchema.optional(),
    /** Link for each row, e.g. "{{origin}}/r/{{row.subreddit}}". Must stay on the mod's sites. */
    link: template.optional(),
    empty: str(300).optional(),
  }),
  obj({
    type: z.literal('columns'),
    id: idSchema.optional(),
    title: str(150),
    dataset: idSchema,
    label: fieldName,
    value: fieldName,
    format: formatSchema.optional(),
    labelFormat: formatSchema.optional(),
    empty: str(300).optional(),
  }),
  obj({
    type: z.literal('table'),
    id: idSchema.optional(),
    title: str(150),
    dataset: idSchema,
    columns: z
      .array(obj({ field: fieldName, label: str(100), format: formatSchema.optional(), link: template.optional() }))
      .min(1)
      .max(10),
    limit: z.number().int().min(1).max(500).optional(),
    empty: str(300).optional(),
  }),
  obj({ type: z.literal('text'), id: idSchema.optional(), text: str(2000) }),
]);

export const viewSchema = obj({
  title: str(150).optional(),
  sections: z
    .array(obj({ title: str(150).optional(), widgets: z.array(widgetSchema).min(1).max(20) }))
    .min(1)
    .max(20),
});

// ---------------------------------------------------------------- page patches

/** A CSS selector, or several (the first that matches wins). */
const selectors = z.union([str(300), z.array(str(300)).min(1).max(6)]);

/** Reads a value from an element the patch is attached to. */
export const elementParamSchema = z.discriminatedUnion('from', [
  obj({
    from: z.literal('attr'),
    attr: z.string().regex(/^[a-zA-Z_:][-a-zA-Z0-9_:.]{0,50}$/),
    /** Look inside the element instead of using the element itself. */
    selector: str(300).optional(),
    regex: regexStr.optional(),
  }),
  obj({ from: z.literal('text'), selector: str(300).optional(), regex: regexStr.optional() }),
]);

const previewContent = z.discriminatedUnion('kind', [
  /** An embedded page (e.g. a video player). URL must be on the mod's sites or its declared `embeds`. */
  obj({
    kind: z.literal('embed'),
    url: template,
    width: z.number().int().min(80).max(800),
    height: z.number().int().min(45).max(600),
  }),
  obj({
    kind: z.literal('image'),
    url: template,
    width: z.number().int().min(40).max(800),
    height: z.number().int().min(30).max(600),
  }),
]);

export const patchIcons = ['clip', 'star', 'eye', 'link', 'bolt', 'bell'] as const;

const patchCommon = {
  /** Short name, shown in the install preview and in conflict choices. */
  label: str(100),
  /** Only on pages whose URL matches. */
  urlRegex: regexStr.optional(),
};

export const patchSchema = z.discriminatedUnion('type', [
  /** Show a floating preview while the pointer rests on matching elements. */
  obj({
    type: z.literal('hoverPreview'),
    ...patchCommon,
    target: selectors,
    params: z.record(fieldName, elementParamSchema).optional(),
    content: previewContent,
    delayMs: z.number().int().min(0).max(3000).optional(),
    mountIn: str(300).optional(),
    placement: z.enum(['right', 'right-below', 'below']).optional(),
  }),
  /** Add a button next to an existing element. */
  obj({
    type: z.literal('button'),
    ...patchCommon,
    anchor: obj({
      selector: selectors,
      /** Use the matched element's n-th parent as the anchor. */
      up: z.number().int().min(0).max(5).optional(),
      position: z.enum(['before', 'after', 'prepend', 'append']),
    }),
    text: str(40),
    title: str(100).optional(),
    icon: z.enum(patchIcons).optional(),
    /**
     * Use the icon of an existing control on the page (e.g. the site's own Clip
     * button), so it matches exactly. Falls back to `icon` while it isn't there.
     */
    iconFrom: selectors.optional(),
    /** Copy the look of an existing button (first match wins). */
    look: obj({ copyFrom: selectors }).optional(),
    action: z.discriminatedUnion('kind', [
      /** Press an existing control of the site (e.g. one hidden in a menu). */
      obj({ kind: z.literal('click'), selector: selectors, missing: str(200).optional() }),
      /** Open a page of the site. */
      obj({ kind: z.literal('open'), url: template, newTab: z.boolean().optional() }),
    ]),
  }),
  /** Hide elements. */
  obj({
    type: z.literal('hide'),
    ...patchCommon,
    target: selectors,
    /**
     * Hide inside embedded frames from this origin (one of the mod's `embeds`)
     * instead of the page itself, only while the page is one of the mod's sites.
     */
    inEmbed: z.string().regex(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/).optional(),
  }),
  /**
   * Adds a Listen button to videos: their speech is turned into text by the
   * companion's local model, and claims and questions pop up to be checked.
   * What it does is built in (lib/listen); the user's settings decide the rest.
   */
  obj({ type: z.literal('listen'), ...patchCommon }),
  /**
   * Runs JavaScript on the mod's sites. Only when the user allows mods that run
   * code, and only the exact code they approved at install or update.
   */
  obj({
    type: z.literal('script'),
    ...patchCommon,
    code: z.string().min(1).max(100_000),
    /** "isolated" (default): sees the page but not its JavaScript. "page": runs with the page's own JavaScript. */
    world: z.enum(['isolated', 'page']).optional(),
    /** When to run: "start" (before the page's scripts), "end" (DOM ready) or "idle" (default, after load). */
    runAt: z.enum(['start', 'end', 'idle']).optional(),
  }),
]);

// ---------------------------------------------------------------- mod

export const modIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{2,63}$/, 'mod id must be lowercase letters, digits and dashes');

export const modIcons = ['eye', 'chart', 'clock', 'layers', 'bolt', 'globe', 'star', 'link', 'play', 'pin', 'pencil', 'grid'] as const;

export const modSchema = obj({
  /** Optional sidebar symbol from the extension's local icon set. */
  icon: z.enum(modIcons).optional(),
  format: z.literal('sitemod/1'),
  id: modIdSchema,
  name: str(80),
  description: str(500),
  author: str(80).optional(),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  /** Search keywords for the gallery. */
  tags: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,29}$/, 'tags are lowercase words')).max(10).optional(),
  sites: z.array(sitePattern).min(1).max(5),
  /**
   * Makes this mod an add-on: it builds on the installed mod with this id.
   * It can use that mod's sources and datasets, add report sections, and
   * replace or hide its widgets (`overrides`).
   */
  extends: modIdSchema.optional(),
  /** Other origins whose pages may be shown inside the site (hover previews). */
  embeds: z
    .array(z.string().regex(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'embeds must look like https://player.example.com'))
    .max(5)
    .optional(),
  /** Steps shown to the user, e.g. "Scroll your Likes page to collect data". */
  setup: z.array(obj({ text: str(300), url: template.optional() })).max(10).optional(),
  variables: z.record(idSchema, resolverOrList).optional(),
  sources: z.record(idSchema, sourceSchema).default({}),
  collectors: z.record(idSchema, collectorSchema).optional(),
  datasets: z.record(idSchema, datasetSchema).default({}),
  view: viewSchema.optional(),
  /** Changes to the site's own page. */
  patches: z.record(idSchema, patchSchema).optional(),
  /** Add-ons only: replace (or hide, with null) widgets of the base mod, by widget id. */
  overrides: z.array(obj({ widget: idSchema, with: widgetSchema.nullable() })).max(20).optional(),
});

export type Mod = z.infer<typeof modSchema>;
export type Resolver = z.infer<typeof resolverSchema>;
export type Source = z.infer<typeof sourceSchema>;
export type HttpSource = z.infer<typeof httpSourceSchema>;
export type CapturedSource = z.infer<typeof capturedSourceSchema>;
export type Collector = z.infer<typeof collectorSchema>;
export type Dataset = z.infer<typeof datasetSchema>;
export type Op = z.infer<typeof opSchema>;
export type Agg = z.infer<typeof aggSchema>;
export type Widget = z.infer<typeof widgetSchema>;
export type Patch = z.infer<typeof patchSchema>;
export type ScriptPatch = Extract<Patch, { type: 'script' }>;
export type ElementParam = z.infer<typeof elementParamSchema>;
export type View = z.infer<typeof viewSchema>;
export type ValueFormat = z.infer<typeof formatSchema>;
export type Primitive = string | number | boolean | null;
export type Row = Record<string, Primitive>;
export type ExtractSpec = Pick<HttpSource, 'items' | 'fields' | 'key' | 'where'>;
