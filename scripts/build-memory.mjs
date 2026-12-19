import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '../companion');
export function buildMemory(out = dir) {
  const framework = path.join(process.env.SystemRoot, 'Microsoft.NET');
  const compiler = ['Framework64', 'Framework'].map(d => path.join(framework, d, 'v4.0.30319', 'csc.exe')).find(p => fs.existsSync(p));
  if (!compiler) throw Error('Windows .NET Framework compiler unavailable');
  const exe = path.join(out, 'MemoryMonitor.exe');
  const source = path.join(dir, 'MemoryMonitor.cs');
  if (!fs.existsSync(exe) || fs.statSync(exe).mtimeMs < fs.statSync(source).mtimeMs) {
    execFileSync(compiler, ['/nologo', '/optimize+', '/reference:System.Management.dll', '/out:' + exe, source],
      { windowsHide: true, stdio: 'inherit' });
  }
  return exe;
}

// Refresh existing development installs when rebuilding the extension.
if (process.platform === 'win32' && path.resolve(process.argv[1]) === import.meta.filename && fs.existsSync(path.join(dir, 'host.cmd'))) {
  try { buildMemory(); } catch (e) { console.warn('Windows memory monitoring unavailable:', e.message); }
}
