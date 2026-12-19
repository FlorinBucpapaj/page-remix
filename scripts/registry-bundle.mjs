// Build the two bundles the registry repo needs from this repo's sources:
//   <registry>/site/lib.js        browser ESM for the website
//   <registry>/tools/validate.mjs  Node ESM validator for CI (scripts/validate-mods.ts)
// Usage: npm run registry:bundle -- ../sitemods-registry
import { build } from 'esbuild';
import path from 'node:path';

const out = path.resolve(process.argv[2] ?? '../sitemods-registry');
const banner = { js: '// Generated from the Site Mods extension sources by scripts/registry-bundle.mjs. Do not edit.' };

await build({
  entryPoints: ['scripts/registry-lib.ts'],
  outfile: path.join(out, 'site/lib.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  banner,
});
await build({
  entryPoints: ['scripts/validate-mods.ts'],
  outfile: path.join(out, 'tools/validate.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  banner,
});
console.log(`bundled into ${out}`);
