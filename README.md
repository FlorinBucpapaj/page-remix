# Page Remix

A Chrome extension for building your own reports and page changes on top of
the websites you use, keeping them, and sharing them. An AI agent helps
*build* a mod. Running it needs no AI, no account and no server: everything
stays in your browser.

**[▶ Watch the full Page Remix demo (1:23 · 1080p)](https://florinbucpapaj.github.io/page-remix/#demo)**

[![Turning on Page Remix hides the Shorts shelf in YouTube search results. Watch the full demo.](store/video/demo-preview.gif)](https://florinbucpapaj.github.io/page-remix/#demo)

**Free and open source, with no ads and no tracking.** If you find it useful, you can
[♥ sponsor its development](https://github.com/sponsors/FlorinBucpapaj), once or monthly.

Prototype status (December 2026): starter mods for Twitch, YouTube, Google Search, Amazon, LinkedIn, Wikipedia, GitHub, Hacker News, Reddit, X and Kick;
page changes (hover previews, added buttons, hidden elements); add-ons;
conflict choices; gallery search; sharing with a permission preview; a "Learn"
recorder with automatic limits; and an **Ask AI** chat in the side panel that
uses your Codex (ChatGPT plan) or Claude Code login through a small companion
app.

## Try it

```bash
npm install
npm run build
npm run companion:install   # optional, for Ask AI, voice input and Windows memory readings
```

Then in Chrome or Edge: open `chrome://extensions`, turn on **Developer mode**,
click **Load unpacked**, and pick `.output/chrome-mv3`. Click the toolbar icon
to open the side panel.

Settings → Resource use and the pinned memory meter automatically prefer Chrome's
process feed, then the Windows companion, then JS heap. Windows memory monitoring
works without an AI account. Older standalone companions need a one-time update
for automatic process detection. See [resource measurements](docs/resource-estimates.md).

### Sharing with someone who doesn't have the code

```bash
npm run zip                 # the extension, for Load unpacked
npm run companion:package   # dist/companion/PageRemixCompanion.exe (on Linux: PageRemixCompanion)
```

They unzip the extension and load it as above. For the optional companion they double-click
`PageRemixCompanion.exe`. It has Node built in (and the voice input engines, which
make it about 170 MB), installs for their user only (no
admin rights) to `%LOCALAPPDATA%\PageRemix\Companion` (and removes an older
`%LOCALAPPDATA%\SiteMods` install), registers itself with
Chrome, Edge and Brave, and checks for a logged-in Codex or Claude Code. They
can remove it from Settings → Apps. The [releases page](https://github.com/FlorinBucpapaj/page-remix/releases/latest)
has it ready-made. For Ask AI they need one of those CLIs, logged
in with their own account. The exe isn't code-signed yet (see
[Code signing](#code-signing-and-verifying-downloads)), so Windows SmartScreen
asks once (More info → Run anyway). Email services block `.exe` attachments, so
share it through a file link.

**Linux (x64):** the releases page has `PageRemixCompanion-linux-x64.tar.gz`. In a terminal:

```bash
tar -xzf PageRemixCompanion-linux-x64.tar.gz && ./PageRemixCompanion
```

It installs to `~/.local/share/page-remix/companion`, without root, and registers
itself with Chrome, Edge, Brave and Chromium. Remove it with
`~/.local/share/page-remix/companion/PageRemixCompanion --uninstall`. To find
`claude` and `codex` when the browser was started from the desktop, it asks your
login shell for its `PATH` (`companion/shell-path.mjs`), so installs through nvm
work. Memory, CPU and GPU readings of the companion are Windows only. Browsers
installed as a Snap or Flatpak are sandboxed and may not be able to start it.
There is no macOS release.

The browsers allow only the extension ids listed in `EXTENSION_IDS`
(`companion/register.mjs`): the unpacked build and the Chrome Web Store. Add the
Edge Add-ons id there once it's assigned, then rebuild. It registers under the old
name `dev.sitemods.companion` too, because extension 0.2.0 only asks for that one. Installing the exe replaces a dev
`companion:install` on the same computer. Run that again to switch back.

| Starter mod | How it works | Notes |
|---|---|---|
| **Twitch: what you actually watch** | A *collector* counts time while a stream plays (Twitch doesn't expose watch history) | Fills in as you watch. Verified live. |
| **Twitch watch insights: details** | *Add-on* for the mod above: replaces its channel list with a table, adds titles and late-night sections | Verified live. |
| **Twitch: live previews and a Clip button** | *Patches*: a muted live player when you hover a sidebar channel; a Clip button left of Follow that presses Twitch's own clip control | Verified live. Logged out, the Clip button explains that Twitch needs a login. |
| **Twitch: sidebar thumbnails** | *Patch*: a still thumbnail on hover | Overlaps the previous mod on purpose, to show conflict choices. |
| **YouTube: videos vs Shorts, and who you watch** | Two *collectors*: time while a video plays on a watch page (channel, title) and while a Short plays | Fills in as you watch. Video counting verified live; Shorts counting uses the same mechanism, not yet watched live. |
| **YouTube: hide Shorts and end-screen cards** | *Hide patches*: Shorts shelves on home, subscriptions and search, the Shorts menu link, end-screen cards | Each part can be turned off. Search shelves verified live. The menu link is matched by its English label. |
| **YouTube: focus mode** | *Hide patches*: home feed, recommendations beside a video, comments, end-of-video grid | Verified live (home feed, recommendations, comments). Doesn't stop autoplay. |
| **Google Search: hide AI Overviews and ads** | *Hide patches* for the AI Overview box, the AI Mode tab and ad containers; a *button* that presses Google's own Web filter | www.google.com only. AI Overview and AI Mode hiding checked on a live results page. Ads and the Web-only button not seen live (no ads were served to the test browser, and Google shows automated browsers a captcha). |
| **Amazon: hide sponsored results and ad carousels** | *Hide patches* on Amazon's ad markup (not the word "Sponsored") in search and on product pages | amazon.com. Verified live on three searches and two product pages. |
| **Amazon: price log for products you view** | A *collector* saves ASIN, title and shown price while a product page is visible | Report: latest, lowest and highest price, and changes between visits. Verified live. |
| **LinkedIn: hide promoted posts, ads and upsells** | *Hide patches* on LinkedIn's ad markup | Feed needs login: selectors come from public filter lists and weren't checked on a signed-in feed. |
| **LinkedIn: jobs you looked at** | A *collector* logs job postings you open (title, company, location, time) | Verified on public job pages. The signed-in job view may leave titles blank. |
| **Wikipedia: what you read** | A *collector* counts time while an English Wikipedia article is the visible tab | Verified live. |
| **GitHub: repos you spend time in** | A *collector* counts time per repo and section (code, issues, pull, actions) from the page address | Verified live. |
| **GitHub: hide bot comments in issues and pull requests** | *Hide patches* on comments and events by GitHub Apps (`/apps/` author links) | Verified live on a PR and an issue, logged out. PR review threads not seen. |
| **Hacker News: threads and sites you spend time on** | A *collector* counts time in threads (by story and linked site) and on story lists | Verified live. |
| **Hacker News: skip paywalls and job ads, peek at comments** | *Hide patches* for 14 mostly paywalled news sites and YC job ads; a *hover preview* of a thread on "comments" links | Verified live, logged out. |
| **Google Search: hide People also ask, videos and related searches** | *Hide patches*, one per block | Selectors checked on a live results page; not run in the extension (Google captcha). |
| **Google Search: one-click recent results** | *Buttons* that press Google's own "Past week" / "Past year" filters | Checked in a live page; not run in the extension (Google captcha). |
| **YouTube: trim the side menu and video buttons** | *Hide patches* for Explore, other-apps links, the menu footer, Download/Clip/Thanks | Verified live, logged out. Signed-in menu sections matched by link address, unverified. |
| **Amazon: price history chart on hover** | *Hover preview* of the camelcamelcamel.com chart for the product | Sends the product ID to camelcamelcamel.com on hover (listed at install). Verified on search results. |
| **Hacker News: read without comments** | *Hide patches* for comment threads and counts | Verified live. |
| **Reddit: where your attention goes** | *http* sources: your upvoted/saved/comments/posts/subscriptions `.json` listings, fetched as you | Needs you to be logged in (Reddit answers 403 to logged-out `.json` requests). Not yet verified with a logged-in account. |
| **X: who you engage with** | *captured* sources: reads the responses X already loads while you scroll Likes, Bookmarks and Home. Makes **no** extra requests | Needs login. Tested against sample responses only. |
| **Kick: followed channels and chat** | *captured* sources: your followed channels' live status, and counts of the chat messages you send | Generated by Codex from a recording, then reviewed. Not verified live (needs login). |

## Global mods

Fresh installs include all bundled global mods, paused by default. Turn them on
under **This site → All websites** and allow access to all websites when prompted.
Enable **Total watch time** to use its **Watch time by website** add-on.
Reload existing pages to apply changes. New HTTP and HTTPS pages pick them up
automatically wherever the browser allows extensions. You can revoke access in
Settings or reinstall removed mods from **Gallery → Global**.

- **Total watch time** estimates video playback on visible pages every 10 seconds.
  Autoplay counts. Videos inside frames are excluded. Multiple visible windows
  can contribute simultaneously. The local report stores hostnames and times.
- **Watch time by website** adds a breakdown to that report using the same history.
- **Hide ads and newsletter pop-ups** hides matching page elements. It leaves
  network requests and new windows alone.
- **Live fact-check** listens to a video and shows the claims and questions in it.
  See below.

### Live fact-check

Move the pointer over a video and click **Listen**. Claims and questions from what
is said appear as cards over the video: **Fact-check** or **Answer** sends one to
your Claude or ChatGPT login (with web search), and the verdict, a short answer and
a source come back. Each video has its own session, so two streams never mix. The
side panel lists everything heard in the tab and has the settings: start by itself
(everywhere or per site), which model finds and which one answers, automatic
answers with an hourly limit, and where and how long cards show (10 seconds unless
changed; hover over the countdown on a card to pin it).

A check sends the claim, up to 10 sentences before and after it (as of the moment
you click), today's date and the video's title, channel and category. **Send a
picture** adds the video as it looked when the words were said: never (default),
only for words like "this one here", or always. It costs about 1,000 to 2,500 tokens.

Claude Haiku checks and answers by default. On 8 claims with web search it was as
accurate as GPT-6 Luna and faster: a median of 9 seconds against 14.

When a check fails, the card says why (signed out, plan limit reached, no
connection, ...) and stays until you try again or dismiss it. If the model refuses
or its reply can't be read, it is asked once more with swearing masked. Swearing is
not masked before that: in 28 test checks with ordinary, crude and hateful wording,
Haiku and Luna gave a usable reply every time.

Settings → Resource use includes listening: what the companion uses for it (CPU,
RAM and GPU, on Windows), the script in each tab, and the AI calls and tokens for
finding and checking.

How it works: `src/entrypoints/listen.ts` reads the video's sound (also when it's
muted), the companion cuts it at pauses and transcribes it with the voice input
model (`companion/speech-worker.mjs`), and a detector picks from the sentences
(`companion/listen.mjs`). The sound stays on the computer and nothing is saved to
disk.

The detectors, measured on 240 sentences from four videos and a script that were
labelled before any model saw them (55 claims, 10 questions). Cutoffs were chosen on
a different set of 308 sentences. Treat differences of a few points as noise:

| Detector | Picks that were right | Claims found | Time | Transcript goes to |
|---|---|---|---|---|
| TypeSafe Jev 1.16 | 94% | 91% | 0.6 s a batch | TypeSafe, your API key |
| Local decision model (d3-mini 4B) | 98% | 89% | 0.3 s a sentence | nobody |
| Claude Haiku 5.5 | 94% | 80% | 1.6 s a batch | Anthropic, your plan |
| Local small claim model | 87% | 82% | 20 ms a sentence | nobody |

GPT-6 Luna scored like Haiku on the first set but took 8.5 s a batch.

Sixteen open decision models that llama.cpp can serve were compared for the local
option. d3-flash 9B (98%, 85%) and Nemotron 3.5 Decision 8B (96%, 85%) were about as
good as d3-mini but larger and slower; models under 1 GB were much worse. They are
asked one question per sentence (`decisionRequest`): the three-question version that
suits Jev made them worse.

**Local models are not downloaded automatically.** The decision model needs a
[llama.cpp](https://github.com/ggml-org/llama.cpp/releases) build in
`~/.page-remix/decision/llama` and one GGUF file next to it in
`~/.page-remix/decision`, for example Q4_K_M from
[ggml-org/vllm-d3-mini-GGUF](https://huggingface.co/ggml-org/vllm-d3-mini-GGUF)
(Apache-2.0). The companion starts it only while videos are being listened to, on a
random port that only this computer can reach and that needs a random key. The small
claim model is [mdeberta-v3-base_claim-detection](https://huggingface.co/Nithiwat/mdeberta-v3-base_claim-detection)
(MIT) converted to int8 ONNX: `claims.int8.onnx` and `tokenizer.json` in
`~/.page-remix/speech/claims`.

A decision model that llama-server can't serve by itself can run in a worker of your own:
describe it in `~/.page-remix/decision/worker.json` (format and protocol: top of
`companion/decision.mjs`). It is used instead of the GGUF while its files exist. With
`"preferred": true` it also finds the claims until you pick a detector in the panel; your
pick always wins. `"claimCutoff"` replaces the cutoff chosen for d3-mini. Delete the file
to go back.

Every question costs the local decision model a full pass over the transcript part, so the
companion asks only what it needs: nothing about claims or questions while they are turned
off, and one question for a sentence that was said more than once in a batch (exactly the
same text). The model still reads every sentence in order, and nothing is remembered between
batches. While both kinds are off it isn't loaded or asked at all. What you turn on while it
answers is asked about the same sentences too.
`node scripts/benchmark-decision-calls.mjs [other companion folder]` counts the questions
with a stand-in model, before and after a change.

Limits: English only (other languages are noticed and skipped). Copy-protected
videos and videos a site loads from another domain without permission can't be
heard. If only the bare video element is fullscreen, cards show but can't be
clicked; YouTube and Twitch are fine. Test: `npm run build:e2e`, then
`node scripts/listen.e2e.mjs`.

## Ask AI

Open **Ask AI** in the side panel and tell it what you want: something to do
on the page ("open the top stream in Just Chatting"), a question, a report, or
a page change. Mods it proposes go through the normal install preview, and
nothing is installed without your click. If a proposal fails validation, "Ask
AI to fix it" sends the errors back.

The composer works like a coding-agent chat:

- **Model picker**: choose the agent (Codex or Claude Code), the model, the
  reasoning level and, where the model offers it, Fast. Codex's list comes
  from `codex debug models`, so it shows what your plan can use.
- **Images**: attach with the paperclip, paste, drag and drop, or the camera
  (a screenshot of the tab). Chrome only allows extension screenshots with its
  "all sites" permission, so Page Remix asks for it the first time.
- **Permission mode**: *Ask first* (the default: reads freely, and each click,
  typing or navigation waits for Allow / Allow all in this chat / Deny),
  *Auto*, *Read only*, or *Chat only*.

The agent works in your tab with browser tools: `page_snapshot` (interactive
elements with refs), `screenshot`, `read_text`, `scroll`, `hover`, `wait`,
`list_tabs`, `click`, `type`, `press_key`, `select_option`, `navigate`,
`open_tab` and `switch_tab` (`src/lib/agentTools.ts`). They run in the page's
isolated world with synthetic events, never read form values or cookies, and
refuse password fields. A site you haven't given Page Remix access to shows an
"Allow access" card first.

To build mods it also has three data tools, all read-only (they work in *Read
only* mode and never ask for approval):

- `network_log`: the JSON responses the site loads, grouped by endpoint, and
  any one of them in detail. It shows responses seen in the tab while the agent
  works, plus your Learn recording. During a reply, the side panel adds the
  Learn recorder to the tab the agent is working in, and adds it again after
  each navigation. Responses stay in the panel's memory and are never stored.
  The agent gets them redacted, like an export: no secret header values, and
  no tokens or emails.
- `fetch_json`: a GET request on the tab's own site, as you, the way a mod's
  `http` source would make it. It is limited to the same origin and to one
  request every 0.5 s.
- `test_mod`: a dry run of a complete mod (`src/lib/modTest.ts`). It validates
  the mod, then resolves variables (values shown masked) and fetches `http`
  sources (2 pages each by default). It also matches `captured` sources against
  the network log, reads collectors once, evaluates datasets and widgets, and
  counts the elements each page change would touch. Nothing is installed or
  saved. The agent is told to test every mod before proposing it.

### Voice input

A mic button in Ask AI, and in text boxes on every site once you turn it on under
**This site → All websites** (or Settings → Voice input). Click it or press
Ctrl+Shift+D (hold to talk, or tap to start and stop); Esc discards.
It works like T3 Code's voice input, with local models:
[Parakeet Unified English 0.6B](https://huggingface.co/nvidia/parakeet-unified-en-0.6b)
by NVIDIA (CC BY 4.0) with [Silero VAD](https://github.com/snakers4/silero-vad)
(MIT), both converted by [handy-computer](https://huggingface.co/handy-computer),
streamed so words appear as you talk. Settings → Voice input (or Live fact-check's
panel) downloads them once, 733 MB, from Hugging Face to `~/.page-remix/speech`:
fixed versions with checked SHA-256, and an interrupted download continues
(`companion/speech-download.mjs`). If T3 Code already has them in
`~/.t3/userdata/speech`, nothing is downloaded, and T3's small cleanup tagger
also removes filler words, false starts and self-corrections
(`companion/cleanup.mjs`). Without it, a word list removes "um" and "uh". An offscreen page records the microphone, so
the browser asks for it once for the extension, not per site. The companion
runs the models in a separate process (`companion/speech-worker.mjs`) with
`transcribe-cpp` and `onnxruntime-node`; the packaged exe carries them and
unpacks them next to itself on install. Audio is never saved.

Sites can read live text as you dictate, just as they can read typed text.
Esc cannot recall text a site has already received.

### Ask AI and the companion

Ask AI uses the agent CLI you're already logged in to on this computer: `codex`
(your ChatGPT plan) or `claude` (Claude Code). The companion
(`companion/host.mjs`) is a native messaging host: no server and no ports (only the
optional local decision model of Live fact-check uses one, closed to other computers), and
only this extension can start it. It runs the agent in an empty folder: Claude
Code with no built-in tools, Codex in its read-only sandbox. The browser tools
above are served by `companion/mcp.mjs`
over a private local pipe that has a random name and token and lasts for one
reply. Remove it with `npm run companion:uninstall` (or, for the packaged exe,
from Settings → Apps).

The first message of a chat sends: the site address, your installed mods for
the site, the ticked endpoints of your redacted recording, an outline of the
page (no form values), and the mod format. Unpacked builds have a fixed
extension id (set by `key` in `wxt.config.ts`) so the companion can allow
exactly this extension.

## How it works

```
src/core/      pure TypeScript, unit-tested: format, validation, transforms, runner, redaction,
               sharing, add-ons (compose), conflicts, patches, search, AI prompts
src/entrypoints/
  background.ts       stores observed data, registers scripts only on sites that need them, learning limits
  recorder-main.ts    copies JSON responses (learning + captured sources), never changes them
  collector.ts        runs declarative collectors (e.g. Twitch watch time)
  patcher.ts          applies page changes and reports conflicts
  sidepanel/          the UI: reports, Ask AI, gallery, import, learn
mods/          starter mods (*.sitemod.json)
docs/          mod-format.md: the format reference (also given to the AI)
               mod-design.md: how a mod looks in the extension (also given to the AI)
skills/        page-remix-mods: both guides as a skill for Claude Code and Codex
companion/     native messaging host for Ask AI, and its installer
scripts/       learn.ts (recording → mod), validate-mods.ts, e2e.ts, make-icons.ts
```

A **mod** is a JSON document with no code: *sources* (where data comes from),
*datasets* (transform pipelines), a *view* (KPIs, bars, columns, tables) and
*patches* (changes to the site's page). The exception is the opt-in `script`
patch (see the safety model below). See [docs/mod-format.md](docs/mod-format.md).

Every mod's page in the side panel is drawn from the same parts (`Section.tsx`,
`ReportView.tsx`), and [docs/mod-design.md](docs/mod-design.md) says how to choose a
name, icon, sections and words so a new mod looks like the others. Ask AI gets this
guide with every new chat, and `test_mod` and `npm run validate` point out what
doesn't follow it. It is advice: the user's wishes come first, and what a mod
changes on the website is free. The colours are in `src/kit/theme.css`.

To make mods with Claude Code or Codex outside the extension, copy
`skills/page-remix-mods` into `~/.claude/skills` or `~/.codex/skills`. After editing
one of the two guides, run `node scripts/sync-skill.mjs`.

### Add-ons and conflicts

A mod with `"extends": "<mod id>"` is an **add-on**: it uses the base mod's
data, adds sections to its report, and can replace or hide its widgets. When
two add-ons replace the same widget, or two mods change the same element of a
page, the side panel asks which change to keep, like a merge conflict. Until
you choose, the mod installed first wins. Page conflicts are found at run time
by checking which elements each patch touches, so they're caught even when two
mods use different selectors. Two added buttons can also be kept side by side.

### Finding mods

The gallery has keyword search (BM25 over names, descriptions, tags, sites and
report titles; offline) with a "this site only" filter. Below the built-in mods,
its **Community library** section lists mods from the public
[mod library](https://github.com/FlorinBucpapaj/page-remix-mods) with the same
search. Ask AI is told which mods already exist, so it points you to them
instead of rebuilding them. The library's CI flags mods that look alike, so
reviewers can catch duplicates. Embeddings could be added later for queries that use different
words; at a few thousand mods, keyword search plus tags covers most of it.

### Privacy and safety model

- **No site access at install.** Access is requested per site for ordinary mods
  and Learn, or across HTTP and HTTPS websites for global mods.
- **Requests run in your own tab**, so the site's login applies. The extension
  never sees or stores passwords, cookies or tokens.
- **Mods can't run code**, unless you opt in. They are data, checked by a
  validator. Every request is checked again at run time and blocked unless it
  goes to the mod's own sites. GET only. No cookie or origin headers.
- **Mods that run code are opt-in, twice.** A `script` patch runs JavaScript
  only if you turn on Settings → *Mods that run code* **and** the browser's own
  *Allow User Scripts* switch for the extension. Each mod's code is shown before
  install and needs your OK, and an update that changes it shows a diff and asks
  again. Only the exact code you approved is registered (by hash), through
  `chrome.userScripts` on the mod's own sites, in a separate world per mod;
  the extension never evals anything. Such mods carry a "Runs code" badge, and
  the library never merges them without a person reading the code. The
  Gallery never downloads them: it links to their code on GitHub, and you
  import the file yourself if you trust it.
- **Page changes are limited** to hover previews, added buttons (which press an
  existing control or open a page of the site) and hiding elements. Embedded
  content may only come from origins the mod lists in `embeds`, shown before
  install.
- **Data stays on the device** (IndexedDB). Sharing a mod never includes data.
- **The community library is read-only.** The Gallery downloads the library's
  `index.json` (cached for a day, **Refresh** to reload) and, when you pick a
  mod, its file: plain GET requests to `florinbucpapaj.github.io` without
  cookies or a referrer, allowed by GitHub Pages' CORS headers, so no extra
  permission is needed. Nothing is sent. A file is installed only if it matches
  the fingerprint in the index, passes the validator and contains no code, and
  you still see the usual install preview.
- **Learn is opt-in per site**, shows a `REC` badge, never stores cookies or
  secret header values, and deletes recordings after 7 days. It **stops by
  itself** after 30 minutes, 2,000 responses or 50 MB, with a notification and
  a note in the Learn tab. Bot checks (`/cdn-cgi/…`) are never recorded.
- **Exports and AI prompts include only "data" endpoints by default.** Things
  you did (sending a message: POSTs that aren't GraphQL queries, GraphQL
  mutations) and other companies' services are listed but unticked. Exports
  redact emails, tokens and sensitive fields, and truncate long values.

## Build a mod for a new site

1. Open the site, go to **Learn**, switch it on, reload, and use the pages
   that show the data you care about.
2. Open **Ask AI** and describe what you want.

Without the companion: click **Export for AI**, run
`npm run learn -- recording.json --goal "what you want to see"` (add
`--agent claude` to use Claude Code), and import the generated
`learn-out/*.sitemod.json` in **Import**.

## Share

**Share** in a report gives you a share code (`sitemod1.…`) or a file. Others
paste or open it in **Import**, and see what it can access and its fingerprint
before installing.

To publish for everyone, press **Submit to the library**. It opens GitHub's
"new file" page in the public
[mod library](https://github.com/FlorinBucpapaj/page-remix-mods) with the mod
filled in (very long mods are downloaded and GitHub's upload page opens
instead; mods the library already has open their file for editing, with your
version on the clipboard). You then propose the change as a pull request. The
file holds only the mod's definition, the same as **Download file**. The
library's [README](https://github.com/FlorinBucpapaj/page-remix-mods#readme)
explains review, CI and the official starter pack, which is kept in sync with
`mods/` here (the Gallery prefers the library's copy of a built-in mod only
when its version is newer).

## Tests

```bash
npm test                          # unit tests (core engine, starter mods, safety rules, add-ons, conflicts, search)
npm run typecheck
npm run build:e2e && npm run e2e  # real browser (Edge) against live sites, logged out; E2E_AI=0 skips the AI step
npm run validate -- mods          # validate mod files like the extension does
```

The e2e build pre-grants the test sites, because automation can't click
Chrome's permission dialog, and stops learning after 15 responses so the
automatic stop can be tested. Screenshots go to `test-results/e2e/`.

## Demo video

The [demo](https://florinbucpapaj.github.io/page-remix/#demo) plays in 1080p at 60 fps with optional English captions.
Include the [penguin footage credit](store/video/CREDITS.md)
when sharing it. To preview the website locally, copy `page-remix-demo-penguins-1080p.mp4`
and `page-remix-demo-poster.png` from `store/video/` into `site/`. The Pages workflow
fetches the 1080p release asset and copies the poster at deploy time.

### Production notes

Every page, panel and AI reply in it
is a capture of the real extension in a logged-out Edge profile. The cut-outs are the
page's own elements, measured with the mod off and on. The files are in
`scripts/promo/`:

```bash
npm run build:e2e
npx tsx scripts/promo/hide-takes.ts youtube github   # page with the mod off and on
npx tsx scripts/promo/hn-take.ts                     # hover preview
npx tsx scripts/promo/twitch-take.ts hover           # live preview, recorded in motion
npx tsx scripts/promo/twitch-take.ts themes          # the AI-made themes mod in scripts/promo/mods/
npx tsx scripts/promo/twitch-take.ts panel
python scripts/promo/voice-line.py kokoro.onnx voices.bin test-results/promo/voice.wav   # the spoken line
npx tsx scripts/promo/voice-take.ts dictate          # real dictation (needs the companion and its speech model)
npx tsx scripts/promo/voice-take.ts twitch           # then again with: amazon
npx tsx scripts/promo/report-take.ts                 # reads Wikipedia for 9 minutes
npx tsx scripts/promo/ask-take.ts                    # one real Ask AI run (needs the companion)
npx tsx scripts/promo/type-take.ts
npx tsx scripts/promo/wiki-take.ts                   # after ask-take: uses the mod it made
python scripts/promo/music.py mix.wav test-results/promo/voice.wav   # original score (needs numpy and scipy)
npm run store:demo -- --scale 2 --audio mix.wav
```

Captures go to `test-results/promo/`. `film.js` holds the edit, timed in beats, and
`--stills 6.95,60` renders single moments. Sites change, so check new captures before
publishing. The spoken line is a synthetic voice (Kokoro-82M, Apache-2.0). The player's
loading time in the Twitch preview is cut out. The site logos come from Simple Icons.
The typeface is Bricolage Grotesque (`store/video/fonts/`, SIL OFL 1.1).

## Earlier promo video

With Microsoft Edge and FFmpeg (including libx264) installed, run `npm ci`,
`npm run build:e2e`, then `npm run store:video`. Set `FFMPEG` to the executable
path if it isn't on PATH. For the original typography use Windows with Segoe UI.
The script opens a temporary, signed-out Edge profile, spends about two minutes
on Wikipedia to populate a real report, then renders a silent 1080p30 MP4 and
PNG poster to `store/video/`. The MP4 is ignored because of its size.

Review the live search results, thumbnails, discussion and captions before
publishing. Site changes may require adjusting selectors or framing in
`scripts/store-video.ts`. For editing, set `PROMO_CACHE` to a scratch directory
to save the captures, then also set `PROMO_REUSE=1` to render from those takes.

For the 48-second launch cut, run `npm run store:video -- --v2` with the same
prerequisites. Start with fresh captures for v2, which adds Amazon and GitHub.
This keeps the silent version intact and writes `page-remix-promo-v2.mp4`,
`page-remix-poster-v2.png` and `page-remix-music.m4a` in `store/video/`.
`scripts/store-launch.ts` animates the captured UI at 30 fps. The 120 BPM
score “Switchback” is synthesized from scratch in `scripts/store-music.ts`
using oscillators, seeded noise, envelopes and stereo delays. The video mix
adds generated clicks and sweeps. The standalone music omits them. Both use
two-pass FFmpeg loudness normalization and 192 kbps AAC. The original score
and effects share this repository’s Apache-2.0 license. No samples, external
music or sound libraries are used.

### Alternate v2 soundtracks

With the approved 48-second `store/video/page-remix-promo-v2.mp4` in place,
run `npm run store:music` to generate all five cuts. This command uses FFmpeg
and copies the picture stream unchanged. It never starts Edge. Each cut pairs
an original score with the v2 clicks and sweeps, mastered for −14 LUFS and
at most −1 dBTP in stereo AAC at 192 kbps. The standalone M4A files contain
just the music. The same Apache-2.0 license covers all five synthesized scores.

`page-remix-music-previews.m4a` plays seconds 12–16 of each score at matched
loudness. The order is Window Seat (`lofi`), Prism Run (`pop`), Glass Dial
(`minimal`), First Light (`cinematic`) and Pocket Parade (`indie`). Each name
in parentheses is the suffix in `page-remix-promo-v2-<name>.mp4` and
`page-remix-music-<name>.m4a` under `store/video/`.

### Final Prism Run promo

With `store/video/page-remix-promo-v2-pop.mp4` in place, run
`npm run store:video -- --v2 --final`. This uses Edge to render only the
end card, then copies the earlier video and the complete Prism Run audio.
FFprobe is expected alongside FFmpeg or on PATH. Set `FFPROBE` to override it.
The outputs are `page-remix-promo-final.mp4` and `page-remix-poster-final.png`
in `store/video/`. The poster is the frame at 46 seconds.

The white Invertocat is the unmodified `GitHub_Invertocat_White_Clearspace.svg`
from [GitHub’s logo files](https://brand.github.com/GitHub_Logos.zip).
It identifies the project repository and is subject to
[GitHub’s logo guidelines](https://brand.github.com/foundations/logo).

## Roadmap

- Companion: a packaged installer; Codex app-server (streaming, Sign in with
  ChatGPT) instead of `codex exec`.
- Reports inside the site's page (a tab or panel), not only in the side panel.
- Semantic search in the gallery (embeddings computed in CI, the query
  embedded in the browser).
- Replay sources for sites whose APIs need per-request tokens.
- Importing Twitch's data export (`minute_watched.csv`) to backfill history.
- Firefox and Edge store builds.

## Support the project

Page Remix is free and open source, with no ads and no tracking. If it saves you
time, you can support its development through
[GitHub Sponsors](https://github.com/sponsors/FlorinBucpapaj), monthly or
one-time. GitHub takes no fee on sponsorships from personal accounts, and every
feature stays free for everyone.

Not able to give money? Starring the repository, rating the extension in the
store, reporting broken mods and
[submitting mods to the library](https://github.com/FlorinBucpapaj/page-remix-mods)
help just as much.

## Privacy

Page Remix has no accounts, no analytics and no server of its own. Mods and
their data stay in your browser. Data leaves it only when a mod reads a site you
allowed, when you use Ask AI (your messages go to Claude Code or Codex under
your own account), or when you share a mod. The Gallery downloads the public
mod list from GitHub Pages, which sees your IP address like any website. Release builds open an optional
uninstall survey (version and browser family only). Full text:
[privacy policy](https://florinbucpapaj.github.io/page-remix/privacy.html)
(source: `site/privacy.html`).

## Code signing and verifying downloads

`PageRemixCompanion.exe` is **not code-signed yet**. The project will apply for a
free open-source signing certificate again once it is better known. Until then,
every release can be checked:

- Built only by GitHub Actions (`.github/workflows/companion.yml`) from this
  repository, never on a personal computer. Releases are made only by the
  maintainer, [Florin Bucpapaj](https://github.com/FlorinBucpapaj), by pushing a
  version tag.
- **SHA-256 hash:** each release includes a `.sha256` file for each download.
  On Linux: `sha256sum -c PageRemixCompanion-linux-x64.tar.gz.sha256`. On Windows:
  compare it with `Get-FileHash .\PageRemixCompanion.exe -Algorithm SHA256` in
  PowerShell.
- **Build attestation:** GitHub records which repository, workflow and commit
  built the file. Check it with
  `gh attestation verify PageRemixCompanion.exe --repo FlorinBucpapaj/page-remix`
  (or the `.tar.gz` for Linux).
- Privacy: this program will not transfer any information to other networked
  systems unless specifically requested by the user or the person installing or
  operating it. See the [privacy policy](https://florinbucpapaj.github.io/page-remix/privacy.html).

Details, including what the SmartScreen warning means:
[code signing and verifying downloads](https://florinbucpapaj.github.io/page-remix/code-signing.html).

The website (`site/`) is published to GitHub Pages by `.github/workflows/pages.yml`.

## Trademarks

The OpenAI logo marks chats answered through your ChatGPT plan (Codex). The
Claude logo marks chats answered through your Claude Code login. Both appear
unaltered, and only to show which of your subscriptions answered a chat.
OpenAI and the OpenAI logo are trademarks of OpenAI. Claude and the Claude
logo are trademarks of Anthropic. They are not covered by this project's
license. Page Remix is not affiliated with or endorsed by OpenAI or Anthropic.
