// Runs a command line twice on the same files: in real bash with GNU coreutils (a temporary folder) and in the app's
// shell (src/lib/shell, in memory), and gives what each printed, its status and the files it left, made comparable.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import init from '@sqlite.org/sqlite-wasm';
import { COMMANDS, makeShell, MemoryFs, sleepCommand, sqliteCommand } from '../../src/lib/shell';
import { sqlEngine } from '../../sandbox/sqlite-engine';

/** Files by path from the working folder ('a/b.txt') with their text; a path ending in '/' is an empty folder */
export type Files = Record<string, string>;

/** What a run left; texts as one character per byte, so both sides compare byte for byte */
export interface Outcome {
  stdout: string;
  /** stderr with bash's "bash: line N:" and "bash: -c: line N:" taken off each line */
  stderr: string;
  code: number;
  files: Files;
}

/** Where the working folder is in both: the shell's in memory, and what the temporary folder's path is shown as */
const HOME = '/w';

/**
 * The programs the cases are written against, as Ubuntu 24.04 has them (the image of Dockerfile): bash's version, then
 * the first line of each program's --version. Others word some errors otherwise (older coreutils; uutils, which Ubuntu
 * 26.04 has in their place), so the comparison holds only with these
 */
const REFERENCE = ['5.2', 'ls (GNU coreutils) 9.4', 'grep (GNU grep) 3.11', 'sed (GNU sed) 4.9', 'find (GNU findutils) 4.9.0', 'diff (GNU diffutils) 3.10', 'mawk 1.3.4 20240123', 'jq-1.7', 'sqlite3 3.45.1'];

/** The programs here that are not the reference's, as they say they are; none when this is the reference system */
export function notReference(): string[] {
  const script = 'echo "${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"; for p in ls grep sed find diff; do { "$p" --version 2>/dev/null || echo "$p: no --version"; } | head -n1; done; { awk -W version 2>/dev/null || echo "awk: not mawk"; } | head -n1; jq --version 2>/dev/null || echo "no jq"; echo "sqlite3 $(sqlite3 -version 2>/dev/null | cut -d" " -f1)"';
  const here = spawnSync('bash', ['-c', script], { encoding: 'utf8' }).stdout?.split('\n') ?? [];
  return REFERENCE.flatMap((want, i) => (here[i] === want ? [] : [`${here[i] || 'no bash'}, not ${want}`]));
}

/** stderr made comparable: bash's line prefixes taken off, and the quotes coreutils print in a UTF-8 locale as ASCII */
const gist = (s: string) => s.replace(/^bash: (-c: )?line \d+: /gm, '').replace(/\u00e2\u0080[\u0098\u0099]/g, "'");

/** diff -u's headers carry times: kept as the names only */
const untimed = (s: string) => s.replace(/^((?:---|\+\+\+) \S+)\t.*$/gm, '$1');

function readTree(root: string): Files {
  const out: Files = {};
  const walk = (dir: string, rel: string) => {
    const names = readdirSync(dir).sort();
    if (!names.length && rel) out[`${rel}/`] = '';
    for (const n of names) {
      const p = join(dir, n);
      const r = rel ? `${rel}/${n}` : n;
      if (statSync(p).isDirectory()) walk(p, r);
      else out[r] = readFileSync(p, 'latin1');
    }
  };
  walk(root, '');
  return out;
}

export function runReference(line: string, files: Files): Outcome {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'shell-diff-')));
  const root = join(base, 'w');
  mkdirSync(root);
  try {
    for (const [p, text] of Object.entries(files)) {
      if (p.endsWith('/')) mkdirSync(join(root, p), { recursive: true });
      else {
        mkdirSync(dirname(join(root, p)), { recursive: true });
        writeFileSync(join(root, p), text);
      }
    }
    const r = spawnSync('bash', ['-c', line], { cwd: root, encoding: 'latin1', env: { PATH: process.env.PATH, HOME: root, USER: 'user', LC_ALL: 'C.UTF-8', TZ: 'UTC' }, timeout: 10_000 });
    const local = (s: string) => s.replaceAll(root, HOME);
    return { stdout: local(untimed(r.stdout)), stderr: local(gist(r.stderr)), code: r.status ?? -1, files: readTree(root) };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

// sqlite3 on SQLite's WebAssembly build, as the sandbox runs it
const sqlite = sqlEngine(await init());
const shell = makeShell({ commands: [...COMMANDS, sleepCommand(), sqliteCommand(async () => sqlite)], missing: () => undefined, limits: { stdout: 1 << 20, stderr: 1 << 20, buffer: 1 << 24 } });

/** Bytes as one character each, as the reference's output is read */
const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');

export async function runShell(line: string, files: Files): Promise<Outcome> {
  const fs = new MemoryFs();
  await fs.mkdir(HOME);
  for (const [p, text] of Object.entries(files)) {
    const parts = `${HOME}/${p}`.split('/').filter(Boolean);
    for (let i = 1; i < parts.length + (p.endsWith('/') ? 1 : 0); i++) {
      const d = `/${parts.slice(0, i).join('/')}`;
      if (!(await fs.stat(d))) await fs.mkdir(d);
    }
    if (!p.endsWith('/')) await fs.write(`${HOME}/${p}`, new TextEncoder().encode(text));
  }
  const r = await shell.run(line, { fs, cwd: HOME, env: { HOME, USER: 'user', PATH: '/bin', TZ: 'UTC' }, signal: AbortSignal.timeout(10_000) });
  const tree: Files = {};
  const walk = async (dir: string, rel: string) => {
    const entries = (await fs.readdir(dir)).sort((a, b) => (a.name < b.name ? -1 : 1));
    if (!entries.length && rel) tree[`${rel}/`] = '';
    for (const e of entries) {
      const r2 = rel ? `${rel}/${e.name}` : e.name;
      if (e.stat.kind === 'dir') await walk(`${dir}/${e.name}`, r2);
      else tree[r2] = latin1(await fs.read(`${dir}/${e.name}`));
    }
  };
  await walk(HOME, '');
  return { stdout: untimed(latin1(r.stdout)), stderr: gist(latin1(r.stderr)), code: r.code, files: tree };
}
