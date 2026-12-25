import { describe, expect, it } from 'vitest';
import { COMMANDS, FsError, makeShell, MemoryFs, type ShellFs } from '.';
import type { Command } from './types';

const shell = makeShell({ commands: COMMANDS, missing: (name) => (name === 'python3' ? 'not in this shell; use node' : undefined), limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 } });

async function sh(line: string, files: Record<string, string> = {}, o: { tty?: boolean; fs?: ShellFs } = {}) {
  const fs = o.fs ?? new MemoryFs(Object.fromEntries(Object.entries(files).map(([k, v]) => [`/w/${k}`, v])));
  if (!(await fs.stat('/w'))) await fs.mkdir('/w');
  const r = await shell.run(line, { fs, cwd: '/w', env: { HOME: '/w', USER: 'user', PATH: '/bin' }, tty: o.tty, signal: new AbortController().signal });
  const dec = new TextDecoder();
  return { out: dec.decode(r.stdout), err: dec.decode(r.stderr), code: r.code, cut: r.cut, fs };
}

describe('the shell', () => {
  it('runs the lines models wrote in the experiment', async () => {
    const files = { 'data/sales.csv': 'date,region,amount\n2026-11-02,north,1200\n2026-11-09,south,850\n2026-11-16,north,430\n2026-11-23,east,990\n' };
    expect((await sh('tail -n +2 data/sales.csv | cut -d, -f2 | sort | uniq -c', files)).out).toBe('      1 east\n      2 north\n      1 south\n');
    expect((await sh('tail -n +2 data/sales.csv | sort -t, -k3,3nr | head -n 1', files)).out).toBe('2026-11-02,north,1200\n');
    expect((await sh('head -5 data/sales.csv; echo; wc -l data/sales.csv', files)).out).toMatch(/\n\n5 data\/sales.csv\n$/);
  });

  it('renames with a loop and parameter expansion', async () => {
    const r = await sh('for f in *" Weekly.md"; do d="${f%% Weekly.md}"; mv "$f" "${d}-weekly.md"; done && ls', { '2026-11-02 Weekly.md': 'a', '2026-11-09 Weekly.md': 'b', 'README.md': 'r' });
    expect(r.out).toBe('2026-11-02-weekly.md\n2026-11-09-weekly.md\nREADME.md\n');
    expect(r.code).toBe(0);
  });

  it('says what a missing command is, and which finds only what is there', async () => {
    const r = await sh('python3 x.py; which python3 grep cd; echo $?; command -v cd; type ls');
    expect(r.err).toBe('bash: line 1: python3: not in this shell; use node\n');
    expect(r.out).toBe('/bin/grep\n1\ncd\nls is /bin/ls\n');
    expect((await sh('curl x')).err).toBe('bash: line 1: curl: command not found\n');
    expect((await sh('curl x')).code).toBe(127);
  });

  it('starts a command that can go on in the background, with the line going on after it, and refuses & after any other before running anything', async () => {
    const started: string[][] = [];
    const film: Command = { name: 'film', summary: '', usage: 'film', run: async () => 1, background: async (ctx) => (started.push(ctx.argv), ctx.argv[1] === 'no' ? 1 : 0) };
    const tasks = makeShell({ commands: [...COMMANDS, film], missing: () => undefined, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 } });
    const run = async (line: string) => {
      started.length = 0;
      const r = await tasks.run(line, { fs: new MemoryFs({ '/w/a': '' }), cwd: '/w', env: {}, signal: new AbortController().signal });
      return { out: new TextDecoder().decode(r.stdout), err: new TextDecoder().decode(r.stderr), code: r.code };
    };
    expect(await run('for n in 1 2; do film "a $n" & done; film no & echo "$?"')).toEqual({ out: '1\n', err: '', code: 0 });
    expect(started).toEqual([['film', 'a 1'], ['film', 'a 2'], ['film', 'no']]);
    expect(await run('true && film b & false && film c & echo on')).toMatchObject({ out: 'on\n', code: 0 });
    expect(started).toEqual([['film', 'b']]);
    expect((await run('film x')).code).toBe(1);
    for (const line of ['echo made; sleep 1 &', 'echo made; film x | cat &', 'echo made; { film x; } &']) {
      const r = await run(line);
      expect(r, line).toMatchObject({ out: '', code: 2 });
      expect(r.err, line).toMatch(/& may follow only film here, and not in a pipe or a group: run this without &/);
      expect(started, line).toEqual([]);
    }
  });

  it('times a pipeline or a compound command as bash does, and gives no CPU time it does not know', async () => {
    const real = String.raw`real\t0m0\.\d{3}s\nuser\t-\nsys\t-\n`;
    const whole = await sh('time { echo a; echo b; } | wc -l; time');
    expect(whole).toMatchObject({ out: '2\n', code: 0 });
    expect(whole.err).toMatch(new RegExp(`^\\n${real}\\n${real}$`));
    const posix = await sh('time -p -- ls none 2>/dev/null || echo "$?"');
    expect(posix.out).toBe('2\n');
    expect(posix.err).toMatch(/^real \d\.\d\d\nuser -\nsys -\n$/);
    expect((await sh('time -- true')).err).toMatch(/^real \d\.\d\d\nuser -\nsys -\n$/);
    expect(await sh('{ time echo a; } 2>/dev/null; type time')).toMatchObject({ out: 'a\ntime is a shell keyword\n', err: '' });
    // Once where it is written twice, with !, and where the command leaves what it is in
    const once = async (line: string) => {
      const { out, err, code } = await sh(`TIMEFORMAT='%0R s'; ${line}`);
      return [out, err, code];
    };
    expect(await once('time time true; echo $?')).toEqual(['0\n', '0 s\n', 0]);
    expect(await once('! time true || time ! true; echo $?')).toEqual(['1\n', '0 s\n0 s\n', 0]);
    expect(await once('f() { time return 4; }; f; echo $?; for i in 1 2; do time break; done; echo $i; time exit 3; echo no')).toEqual(['4\n1\n', '0 s\n0 s\n0 s\n', 3]);
    expect(await once('set -e; time ! true; if time false; then :; fi; time false; echo no')).toEqual(['', '0 s\n0 s\n0 s\n', 1]);
    expect(await once("TIMEFORMAT='%U %P %% %'; time true; TIMEFORMAT=; time true; TIMEFORMAT='a%2x'; time true")).toEqual(['', "- - % %\nbash: line 1: TIMEFORMAT: `x': invalid format character\n", 0]);
    expect((await sh('echo a; ls | time wc')).err).toMatch(/not supported in this shell: time after a \| \(put it before the pipeline/);
    expect((await sh('time && echo a')).err).toMatch(/syntax error near unexpected token `&&'/);
    expect((await sh('time=5; echo $time "time" time')).out).toBe('5 time time\n');
  });

  it('stops at what it does not take, before running anything', async () => {
    for (const line of ['sleep 1 &', 'a=(1 2)', 'cat <(ls)', 'eval ls', 'echo ${!x}', 'select x in a; do :; done']) {
      const r = await sh(`touch made; ${line}`);
      expect(r.code, line).toBe(2);
      expect(r.err, line).toMatch(/not supported in this shell/);
      if (line.startsWith('eval')) continue;
      expect(await r.fs.stat('/w/made'), line).toBeNull();
      expect(r.err, line).toMatch(/\(nothing of the command line ran: it is read whole before any of it runs\)\n$/);
    }
    expect((await sh("bash -c 'a=(1)'")).err).toMatch(/nothing of this script ran/);
  });

  it('runs functions: arguments, local variables, return, recursion within a depth, redirections and pipes on a call', async () => {
    const r = await sh(
      [
        'up() { local s="$*"; echo "${s^^} ($#)"; }',
        'function count { grep -c "$1" "$2"; }',
        'sum() { local t=0; for n in "$@"; do t=$((t + n)); done; echo $t; return $(( t > 9 )); }',
        'up a b; count x f.txt; sum 1 2 3; echo "sum=$? s=[$s] t=[$t]"; sum 5 6 > out.txt; echo $?; cat out.txt; up q | tr Q W'
      ].join('\n'),
      { 'f.txt': 'x\ny\nx\n' }
    );
    expect(r.out).toBe('A B (2)\n2\n6\nsum=0 s=[] t=[]\n1\n11\nW (1)\n');
    const known = await sh('up() { :; }; type up; command -v up; which up; echo $?; type function; up() ( exit 4 ); up; echo $?; unset -f up; up');
    expect(known.out).toBe('up is a function\nup\n1\nfunction is a shell keyword\n4\n');
    expect(known.err).toBe('bash: line 1: up: command not found\n');
    // Past the depth, every call is left and the outermost gives 1; xargs and env run programs, which see no function
    const deep = await sh('f() { f; }; f; echo "f=$?"; g() { echo g; }; echo x | xargs g; env g; echo $?');
    expect(deep.out).toBe('f=1\n127\n');
    expect(deep.err).toMatch(/^bash: line 1: f: maximum function nesting level exceeded \(1000\)\n/);
  });

  // What it does as bash does is compared with bash (scripts/shell-diff)
  it('runs a script file by its path too, with the program its #! line names; ends one that runs itself', async () => {
    const files = { 'a.sh': '#!/bin/bash -e\necho "$0 $1"\nfalse\necho no\n', 'plain.sh': 'echo plain\n', 'b.py': '#! /usr/bin/env python3\nprint(1)\n', 'loop.sh': 'bash loop.sh\n', 'odd.sh': 'echo a\nx=(1 2)\n' };
    const r = await sh('./a.sh x; echo $?; plain=1 ./plain.sh; ./b.py', files);
    expect(r.out).toBe('./a.sh x\n1\nplain\n');
    expect(r.err).toBe('bash: line 1: python3: not in this shell; use node\n');
    expect(await sh('bash loop.sh', files)).toMatchObject({ code: 1, err: 'bash: more than 100 shells, each run by the one before\n' });
    expect((await sh('bash odd.sh', files)).err).toMatch(/^odd\.sh: line 2: not supported in this shell: .* \(nothing of this script ran/);
    expect((await sh('echo ls | bash')).err).toMatch(/not supported in this shell: reading the script from standard input/);
    expect((await sh('bash -x a.sh', files)).err).toBe('bash: not supported in this shell: bash -x\n');
  });

  it('writes redirections, pipes and here-documents', async () => {
    const r = await sh("cat > notes.md <<'EOF'\n# $HOME\nline\nEOF\nwc -l < notes.md; echo more >> notes.md; cat notes.md 2>&1 | tail -1; mkdir -p a/b && echo x > a/b/c.txt && cat a/b/c.txt");
    expect(r.out).toBe('2\nmore\nx\n');
    expect(r.err).toBe('');
  });

  it('keeps set -e, pipefail and exit statuses as bash does', async () => {
    expect((await sh('set -e; false; echo no')).out).toBe('');
    expect((await sh('set -e; false || echo yes; echo after')).out).toBe('yes\nafter\n');
    expect((await sh('set -o pipefail; false | true; echo $?')).out).toBe('1\n');
    expect((await sh('exit 3')).code).toBe(3);
    expect((await sh('! true; echo $?')).out).toBe('1\n');
  });

  it('keeps the start and the end of a long output, cut at line breaks, saying which lines and bytes were left out', async () => {
    const full = Array.from({ length: 100000 }, (_, i) => `${i + 1}\n`).join('');
    const r = await sh('seq 1 100000');
    // Two thirds of 8,000 bytes for the start, ending after its last line break; a third for the end, from its first
    const gap = r.cut.stdout!;
    expect(gap).toEqual({ at: 5333, bytes: full.length - r.out.length, from: 1289, to: 99556 });
    expect(r.out).toBe(full.slice(0, gap.at) + full.slice(gap.at + gap.bytes));
    expect(r.out.slice(0, gap.at)).toMatch(/\n1288\n$/);
    expect(r.out.slice(gap.at)).toMatch(/^99557\n[^]*\n100000\n$/);
    expect(r.out.length).toBeLessThanOrEqual(8000);
    expect(r.cut.stderr).toBeUndefined();
    expect((await sh('seq 1 1000000 | head -n 2')).out).toBe('1\n2\n');
    expect((await sh('while true; do echo x; done | head -n 1; echo $?')).out).toBe('x\n0\n');
  });

  it('keeps all of an output that fits, and cuts one with no line break only between whole characters', async () => {
    const fits = await sh("printf '%07d\\n' $(seq 1 1000)");
    expect(fits.out.length).toBe(8000);
    expect(fits.cut).toEqual({});
    // 2,500 four-byte characters (10,000 bytes): 5,334 and 2,666 bytes would each cut one in two
    const r = await sh('for i in $(seq 2500); do printf 😀; done');
    expect(r.out).toBe('😀'.repeat(1333 + 666));
    expect(r.cut.stdout).toEqual({ at: 5332, bytes: 10000 - 5332 - 2664, from: 1, to: 1 });
  });

  it('keeps more of the end of stderr, where the error that stopped a line is', async () => {
    const r = await sh('seq 1 1000 >&2; echo done');
    const gap = r.cut.stderr!;
    // A third of 2,000 bytes for the start, two thirds for the end
    expect(r.err.slice(0, gap.at)).toMatch(/^1\n2\n[^]*\n193\n$/);
    expect(r.err.slice(gap.at)).toMatch(/^669\n[^]*\n1000\n$/);
    expect(gap).toEqual({ at: 664, bytes: 1900, from: 194, to: 668 });
    expect(r.out).toBe('done\n');
  });

  it('pads every number of seq -w to the wider of FIRST and LAST as written, across batches', async () => {
    expect((await sh("seq -w 12000 | sed -n '1p;9999p;10001p;12000p'; seq -w 12000 | wc -l")).out).toBe('00001\n09999\n10001\n12000\n12000\n');
    expect((await sh('seq -s, 10000 | tail -c 7')).out).toBe(',10000\n');
    expect((await sh('seq -w 1 5 10; seq -w 1 99.5 | head -1; seq -w 5. 1 12 | head -1')).out).toBe('01\n06\n01\n05\n');
    expect((await sh('seq -w -.5 1 2; seq -w 1 -1 -10 | head -3; seq -w 1.5 1 100.0 | head -1')).out).toBe('-0.5\n00.5\n01.5\n001\n000\n-01\n001.5\n');
  });

  it('can be aborted in an endless loop, ending with what it printed until then', async () => {
    const ctl = new AbortController();
    const onPrint = () => void setTimeout(() => ctl.abort(new Error('time')), 50);
    const r = await shell.run('echo started; while true; do :; done; echo never', { fs: new MemoryFs(), cwd: '/', signal: ctl.signal, onPrint });
    expect([r.code, new TextDecoder().decode(r.stdout)]).toEqual([143, 'started\n']);
  });

  it('shows the owner and its note on ls -l, stat, and on a terminal a footnote', async () => {
    const fs = new MemoryFs({ '/w/a.txt': 'hello' });
    const base = fs.stat.bind(fs);
    const readdir = fs.readdir.bind(fs);
    const note = (s: Awaited<ReturnType<typeof base>>, path: string) => (s && path.endsWith('a.txt') ? { ...s, owner: 'chat', mode: 0o444, note: 'mv it into the working folder to use it there' } : s);
    fs.stat = async (p) => note(await base(p), p);
    fs.readdir = async (p) => (await readdir(p)).map((e) => ({ ...e, stat: note(e.stat, e.name)! }));
    const r = await sh('ls -l', {}, { fs, tty: true });
    expect(r.out).toMatch(/^-r--r--r-- chat 5 \d{4}-\d\d-\d\d \d\d:\d\d a\.txt\n# chat: mv it into the working folder to use it there\n$/);
    expect((await sh('ls -l | cat', {}, { fs, tty: true })).out).not.toMatch(/#/);
    expect((await sh('stat a.txt', {}, { fs })).out).toMatch(/Relation: chat \(mv it into the working folder to use it there\)/);
  });

  it('answers help and --help for what is there', async () => {
    const r = await sh('help');
    expect(r.out).toMatch(/^ {2}grep {7}print lines that match/m);
    expect(r.out).not.toMatch(/python/);
    expect(r.out).toMatch(/^ {2}awk +run an awk program[^\n]*\n(?: {2}.*\n)* {2}jq +filter and reshape JSON/m);
    expect((await sh('sort --help')).out).toMatch(/^Usage: sort .*\nsort lines \(C locale/);
    // A command with a help of its own prints that
    const own = makeShell({ commands: [{ name: 'tool', summary: 'a tool', usage: 'tool X', ownHelp: true, run: async (c) => (await c.stdout.write(`own ${c.argv[1]}`), 0) }], missing: () => undefined, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 } });
    const r2 = await own.run('tool --help', { fs: new MemoryFs({}), cwd: '/', env: {}, signal: new AbortController().signal });
    expect(new TextDecoder().decode(r2.stdout)).toBe('own --help');
    expect((await sh('sort -z')).err).toBe("sort: invalid option -- 'z'\nTry 'sort --help' for more information.\n");
  });

  it('prints what has no bash to compare with: ls -l, tree, stat, file, du', async () => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEUlEQVR4nGNgYGD4z8DAwMAAAA0AAWvzK0cAAAAASUVORK5CYII='), (c) => c.charCodeAt(0));
    const fs = new MemoryFs({ '/w/a.txt': 'x'.repeat(2048), '/w/img/p.png': png, '/w/img/.h': '' });
    const run = (line: string) => sh(line, {}, { fs });
    expect((await run('ls -lh')).out).toMatch(/^-rw-r--r-- user 2\.0K \S+ \S+ a\.txt\ndrwxr-xr-x user    - \S+ \S+ img\n$/);
    expect((await run('tree')).out).toBe('.\n├── a.txt\n└── img\n    └── p.png\n\n1 directory, 2 files\n');
    expect((await run('stat -c "%n %s %F" a.txt img')).out).toBe('a.txt 2048 regular file\nimg 0 directory\n');
    expect((await run('file a.txt img/p.png img img/.h')).out).toBe('a.txt: ASCII text, with no line terminators\nimg/p.png: PNG image data, 2 x 3\nimg: directory\nimg/.h: empty\n'.replace(', with no line terminators', ''));
    // Sizes in 1K blocks, each file rounded up
    expect((await run('du -sh img; du -a | tail -1')).out).toBe('1.0K\timg\n3\t.\n');
  });

  it('keeps bytes as they are through cat, cp and redirections', async () => {
    const bin = Uint8Array.from([0, 255, 10, 200, 1]);
    const fs = new MemoryFs({ '/w/b.bin': bin });
    await sh('cat b.bin > c.bin; cp b.bin d.bin; cat < b.bin | tee e.bin > /dev/null', {}, { fs });
    for (const f of ['c', 'd', 'e']) expect(await fs.read(`/w/${f}.bin`)).toEqual(bin);
    expect((await sh('grep . b.bin', {}, { fs })).err).toBe('grep: b.bin: binary file matches\n');
    expect((await sh('grep -c . b.bin', {}, { fs })).out).toBe('2\n');
  });

  it('prints the errors a filesystem gives as coreutils do, and the words of one it does not know', async () => {
    const fs = new MemoryFs({ '/w/a.txt': 'a' });
    fs.remove = async () => {
      throw new FsError('EROFS');
    };
    fs.read = async () => {
      throw new FsError('E2BIG', 'too much to read at once: name fewer files');
    };
    const r = await sh('rm a.txt; cat a.txt', {}, { fs });
    expect(r.err).toBe("rm: cannot remove 'a.txt': Read-only file system\ncat: a.txt: too much to read at once: name fewer files\n");
    expect(r.code).toBe(1);
  });

  it('finds what changed after a file, and reads a file whole with $(< file)', async () => {
    const fs = new MemoryFs({ '/w/old.txt': 'o', '/w/mark': '', '/w/new.txt': 'n\nm\n' });
    expect((await sh('find . -newer mark', {}, { fs })).out).toBe('./new.txt\n');
    expect((await sh('x=$(< new.txt); echo "$x"', {}, { fs })).out).toBe('n\nm\n');
  });

  it('lays names out in columns on a terminal only', async () => {
    const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`file-${String(i).padStart(2, '0')}.md`, '']));
    expect((await sh('ls', files, { tty: true })).out.split('\n')[0]).toBe('file-00.md  file-02.md  file-04.md  file-06.md  file-08.md  file-10.md');
    expect((await sh('ls', files)).out.split('\n')).toHaveLength(13);
  });

  it('refuses the rest of what bash has and it does not', async () => {
    for (const line of ['exec ls', 'source x.sh', 'echo > |x', 'echo ${a[0]}', 'echo $!', 'select x in a; do :; done', 'ls >| f', 'echo hi 3>f', 'set -x'])
      expect((await sh(line)).err, line).toMatch(/not supported in this shell|syntax error/);
  });
});
