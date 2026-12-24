/**
 * Where the agent CLIs are, on Linux and macOS. A browser started from the
 * desktop has the desktop session's PATH, which lacks what a terminal's startup
 * files add: a claude or codex installed with nvm, for example. So the user's
 * own shell is asked once, the way code editors do it.
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const MARK = '__PAGE_REMIX_ENV__';
const TIMEOUT_MS = 6000;
/** common places for per-user installs, for when the shell gives no answer */
const USUAL = ['.local/bin', '.npm-global/bin', '.volta/bin', '.bun/bin', '.claude/local'];

/** The PATH in what `echo MARK; env; echo MARK` printed, or ''. Startup files may print things around it. */
export function pathFrom(output) {
  const env = String(output).split(MARK)[1] ?? '';
  return /^PATH=(.*)$/m.exec(env)?.[1].trim() ?? '';
}

export function mergePaths(...lists) {
  return [...new Set(lists.flatMap((l) => l.split(':')).filter((d) => path.isAbsolute(d)))].join(':');
}

function askShell(shell, env, timeout) {
  return new Promise((resolve) => {
    // -i because nvm and others are set up in the interactive startup file (.bashrc, .zshrc).
    // detached: its own session, so it can't take over the terminal the installer runs in.
    const child = spawn(shell, ['-ilc', `echo ${MARK}; env; echo ${MARK}`], { env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
      done();
    }, timeout);
    const done = () => {
      clearTimeout(timer);
      child.stdout.destroy();
      resolve(pathFrom(out));
    };
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.on('error', done);
    // not 'close': something a startup file left running may keep the pipe open
    child.on('exit', () => setTimeout(done, 50));
  });
}

export async function shellPath({ env = process.env, home = os.homedir(), timeout = TIMEOUT_MS } = {}) {
  const shell = env.SHELL || os.userInfo().shell || '/bin/sh';
  const found = path.isAbsolute(shell) ? await askShell(shell, env, timeout) : '';
  return mergePaths(found, env.PATH ?? '', USUAL.map((d) => path.join(home, d)).join(':'));
}

let ready;
/** Adds the shell's PATH to this process, once. Windows programs already get the user's full PATH. */
export function useShellPath() {
  if (process.platform === 'win32') return Promise.resolve();
  return (ready ??= shellPath().then(
    (p) => void (process.env.PATH = p),
    () => {},
  ));
}
