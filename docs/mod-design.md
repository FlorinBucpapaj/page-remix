# How a mod looks in Page Remix

This is about what the extension shows: the mod's card in lists, its install
screen and its page in the side panel. The extension draws all of it, so every
mod gets the same cards, headings, colours and spacing without any styling. What
makes a mod look like it belongs is what you put in, so follow this by default.
**If the user asks for something else, do what they ask.**

What a mod changes on the website itself is not covered here: that is up to the
user and you.

## Name, description, icon

- `name`: `Site: what it does`, sentence case, under 60 characters
  ("Reddit: where your attention goes"). Global mods leave out the site
  ("Total watch time"). No version, no emoji, no "mod" or "tool".
- `description`: one or two sentences on what the user gets, then anything they
  should know: what is recorded, what is sent elsewhere, what it can't do.
- `icon`: always set one, by what the mod is for:

| `icon` | For |
|---|---|
| `chart` | statistics and reports |
| `clock` | time spent, history, logs |
| `eye` | hiding, or showing, parts of a page |
| `play` | video and previews |
| `bolt` | something that acts or runs live |
| `layers` | details added to another mod (add-ons) |
| `star` | favourites and followed things |
| `globe` | all websites |
| `link` `pin` `pencil` `grid` | links, saved things, editing, layouts |

## The page

Only add a page when there is something to show:

- A mod that only changes a website has no `view`. Page Remix lists its changes.
- For one useful chart or table, one section is enough.
- An add-on only brings its own widgets.
- Never collect data or make up statistics just to fill a page.

The panel is about 380 px wide. Someone should get the answer at a glance, then
read on if they want to. A report with several parts goes like this:

1. `view.title` says what the page answers: "What you read on Wikipedia".
2. The first section has no title and holds one `kpis` widget with the key
   numbers, drawn as tiles. Prefer 2 or 3, which fit in one row. Up to 5 can wrap.
3. Then 1 to 4 sections, each a heading with one card under it. Give each a
   `title` of 1 to 4 words ("Most watched", "When you watch") and 1 to 3 widgets.
   The most useful section comes first.
4. Limits and caveats go into one `text` widget at the end, in a sentence or two.

| To show | Use |
|---|---|
| a total, an average, "counting since" | `kpis` |
| a ranking | `bar`, sorted, with a `limit` of 8 to 15 in the dataset |
| change over time, or by hour or weekday | `columns`, at most about 30, with a `labelFormat` that gives short labels |
| several facts per item | `table`, at most 4 columns, `limit` 25 or less |

## Words

- Short, plain and in sentence case. Talk to the user as "you".
- KPI labels: 1 to 4 words, with the period when there is one ("Last 30 days").
- Every `bar`, `columns` and `table` needs a `title` that says what is counted
  ("Channels by watch time"), in other words than the section's title.
- Give every `bar`, `columns` and `table` an `empty` text that says how to fill
  it: "Open a few threads and come back."
- Table headings: one word if possible.
- `setup` steps: one action each, starting with a verb.
- Patch `label`s are listed on the mod's page and before installing. Say what
  changes: "Hide sponsored results", "Clip button next to Follow".
- Set `format` for every number that isn't a plain count: `duration` (expects
  seconds), `percent` (expects a fraction, 0.42 for 42%), `date`. Number columns in
  a `table` need `"format": "number"`, or they line up on the left.

## A page that follows this

`reads` is a source, the others are datasets made from it:

```jsonc
"icon": "chart",
"view": {
  "title": "What you read on Example",
  "sections": [
    { "widgets": [{ "type": "kpis", "items": [
      { "label": "Reading time", "dataset": "reads", "value": { "fn": "sum", "field": "seconds" }, "format": "duration" },
      { "label": "Articles", "dataset": "byArticle", "value": { "fn": "count" } },
      { "label": "Counting since", "dataset": "reads", "value": { "fn": "min", "field": "ts" }, "format": "date" }
    ] }] },
    { "title": "Most read", "widgets": [
      { "type": "bar", "title": "Topics by reading time", "dataset": "topTopics", "label": "topic", "value": "seconds", "format": "duration", "empty": "Read a few articles and come back." }
    ] },
    { "title": "When you read", "widgets": [
      { "type": "columns", "title": "Per day, last 30 days", "dataset": "perDay", "label": "day", "value": "seconds", "format": "duration", "labelFormat": "date", "empty": "Your first day shows up here tomorrow." },
      { "type": "text", "text": "Only time in visible tabs on this computer is counted." }
    ] }
  ]
}
```
