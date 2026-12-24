# Mod format reference (`sitemod/1`)

A mod is a single JSON document. It contains **no code**: the extension
interprets it, and enforces what it may touch. That is what makes mods safe to
share. Schema: `src/core/schema.ts`. Safety rules: `src/core/validate.ts`.
The one exception is the opt-in `script` patch (see "Scripts" below).
How a mod should look in the extension: `docs/mod-design.md`.

```jsonc
{
  "format": "sitemod/1",
  "id": "reddit-subreddit-insights",     // lowercase letters, digits, dashes
  "name": "Reddit: where your attention goes",
  "description": "One or two sentences.",
  "icon": "chart",                       // optional, defaults to a cube. Other choices include eye, clock, layers, bolt, globe, star, link, play, pin, pencil and grid
  "author": "you",                        // optional
  "version": "0.1.0",
  "tags": ["subreddits", "upvotes"],      // optional, lowercase words for gallery search
  "sites": ["https://www.reddit.com/*"],  // 1-5 exact HTTPS hosts or the global pattern below
  "setup": [{ "text": "Log in, then press Refresh.", "url": "{{origin}}/settings" }],
  "variables": { ... },                   // values worked out at run time
  "sources":   { ... },                   // where data comes from
  "collectors":{ ... },                   // optional, for local tracking
  "datasets":  { ... },                   // transform pipelines
  "view":      { ... },                   // what the report shows (optional if the mod has patches)
  "patches":   { ... },                   // optional: changes to the site's own page
  "embeds":    ["https://player.example.com"], // optional: other origins patches may show inside the page
  "extends":   "other-mod-id",            // optional: makes this an add-on (see below)
  "overrides": [ ... ]                    // add-ons only: replace or hide widgets of the base mod
}
```

A mod needs a `view`, `patches`, or (add-ons) `overrides`. `sources` and
`datasets` may be left out when empty.

## Global mods and add-ons

For an explicit request to run on every website, set `"sites": ["*://*/*"]`.
This single pattern covers HTTP and HTTPS pages where extensions can run.
Never mix it with named sites. Install asks for access across websites.
Use exact sites by default. Global add-ons must extend a global base and use
the same pattern. One installation and one switch apply across sites.

Local collector samples share one history per mod and collector across sites.
Use `when.visible` and `when.videoPlaying` to sample video in visible tabs.
Use a URL resolver with regex `^https?://([^/?#:]+)` for a site breakdown.
An add-on can group its parent's source without starting a second collector.
See `global-watch-time` and `global-watch-time-sites` in the Gallery.

Global mods support collected sources, reports and page patches, including
separately approved scripts. Use exact sites for variables, HTTP, captured
sources, embeds and links in reports or setup. For global button and preview
URLs use `{{origin}}/` on HTTPS only. Hide patches are cosmetic and cannot
block network requests. Global access never enables Learn automatically.

## Templates

Strings marked *template* may contain `{{...}}` placeholders. There are no
expressions, only these values:

| Placeholder | Value |
|---|---|
| `{{origin}}` | The current site origin, e.g. `https://www.reddit.com` |
| `{{var.NAME}}` | A resolved variable |
| `{{cookie.NAME}}` | A (non-HttpOnly) cookie of the site |
| `{{cursor}}` | Pagination cursor, empty on the first page. Query params that render empty are dropped |
| `{{row.FIELD}}` | The current row (view links only) |

Every URL template must start with `{{origin}}/` or one of the mod's site
origins. Every request is also checked at run time.

## JSON paths

Used to point into responses: `data.children[*].data` (keys, `[*]` = every
element, `[0]` = index), `*` (every value), and `**.key` (the key at any
depth). Wherever a path is accepted, an array of paths is also accepted:
for fields the first non-empty one wins, for `items` the results are unioned.

## Variables

```jsonc
"variables": {
  "username": [                                      // array = try in order
    { "from": "json", "url": "{{origin}}/api/me.json", "path": "data.name" },
    { "from": "input", "label": "Your username" }    // ask the user as a last resort
  ]
}
```

Resolvers: `cookie` (`name`, optional `regex`), `json` (GET `url`, `path`,
optional `regex`), `url` (current page URL, `regex`, optional `exclude`
list), `dom` (`selector`, optional `attr` (default: text), `regex`), `value`
(fixed), `input` (`label`, `placeholder`). A resolver's `selector` is one CSS
selector; for fallbacks give an array of resolvers. With `regex`, the first capture
group is used. A variable may use variables declared before it.

## Sources

### `http`: the extension fetches it, as the user

Runs inside the user's open tab for the site (so the site's own login
applies), GET only, same origin as the page.

```jsonc
"upvoted": {
  "kind": "http",
  "label": "Upvoted",
  "request": {
    "url": "{{origin}}/user/{{var.username}}/upvoted.json",
    "query": { "limit": "100", "after": "{{cursor}}" },
    "headers": { "x-csrf-token": "{{cookie.ct0}}" }      // optional; cookie/host/origin/... are forbidden
  },
  "items": "data.children[*].data",       // path(s) to item objects
  "fields": { "id": "name", "subreddit": "subreddit", "created": "created_utc" },
  "key": "id",                            // de-duplicates
  "where": { "kind": "t3" },              // optional: keep items whose path equals value
  "paginate": { "cursor": "data.after" }, // or { "path": "...", "where": {...}, "pick": "value" }
  "limits": { "maxPages": 10, "maxItems": 2000, "delayMs": 1200 }   // max 50 pages, min 250 ms
}
```

### `captured`: read what the site loads anyway

Nothing is requested. When the site itself loads a matching response while the
user browses, items are extracted and stored on the device. Use this for POST
or GraphQL APIs, other hosts the site talks to, and requests that need
per-request secrets. Tell the user which pages to visit in `setup`.

```jsonc
"likes": {
  "kind": "captured",
  "match": {
    "urlRegex": "/i/api/graphql/[^/]+/Likes(\\?|$)",
    "method": "GET",                       // optional
    "operationName": "FollowedChannels"    // optional, GraphQL POST bodies (batched arrays supported)
  },
  "items": ["**.entries[*].content.itemContent"],
  "where": { "itemType": "TimelineTweet" },
  "fields": { "id": "tweet_results.result.rest_id", "author": ["path.a", "path.b"] },
  "key": "id"                              // required in practice
}
```

### `collected`: rows from a collector

```jsonc
"watch": { "kind": "collected", "collector": "watch" }
```

Each sample becomes a row: the collector's fields plus `ts` (ms) and `seconds`.

A collector alone is not a source. To use what it recorded, add a source like
this one and refer to **the source's id** (`watch`, on the left) in datasets and
widgets, never to the collector's.

## Collectors

For data the site never exposes. Samples the page every `everySeconds`
(10-600) and stores the fields locally.

```jsonc
"collectors": {
  "reading": {
    "label": "Reading time",
    "description": "Shown to the user before install: what is recorded and when.",
    "urlRegex": "^https://news\\.example\\.com/articles/[0-9]+",
    "everySeconds": 30,
    "when": { "visible": true, "mediaPlaying": false, "selectorExists": "article" },
    "fields": {
      "articleId": { "from": "url", "regex": "/articles/([0-9]+)" },
      "section": [{ "from": "dom", "selector": "nav .current-section" }, { "from": "value", "value": "Unknown" }],
      "headline": { "from": "dom", "selector": "article h1" }
    },
    "require": ["articleId"]
  }
}
```

Collector fields may use `url`, `dom` and `value` resolvers only. To read what
this records, also add `"sources": { "reading": { "kind": "collected", "collector": "reading" } }`.

## Datasets

```jsonc
"topUpvoted": {
  "from": "upvoted",                      // a source or dataset id, or several (concatenated, adds `_source`)
  "pipeline": [
    { "op": "groupBy", "by": "subreddit", "agg": { "upvotes": { "fn": "count" } } },
    { "op": "sort", "by": "upvotes", "dir": "desc" },
    { "op": "limit", "n": 15 }
  ]
}
```

| op | fields |
|---|---|
| `filter` | `where`: `{ field, eq, ne, in, exists, gt, gte, lt, lte, contains }` or an array (AND) |
| `derive` | `field`, `of`, `fn`: `month` `date` `year` `weekday` `weekdayNum` `hour` `ageDays` (from epoch s/ms or date strings), `lower` `upper` `length` `bool` |
| `groupBy` | `by` (field or up to 4), `agg`: `{ name: { fn: count } }` or `{ fn: sum/min/max/avg/countDistinct/first, field }` |
| `sort` | `by`, `dir` (`asc`/`desc`, nulls last) |
| `limit` | `n` |
| `antiJoin` | `dataset`, `on`, `otherOn`: keep rows whose key is not in the other dataset |
| `select` | `fields` |
| `dedupe` | `by` (one field) |

## View

```jsonc
"view": {
  "title": "Optional heading",
  "sections": [
    { "title": "Optional", "widgets": [ ... ] }
  ]
}
```

| widget | fields |
|---|---|
| `kpis` | `items`: `[{ label, dataset, value: <agg>, format }]` (1-8) |
| `bar` | `title`, `dataset`, `label`, `value`, `format`, `link` (template using `{{row.x}}`), `empty` |
| `columns` | `title`, `dataset`, `label`, `value`, `format`, `labelFormat`, `empty` (vertical bars, for time series) |
| `table` | `title`, `dataset`, `columns: [{ field, label, format, link }]`, `limit`, `empty` |
| `text` | `text` |

`title` is required for `bar`, `columns` and `table`. `empty`, `format`, `link` and
`limit` are optional.

Formats: `number`, `duration` (seconds), `date`, `datetime`, `month` (`YYYY-MM`),
`percent` (0-1), `text`. Links must stay on the mod's sites.

Any widget may have an `id` (e.g. `"id": "topChannels"`) so add-ons can replace it.

## Patches: changing the site's page

Three declarative kinds (plus opt-in scripts, below), applied while the user browses the site. Selectors are CSS
selectors; give an array to try several (first match wins). Prefer stable
attributes (`data-*`, `aria-label`, ids) over generated class names. The
extension re-applies patches when the page changes, and asks the user to choose
when two mods change the same element.

A hover preview may specify `mountIn`, a CSS selector for the site's visible hover card. The player appears inside that card and accepts pointer input. If the site does not show the card, the preview uses its configured placement.

```jsonc
"patches": {
  "preview": {
    "type": "hoverPreview",
    "label": "Video preview when you hover a sidebar channel",   // shown before install
    "urlRegex": "^https://www\\.example\\.tv/",                  // optional: only on these pages
    "target": ["a.sidebar-channel", "a[data-test='channel-link']"],
    "params": { "channel": { "from": "attr", "attr": "href", "regex": "^/([a-z0-9_]+)$" } },
    "content": {
      "kind": "embed",                                           // or "image"
      "url": "https://player.example.tv/?channel={{param.channel}}&parent={{host}}&muted=true",
      "width": 320, "height": 180
    },
    "delayMs": 400,
    "placement": "right-below"                                   // right | right-below | below
  },
  "shareButton": {
    "type": "button",
    "label": "Clip button next to Follow",
    "anchor": { "selector": "[data-a-target='follow-button']", "up": 1, "position": "before" },
    "text": "Clip",
    "title": "Clip this stream",
    "icon": "clip",                                              // clip star eye link bolt bell
    "look": { "copyFrom": ["[data-a-target='follow-button']"] }, // copies the site's own button
    "action": {
      "kind": "click",                                           // press an existing control
      "selector": ["[data-a-target='player-clip-button']"],
      "missing": "Shown when the control isn't on the page"
    }
  },
  "noPromos": { "type": "hide", "label": "Hide promoted posts", "target": "[data-promoted='true']" }
}
```

- `{ "type": "listen", "label": "…" }` adds the built-in live fact-check (a
  Listen button on videos). It has no other options: the user's settings decide
  what is found, which model is used and where it shows. Only use it when the
  user asks for live transcription or fact-checking of videos.
- `params` read values from the hovered element: `attr` (attribute, optional
  `selector` inside it, `regex`) or `text`. Use them in `content.url` as
  `{{param.NAME}}`; `{{host}}` is the page's host name and `{{origin}}` its origin.
- `content.url` must start with `{{origin}}/`, one of the mod's sites, or an
  origin listed in `embeds`.
- Button actions: `click` (press an existing element of the page) or
  `open` (`url` on the mod's sites, optional `newTab`).
- `anchor.up` climbs to the n-th parent before inserting; `position` is
  `before`, `after`, `prepend` or `append`.

### Scripts: the last resort

A `script` patch runs JavaScript on the mod's sites. **Use one only when no
declarative patch, source or collector can do the job**, and keep it small.
It runs only if the user turned on "Allow mods that run code" (plus the
browser's "Allow User Scripts" switch) and approved this exact code when
installing; any change to the code needs their approval again. The gallery
marks such mods "Runs code", and many users will never turn this on, so a mod
that can work without a script should.

```jsonc
"patches": {
  "uptimeTitle": {
    "type": "script",
    "label": "Stream uptime in the tab title",
    "urlRegex": "^https://www\\.example\\.tv/",  // optional; checked once, when the page loads
    "world": "isolated",                          // default; "page" runs with the page's own JavaScript
    "runAt": "idle",                              // "start" | "end" | "idle" (default)
    "code": "const tick = () => { /* … */ };\nsetInterval(tick, 1000);"
  }
}
```

- `code` is plain JavaScript (max 100 000 characters), wrapped in a function:
  `return` ends it, errors are logged with the mod's name, and a frozen
  `sitemod` object holds `{ mod, patch, label }`.
- `"isolated"` scripts see and change the page's DOM but not its JavaScript
  variables, and each mod has its own world. Use `"page"` only to reach the
  site's own objects.
- No extension APIs: use `localStorage` for small state and `fetch` like the
  page would. Sites are single-page apps; watch `location.href` (or a
  `MutationObserver`) to follow navigation instead of relying on `urlRegex`.
- `test_mod` doesn't run scripts; it only reports them.

## Add-ons

A mod with `"extends": "<mod id>"` builds on that installed mod instead of
copying it. It may use the base mod's sources, datasets and variables by id,
add its own (with new ids), add report sections (shown below the base
report), and replace or hide base widgets by their `id`:

```jsonc
{
  "id": "twitch-watch-extras",
  "extends": "twitch-watch-insights",
  "sites": ["https://www.twitch.tv/*"],        // must be among the base mod's sites
  "datasets": { "topTitles": { "from": "watch", "pipeline": [ ... ] } },
  "overrides": [
    { "widget": "topChannels", "with": { "type": "table", ... } },   // replace
    { "widget": "summary", "with": null }                            // hide
  ],
  "view": { "sections": [{ "title": "Details", "widgets": [ ... ] }] }
}
```

If two add-ons override the same widget, the user picks which one wins.
