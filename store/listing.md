# Store listing: Page Remix

Copy these fields into the Chrome Web Store dashboard and Edge Partner Center.
Edit this file, then paste again, to change the listing later. Screenshots come
from `npm run build:e2e && npm run store:assets` (output in `store/assets/`).

## Name (max 75 characters)

Page Remix: Twitch Previews, Watch Stats & Site Mods

## Summary / short description (max 132 characters)

Mods for the sites you use: Twitch hover previews, a Clip button and watch-time stats. Build your own with AI. No account, no tracking.

## Category

- Chrome: Productivity → Tools. If a "Tools" category isn't offered, use Workflow & Planning.
- Edge: Productivity

## Language

English

## Description

Page Remix adds features to the websites you use, and keeps your data in your browser.

READY-MADE MODS FOR TWITCH
• Live previews: hover a channel in the sidebar to watch a muted live preview without leaving the page.
• Clip button: a Clip button next to Follow, so clipping is one click away.
• What you actually watch: Twitch doesn't show your watch history. Page Remix counts the time you spend on each channel and turns it into a private report: top channels, categories, and late-night viewing.
• Sidebar thumbnails, uptime in the tab title, and more.

MORE SITES
Google Search (hide AI Overviews, ads and other extras, one-click recent results), Amazon (hide sponsored results, price history charts, a price log for products you view), LinkedIn (hide promoted posts, a log of jobs you looked at), Wikipedia (what you read), GitHub (repos you spend time in, hide bot comments), Hacker News (reading report, skip paywalled sites and job ads, comment previews), YouTube (videos vs Shorts, who gets your time, hide Shorts and end-screen cards, a focus mode without recommendations), Reddit (where your attention goes), X (who you engage with), Kick, and mods that work on every site, such as total watch time across video sites.

BUILD YOUR OWN WITH AI (OPTIONAL)
Describe what you want in the side panel. Ask AI uses the AI you already pay for, Claude Code or Codex with your ChatGPT plan, through a small optional Windows companion app. The AI studies the site and builds a mod that then runs without AI.

PRIVATE BY DESIGN
• No account, no analytics, no ads, no server of ours.
• Mods and everything they collect stay on your device.
• Mods are mostly plain data. A mod that runs code shows you its code and runs only after you approve it.
• Site access is asked for per site, only when a mod needs it.
• Open source (Apache-2.0): https://github.com/FlorinBucpapaj/page-remix

Share mods with friends using a share code. A share code contains only the mod, never your data.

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
- **nativeMessaging:** Talks to the optional Page Remix Companion app, which connects the side panel to the AI program the user is logged in to (Claude Code or Codex). Nothing happens unless the user installs the companion.
- **favicon:** Shows site icons next to the user's saved chats, read from the browser's own icon cache, with no request to the site.
- **Host permissions (optional, requested at runtime):** Site access is not granted at install. It is requested for each site when the user installs a mod for that site. Access to all sites is requested only for mods meant for every site, or to take a screenshot when the user attaches one to an AI chat.
- **processes (optional):** Shows Page Remix's own CPU and memory use in Settings where the browser offers this API.

### Remote code

No. All extension code is in the package. User-approved mod scripts run only through the chrome.userScripts API, which allows this.

### Data usage

Check only what applies:
- **Website content:** Yes. Mods read pages the user allowed in order to change them or build reports, and Ask AI sends page content to the AI the user chose, only when the user asks.
- **User activity:** Yes. For example, watch time on Twitch, collected locally for the user's own report.
- **Web history:** Yes. Watch-time reports record which channels or pages were open and for how long, kept locally.
- Everything else (personal info, health, financial, authentication, personal communications, location): No.

Certify all three:
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

## Distribution

- Visibility: Public
- Regions: All regions
- Trader status: Non-trader, while the extension is free (switch to trader before charging money)

## Notes for reviewers (if asked)

Everything works with no login. To test: open https://www.twitch.tv, open the Page Remix side panel, go to Gallery, install "Twitch: live previews and a Clip button", allow access to twitch.tv, reload, then hover a channel in the left sidebar. Ask AI needs the optional Windows companion and a Claude Code or Codex login. It isn't needed to review the core features.

## Releasing an update

1. Bump `version` in `package.json` (for example 0.1.2), and bump the version in each starter mod you changed.
2. `npm run zip:store` builds `.output-store/page-remix-<version>-chrome.zip`.
3. Chrome dashboard: Package → Upload new package → Submit for review. Edge Partner Center: Update → Packages → Replace → Publish.
4. Only if the listing changed: edit this file and paste the changed fields. Only if the UI changed: `npm run build:e2e && npm run store:assets` for new screenshots.

Installed copies update by themselves, usually within a few hours of approval.
