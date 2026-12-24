# Page Remix resource measurements

## Reading the meters

* **Private RAM** uses Chrome's Task Manager feed when available and authorized. Otherwise, the current Windows companion automatically reports private bytes while the meter is visible. The pinned meter follows the same source as Settings.
* **JS heap** shows the JavaScript heap reported by the browser when process data is unavailable. It excludes most browser allocations. Missing values stay unavailable. There is no fixed memory allowance.
* **Process CPU** uses Chrome's process feed. Windows Chromium can also show **Est. CPU** using the calibration below. Other platforms fall back to tracked script activity.
* The tab list shows partial script timings inside website renderers. Those processes include site work such as video and chat. Their totals are excluded from Page Remix's process measurements.

* **Live fact-check** is measured by the companion on Windows: CPU time and private bytes of its native host and every process below it (speech model, local decision model, Claude and Codex runs), and their GPU use and dedicated GPU memory from Windows' own counters. The CPU and Private RAM totals include it, but not the JS heap, which is another kind of reading. The background's native host for listening is separate from the ones for chat, voice input and memory monitoring, so those aren't included.
* **AI calls and tokens** of live fact-check are what Claude Code and Codex report for each call, including text read from the provider's cache and Claude's own web search calls. A call stopped halfway isn't counted. Calls to TypeSafe are counted without tokens. Ask AI chats aren't included.

## Windows process identity

The native host starts a local Windows counter reader only when the memory meter is visible and Chrome has no usable memory reading. It looks for extension renderers launched by the same browser executable and parent process. It checks process creation times and retains the matched process handle for the session. No PID is requested, returned to the extension or saved.

To identify the sidebar, Page Remix briefly grows a resizable buffer to 3 MiB, releases it, grows it to 5 MiB and releases it again. The helper checks for a unique renderer matching all four private byte changes within 512 KiB per step. It can retry once. The first reading comes after the final release. No amount is added to or subtracted from any reading. A missing or older companion, a timeout or an uncertain match leaves the meter on JS heap.

Windows private bytes measure private committed memory for the sidebar renderer. This may differ from resident memory. It excludes separate website processes and the monitoring tools themselves. The dedicated native host and helper run while the Windows meter is active, sample about every two seconds and stop when hidden or superseded by Chrome. The Windows helper is built with the .NET Framework compiler during development installation or packaging and ships inside the standalone installer.

The panel-only browser memory API was tested in a disposable build. Its isolation requirements placed the worker and panel in separate processes on Chrome for Testing 158. The normal manifest keeps the existing layout and Task Manager matching logic.

## CPU calibration

The December 2026 tests used headless Chrome for Testing 158 on one Windows PC. The extension document ran in its own 390 × 900 popup, pinned to a logged-out Twitch tab. Only a separate observer needed process permission during fallback tests. The observer sampled the extension process and Twitch renderer separately. Graphics, video and other processes are outside the target.

1. With the panel open and meters visible, the script timings missed most of the work between polls. Measuring the root React render captured roughly 1 ms in a typical 2 s interval. Chrome commonly reported 4–5 ms of process work. The model allows 3 ms per poll for unobserved work, scaled by actual elapsed time.
2. A repeatable burst coincided with the Refresh card collapsing. With reduced motion, the corresponding one-second Chrome reading fell from 8.87% to 0.72%. A probe from an animation frame to the next message captured part of that work. It runs on panel renders and during that transition, with a 16 ms cap per frame. The model removes overlap with measured script intervals and weights the remaining rendering time by two to approximate work across threads. This factor is empirical. Scheduling delays can inflate it.

Browser version, machine load, renderer sharing and acceleration affect the CPU estimate. Revalidate when changing the panel or browser.

## Reproduce

Use PowerShell at the project root with Playwright's full Chrome for Testing installed. Set REMIX_CHROME to its executable path when using a different local installation. The test opens a disposable profile. The default channel comes from Twitch's live directory. REMIX_CHANNEL can select a live channel path.

~~~powershell
npm.cmd run build
$env:REMIX_RUN = 'validation'
node scripts/benchmark-twitch.mjs --passive
node scripts/score-usage.mjs test-results/usage-validation.json
node scripts/benchmark-usage.mjs --memory
node scripts/benchmark-usage.mjs --windows
node scripts/benchmark-usage.mjs
node scripts/benchmark-twitch.mjs --granted
~~~

Use a unique lowercase run name for each passive run. Add `--reduced-motion` to the Twitch command to isolate transitions. The temporary copies grant only test access. The direct check uses a pre-granted test copy.

With the local Windows companion installed, `benchmark-usage.mjs --windows` opens a second extension, checks that an unmatched probe is rejected and compares the two readings during a controlled 24 MiB allocation and release.

Add `--windows` to the passive Twitch run to require automatic Windows readings. The test compares each displayed sample with the latest preceding Chrome event from the independent observer. The two feeds sample at different times.

The scorer weights overlapping Chrome intervals by elapsed time, ignores duplicate panel timestamps and drops intervals with less than 75% coverage. CPU errors are percentage points of a single core. It reports process and heap sizes separately in decimal MB. Review the logged video, preview and collector status before accepting a run.
