import { expect, it, vi } from 'vitest';
import watch from '../mods/global-watch-time.sitemod.json';
import { runnableMods } from '../src/lib/registrations';
import type { InstalledMod } from '../src/lib/storage';
import { parseMod } from '../src/core/validate';

const contains = vi.hoisted(() => vi.fn());
vi.mock('wxt/browser', () => ({ browser: { permissions: { contains } } }));

it('does not serve global assignments through an existing site grant or a disabled parent', async () => {
  const parsed = parseMod(watch);
  if (!parsed.ok) throw new Error(parsed.errors.join(', '));
  const mod = parsed.mod;
  const base: InstalledMod = { mod, enabled: true, installedAt: 0, inputs: {}, from: 'starter' };
  const child = { ...base, mod: { ...mod, id: 'extra', extends: mod.id } };
  const local = { ...base, mod: { ...mod, id: 'local', sites: ['https://example.com/*'] } };
  const installed = { [mod.id]: base, extra: child, local };
  contains.mockResolvedValue(false);
  expect(await runnableMods(installed)).toEqual([local]);
  expect(contains).toHaveBeenCalledWith({ origins: ['*://*/*'] });
  contains.mockResolvedValue(true);
  expect(await runnableMods(installed)).toEqual([base, child, local]);
  base.enabled = false;
  expect(await runnableMods(installed)).toEqual([local]);
  expect(await runnableMods({ extra: child })).toEqual([]);
  base.enabled = true;
  contains.mockResolvedValue(false);
  expect(await runnableMods(installed)).toEqual([local]);
});
