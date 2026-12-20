#!/usr/bin/env node
/**
 * Builds dist/companion/PageRemixCompanion(.exe): the companion as one file a
 * friend can double-click, with Node built in (a Node single executable app).
 * Builds for the platform it runs on.
 *
 *   npm run companion:package
 */
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { inject } from 'postject';
import { buildMemory } from './build-memory.mjs';
import { speechRuntimeFiles } from './speech-runtime.mjs';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'dist', 'companion');
const isWin = process.platform === 'win32';
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const bundle = path.join(out, 'companion.cjs');
const blob = path.join(out, 'sea-prep.blob');
const exe = path.join(out, isWin ? 'PageRemixCompanion.exe' : 'PageRemixCompanion');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// 1. One CommonJS file (what Node's single executable apps run).
await build({
  entryPoints: [path.join(root, 'companion', 'packaged.mjs')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: bundle,
  // host.mjs / mcp.mjs start themselves only when run directly
  banner: { js: 'globalThis.__pageRemixPackaged = true;' },
  define: { __COMPANION_VERSION__: JSON.stringify(version) },
  // import.meta.url is only read on the run-directly path, which the banner turns off
  logOverride: { 'empty-import-meta': 'silent' },
});

// 2. The blob Node embeds.
const seaConfig = path.join(out, 'sea-config.json');
const assets = isWin ? { 'MemoryMonitor.exe': buildMemory(out) } : {};
// Voice input's engines for this platform, unpacked next to the installed exe (see packaged.mjs).
const speech = speechRuntimeFiles();
const speechList = path.join(out, 'speech-files.json');
fs.writeFileSync(speechList, JSON.stringify(speech.map((f) => f.to)));
assets['speech-files.json'] = speechList;
for (const f of speech) assets[`speech/${f.to}`] = f.from;
fs.writeFileSync(seaConfig, JSON.stringify({ main: bundle, output: blob, assets, disableExperimentalSEAWarning: true }));
const { execFileSync } = await import('node:child_process');
execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });

// 3. A copy of this Node with the blob injected.
fs.copyFileSync(process.execPath, exe);
if (isWin) {
  // Node's own signature breaks once we change the file, so drop it, then name the
  // exe after the project. Code signing (SignPath) checks ProductName and
  // ProductVersion, and Windows shows them in the file's Properties.
  const signtool = findSigntool();
  if (signtool) execFileSync(signtool, ['remove', '/s', exe], { stdio: 'ignore' });
  else console.log('signtool not found: keeping Node\'s (now invalid) signature. Signing replaces it.');
  const { rcedit } = await import('rcedit');
  const winVersion = version.replace(/[^\d.].*$/, '').split('.').concat(['0', '0', '0']).slice(0, 4).join('.');
  await rcedit(exe, {
    'file-version': winVersion,
    'product-version': version,
    'version-string': {
      ProductName: 'Page Remix Companion',
      FileDescription: 'Page Remix Companion',
      CompanyName: 'Page Remix',
      LegalCopyright: 'Apache-2.0. Includes Node.js (MIT).',
      OriginalFilename: path.basename(exe),
      InternalName: 'PageRemixCompanion',
    },
  });
}
await inject(exe, 'NODE_SEA_BLOB', fs.readFileSync(blob), {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ...(process.platform === 'darwin' ? { machoSegmentName: 'NODE_SEA' } : {}),
});
if (!isWin) fs.chmodSync(exe, 0o755);
for (const f of [bundle, blob, seaConfig]) fs.rmSync(f);
if (assets['MemoryMonitor.exe']) fs.rmSync(assets['MemoryMonitor.exe']);
fs.rmSync(speechList);

/** signtool.exe from PATH or the newest Windows SDK, or null. */
function findSigntool() {
  try {
    return execFileSync('where', ['signtool'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/)[0].trim() || null;
  } catch {}
  const kits = path.join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Windows Kits', '10', 'bin');
  if (!fs.existsSync(kits)) return null;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const found = fs
    .readdirSync(kits)
    .filter((d) => /^10\./.test(d))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    .map((d) => path.join(kits, d, arch, 'signtool.exe'))
    .find((p) => fs.existsSync(p));
  return found ?? null;
}

const mb = (fs.statSync(exe).size / 1048576).toFixed(0);
console.log(`\nBuilt ${path.relative(root, exe)} (${mb} MB, Node ${process.versions.node}, companion ${version}).`);
if (process.platform === 'darwin') console.log('macOS: sign it before sharing: codesign --sign - ' + exe);
