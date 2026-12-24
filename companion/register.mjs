/**
 * Registers (or removes) the companion as a native messaging host for Chrome,
 * Edge, Brave and Chromium, for the current user only. Shared by the dev
 * installer (install.mjs) and the packaged PageRemixCompanion.exe (packaged.mjs).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const NAME = 'dev.pageremix.companion';
/**
 * The name from before Page Remix. Extension 0.2.0, the first store version, only
 * asks for this one, so the companion registers under both.
 */
const LEGACY_NAME = 'dev.sitemods.companion';
const NAMES = [NAME, LEGACY_NAME];

/**
 * Every Page Remix build the companion will talk to. Chrome only lets an
 * extension listed here start the companion.
 */
export const EXTENSION_IDS = [
  'gpakhcabmihkkbghcmachdookkdhgoap', // unpacked builds, pinned by the key in wxt.config.ts
  'ddkoepeafbmeekfogbbpclcondjladjp', // Chrome Web Store
  // Add the Edge Add-ons id here once it's assigned.
];

const isWin = process.platform === 'win32';

const BROWSERS = ['Software\\Google\\Chrome', 'Software\\Microsoft\\Edge', 'Software\\BraveSoftware\\Brave-Browser', 'Software\\Chromium'];
const winKeys = (name) => BROWSERS.map((k) => `HKCU\\${k}\\NativeMessagingHosts\\${name}`);

function unixDirs() {
  const home = os.homedir();
  return process.platform === 'darwin'
    ? ['Google/Chrome', 'Microsoft Edge', 'BraveSoftware/Brave-Browser', 'Chromium'].map((d) =>
        path.join(home, 'Library/Application Support', d, 'NativeMessagingHosts'),
      )
    : ['google-chrome', 'microsoft-edge', 'BraveSoftware/Brave-Browser', 'chromium'].map((d) =>
        path.join(home, '.config', d, 'NativeMessagingHosts'),
      );
}

export function checkId(id) {
  if (!/^[a-p]{32}$/.test(id)) throw new Error(`Not an extension id: ${id}`);
  return id;
}

/**
 * @param {{hostPath: string, manifestDir: string, ids: string[]}} o
 *   hostPath: the program the browser starts. manifestDir: where the host
 *   manifest is written on Windows (the registry points at it).
 * @returns the path of the manifest for NAME
 */
export function register({ hostPath, manifestDir, ids }) {
  const allowed_origins = [...new Set(ids.map(checkId))].map((id) => `chrome-extension://${id}/`);
  fs.mkdirSync(manifestDir, { recursive: true });
  for (const name of NAMES) {
    const manifest = {
      name, // the browser refuses a manifest whose name isn't the one asked for
      description: 'Page Remix companion for local AI chat, voice input and Windows memory readings',
      path: hostPath,
      type: 'stdio',
      allowed_origins,
    };
    const json = `${JSON.stringify(manifest, null, 2)}\n`;
    const manifestPath = path.join(manifestDir, `${name}.json`);
    fs.writeFileSync(manifestPath, json);
    if (isWin) {
      for (const k of winKeys(name)) execFileSync('reg', ['add', k, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'], { stdio: 'ignore' });
    } else {
      for (const d of unixDirs()) {
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, `${name}.json`), json);
      }
    }
  }
  return path.join(manifestDir, `${NAME}.json`);
}

function remove(name, manifestDir) {
  if (isWin) for (const k of winKeys(name)) try { execFileSync('reg', ['delete', k, '/f'], { stdio: 'ignore' }); } catch {}
  else for (const d of unixDirs()) fs.rmSync(path.join(d, `${name}.json`), { force: true });
  fs.rmSync(path.join(manifestDir, `${name}.json`), { force: true });
}

/** Removes the browser registrations and the manifest in manifestDir. */
export function unregister({ manifestDir }) {
  for (const name of NAMES) remove(name, manifestDir);
}
