import { runInThisContext } from 'node:vm';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
// The files as the build puts them into the sandbox page's script: plain scripts that declare nodeScript, and
// sandboxRefuses and nodeTestKit, which it uses
import source from './node.js?raw';
import net from './net.js?raw';
import testKit from './node-test.js?raw';

interface Result {
  code: number;
  stdout: string;
  stderr: string;
  stdoutChars: number;
  stderrChars: number;
  written: Record<string, string | Uint8Array>;
  removed: string[];
  dirs: string[];
}
interface Host {
  compile(code: string): string;
  module(code: string): string;
  load(url: string): Promise<unknown>;
  blocked?(url: string): void;
}
type NodeScript = (job: unknown, host: Host) => Promise<Result>;
/** The script's nodeScript: a function, what it takes and gives the script's own (it has no types) */
const isNodeScript = (v: unknown): v is NodeScript => typeof v === 'function';
const loaded: unknown = Reflect.apply(new Function(`${net}\n${testKit}\n${source}\nreturn nodeScript;`), undefined, []);
assert(isNodeScript(loaded));
const nodeScript = loaded;

// As the worker does: each CommonJS module is a script of its own, named by a URL its stack frames carry; an ES module
// is a data: URL here (Node imports no blob: URL)
let n = 0;
const host: Host = {
  compile(code) {
    const url = `blob:null/test-${++n}`;
    runInThisContext(code, { filename: url });
    return url;
  },
  // Quotes encoded too: the URL goes into a quoted specifier
  module: (code) => `data:text/javascript,${encodeURIComponent(code).replace(/'/g, '%27')}`,
  load: (url) => import(/* @vite-ignore */ url)
};

const run = (files: Record<string, string | Uint8Array>, o: { main?: string; args?: string[]; stdin?: string; dirs?: string[] } = {}) =>
  nodeScript(
    {
      main: o.main ?? '/skill/scripts/main.js',
      args: o.args ?? [],
      cwd: '/work',
      env: { HOME: '/work' },
      stdin: new TextEncoder().encode(o.stdin ?? ''),
      files,
      dirs: o.dirs ?? []
    },
    host
  );

describe('code given inline, as node -e runs it', () => {
  it('runs as [eval] in cwd, with its arguments after node, requiring files there; an import or top-level await makes it a module', async () => {
    const files = { '/work/lib.js': 'module.exports = 2;', '/work/m.mjs': 'export const three = 3;' };
    const job = (code: string) => ({ code, args: ['x'], cwd: '/work', files });
    const cjs = await nodeScript(job("console.log(__filename, __dirname, process.argv.slice(1), require('./lib') + require('./lib.js'), require('fs').readdirSync('.'))"), host);
    expect(cjs.stdout).toBe("[eval] . [ 'x' ] 4 [ 'lib.js', 'm.mjs' ]\n");
    const esm = await nodeScript(job("import { three } from './m.mjs';\nconst n = await Promise.resolve(three);\nconsole.log(n, typeof require)"), host);
    expect(esm).toMatchObject({ code: 0, stdout: '3 undefined\n' });
  });
});

describe('a skill script in the Node-like shim', () => {
  it('gets argv, __dirname, its skill files to read, and writes files that come back', async () => {
    const r = await run(
      {
        '/skill/scripts/main.js': `const fs = require('fs');
const path = require('node:path');
const data = JSON.parse(fs.readFileSync(path.join(__dirname, '../reference/data.json'), 'utf8'));
console.log('argv', process.argv.slice(1));
console.log('%s has %d items', data.name, data.items.length, { nested: ['x'] });
fs.mkdirSync('out/deep', { recursive: true });
fs.writeFileSync('out/deep/hello.txt', 'Hello ' + process.argv[2]);
fs.writeFileSync('/work/bytes.bin', new Uint8Array([0, 1, 2]));
fs.appendFileSync('log.txt', 'a');
fs.appendFileSync('log.txt', 'b');
console.log(fs.readdirSync('.'), fs.statSync('out').isDirectory(), fs.existsSync('nope'));
process.stderr.write('warned\\n');`,
        '/skill/reference/data.json': '{"name":"list","items":[1,2,3]}',
        '/work/input.csv': 'a,b'
      },
      { args: ['world'] }
    );
    expect(r.stderr).toBe('warned\n');
    expect(r.stdout).toBe(
      "argv [ '/skill/scripts/main.js', 'world' ]\nlist has 3 items { nested: [ 'x' ] }\n[ 'bytes.bin', 'input.csv', 'log.txt', 'out' ] true false\n"
    );
    expect(r.code).toBe(0);
    expect(r.written).toEqual({ '/work/out/deep/hello.txt': 'Hello world', '/work/bytes.bin': new Uint8Array([0, 1, 2]), '/work/log.txt': 'ab' });
  });

  it('reads bytes as a Buffer-like Uint8Array, and its standard input by fd 0 or /dev/stdin', async () => {
    const r = await run(
      {
        '/skill/scripts/main.js': `const fs = require('fs');
const b = fs.readFileSync('/skill/assets/x.bin');
console.log(b.length, b.toString('hex'), fs.readFileSync('/skill/scripts/main.js').toString().length > 10);
console.log(fs.readFileSync(0, 'utf8').trim(), fs.readFileSync('/dev/stdin').length, process.env.HOME);
try { fs.readFileSync('missing.txt'); } catch (e) { console.log(e.code, e.message); }`,
        '/skill/assets/x.bin': new Uint8Array([255, 0, 16])
      },
      { stdin: 'piped in\n' }
    );
    expect(r.stdout).toBe("3 ff0010 true\npiped in 9 /work\nENOENT ENOENT: no such file or directory, open '/work/missing.txt'\n");
    expect(r.written).toEqual({});
  });

  it('gives back the files it was given that are gone and every folder, empty ones it was given among them', async () => {
    const r = await run(
      {
        '/skill/scripts/main.js': "const fs = require('fs');\nfs.renameSync('a.txt', 'b.txt');\nfs.unlinkSync('c.txt');\nfs.rmSync('old', { recursive: true });\nfs.mkdirSync('new');",
        '/work/a.txt': 'a',
        '/work/c.txt': 'c'
      },
      { dirs: ['/work/old', '/work/kept'] }
    );
    expect(r.written).toEqual({ '/work/b.txt': 'a' });
    expect(r.removed).toEqual(['/work/a.txt', '/work/c.txt']);
    expect([...r.dirs].sort()).toEqual(['/', '/skill', '/skill/scripts', '/work', '/work/kept', '/work/new']);
  });

  it('requires the skill\'s own modules by relative path (CommonJS, JSON, a cycle), once each', async () => {
    const r = await run({
      '/skill/scripts/main.js': `const a = require('./lib/a');
const again = require('./lib/a.js');
console.log(a.name, a.fromB, a === again, require('../reference/data.json').n, require.resolve('./lib/b'));`,
      '/skill/scripts/lib/a.js': `exports.name = 'a'; exports.fromB = require('./b').value;`,
      '/skill/scripts/lib/b.js': `const a = require('./a'); module.exports = { value: 'b sees a.name=' + a.name };`,
      '/skill/reference/data.json': '{"n": 7}'
    });
    expect(r.stdout).toBe('a b sees a.name=a true 7 /skill/scripts/lib/b.js\n');
  });

  it('ends with process.exit, process.exitCode, or once its timers and promises are done', async () => {
    const exited = await run({ '/skill/scripts/main.js': `console.log('before'); process.exit(3); console.log('after');` });
    expect(exited).toMatchObject({ code: 3, stdout: 'before\n' });
    const later = await run({
      '/skill/scripts/main.js': `async function main() {
  await new Promise((r) => setTimeout(r, 20));
  const text = await require('fs').promises.readFile('/skill/scripts/main.js', 'utf8');
  console.log('waited', text.length > 0);
  const t = setInterval(() => { console.log('tick'); clearInterval(t); process.exitCode = 4; }, 5);
}
main();`
    });
    expect(later).toMatchObject({ code: 4, stdout: 'waited true\ntick\n' });
    const inTimer = await run({ '/skill/scripts/main.js': `setTimeout(() => process.exit(5), 5);` });
    expect(inTimer.code).toBe(5);
  });

  it('prints an error nothing caught with its stack at the script\'s own file and line, exit code 1', async () => {
    const r = await run({
      '/skill/scripts/main.js': `const helper = require('./helper');
console.log('start');
helper.fail();`,
      '/skill/scripts/helper.js': `exports.fail = function fail() {
  throw new TypeError('bad input');
};`
    });
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('start\n');
    expect(r.stderr).toMatch(/^TypeError: bad input\n/);
    expect(r.stderr).toContain('/skill/scripts/helper.js:2:');
    expect(r.stderr).toContain('/skill/scripts/main.js:3:');
    expect(r.stderr).not.toContain('blob:');
  });

  it('says what went wrong with a module that cannot load: syntax, an ES module required, packages', async () => {
    const syntax = await run({ '/skill/scripts/main.js': 'const x = ;' });
    expect(syntax.code).toBe(1);
    expect(syntax.stderr).toMatch(/^SyntaxError: .+ \(in \/skill\/scripts\/main\.js\)\n$/);
    for (const [file, text] of [['/skill/scripts/lib.mjs', 'export {};'], ['/skill/scripts/lib.js', 'export const x = 1;']] satisfies [string, string][]) {
      const esm = await run({ '/skill/scripts/main.js': `require('./${file.split('/').pop()}');`, [file]: text });
      expect(esm.stderr).toContain(`require() of ES module ${file}: it can only be imported here`);
    }
    const pkg = await run({ '/skill/scripts/main.js': "require('lodash');" });
    expect(pkg.stderr).toContain("Cannot find module 'lodash'. A script here can require or import fs, path, util, url, module, assert, node:test and its skill's own .js, .mjs and .json files");
  });

  it('runs an ES module: .mjs, or a .js with module syntax, with its imports, top-level await and import.meta', async () => {
    const r = await run(
      {
        '/skill/scripts/main.js': `import fs from 'node:fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { twice } from './lib/twice.mjs';
import data from '../reference/data.json' with { type: 'json' };
import legacy, { name } from './lib/legacy.cjs';
const wait = await new Promise((done) => setTimeout(() => done('waited'), 10));
const here = dirname(fileURLToPath(import.meta.url));
const again = (await import('../reference/data.json', { with: { type: 'json' } })).default;
console.log(twice(21), data.items.length, legacy.name, name, wait, here, import.meta.dirname, import.meta.filename);
console.log(createRequire(import.meta.url)('./lib/legacy.cjs') === legacy, again === data, process.argv.slice(2));
fs.writeFileSync(join('out.txt'), 'from a module');
process.exitCode = 3;`,
        '/skill/scripts/lib/twice.mjs': "import { sep } from 'node:path';\nexport const twice = (n) => (sep === '/' ? n * 2 : 0);",
        '/skill/scripts/lib/legacy.cjs': "exports.name = 'legacy';",
        '/skill/reference/data.json': '{"items":[1,2,3]}'
      },
      { args: ['a'] }
    );
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe("42 3 legacy legacy waited /skill/scripts /skill/scripts /skill/scripts/main.js\ntrue true [ 'a' ]\n");
    expect(r.code).toBe(3);
    expect(r.written).toEqual({ '/work/out.txt': 'from a module' });
  });

  it("takes a .js file's type from the nearest package.json, and keeps a module's own declarations of Node's globals", async () => {
    const r = await run(
      {
        '/skill/package.json': '{ "type": "module" }',
        '/skill/scripts/main.js': "import process from 'node:process';\nimport { setTimeout } from 'timers';\nconst console = { log: (s) => process.stdout.write('own ' + s + '\\n') };\nsetTimeout(() => console.log('later'), 5);\nexport {};"
      },
      {}
    );
    expect(r).toMatchObject({ code: 0, stdout: 'own later\n', stderr: '' });
  });

  it('ends an ES module run with its error, its exit, or an import it cannot have, and names its file', async () => {
    const thrown = await run({ '/skill/scripts/main.mjs': "await null;\nthrow new Error('broke');" }, { main: '/skill/scripts/main.mjs' });
    expect(thrown.code).toBe(1);
    expect(thrown.stderr).toMatch(/^Error: broke\n\s+at .*\/skill\/scripts\/main\.mjs:2:/);
    const exited = await run({ '/skill/scripts/main.mjs': "console.log('a');\nprocess.exit(4);\nconsole.log('b');" }, { main: '/skill/scripts/main.mjs' });
    expect(exited).toMatchObject({ code: 4, stdout: 'a\n' });
    const missing = await run({ '/skill/scripts/main.mjs': "// import 'not-this-one'\nimport x from 'lodash';" }, { main: '/skill/scripts/main.mjs' });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("Cannot find module 'lodash'");
  });

  it('keeps at most a million characters of what it prints, its first and its last half million, and says how much there was', async () => {
    const r = await run({ '/skill/scripts/main.js': "process.stdout.write('a'.repeat(600_000)); for (let i = 0; i < 1000; i++) process.stdout.write('x'.repeat(1000)); console.log('END');" });
    expect(r.stdout).toBe(`${'a'.repeat(500_000)}${'x'.repeat(499_996)}END\n`);
    expect(r.stdoutChars).toBe(1_600_004);
  });

  it('works out paths as Node does', async () => {
    const r = await run({
      '/skill/scripts/main.js': `const p = require('path');
console.log([p.join('a/', '../b', './c.txt'), p.resolve('x', '../y'), p.dirname('/a/b/'), p.basename('/a/b.txt', '.txt'), p.extname('.env'), p.relative('/work/a', '/work/b/c'), p.normalize('../a//b/'), p.parse('/a/b.tar.gz').name].join(' | '));`
    });
    expect(r.stdout).toBe('b/c.txt | /work/y | /a | b |  | ../b/c | ../a/b/ | b.tar\n');
  });
});

describe('node:assert', () => {
  it("fails with Node's own messages: a diff, the expression that was falsy, the input that did not match", async () => {
    const r = await run({
      '/skill/scripts/main.js': `const assert = require('node:assert');
const x = 1;
const tries = [
  () => assert.strictEqual('hello world', 'hello there'),
  () => assert.ok(x > 1),
  () => assert(typeof x === 'string', 'x must be a string'),
  () => assert.deepEqual([1, 2, 3], [1, 2, 4]),
  () => assert.notStrictEqual(x, 1),
  () => assert.throws(() => {}),
  () => assert.throws(() => { throw new Error('nope'); }, /yes/),
  () => require('assert/strict').equal(1, '1')
];
for (const t of tries) {
  try {
    t();
  } catch (e) {
    console.log(e instanceof assert.AssertionError, e.code, e.operator + '\\n' + e.message + '\\n--');
  }
}`
    });
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe(`true ERR_ASSERTION strictEqual
Expected values to be strictly equal:
+ actual - expected

+ 'hello world'
- 'hello there'
         ^

--
true ERR_ASSERTION ==
The expression evaluated to a falsy value:

  assert.ok(x > 1)

--
true ERR_ASSERTION ==
x must be a string
--
true ERR_ASSERTION deepEqual
Expected values to be loosely deep-equal:

[
  1,
  2,
  3
]

should loosely deep-equal

[
  1,
  2,
  4
]
--
true ERR_ASSERTION notStrictEqual
Expected "actual" to be strictly unequal to: 1
--
true ERR_ASSERTION throws
Missing expected exception.
--
true ERR_ASSERTION throws
The input did not match the regular expression /yes/. Input:

'Error: nope'

--
true ERR_ASSERTION strictEqual
Expected values to be strictly equal:

1 !== '1'

--
`);
  });

  it('deep-compares as Node does: loosely or strictly, Maps, Sets, Dates, cycles', async () => {
    const r = await run({
      '/skill/scripts/main.js': `const assert = require('assert');
const a = { n: 1 }; a.self = a;
const b = { n: 1 }; b.self = b;
const ok = (f) => { try { f(); return true; } catch { return false; } };
console.log([
  ok(() => assert.deepEqual({ a: 1 }, { a: '1' })),
  ok(() => assert.deepStrictEqual({ a: 1 }, { a: '1' })),
  ok(() => assert.deepStrictEqual(new Map([[1, { x: [1] }]]), new Map([[1, { x: [1] }]]))),
  ok(() => assert.deepStrictEqual(new Set([1, 2]), new Set([2, 1]))),
  ok(() => assert.deepStrictEqual(new Date(0), new Date(1))),
  ok(() => assert.deepStrictEqual(a, b)),
  ok(() => assert.deepStrictEqual([1, , 3], [1, undefined, 3])),
  ok(() => assert.notDeepStrictEqual([1], [1]))
].join(' '));`
    });
    expect(r.stdout).toBe('true false true true false true false false\n');
  });
});

describe('node --test', () => {
  /** Its output without timings and stack frames, which depend on the machine and on where the kit runs */
  const plain = (text: string) =>
    text
      .replace(/ \(\d+(\.\d+)?ms\)/g, '')
      .replace(/duration_ms [\d.]+/, 'duration_ms X')
      .replace(/^ *at .*\n/gm, '')
      .replace(/ +$/gm, '');
  const runTests = (files: Record<string, string>, tests: string[]) => nodeScript({ tests, args: [], cwd: '/work', env: {}, stdin: new Uint8Array(), files, dirs: [] }, host);

  it("runs each test file in turn as Node's test runner does, and reports with its spec reporter: the tree, the counts, the failures again", async () => {
    const files = {
      '/work/math.test.js': `const test = require('node:test');
const assert = require('node:assert');
const { describe, it } = test;
test('adds', () => assert.strictEqual(1 + 1, 2));
test('fails', () => {
  assert.strictEqual(1 + 1, 3);
});
test('later', { skip: 'not now' }, () => {});
describe('math', () => {
  it('mul', () => assert.equal(2 * 2, 4));
  it('deep', () => assert.deepStrictEqual({ a: 1, b: [1, 2] }, { a: 1, b: [1, 3] }));
});`,
      '/work/test/ok.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
test('ok', () => assert.equal('a', 'a'));`
    };
    const r = await runTests(files, ['/work/math.test.js', '/work/test/ok.mjs']);
    expect(r.code).toBe(1);
    expect(r.stderr).toBe('');
    expect(plain(r.stdout)).toBe(`✔ adds
✖ fails
﹣ later # not now
▶ math
  ✔ mul
  ✖ deep
✖ math
✔ ok
ℹ tests 6
ℹ suites 1
ℹ pass 3
ℹ fail 2
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms X

✖ failing tests:

test at math.test.js:5:1
✖ fails
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

  2 !== 3


test at math.test.js:11:3
✖ deep
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
  + actual - expected

    {
      a: 1,
      b: [
        1,
  +     2
  -     3
      ]
    }

`);
    // The failure's frame is the test file's line
    expect(r.stdout).toMatch(/at TestContext\.<anonymous> \(\/work\/math\.test\.js:6:10\)/);
    // All passing: exit 0
    expect((await runTests(files, ['/work/test/ok.mjs'])).code).toBe(0);
  });

  it('runs hooks, async tests, subtests and todo tests in order, and cancels what never settles; a failed todo test counts as todo', async () => {
    const r = await runTests(
      {
        '/work/a.test.js': `const { test, describe, it, before, beforeEach, after } = require('node:test');
const log = [];
describe('outer', () => {
  before(() => log.push('before'));
  beforeEach(() => log.push('each'));
  after(() => console.log(log.join(' ')));
  it('waits', async () => { await new Promise((r) => setTimeout(r, 5)); log.push('waited'); });
  it('calls back', (t, done) => { setTimeout(done, 1); });
});
test('parent', async (t) => {
  await t.test('child ok', () => {});
  await t.test('child fails', () => { throw new TypeError('boom'); });
});
test('not yet', { todo: true }, () => { throw new Error('x'); });
test('never', () => new Promise(() => {}));`
      },
      ['/work/a.test.js']
    );
    expect(plain(r.stdout)).toBe(`before each waited each
▶ outer
  ✔ waits
  ✔ calls back
✔ outer
▶ parent
  ✔ child ok
  ✖ child fails
✖ parent
✖ not yet # TODO
✖ never
ℹ tests 7
ℹ suites 1
ℹ pass 3
ℹ fail 2
ℹ cancelled 1
ℹ skipped 0
ℹ todo 1
ℹ duration_ms X

✖ failing tests:

test at a.test.js:12:11
✖ child fails
  TypeError: boom

test at a.test.js:14:1
✖ not yet # TODO
  Error: x

test at a.test.js:15:1
✖ never
  'Promise resolution is still pending but the event loop has already resolved'
`);
    expect(r.code).toBe(1);
  });

  it('fails a file whose code throws outside its tests, with its error on stderr, and goes on with the next', async () => {
    const r = await runTests({ '/work/a.test.js': "throw new Error('broken file');", '/work/b.test.js': "require('node:test')('fine', () => {});" }, ['/work/a.test.js', '/work/b.test.js']);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/^Error: broken file\n/);
    expect(plain(r.stdout)).toContain('✖ a.test.js\n');
    expect(plain(r.stdout)).toContain('✔ fine\n');
    expect(plain(r.stdout)).toContain('ℹ pass 1\nℹ fail 1\n');
  });
});

describe('the network', () => {
  afterEach(() => vi.unstubAllGlobals());
  const ALLOWLIST = { network: 'allowlist', hosts: ['cdn.jsdelivr.net', 'esm.sh'] };
  // Each run its own code: Node keeps a module imported from the same data: URL
  let runs = 0;
  const withNetwork = (code: string, network: unknown, blocked?: (url: string) => void) =>
    nodeScript({ code: `${code}\n// ${++runs}`, args: [], cwd: '/work', files: {}, network }, { ...host, blocked });

  it("fetches with the worker's own fetch where the sandbox reaches, and the run waits for the request and its body", async () => {
    let answer: (r: Response) => void = () => {};
    const fetch = vi.fn((_url: string) => new Promise<Response>((resolve) => (answer = resolve)));
    vi.stubGlobal('fetch', fetch);
    const result = withNetwork("fetch('https://cdn.jsdelivr.net/npm/x/data.json').then((r) => r.json()).then((d) => console.log(d.items.length));", ALLOWLIST);
    // Nothing else keeps it going: it ends only once the answer came and its body was read
    await new Promise((r) => setTimeout(r, 30));
    answer(new Response('{"items":[1,2]}'));
    expect(await result).toMatchObject({ code: 0, stdout: '2\n' });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://cdn.jsdelivr.net/npm/x/data.json']);
  });

  it("refuses at once what the sandbox's CSP would, saying why: with no network anything, with an allowlist other sites (telling the host), on the web all but https", async () => {
    const fetch = vi.fn(async () => new Response(''));
    vi.stubGlobal('fetch', fetch);
    const tryAll = "for (const u of ['https://api.example/x', 'http://cdn.jsdelivr.net/y']) await fetch(u).then(() => console.log('fetched', u), (e) => console.log(e.name, e.message));";
    expect((await withNetwork(tryAll, { network: 'none', hosts: [] })).stdout).toBe(
      "TypeError fetch failed: https://api.example/x: the sandbox's network is off in Settings → Running code\nTypeError fetch failed: http://cdn.jsdelivr.net/y: the sandbox's network is off in Settings → Running code\n"
    );
    const blocked = vi.fn();
    expect((await withNetwork(tryAll, ALLOWLIST, blocked)).stdout).toBe(
      'TypeError fetch failed: https://api.example/x: api.example is not among the sites the sandbox may reach (Settings → Running code): the user is asked whether to allow it, and a site allowed is reached when this runs again\nTypeError fetch failed: http://cdn.jsdelivr.net/y: the sandbox reaches only https addresses\n'
    );
    expect(blocked.mock.calls).toEqual([['https://api.example/x']]);
    expect((await withNetwork(tryAll, { network: 'web', hosts: [] })).stdout).toBe('fetched https://api.example/x\nTypeError fetch failed: http://cdn.jsdelivr.net/y: the sandbox reaches only https addresses\n');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("fails an ES module's import of an https address the sandbox does not reach, saying why", async () => {
    const blocked = vi.fn();
    const r = await withNetwork("import { x } from 'https://api.example/mod.js';\nconsole.log(x);", ALLOWLIST, blocked);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Cannot import https://api.example/mod.js: api.example is not among the sites the sandbox may reach (Settings → Running code): the user is asked whether to allow it, and a site allowed is reached when this runs again');
    expect(blocked.mock.calls).toEqual([['https://api.example/mod.js']]);
  });
});
