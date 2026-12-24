---
name: page-remix-mods
description: Create or change mods for the Page Remix browser extension (sitemod/1 JSON files, *.sitemod.json) - reports about how someone uses a website, hidden clutter, hover previews, extra buttons. Use when the user asks for a Page Remix mod, a site mod, or edits a .sitemod.json file, so the mod is valid and looks like the others in the extension.
---

# Page Remix mods

A mod is one JSON file that the Page Remix extension interprets. It adds a page
with a report to the extension's side panel, changes a website, or both.

Read these before writing one:

- [references/mod-format.md](references/mod-format.md): every field, and what is allowed
- [references/mod-design.md](references/mod-design.md): how a mod's name, icon and page should
  look, so it matches the other mods

## Steps

1. Settle what the user wants to see or change, and on which site. Ask one short
   question if it isn't clear.
2. Look at the real site or the user's examples for endpoints, selectors and URLs.
   Never invent them. Prefer `data-*`, `aria-label` and ids over generated class names.
3. Write `<id>.sitemod.json`. Follow the design guide by default; if the user wants
   something else, do that. What the mod changes on the website is up to the user and you.
4. Check it. In a clone of the Page Remix repository:
   `npm run validate -- path/to/<id>.sitemod.json`. `FAIL` lines must be fixed. `look:`
   lines are advice from the design guide. Without the repository, the extension
   checks the file when it is imported and lists what is wrong.
5. Tell the user how to install it: Page Remix, then **Import**, then pick the file.
   Say which site access it will ask for.

## Rules

- No values that identify the user (names, ids, emails, tokens) in a mod.
- Exact sites by default. `"*://*/*"` only when the user wants every website.
- A `script` patch only when nothing declarative can do it: short, readable, no
  requests to other origins, nothing that reads passwords or cookies.
- To change an existing mod, keep its `id` and raise its `version`.
