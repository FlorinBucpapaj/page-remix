# Community registry

How people share mods with everyone, without a server: the registry is a Git
repository (this folder, until it gets its own repo).

## Sharing with one person

In a report, press **Share**:

- **Share code**: a compact string (`sitemod1.…`) you can paste in a chat. The
  other person pastes it in **Import**.
- **Download file**: a `.sitemod.json` file. They open it in **Import**.

Either way, only the mod definition travels: never your data, the values you
typed (like a username), or anything the mod collected. Before installing, the
other person sees exactly what the mod can access and its **fingerprint**.
If both of you see the same fingerprint, the mod wasn't changed on the way.

## Publishing for everyone

1. Add your file to `registry/mods/<id>.sitemod.json`.
2. Run `npm run validate -- registry/mods --index registry/index.json`.
3. Open a pull request.

CI runs the same validator the extension uses. It also checks that add-ons fit
the mod they extend, and lists pairs of mods that look alike
(`similar a ~ b (35%)`). Reviewers check:

- The mod does what its description says, and nothing more.
- Collectors have honest descriptions (they are shown to users before install).
- `captured` sources are preferred over `http` sources for sites that dislike
  automated requests, and `http` sources have modest limits.
- No user-identifying values (ids, usernames) are written into the mod.
- It isn't a duplicate. A mod that improves an existing one should be an
  update to it, or an add-on (`extends`).
- Page changes: a button with a `click` action presses what its label says,
  and `embeds` lists only origins the mod needs.
- Tags describe what the mod does, so people can find it.

Declarative mods can't contain code, and the extension blocks requests to
anything but a mod's own sites at run time, even for mods that skip review.
Review mainly protects against mods that are misleading or wasteful.

### Mods that run code

A mod with a `script` patch runs JavaScript, which the rules above can't
contain. The validator prints `REVIEW: runs code` for it and the index marks it
`"runsCode": true`. Such a pull request is never merged on a green check alone.
A maintainer reads every line and checks that:

- a declarative patch couldn't do the same job,
- the code does only what the label and description say,
- it sends nothing anywhere (no `fetch`/`XMLHttpRequest`/`WebSocket`/`sendBeacon`
  to other origins, no new `<script>`, `<iframe>` or `<img>` pointing elsewhere),
- it doesn't read cookies, passwords, form fields or storage it doesn't need,
- there's no `eval`, `new Function`, string `setTimeout`, minified or encoded code,
- it uses `"world": "page"` only when it really needs the site's own objects.

Every update gets the same review: the extension shows users a diff of
changed code and asks for their approval again.

## Index format

`index.json` lists every mod with its fingerprint, so the extension's gallery
can show and verify them:

```json
{ "format": "sitemod-registry/1", "mods": [{ "id": "...", "name": "...", "version": "0.1.0", "tags": ["..."], "extends": null, "sites": ["https://..."], "file": "mods/....sitemod.json", "fingerprint": "abcd-...", "runsCode": false }] }
```
