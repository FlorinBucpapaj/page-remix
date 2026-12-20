/**
 * The files the companion needs to run voice input, copied out of node_modules
 * for this platform only: transcribe-cpp (speech model engine, with its prebuilt
 * native library), koffi (how it calls that library), and onnxruntime-node (the
 * filler-word cleanup model). The packaged companion carries them and unpacks
 * them next to itself on install.
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const nm = path.join(root, 'node_modules');
const tuple = `${process.platform}-${process.arch}`;

/** Files that are only for developers (types, maps, sources, docs). */
const skip = (rel) => /\.(d\.ts|map|md|cc|cpp|h|hpp|c)$/i.test(rel) || /^(src|vendor|doc|docs|test|tests|scripts)(\/|$)/.test(rel);

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else out.push(path.relative(base, p).replace(/\\/g, '/'));
  }
  return out;
}

/** [{from, to}] with `to` relative to the runtime folder (node_modules/...). */
export function speechRuntimeFiles() {
  const files = [];
  const add = (pkg, filter = (rel) => !skip(rel)) => {
    const dir = path.join(nm, pkg);
    if (!fs.existsSync(dir)) throw new Error(`Missing ${pkg}: run npm install`);
    for (const rel of walk(dir)) if (filter(rel)) files.push({ from: path.join(dir, rel), to: `node_modules/${pkg}/${rel}` });
  };
  add('transcribe-cpp');
  add('koffi', (rel) => /\.(c?js|json)$/.test(rel) && !/^(doc|vendor|test)\//.test(rel));
  add(`@koromix/koffi-${process.platform}-${process.arch}`);
  // the prebuilt engine for this platform (Vulkan + CPU on Windows and Linux)
  const provider = fs.readdirSync(path.join(nm, '@transcribe-cpp')).find((d) => d.startsWith(tuple));
  if (!provider) throw new Error(`No @transcribe-cpp build for ${tuple}`);
  add(`@transcribe-cpp/${provider}`, () => true);
  add('onnxruntime-common', (rel) => !skip(rel) && !rel.startsWith('dist/esm/') && !rel.startsWith('lib/'));
  // onnxruntime: the JS, and only this platform's CPU runtime
  const bin = `bin/napi-v6/${process.platform}/${process.arch}/`;
  const keep = new Set(['onnxruntime_binding.node', 'onnxruntime.dll', 'libonnxruntime.so.1', 'libonnxruntime.1.dylib']);
  add('onnxruntime-node', (rel) => (rel.startsWith('dist/') && rel.endsWith('.js')) || rel === 'package.json' || (rel.startsWith(bin) && keep.has(rel.slice(bin.length))));
  return files;
}

/** Copies the runtime into `dest` (for testing the packaged layout). */
export function stageSpeechRuntime(dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  for (const f of speechRuntimeFiles()) {
    const to = path.join(dest, f.to);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(f.from, to);
  }
  return dest;
}
