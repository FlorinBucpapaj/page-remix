# Store listing: Page Remix

Copy these fields into the Chrome Web Store dashboard and Edge Partner Center.
Edit this file, then paste again, to change the listing later. Screenshots come
from `npm run build:e2e && npm run store:assets` (output in `store/assets/`).

Use the [penguin demo](https://florinbucpapaj.github.io/page-remix/#demo) for the video.
The [original downloads](https://github.com/FlorinBucpapaj/page-remix/releases/tag/demo-penguins)
include 1080p and 4K. Include the [footage credit](video/CREDITS.md) in the upload description.

## Name (max 75 characters)

Page Remix: Twitch Previews, Watch Stats & Site Mods

## Summary / short description (max 132 characters)

Mods for YouTube, Google, Amazon, Twitch, GitHub and more: hide clutter, see your own stats, build your own with AI. No tracking.

## Category

- Chrome: Productivity → Tools. If a "Tools" category isn't offered, use Workflow & Planning.
- Edge: Productivity

## Language

English

## Description

Page Remix adds features to the websites you use, and keeps your data in your browser.

READY-MADE MODS (install in one click, turn each part on or off)
• YouTube: hide Shorts and end-screen cards, a focus mode without recommendations, and a private report of time on videos vs Shorts and which channels get your time.
• Google Search: hide AI Overviews, the AI Mode tab, ads, "People also ask" and other extras. One-click "Past week" and "Web only" buttons.
• Amazon: hide sponsored results, see a price-history chart when you hover a price, and keep a private log of prices you've seen.
• Twitch: live previews when you hover a sidebar channel, a Clip button next to Follow, and a report of what you actually watch.
• GitHub: hide bot comments, and see which repos you spend time in.
• Hacker News: skip paywalled sites and job ads, preview comments on hover, read without comments, and a reading report.
• LinkedIn: hide promoted posts and upsells, and keep a private log of jobs you looked at.
• Wikipedia, Reddit, X, Kick, and mods that work on every site, such as total watch time across video sites.
• Live fact-check (early version, English): listens to a video and shows the claims and questions in it, to check or answer with your own AI. Needs the companion app and a one-time download of a speech model (733 MB).

BUILD YOUR OWN WITH AI (OPTIONAL)
Describe what you want in the side panel. Ask AI uses the AI you already pay for, Claude Code or Codex with your ChatGPT plan, through a small optional companion app for Windows and Linux. The AI studies the site and builds a mod that then runs without AI.

PRIVATE BY DESIGN
• No account, no analytics, no ads, no server of ours.
• Mods and everything they collect stay on your device. Only the AI features send data, to the AI service you choose: Ask AI when you send a message, and Live fact-check the transcript of a video while you have it listening.
• Mods are mostly plain data. A mod that runs code shows you its code and runs only after you approve it.
• Site access is asked for per site, only when a mod needs it.
• Open source (Apache-2.0): https://github.com/FlorinBucpapaj/page-remix

Share mods with friends using a share code, or submit them to the public community library on GitHub. A shared mod contains only the mod, never your data. The Gallery lists community mods, each reviewed in a pull request: https://github.com/FlorinBucpapaj/page-remix-mods

Page Remix is not affiliated with Google, Amazon, LinkedIn, Wikipedia, GitHub, Y Combinator, Twitch, YouTube, Reddit, X, Kick, OpenAI or Anthropic.

## Links

- Homepage: https://florinbucpapaj.github.io/page-remix/
- Support: https://github.com/FlorinBucpapaj/page-remix/issues
- Privacy policy: https://florinbucpapaj.github.io/page-remix/privacy.html

## Privacy practices tab (Chrome)

### Single purpose

Page Remix lets people customize the websites they choose with "mods": page changes (such as hover previews, added buttons or hidden elements) and private reports built from data those sites already show them. Users install ready-made mods or build their own in the side panel.

### Permission justifications

- **storage, unlimitedStorage:** Saves the user's installed mods, settings, and the data their mods collect (for example watch time), locally on the device. Reports can grow beyond the default storage quota.
- **scripting:** Applies the user's installed mods to the pages they target (page changes and data collection), and reads the current page when the user asks the side panel's AI to look at it.
- **userScripts:** Mods can include custom code only if the user turns this on in Settings and in the browser's "Allow user scripts" switch. Each mod's code is shown to the user and approved before it is registered. Code is never evaluated with eval. It is registered through chrome.userScripts only.
- **sidePanel:** The extension's whole interface (installed mods, gallery, reports, Ask AI, settings) is a side panel.
- **tabs:** Knows which site the side panel sits next to, to show that site's mods, and lets the user's AI assistant open or switch tabs when the user asks it to.
- **activeTab:** Lets the user give the side panel access to the current tab (for example to attach a screenshot) without granting site access permanently.
- **alarms:** Stops a "Learn" recording at the user's time limit and deletes old recordings on schedule.
- **notifications:** Tells the user when a recording stopped at its limit.
- **nativeMessaging:** Talks to the optional Page Remix Companion app, which connects the side panel to the AI program the user is logged in to (Claude Code or Codex), and turns speech into text on the computer for voice input and Live fact-check. Nothing happens unless the user installs the companion.
- **favicon:** Shows site icons next to the user's saved chats, read from the browser's own icon cache, with no request to the site.
- **Host permissions (optional, requested at runtime):** Site access is not granted at install. It is requested for each site when the user installs a mod for that site. Access to all sites is requested only for mods meant for every site, or to take a screenshot when the user attaches one to an AI chat.
- **offscreen:** Voice input: records the microphone in an offscreen page only while the user dictates, after they click the mic or press its shortcut. The sound goes to the optional companion app on the user's computer, which turns it into text. It is not saved or uploaded.

### Remote code

No. All extension code is in the package. User-approved mod scripts run only through the chrome.userScripts API, which allows this.

The Gallery downloads a list of community mods (index.json) and, when the user picks one, that mod's JSON definition from GitHub Pages (https://florinbucpapaj.github.io/page-remix-mods/). These are data, not code: each file is checked against the fingerprint in the list and the same validator as any import, and the user sees what it can access before installing. Mods that contain scripts are never downloaded or offered by the Gallery; it links to them on GitHub, and the user can review the code and import the file by hand.

### Network requests (for reviewers)

- GET https://florinbucpapaj.github.io/page-remix-mods/index.json (at most daily, or when the user presses Refresh) and GET .../mods/<id>.sitemod.json when the user picks a mod. No cookies, no referrer, nothing sent. Works through CORS, without host permissions.
- "Submit to the library" opens a github.com tab with the mod's definition in the address; nothing is sent until the user proposes the change on GitHub.
- The extension downloads no models itself. When the user presses Download, the Companion fetches the speech model's data files (not code) from huggingface.co, at fixed versions with checked SHA-256.
- Live fact-check has no requests of its own in the extension: the Companion passes the transcript to the user's own Claude Code or Codex login, or to https://api.typesafe.ai with the user's own API key, whichever the user chose.

### Data usage

Check only what applies:
- **Website content:** Yes. Mods read pages the user allowed in order to change them or build reports, and Ask AI sends page content to the AI the user chose, only when the user asks. While the user has Live fact-check listening to a video, the transcript (never the sound) goes to the AI service the user chose, and a picture of the video only if the user turns that on.
- **User activity:** Yes. For example, watch time on Twitch, collected locally for the user's own report.
- **Web history:** Yes. Watch-time reports record which channels or pages were open and for how long, kept locally.
- **Authentication information:** Yes, only for people who choose TypeSafe in Live fact-check: they type their own TypeSafe API key, which the Companion saves on their computer and sends only to TypeSafe.
- Everything else (personal info, health, financial, personal communications, location): No.

Certify all three:
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

## Distribution

- Visibility: Public
- Regions: All regions
- Trader status: Non-trader, while the extension is free (switch to trader before charging money)

## Notes for reviewers (if asked)

Everything works with no login. To test: open https://www.twitch.tv, open the Page Remix side panel, go to Gallery, install "Twitch: live previews and a Clip button", allow access to twitch.tv, reload, then hover a channel in the left sidebar. Ask AI needs the optional companion (Windows or Linux) and a Claude Code or Codex login. It isn't needed to review the core features.

## Releasing an update

1. Bump `version` in `package.json` (for example 0.2.1), and bump the version in each starter mod you changed.
2. `npm run zip:store` builds `.output-store/page-remix-<version>-chrome.zip`.
3. Chrome dashboard: Package → Upload new package → Submit for review. Edge Partner Center: Update → Packages → Replace → Publish.
4. Only if the listing changed: edit this file and paste the changed fields. Only if the UI changed: `npm run build:e2e && npm run store:assets` for new screenshots.

Installed copies update by themselves, usually within a few hours of approval.
