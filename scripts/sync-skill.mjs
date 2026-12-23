// Copies the mod guides into the skill, so it also works without the rest of the repository.
// Run after editing docs/mod-format.md or docs/mod-design.md: node scripts/sync-skill.mjs
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
for (const doc of ['mod-format.md', 'mod-design.md']) fs.copyFileSync(path.join(root, 'docs', doc), path.join(root, 'skills/page-remix-mods/references', doc));
