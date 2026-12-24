import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain JS module of the companion
import { mergePaths, pathFrom, shellPath } from '../companion/shell-path.mjs';
import { companionOs } from '@/lib/companion';

describe('finding the agent CLIs', () => {
  it('reads the PATH between the marks, whatever startup files print', () => {
    const m = '__PAGE_REMIX_ENV__';
    expect(pathFrom(`Welcome!\nPATH=/wrong\n${m}\nHOME=/home/a\nPATH=/a:/b c\nX=1\n${m}\nbye`)).toBe('/a:/b c');
    expect(pathFrom('nothing')).toBe('');
  });

  it.skipIf(process.platform === 'win32')('keeps the order, drops repeats and relative folders', () => {
    expect(mergePaths('/a:/b', '/b:.::/c')).toBe('/a:/b:/c');
  });
});

describe.skipIf(process.platform === 'win32')('asking the shell', () => {
  let dir: string;
  const shell = (body: string) => {
    const f = path.join(dir, 'sh');
    writeFileSync(f, `#!/bin/sh\n${body}\n`);
    chmodSync(f, 0o755);
    return f;
  };
  beforeEach(() => void (dir = mkdtempSync(path.join(tmpdir(), 'shell-path-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('uses what a terminal would have, then what it already had, then the usual places', async () => {
    const SHELL = shell('echo hello; PATH=/opt/nvm/bin:$PATH; export PATH; eval "$2"');
    const p = await shellPath({ env: { SHELL, PATH: '/usr/bin:/bin' }, home: '/home/x' });
    expect(p.split(':').slice(0, 4)).toEqual(['/opt/nvm/bin', '/usr/bin', '/bin', '/home/x/.local/bin']);
  });

  it('goes on without a shell that hangs, fails or is missing', async () => {
    for (const SHELL of [shell('sleep 30'), shell('exit 3'), path.join(dir, 'none')]) {
      const t = Date.now();
      expect(await shellPath({ env: { SHELL, PATH: '/usr/bin' }, home: '/home/x', timeout: 300 })).toMatch(/^\/usr\/bin:\/home\/x\/\.local\/bin/);
      expect(Date.now() - t).toBeLessThan(3000);
    }
  });

  it('does not wait for something a startup file left running', async () => {
    const SHELL = shell('sleep 20 & eval "$2"');
    const t = Date.now();
    expect(await shellPath({ env: { SHELL, PATH: '/usr/bin' }, home: '/home/x' })).toMatch(/^\/usr\/bin/);
    expect(Date.now() - t).toBeLessThan(3000);
  });
});

it('offers the companion that fits the computer', () => {
  expect(companionOs('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')).toBe('windows');
  expect(companionOs('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36')).toBe('linux');
  expect(companionOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBeNull();
});
