#!/usr/bin/env node
/**
 * Dev installer: registers companion/host.mjs (run by your installed Node) as
 * the native messaging host. Friends without the repo use the packaged
 * PageRemixCompanion.exe instead (npm run companion:package).
 *
 *   node companion/install.mjs                 # install
 *   node companion/install.mjs --uninstall
 *   node companion/install.mjs --extension-id <id>   # also allow another build's id
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXTENSION_IDS, checkId, register, unregister } from './register.mjs';
import { buildMemory } from '../scripts/build-memory.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const idAt = args.indexOf('--extension-id');
const ids = idAt >= 0 ? [...EXTENSION_IDS, checkId(args[idAt + 1])] : EXTENSION_IDS;

if (args.includes('--uninstall')) {
  unregister({ manifestDir: here });
  console.log('Companion removed.');
  process.exit(0);
}

function writeLauncher() {
  if (process.platform === 'win32') {
    try { buildMemory(); } catch (e) { console.warn('Windows memory monitoring unavailable:', e.message); }
    const p = path.join(here, 'host.cmd');
    fs.writeFileSync(p, `@echo off\r\n"${process.execPath}" "%~dp0host.mjs" %*\r\n`);
    return p;
  }
  const p = path.join(here, 'host.sh');
  fs.writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/host.mjs" "$@"\n`);
  fs.chmodSync(p, 0o755);
  return p;
}

register({ hostPath: writeLauncher(), manifestDir: here, ids });
console.log(`Companion installed for ${ids.join(', ')}.
Open the Page Remix side panel → Ask AI. Remove it with: npm run companion:uninstall`);
