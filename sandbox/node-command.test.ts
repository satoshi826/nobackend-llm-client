// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseNodeArgs } from './node-command';
import { runJob, type PageLink } from './shell-host';
import type { NodeJob, PageNews, Parsed, ParseScript, ShellEntry, ShellJob } from './shell-protocol';

describe('parseNodeArgs', () => {
  it('reads -e, a file, - and nothing as what runs, with the arguments after it', () => {
    expect(parseNodeArgs(['-e', '1', 'a'])).toEqual({ kind: 'code', code: '1', args: ['a'] });
    expect(parseNodeArgs(['tool.js', '-x'])).toEqual({ kind: 'file', path: 'tool.js', args: ['-x'] });
    expect(parseNodeArgs(['-', 'a'])).toEqual({ kind: 'stdin', args: ['a'] });
    expect(parseNodeArgs([])).toEqual({ kind: 'stdin', args: [] });
  });

  it('reads --input-type for code given with -e or on stdin, and refuses it with a file, as Node does', () => {
    expect(parseNodeArgs(['--input-type=module', '-e', '1'])).toEqual({ kind: 'code', code: '1', args: [], module: true });
    expect(parseNodeArgs(['--input-type=commonjs'])).toEqual({ kind: 'stdin', args: [], module: false });
    expect(parseNodeArgs(['--input-type=module', 'a.js'])).toEqual({ kind: 'error', message: '--input-type can only be used with string input via --eval, --print, or STDIN' });
    expect(parseNodeArgs(['--input-type=wasm', '-e', '1'])).toEqual({ kind: 'error', message: '--input-type must be "module" or "commonjs"' });
  });

  it('reads -c / --check as parsing the file or stdin, and --test as running the test files its patterns name', () => {
    expect(parseNodeArgs(['-c', 'a.js'])).toEqual({ kind: 'check', path: 'a.js' });
    expect(parseNodeArgs(['a.js', '--check'])).toEqual({ kind: 'file', path: 'a.js', args: ['--check'] });
    expect(parseNodeArgs(['--check'])).toEqual({ kind: 'check' });
    expect(parseNodeArgs(['--check', '-'])).toEqual({ kind: 'check' });
    expect(parseNodeArgs(['--test'])).toEqual({ kind: 'test', patterns: [] });
    expect(parseNodeArgs(['--test', 'test/', '**/*.spec.js'])).toEqual({ kind: 'test', patterns: ['test/', '**/*.spec.js'] });
  });

  it('refuses --check with --test or -e, as Node does (exit 9)', () => {
    expect(parseNodeArgs(['--check', '--test'])).toEqual({ kind: 'error', message: 'either --test or --check can be used, not both' });
    expect(parseNodeArgs(['--test', '-c'])).toEqual({ kind: 'error', message: 'either --test or --check can be used, not both' });
    expect(parseNodeArgs(['-c', '-e', '1'])).toEqual({ kind: 'error', message: 'either --check or --eval can be used, not both' });
    expect(parseNodeArgs(['--test', '--watch'])).toEqual({ kind: 'error', message: 'bad option: --watch' });
  });
});

// node in the shell's worker, its files served as the app serves them, the page answering what it is asked: the jobs
// it is given to run (run ends at once, printing nothing) and the scripts it is given to parse (as `parsed` says)
const enc = new TextEncoder();
const dec = new TextDecoder();
async function shell(line: string, files: Record<string, string>, parsed: (s: ParseScript) => Parsed = () => null) {
  const entries: ShellEntry[] = [{ id: '/', path: '/', kind: 'dir', size: 0, mtime: 0, mode: 0o755, owner: 'user' }];
  const dirs = new Set(['/user']);
  for (const path of Object.keys(files)) for (let d = path.slice(0, path.lastIndexOf('/')); d; d = d.slice(0, d.lastIndexOf('/'))) dirs.add(d);
  for (const d of [...dirs].sort()) entries.push({ id: d, path: d, kind: 'dir', size: 0, mtime: 0, mode: 0o755, owner: 'user' });
  for (const [path, text] of Object.entries(files)) entries.push({ id: path, path, kind: 'file', size: enc.encode(text).length, mtime: 0, mode: 0o644, owner: 'user' });
  const job: ShellJob = { line, cwd: '/user', env: {}, tty: false, tree: entries, scratch: [], missing: {}, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 }, code: 'run', languages: ['javascript', 'python'], curl: true, sees: false };
  const asked: { parse: ParseScript[][]; run: NodeJob[] } = { parse: [], run: [] };
  let news: (m: PageNews) => void = () => {};
  const page: PageLink = {
    post(m) {
      if ('parse' in m) {
        asked.parse.push(m.parse.scripts);
        queueMicrotask(() => news({ parsed: m.parse.n, result: m.parse.scripts.map(parsed) }));
      } else if ('nodeStart' in m) {
        asked.run.push(m.nodeStart.job);
        queueMicrotask(() => news({ nodeEnded: m.nodeStart.n, result: { code: 0, stdout: '', stderr: '', stdoutChars: 0, stderrChars: 0, written: {}, removed: [], dirs: [] } }));
      }
    },
    onNews(f) {
      news = f;
    }
  };
  const ch = new MessageChannel();
  ch.port1.onmessage = (e: MessageEvent<{ n: number; id: string }>) => {
    const text = files[e.data.id];
    ch.port1.postMessage(text === undefined ? { n: e.data.n, code: 'ENOENT' } : { n: e.data.n, data: enc.encode(text) });
  };
  const r = await runJob(job, ch.port2, page);
  ch.port1.close();
  if ('error' in r) throw new Error(r.error);
  return { code: r.code, stdout: dec.decode(r.stdout), stderr: dec.decode(r.stderr), ...asked };
}

describe('node --check', () => {
  it('parses a file as Node loads it: .mjs as a module, .cjs as CommonJS, .js by package.json, else either way', async () => {
    const files = { '/user/a.mjs': 'x', '/user/b.cjs': 'x', '/user/c.js': 'x', '/user/pkg/package.json': '{ "type": "module" }', '/user/pkg/lib/d.js': 'x' };
    const kinds = async (file: string) => (await shell(`node --check ${file}`, files)).parse.map((list) => list.map((s) => s.kind));
    expect(await kinds('a.mjs')).toEqual([['module']]);
    expect(await kinds('b.cjs')).toEqual([['commonjs']]);
    expect(await kinds('pkg/lib/d.js')).toEqual([['module']]);
    expect(await kinds('c.js')).toEqual([['commonjs', 'module']]);
    // Nothing runs
    expect((await shell('node -c c.js', files)).run).toEqual([]);
  });

  it("says nothing when it parses; else prints where, the line and a caret as Node does, exit 1; a .js file with module syntax gets the module's error", async () => {
    const bad = (s: ParseScript): Parsed => (s.kind === 'commonjs' ? { message: 'Cannot use import statement outside a module', line: 1, col: 1 } : s.code.includes('+;') ? { message: "Unexpected token ';'", line: 2, col: 7 } : null);
    expect(await shell('node -c ok.js', { '/user/ok.js': 'const a = 1;' }, () => null)).toMatchObject({ code: 0, stdout: '', stderr: '' });
    const r = await shell('node --check m.js', { '/user/m.js': "import x from './x.js';\n\tx(1 +;\n" }, bad);
    expect(r).toMatchObject({ code: 1, stdout: '', stderr: "/user/m.js:2\n\tx(1 +;\n\t     ^\n\nSyntaxError: Unexpected token ';'\n" });
    // No column (WebKit): no caret
    const noCol = await shell('node -c a.cjs', { '/user/a.cjs': 'a +' }, () => ({ message: 'Unexpected end of script', line: 1 }));
    expect(noCol.stderr).toBe('/user/a.cjs:1\na +\n\n\nSyntaxError: Unexpected end of script\n');
    // From stdin, as [stdin]
    expect((await shell("echo 'a +' | node -c", {}, () => ({ message: 'Unexpected end of input', line: 1, col: 4 }))).stderr).toBe('[stdin]:1\na +\n   ^\n\nSyntaxError: Unexpected end of input\n');
  });
});

describe('node --test', () => {
  const files = {
    '/user/a.test.js': '',
    '/user/test.mjs': '',
    '/user/src/b_test.cjs': '',
    '/user/src/test-c.js': '',
    '/user/src/notes.js': '',
    '/user/test/helper.js': '',
    '/user/test/data.json': '',
    '/user/node_modules/x/y.test.js': '',
    '/user/.cache/z.test.js': ''
  };
  const tests = async (line: string) => {
    const r = await shell(line, files);
    return r.run.map((j) => ('tests' in j ? j.tests : []));
  };

  it("finds Node's own test files with no pattern, but in node_modules and dot folders, and runs them in one job, sorted", async () => {
    expect(await tests('node --test')).toEqual([['/user/a.test.js', '/user/src/b_test.cjs', '/user/src/test-c.js', '/user/test.mjs', '/user/test/helper.js']]);
  });

  it('takes files, folders (their test files) and globs as patterns', async () => {
    expect(await tests('node --test src/notes.js')).toEqual([['/user/src/notes.js']]);
    expect(await tests('node --test src')).toEqual([['/user/src/b_test.cjs', '/user/src/test-c.js']]);
    expect(await tests("node --test '**/*.cjs' 'src/{notes,test-c}.js'")).toEqual([['/user/src/b_test.cjs', '/user/src/notes.js', '/user/src/test-c.js']]);
  });

  it("says Could not find for a name that is not there, as Node does, and with no test file at all, reports none", async () => {
    expect(await shell('node --test nope.js', files)).toMatchObject({ code: 1, stderr: "Could not find 'nope.js'\n", run: [] });
    const none = await shell('node --test', {});
    expect(none).toMatchObject({ code: 0, run: [] });
    expect(none.stdout).toMatch(/^ℹ tests 0\nℹ suites 0\n/);
  });
});
