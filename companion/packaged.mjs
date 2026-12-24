/**
 * Entry point of the packaged companion, PageRemixCompanion.exe: one Node
 * single-executable app that is the installer, the native messaging host and
 * the browser-tools MCP server. Built by scripts/package-companion.mjs.
 *
 *   PageRemixCompanion.exe                    install (double-click)
 *   PageRemixCompanion.exe --uninstall        remove (also used by Windows' Apps list)
 *   PageRemixCompanion.exe --extension-id <id>   also allow another Page Remix build
 *   PageRemixCompanion.exe chrome-extension://…/   started by the browser: the host
 *   PageRemixCompanion.exe --mcp              started by the agent CLI: browser tools
 *   PageRemixCompanion.exe --speech-worker    started by the host: runs the local speech model
 *
 * On Linux it is called PageRemixCompanion and is run from a terminal.
 *
 * Installs for the current user only: no admin rights, nothing outside the
 * user's own folders and HKCU.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { getAsset } from 'node:sea';
import { detect, startHost } from './host.mjs';
import { startMcp } from './mcp.mjs';
import { removeSpeechDownloads } from './speech-download.mjs';
import { OWN_SPEECH } from './speech.mjs';
import { startSpeechWorker } from './speech-worker.mjs';
import { EXTENSION_IDS, checkId, register, unregister } from './register.mjs';

/* global __COMPANION_VERSION__ */
const VERSION = typeof __COMPANION_VERSION__ === 'string' ? __COMPANION_VERSION__ : 'dev';
const isWin = process.platform === 'win32';
const args = process.argv.slice(1).filter((a) => path.resolve(a) !== process.execPath);

const INSTALL_DIR = isWin
  ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'PageRemix', 'Companion')
  : process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'PageRemix', 'Companion')
    : path.join(os.homedir(), '.local', 'share', 'page-remix', 'companion');
const INSTALLED_EXE = path.join(INSTALL_DIR, isWin ? 'PageRemixCompanion.exe' : 'PageRemixCompanion');
const UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PageRemixCompanion';
const AGENT_DIRS = [path.join(os.homedir(), '.page-remix', 'agent'), path.join(os.homedir(), '.sitemods', 'agent')];
/** Voice input's engines (transcribe-cpp, onnxruntime), unpacked from the exe on install. */
const SPEECH_DIR = path.join(INSTALL_DIR, 'speech');
/** Where builds before the Page Remix name installed themselves (removed on install). */
const OLD_DIR = isWin ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'SiteMods') : null;
const OLD_UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SiteModsCompanion';
const PRIVACY_URL = 'https://florinbucpapaj.github.io/page-remix/privacy.html';

const samePath = (a, b) => (isWin ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
const quiet = args.includes('--quiet');

/** Keeps the console window open after a double-click so the message can be read. */
async function pause() {
  if (quiet || !process.stdin.isTTY) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await new Promise((r) => rl.question('\nPress Enter to close.', r));
  rl.close();
}

function reg(...a) {
  execFileSync('reg', a, { stdio: 'ignore' });
}

async function install() {
  const idAt = args.indexOf('--extension-id');
  const ids = idAt >= 0 ? [...EXTENSION_IDS, checkId(args[idAt + 1])] : EXTENSION_IDS;
  console.log(`Page Remix Companion ${VERSION}

It connects the Page Remix side panel to the AI you're logged in to on this
computer (Claude Code or Codex), and turns speech into text on this computer,
for voice input and Live fact-check. It sends data only for the features you
use: your messages when you use Ask AI, and what is said in a video, as text,
while Live fact-check listens to it. Sound never leaves the computer. The
speech model is downloaded from Hugging Face only when you ask for it.
Privacy policy: ${PRIVACY_URL}
`);

  if (!samePath(process.execPath, INSTALLED_EXE)) {
    fs.mkdirSync(INSTALL_DIR, { recursive: true });
    try {
      fs.copyFileSync(process.execPath, INSTALLED_EXE);
      if (isWin) fs.writeFileSync(path.join(INSTALL_DIR, 'MemoryMonitor.exe'), Buffer.from(getAsset('MemoryMonitor.exe')));
      unpackSpeech();
    } catch (e) {
      if (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'ETXTBSY') {
        console.log('The companion is in use. Close the Page Remix side panel (or the browser) and run this again.');
        process.exitCode = 1;
        return;
      }
      throw e;
    }
    if (!isWin) fs.chmodSync(INSTALLED_EXE, 0o755);
  }
  register({ hostPath: INSTALLED_EXE, manifestDir: INSTALL_DIR, ids });

  if (isWin) {
    // Builds from before the rename installed to %LOCALAPPDATA%\SiteMods. The
    // registration above already points the browsers here; remove the leftovers.
    try { reg('delete', OLD_UNINSTALL_KEY, '/f'); } catch {}
    try { fs.rmSync(OLD_DIR, { recursive: true, force: true }); } catch {}
  }

  if (isWin) {
    // Listed in Settings → Apps, so it can be removed like any other app.
    const set = (name, type, value) => reg('add', UNINSTALL_KEY, '/v', name, '/t', type, '/d', value, '/f');
    set('DisplayName', 'REG_SZ', 'Page Remix Companion');
    set('DisplayVersion', 'REG_SZ', VERSION);
    set('Publisher', 'REG_SZ', 'Page Remix');
    set('DisplayIcon', 'REG_SZ', INSTALLED_EXE);
    set('InstallLocation', 'REG_SZ', INSTALL_DIR);
    set('UninstallString', 'REG_SZ', `"${INSTALLED_EXE}" --uninstall`);
    set('QuietUninstallString', 'REG_SZ', `"${INSTALLED_EXE}" --uninstall --quiet`);
    set('NoModify', 'REG_DWORD', '1');
    set('NoRepair', 'REG_DWORD', '1');
  }

  console.log(`Installed. Chrome, Edge and Brave can now start it for Page Remix.
Location: ${INSTALL_DIR}
${isWin ? 'Remove it any time from Settings → Apps → Page Remix Companion.' : `Remove it with: "${INSTALLED_EXE}" --uninstall`}

Checking for an AI you're logged in to…`);
  const agents = await detect();
  for (const a of agents) {
    if (!a.available) console.log(`  ${a.name}: not installed`);
    else if (a.loggedIn === false) console.log(`  ${a.name}: installed, not logged in. Run "${a.id} login" in a terminal.`);
    else console.log(`  ${a.name}: ready (${a.version})`);
  }
  if (!agents.some((a) => a.available)) {
    console.log(`
Ask AI needs one of these, logged in with your own account:
  Claude Code: https://claude.com/claude-code
  Codex (ChatGPT plan): https://developers.openai.com/codex/cli`);
  }
  console.log('\nThen open the Page Remix side panel → Ask AI and press Check again.');
}

/** Writes the speech engines carried in the exe to SPEECH_DIR (replacing an older copy). */
function unpackSpeech() {
  let files;
  try {
    files = JSON.parse(getAsset('speech-files.json', 'utf8'));
  } catch {
    return; // a build without voice input
  }
  fs.rmSync(SPEECH_DIR, { recursive: true, force: true });
  for (const rel of files) {
    const to = path.join(SPEECH_DIR, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, Buffer.from(getAsset(`speech/${rel}`)));
  }
}

async function uninstall() {
  unregister({ manifestDir: INSTALL_DIR });
  if (isWin) try { reg('delete', UNINSTALL_KEY, '/f'); } catch {}
  for (const d of AGENT_DIRS) fs.rmSync(d, { recursive: true, force: true });
  removeSpeechDownloads(OWN_SPEECH);
  const runningInstalled = samePath(process.execPath, INSTALLED_EXE);
  const removeParentIfEmpty = () => {
    try { fs.rmdirSync(path.dirname(INSTALL_DIR)); } catch {}
  };
  if (!runningInstalled) {
    fs.rmSync(INSTALL_DIR, { recursive: true, force: true });
    removeParentIfEmpty();
  }
  console.log('Page Remix Companion removed.');
  await pause();
  if (runningInstalled) {
    if (isWin) {
      // A running exe can't delete itself on Windows: remove the folder just after we exit.
      // (the second rmdir has no /s, so it only removes the PageRemix folder when it's empty)
      spawn('cmd.exe', ['/d', '/c', `ping 127.0.0.1 -n 3 >nul & rmdir /s /q "${INSTALL_DIR}" & rmdir "${path.dirname(INSTALL_DIR)}" 2>nul`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true,
      }).unref();
    } else {
      fs.rmSync(INSTALL_DIR, { recursive: true, force: true });
      removeParentIfEmpty();
    }
  }
}

if (args.some((a) => a.startsWith('chrome-extension://'))) {
  startHost({ command: process.execPath, args: ['--mcp'] });
} else if (args.includes('--mcp')) {
  startMcp();
} else if (args.includes('--speech-worker')) {
  startSpeechWorker();
} else {
  (args.includes('--uninstall') ? uninstall() : install().then(pause)).catch(async (e) => {
    console.error(`\nSomething went wrong: ${e?.message ?? e}`);
    process.exitCode = 1;
    await pause();
  });
}
