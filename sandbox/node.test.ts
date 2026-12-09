import { runInThisContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
// The file as the build puts it into the sandbox page's script: a plain script that declares nodeScript
import source from './node.js?raw';

interface Result {
  code: number;
  stdout: string;
  stderr: string;
  stdoutChars: number;
  stderrChars: number;
  written: Record<string, string | Uint8Array>;
}
interface Host {
  compile(code: string): string;
  module(code: string): string;
  load(url: string): Promise<unknown>;
  blocked?(url: string): void;
}
const nodeScript = new Function(`${source}\nreturn nodeScript;`)() as (job: unknown, host: Host, onPrint?: (kind: string, text: string) => void) => Promise<Result>;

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

const run = (files: Record<string, string | Uint8Array>, o: { main?: string; args?: string[]; libraries?: Record<string, string>; libraryNames?: string[]; onPrint?: (kind: string, text: string) => void } = {}) =>
  nodeScript(
    {
      main: o.main ?? '/skill/scripts/main.js',
      args: o.args ?? [],
      cwd: '/work',
      files,
      readOnly: ['/skill'],
      libraries: o.libraries ?? {},
      libraryNames: o.libraryNames ?? Object.keys(o.libraries ?? {})
    },
    host,
    o.onPrint
  );

describe('code given inline, as node -e runs it', () => {
  it('runs as [eval] in cwd, with its arguments after node, requiring files there; an import or top-level await makes it a module', async () => {
    const files = { '/work/lib.js': 'module.exports = 2;', '/work/m.mjs': 'export const three = 3;' };
    const job = (code: string) => ({ code, args: ['x'], cwd: '/work', files, readOnly: [], libraries: {}, libraryNames: [] });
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

  it('reads bytes as a Buffer-like Uint8Array, and refuses to write in the skill', async () => {
    const r = await run({
      '/skill/scripts/main.js': `const fs = require('fs');
const b = fs.readFileSync('/skill/assets/x.bin');
console.log(b.length, b.toString('hex'), fs.readFileSync('/skill/scripts/main.js').toString().length > 10);
try { fs.writeFileSync(__filename, 'x'); } catch (e) { console.log(e.code, e.message); }
try { fs.readFileSync('missing.txt'); } catch (e) { console.log(e.code, e.message); }`,
      '/skill/assets/x.bin': new Uint8Array([255, 0, 16])
    });
    expect(r.stdout).toBe(
      "3 ff0010 true\nEROFS EROFS: read-only file system, open '/skill/scripts/main.js'\nENOENT ENOENT: no such file or directory, open '/work/missing.txt'\n"
    );
    expect(r.written).toEqual({});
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

  it('says what went wrong with a module that cannot load: syntax, an ES module required, packages, libraries not loaded', async () => {
    const syntax = await run({ '/skill/scripts/main.js': 'const x = ;' });
    expect(syntax.code).toBe(1);
    expect(syntax.stderr).toMatch(/^SyntaxError: .+ \(in \/skill\/scripts\/main\.js\)\n$/);
    for (const [file, text] of [['/skill/scripts/lib.mjs', 'export {};'], ['/skill/scripts/lib.js', 'export const x = 1;']]) {
      const esm = await run({ '/skill/scripts/main.js': `require('./${file.split('/').pop()}');`, [file]: text });
      expect(esm.stderr).toContain(`require() of ES module ${file}: it can only be imported here`);
    }
    const pkg = await run({ '/skill/scripts/main.js': "require('lodash');" });
    expect(pkg.stderr).toContain("Cannot find module 'lodash'. A script here can require or import fs, path, util, url, module and its skill's own .js, .mjs and .json files");
    const lib = await run({ '/skill/scripts/main.js': "const name = 'tiny'; require(name);" }, { libraryNames: ['tiny'] });
    expect(lib.stderr).toContain("The library 'tiny' was not loaded");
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
    const lib = await run({ '/skill/scripts/main.mjs': "import { twice } from 'tiny';\nconsole.log(twice(2));" }, { main: '/skill/scripts/main.mjs', libraries: { tiny: 'exports.twice = (n) => n * 2;' } });
    expect(lib).toMatchObject({ code: 0, stdout: '4\n' });
  });

  it('gives a library the app loaded by its name, as a CommonJS module', async () => {
    const r = await run({ '/skill/scripts/main.js': "const tiny = require('tiny'); console.log(tiny.twice(21), require('tiny') === tiny);" }, { libraries: { tiny: 'exports.twice = (n) => n * 2;' } });
    expect(r).toMatchObject({ code: 0, stdout: '42 true\n' });
  });

  it('keeps at most a million characters of what it prints, its first and its last half million, and says how much there was', async () => {
    const r = await run({ '/skill/scripts/main.js': "process.stdout.write('a'.repeat(600_000)); for (let i = 0; i < 1000; i++) process.stdout.write('x'.repeat(1000)); console.log('END');" });
    expect(r.stdout).toBe(`${'a'.repeat(500_000)}${'x'.repeat(499_996)}END\n`);
    expect(r.stdoutChars).toBe(1_600_004);
  });

  it('tells what it prints as it prints it, within the same limit, so a run stopped midway keeps it', async () => {
    const told: [string, string][] = [];
    let atPrint = '';
    const r = await run(
      { '/skill/scripts/main.js': "console.log('one'); console.error('two'); process.stdout.write('x'.repeat(1_200_000)); console.log('past the limit');" },
      { onPrint: (kind, text) => (told.push([kind, text.slice(0, 5)]), kind === 'stderr' && (atPrint = text)) }
    );
    expect(told).toEqual([['stdout', 'one\n'], ['stderr', 'two\n'], ['stdout', 'xxxxx']]);
    expect(atPrint).toBe('two\n');
    expect(r.stdout.length).toBe(1_000_000);
  });

  it('works out paths as Node does', async () => {
    const r = await run({
      '/skill/scripts/main.js': `const p = require('path');
console.log([p.join('a/', '../b', './c.txt'), p.resolve('x', '../y'), p.dirname('/a/b/'), p.basename('/a/b.txt', '.txt'), p.extname('.env'), p.relative('/work/a', '/work/b/c'), p.normalize('../a//b/'), p.parse('/a/b.tar.gz').name].join(' | '));`
    });
    expect(r.stdout).toBe('b/c.txt | /work/y | /a | b |  | ../b/c | ../a/b/ | b.tar\n');
  });
});

describe('the network', () => {
  afterEach(() => vi.unstubAllGlobals());
  const ALLOWLIST = { network: 'allowlist', hosts: ['cdn.jsdelivr.net', 'esm.sh'] };
  // Each run its own code: Node keeps a module imported from the same data: URL
  let runs = 0;
  const withNetwork = (code: string, network: unknown, blocked?: (url: string) => void) =>
    nodeScript({ code: `${code}\n// ${++runs}`, args: [], cwd: '/work', files: {}, readOnly: [], libraries: {}, libraryNames: [], network }, { ...host, blocked });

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
      'TypeError fetch failed: https://api.example/x: api.example is not among the sites the sandbox may reach (Settings → Running code); the user is asked whether to allow it\nTypeError fetch failed: http://cdn.jsdelivr.net/y: the sandbox reaches only https addresses\n'
    );
    expect(blocked.mock.calls).toEqual([['https://api.example/x']]);
    expect((await withNetwork(tryAll, { network: 'web', hosts: [] })).stdout).toBe('fetched https://api.example/x\nTypeError fetch failed: http://cdn.jsdelivr.net/y: the sandbox reaches only https addresses\n');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("fails an ES module's import of an https address the sandbox does not reach, saying why", async () => {
    const blocked = vi.fn();
    const r = await withNetwork("import { x } from 'https://api.example/mod.js';\nconsole.log(x);", ALLOWLIST, blocked);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Cannot import https://api.example/mod.js: api.example is not among the sites the sandbox may reach (Settings → Running code); the user is asked whether to allow it');
    expect(blocked.mock.calls).toEqual([['https://api.example/mod.js']]);
  });
});
