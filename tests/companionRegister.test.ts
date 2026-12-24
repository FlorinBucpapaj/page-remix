import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Never touch this computer's real browser registrations.
const execFileSync = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFileSync }));

let dir = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-remix-register-'));
  vi.spyOn(os, 'homedir').mockReturnValue(dir);
  execFileSync.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const NAMES = ['dev.pageremix.companion', 'dev.sitemods.companion'];

it('lets the store extension connect under the current name and the one 0.2.0 asks for', async () => {
  // @ts-expect-error plain JS module without types
  const { EXTENSION_IDS, register, unregister } = await import('../companion/register.mjs');
  register({ hostPath: 'C:\\companion.exe', manifestDir: dir, ids: EXTENSION_IDS });
  for (const name of NAMES) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8'));
    expect(manifest.name).toBe(name);
    expect(manifest.allowed_origins).toContain('chrome-extension://ddkoepeafbmeekfogbbpclcondjladjp/');
    if (process.platform === 'win32') {
      expect(execFileSync).toHaveBeenCalledWith(
        'reg',
        expect.arrayContaining(['add', `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${name}`, path.join(dir, `${name}.json`)]),
        expect.anything(),
      );
    }
  }
  expect(execFileSync.mock.calls.some(([, args]) => args[0] === 'delete')).toBe(false);

  unregister({ manifestDir: dir });
  for (const name of NAMES) expect(fs.existsSync(path.join(dir, `${name}.json`))).toBe(false);
});
