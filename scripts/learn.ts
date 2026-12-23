/**
 * Turn a recording (exported from the Learn tab) into a mod, using the AI
 * agent CLI you're already logged in to: Codex (ChatGPT plan) or Claude Code.
 *
 *   npm run learn -- recording.json --goal "which channels I watch" [--agent codex|claude] [--out file] [--model m]
 *
 * The agent runs in an empty temp folder with no tools/write access; it only
 * sees the prompt (format docs + example + redacted recording + your goal).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLearnPrompt, buildRepairPrompt, extractJsonObject } from '../src/core/learn';
import type { RecordingExport } from '../src/core/recording';
import { parseMod, summarizePermissions } from '../src/core/validate';

type Agent = 'codex' | 'claude';

function parseArgs(argv: string[]) {
  const out: { file?: string; goal?: string; agent?: Agent; out?: string; model?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--goal') out.goal = argv[++i];
    else if (a === '--agent') out.agent = argv[++i] as Agent;
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--model') out.model = argv[++i];
    else if (!a.startsWith('--')) out.file = a;
  }
  return out;
}

const quote = (a: string) => (a === '' || /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

function run(cmd: string, args: string[], input: string, cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // shell: true so Windows finds npm-installed .cmd shims
    const child = spawn([cmd, ...args.map(quote)].join(' '), { cwd, shell: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill(), 10 * 60_000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

async function hasCommand(cmd: string) {
  try {
    const r = await run(cmd, ['--version'], '', os.tmpdir());
    return r.code === 0;
  } catch {
    return false;
  }
}

async function ask(agent: Agent, prompt: string, model: string | undefined, workDir: string): Promise<string> {
  if (agent === 'codex') {
    const outFile = path.join(workDir, 'last-message.txt');
    const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--ephemeral', '--color', 'never', '-o', outFile];
    if (model) args.push('-m', model);
    args.push('-');
    const r = await run('codex', args, prompt, workDir);
    if (r.code !== 0) throw new Error(`codex failed (${r.code}): ${r.stderr.slice(-2000)}`);
    return fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : r.stdout;
  }
  const args = ['-p', '--output-format', 'text', '--tools', '', '--no-session-persistence'];
  if (model) args.push('--model', model);
  const r = await run('claude', args, prompt, workDir);
  if (r.code !== 0) throw new Error(`claude failed (${r.code}): ${r.stderr.slice(-2000)}`);
  return r.stdout;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file || !args.goal) {
    console.error('Usage: npm run learn -- <recording.json> --goal "what you want to see" [--agent codex|claude] [--out file] [--model m]');
    process.exit(2);
  }
  const recording = JSON.parse(fs.readFileSync(args.file, 'utf8')) as RecordingExport;
  if (recording.format !== 'sitemod-recording/1') throw new Error('Not a recording exported from the Learn tab');

  const agent: Agent = args.agent ?? ((await hasCommand('codex')) ? 'codex' : 'claude');
  console.log(`Using ${agent}. ${recording.endpoints.length} endpoints from ${recording.site}.`);

  const root = path.resolve(import.meta.dirname, '..');
  const base = buildLearnPrompt({
    goal: args.goal,
    recording,
    formatDoc: fs.readFileSync(path.join(root, 'docs/mod-format.md'), 'utf8'),
    designDoc: fs.readFileSync(path.join(root, 'docs/mod-design.md'), 'utf8'),
    exampleMod: fs.readFileSync(path.join(root, 'mods/reddit-subreddit-insights.sitemod.json'), 'utf8'),
    agentName: agent === 'codex' ? 'Codex' : 'Claude Code',
  });

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitemods-learn-'));
  let prompt = base;
  for (let attempt = 1; attempt <= 3; attempt++) {
    console.log(`Attempt ${attempt}: asking ${agent}…`);
    const reply = await ask(agent, prompt, args.model, workDir);
    const json = extractJsonObject(reply);
    const result: ReturnType<typeof parseMod> = json
      ? parseMod(json)
      : { ok: false, errors: ['The reply did not contain a JSON object'] };
    if (result.ok) {
      const outFile = args.out ?? path.join('learn-out', `${result.mod.id}.sitemod.json`);
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, `${JSON.stringify(result.mod, null, 2)}\n`);
      const s = summarizePermissions(result.mod);
      console.log(`\nValid mod written to ${outFile}`);
      console.log(`  "${result.mod.name}": ${Object.keys(result.mod.sources).length} sources, ${Object.keys(result.mod.datasets).length} datasets`);
      if (s.reads.length) console.log(`  fetches: ${s.reads.map((r) => r.url).join(', ')}`);
      if (s.observes.length) console.log(`  observes: ${s.observes.map((o) => o.label).join(', ')}`);
      for (const w of result.warnings) console.log(`  note: ${w}`);
      console.log('\nImport it in the extension (Import tab → Open file…).');
      return;
    }
    console.log(`  invalid: ${result.errors.slice(0, 5).join('; ')}${result.errors.length > 5 ? ' …' : ''}`);
    prompt = buildRepairPrompt(base, reply, result.errors);
  }
  console.error('Could not get a valid mod after 3 attempts.');
  process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
