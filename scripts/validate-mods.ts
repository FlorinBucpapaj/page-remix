/**
 * Validate mod files with the same rules the extension uses. For the public
 * mod library's CI (FlorinBucpapaj/page-remix-mods), and for checking AI-generated mods.
 *
 *   npm run validate -- mods/ learn-out/x.sitemod.json
 *   npm run validate -- ../page-remix-mods/mods --index ../page-remix-mods/index.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { designHints } from '../src/core/designHints';
import type { Mod } from '../src/core/schema';
import { lineCount, runsCode, scriptPatches } from '../src/core/scripts';
import { modSearchDoc, similarity } from '../src/core/search';
import { fingerprint } from '../src/core/share';
import { checkMod, parseMod, siteOrigins } from '../src/core/validate';

const args = process.argv.slice(2);
const indexAt = args.indexOf('--index');
const indexFile = indexAt >= 0 ? args[indexAt + 1] : null;
const targets = args.filter((_a, i) => indexAt < 0 || (i !== indexAt && i !== indexAt + 1));

const files = targets.flatMap((t) =>
  fs.statSync(t).isDirectory()
    ? fs.readdirSync(t).filter((f) => f.endsWith('.sitemod.json')).map((f) => path.join(t, f))
    : [t],
);

let failed = 0;
const index: unknown[] = [];
const ids = new Set<string>();
const valid: Mod[] = [];
for (const file of files) {
  const r = parseMod(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (!r.ok) {
    failed++;
    console.log(`FAIL ${file}`);
    for (const e of r.errors) console.log(`     ${e}`);
    continue;
  }
  if (ids.has(r.mod.id)) {
    failed++;
    console.log(`FAIL ${file}: duplicate id "${r.mod.id}"`);
    continue;
  }
  ids.add(r.mod.id);
  valid.push(r.mod);
  const fp = await fingerprint(r.mod);
  console.log(`ok   ${file}  ${r.mod.id}@${r.mod.version}  ${fp}`);
  for (const w of r.warnings) console.log(`     note: ${w}`);
  for (const h of designHints(r.mod)) console.log(`     look: ${h}`);
  // Declarative mods can be merged on a green check. Code needs a person to read it.
  if (runsCode(r.mod)) {
    const lines = scriptPatches(r.mod).reduce((n, [, p]) => n + lineCount(p.code), 0);
    console.log(`     REVIEW: runs code (${lines} lines). A maintainer must read it before merging.`);
  }
  index.push({
    id: r.mod.id,
    name: r.mod.name,
    description: r.mod.description,
    author: r.mod.author ?? null,
    version: r.mod.version,
    tags: r.mod.tags ?? [],
    extends: r.mod.extends ?? null,
    sites: siteOrigins(r.mod),
    file: path.relative(indexFile ? path.dirname(indexFile) : '.', file).replace(/\\/g, '/'),
    fingerprint: fp,
    runsCode: runsCode(r.mod),
  });
}

// Add-ons must fit the mod they extend, when it is in the same set.
for (const m of valid) {
  if (!m.extends) continue;
  const base = valid.find((b) => b.id === m.extends);
  if (!base) {
    console.log(`note ${m.id}: extends "${m.extends}", which is not in this set`);
    continue;
  }
  const { errors } = checkMod(m, { base });
  if (errors.length) {
    failed++;
    console.log(`FAIL ${m.id}: does not fit ${base.id}`);
    for (const e of errors) console.log(`     ${e}`);
  }
}

// "Does this already exist?" Flag pairs of mods that look alike, for reviewers.
const docs = valid.map(modSearchDoc);
for (let i = 0; i < docs.length; i++) {
  for (let j = i + 1; j < docs.length; j++) {
    const sim = similarity(docs[i], docs[j]);
    if (sim >= 0.3) console.log(`similar ${docs[i].id} ~ ${docs[j].id} (${Math.round(sim * 100)}%): check it isn't a duplicate`);
  }
}

if (indexFile && !failed) {
  fs.writeFileSync(indexFile, `${JSON.stringify({ format: 'sitemod-registry/1', mods: index }, null, 2)}\n`);
  console.log(`wrote ${indexFile}`);
}
console.log(`${files.length - failed}/${files.length} valid`);
process.exitCode = failed ? 1 : 0;
