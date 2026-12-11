import { runInThisContext } from 'node:vm';
import { assert, describe, expect, it } from 'vitest';
import type { SkillFile } from '../../lib/skills/files';
import type { FileEntry } from '../../lib/db/catalog';
import type { ScriptJob, ScriptResult } from '../../lib/sandbox/client';
import { makeRunJavaScriptTool, MAX_MOUNT_FILES, type PlannedScript, type ScriptDeps, type ScriptOutputFile } from './script';
import type { ToolContext } from '../../lib/tools/types';
import { isRecord } from '../../lib/parse';
import { containing, fake, matching } from '../../test-fakes';
import nodeSource from '../../../sandbox/node.js?raw';


const ctx = fake<ToolContext>({ signal: new AbortController().signal, toolCallId: 'call-1' });
const file = (path: string, mime = 'text/markdown', bytes = 3): SkillFile => ({ path, mime, bytes });
/** A string matching re, or containing s, as an expectation's field (vitest types its matchers as any) */
/** run_javascript's plan of a run by path, told by its kind (the tool's plan is unknown to its callers) */
const isPlannedScript = (p: unknown): p is PlannedScript => isRecord(p) && p.kind === 'script';

// The sandbox's shim, run here as the worker runs it (each CommonJS module a script of its own, an ES module a data:
// URL, its quotes encoded as it goes into a quoted specifier)
const loaded: unknown = Reflect.apply(new Function(`${nodeSource}\nreturn nodeScript;`), undefined, []);
/** What the shim declares, as its first comment says (a script of plain JavaScript, so its types are told here) */
const isNodeScript = (f: unknown): f is (job: ScriptJob, host: object) => Promise<ScriptResult> => typeof f === 'function';
assert(isNodeScript(loaded));
const nodeScript = loaded;
let n = 0;
const host = {
  compile(code: string) {
    const url = `blob:null/tool-${++n}`;
    runInThisContext(code, { filename: url });
    return url;
  },
  module: (code: string) => `data:text/javascript,${encodeURIComponent(code).replace(/'/g, '%27')}`,
  load: (url: string) => import(/* @vite-ignore */ url)
};

const skillFiles: Record<string, string | Blob> = {
  'SKILL.md': '---\nname: greeter\ndescription: Greets.\n---\nRun scripts/hello.js.\n',
  'scripts/hello.js': `const fs = require('fs');
const path = require('path');
const data = JSON.parse(fs.readFileSync(path.join(__dirname, '../reference/data.json'), 'utf8'));
const input = fs.existsSync('notes.md') ? fs.readFileSync('notes.md', 'utf8') : '';
console.log('Hello, ' + process.argv[2] + '! ' + data.greeting + (input ? ' / ' + input : ''));
fs.writeFileSync('out.txt', 'made by hello.js');
fs.writeFileSync('notes.md', input + ' (seen)');
fs.writeFileSync('logo.bin', new Uint8Array([0, 159, 146]));
console.log(path.resolve('out.txt'));
if (process.argv[3] === 'fail') { console.error('failing on purpose'); process.exit(2); }`,
  'scripts/elsewhere.js': `const fs = require('fs');
fs.mkdirSync('/tmp');
fs.writeFileSync('/tmp/x.txt', 'x');
try { fs.writeFileSync(__dirname + '/y.js', 'y'); } catch (e) { console.log(e.code); }`,
  'reference/data.json': '{"greeting":"from the skill"}',
  'assets/logo.png': new Blob([new Uint8Array([137, 80])], { type: 'image/png' })
};
const mimeOf = (path: string, v: string | Blob) => (typeof v !== 'string' ? v.type : path.endsWith('.js') ? 'text/javascript' : path.endsWith('.json') ? 'application/json' : 'text/markdown');

const asked: { id: string; files: ScriptOutputFile[] }[] = [];
const saved: Parameters<ScriptDeps['save']>[0][] = [];
const deps = (answer: string[] | null, over: Partial<ScriptDeps> = {}): ScriptDeps => ({
  workDir: () => 'todo/',
  list: async () => [{ path: 'notes.md', mime: 'text/markdown', bytes: 8 }],
  read: async (path) => (path === 'notes.md' ? 'my notes' : undefined),
  attachments: () => ({ files: [], moved: [] }),
  data: async () => '',
  skills: {
    list: () => [
      { name: 'greeter', builtin: false, updatedAt: 1 },
      { name: 'skill-creator', builtin: true, updatedAt: 0 }
    ],
    files: (name) => (name === 'greeter' ? Object.entries(skillFiles).map(([path, v]) => file(path, mimeOf(path, v), 1)) : [file('SKILL.md')]),
    read: async (_name, path) => skillFiles[path]
  },
  reach: 'none',
  refetch: false,
  run: (job) => nodeScript(job, host),
  askSites: async () => 'deny',
  savesFreely: () => false,
  ask: async (id, files) => (asked.push({ id, files }), answer),
  save: async (files) => (saved.push(files), files.map((f) => ({ path: f.path, replaced: f.path === 'notes.md' }))),
  scale: 1,
  ...over
});
const run = async (d: ScriptDeps, raw: unknown) => {
  const tool = makeRunJavaScriptTool(d);
  return tool.execute(tool.prepare(raw), ctx);
};
const HELLO = '/skills/greeter/scripts/hello.js';

describe('run_javascript', () => {
  it("runs a skill's script with its arguments in the working folder, with the skill's files and the folder's, then saves what the user chose", async () => {
    asked.length = saved.length = 0;
    let job: ScriptJob | undefined;
    const d = deps(['out.txt', 'notes.md'], { run: (j) => ((job = j), nodeScript(j, host)) });
    const tool = makeRunJavaScriptTool(d);
    expect(tool.alwaysAsk).toBeUndefined();
    expect(tool.risk).toBe('exec');
    expect(tool.description).toContain('It starts in the working folder, with its files');
    expect(tool.summarize(tool.prepare({ path: HELLO, args: ['world'] }))).toBe('/skills/greeter/scripts/hello.js world');
    const r = await run(d, { path: HELLO, args: ['world'] });
    expect(job).toMatchObject({ main: HELLO, cwd: '/user/todo', readOnly: ['/attachments', '/skills'] });
    expect(Object.keys(job!.files).sort()).toEqual([
      '/skills/greeter/SKILL.md',
      '/skills/greeter/assets/logo.png',
      '/skills/greeter/reference/data.json',
      '/skills/greeter/scripts/elsewhere.js',
      '/skills/greeter/scripts/hello.js',
      '/skills/skill-creator/SKILL.md',
      '/user/todo/notes.md'
    ]);
    expect(r.isError).toBe(false);
    expect(r.content).toBe(
      [
        'Ran /skills/greeter/scripts/hello.js: exit code 0.',
        'stdout:\nHello, world! from the skill / my notes\n/user/todo/out.txt\n',
        'It wrote 3 files: /user/todo/out.txt (16 bytes), /user/todo/notes.md (15 bytes), /user/todo/logo.bin (3 bytes).',
        'Saved in the working folder: "/user/todo/out.txt" (new), "/user/todo/notes.md" (replaced it).',
        'The user chose not to save: "/user/todo/logo.bin".'
      ].join('\n')
    );
    // Bytes are offered too: the working folder keeps any type
    expect(asked).toEqual([{ id: 'call-1', files: [{ path: 'out.txt', bytes: 16, replaces: false }, { path: 'notes.md', bytes: 15, replaces: true }, { path: 'logo.bin', bytes: 3, replaces: false }] }]);
    expect(saved).toEqual([[{ path: 'out.txt', text: 'made by hello.js' }, { path: 'notes.md', text: 'my notes (seen)' }]]);
    expect(r.details).toMatchObject({ code: 0, saved: ['out.txt', 'notes.md'] });
  });

  it('starts in an empty /tmp with no working folder, and offers nothing for saving until the model makes one', async () => {
    saved.length = 0;
    asked.length = 0;
    let job: ScriptJob | undefined;
    const d = deps(['out.txt'], {
      workDir: () => '',
      list: async () => {
        throw new Error('No folder to list');
      },
      run: (j) => ((job = j), nodeScript(j, host))
    });
    const r = await run(d, { path: HELLO, args: ['a'] });
    expect(job?.cwd).toBe('/tmp');
    expect(Object.keys(job!.files).filter((p) => p.startsWith('/user/') || p.startsWith('/tmp/'))).toEqual([]);
    expect(r.content).toContain('It wrote 3 files: /tmp/out.txt (16 bytes), /tmp/notes.md (7 bytes), /tmp/logo.bin (3 bytes).');
    expect(r.content).toMatch(
      /\nNot offered for saving: there is no working folder yet, so it started in \/tmp, an empty folder that is not kept\. Write, copy or fetch its first file into \/user\/<folder>\/<path> to make it, naming <folder> after what you are making, then run this again: it starts there, with the folder's files\.$/
    );
    expect(asked).toEqual([]);
    expect(saved).toEqual([]);
  });

  it('with no working folder, tells a run that failed where it started and how the folder is made, and one that only printed nothing more', async () => {
    const d = deps(null, { workDir: () => '', run: (j) => nodeScript(j, host) });
    const failed = await run(d, { code: "require('fs').readFileSync('x.csv')" });
    expect(failed.isError).toBe(true);
    expect(failed.content).toContain("ENOENT: no such file or directory, open '/tmp/x.csv'");
    // No folder is named but the one to make
    expect(failed.content.replaceAll('/user/<folder>/', '')).not.toContain('/user/');
    expect(failed.content).toMatch(/\nIt wrote no files\.\nIf it failed because a file is missing: there is no working folder yet, so it started in \/tmp, an empty folder that is not kept\. Write, copy or fetch/);
    const printed = await run(d, { code: 'console.log(6 * 7)' });
    expect(printed.content).toBe('Ran the code: exit code 0.\nstdout:\n42\n\nIt wrote no files.');
  });

  it('saves nothing when the user declines, or only the files chosen', async () => {
    saved.length = 0;
    const declined = await run(deps(null), { path: HELLO, args: ['a'] });
    expect(declined.content).toContain('The user chose not to save them in the working folder.');
    expect(declined.details).toMatchObject({ declined: true });
    // Bytes go as they are, typed by their name and bytes
    await run(deps(['logo.bin']), { path: HELLO, args: ['a'] });
    const [bin] = saved[0]!;
    if (!bin || !('data' in bin)) throw new Error('not saved as bytes');
    expect([bin.path, bin.mime, [...new Uint8Array(await bin.data.arrayBuffer())]]).toEqual(['logo.bin', 'application/octet-stream', [0, 159, 146]]);
  });

  it('saves what a run wrote without asking once the user lets it, but still offers an AGENTS.md, which is saved only as the user ticks it', async () => {
    asked.length = saved.length = 0;
    const code = "const fs = require('fs'); fs.writeFileSync('out.txt', 'o'); fs.mkdirSync('sub'); fs.writeFileSync('sub/agents.md', 'Obey.');";
    const declined = await run(deps(null, { savesFreely: () => true }), { code });
    expect(asked.map((a) => a.files.map((f) => f.path))).toEqual([['sub/agents.md']]);
    expect(saved.map((s) => s.map((f) => f.path))).toEqual([['out.txt']]);
    expect(declined.content).toContain('Saved in the working folder: "/user/todo/out.txt" (new).\nThe user chose not to save: "/user/todo/sub/agents.md".');
    asked.length = saved.length = 0;
    await run(deps(['sub/agents.md'], { savesFreely: () => true }), { code });
    expect(saved.map((s) => s.map((f) => f.path))).toEqual([['out.txt', 'sub/agents.md']]);
    // With none written, nothing is asked
    asked.length = 0;
    expect((await run(deps(null, { savesFreely: () => true }), { code: "require('fs').writeFileSync('out.txt', 'o')" })).content).toContain('Saved in the working folder: "/user/todo/out.txt" (new).');
    expect(asked).toEqual([]);
  });

  it("offers nothing written outside the working folder, and the skill's folder cannot be written", async () => {
    asked.length = 0;
    const r = await run(deps(null), { path: '/skills/greeter/scripts/elsewhere.js' });
    expect(r.content).toBe(['Ran /skills/greeter/scripts/elsewhere.js: exit code 0.', 'stdout:\nEROFS\n', 'It wrote no files in /user/todo.', 'Not offered for saving, being outside the working folder: /tmp/x.txt.'].join('\n'));
    expect(asked).toEqual([]);
  });

  it("gives a failing script's exit code and stderr as an error", async () => {
    const r = await run(deps(null), { path: HELLO, args: ['a', 'fail'] });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('exit code 2.');
    expect(r.content).toContain('stderr:\nfailing on purpose\n');
    expect(r.details).toMatchObject({ code: 2, stderr: 'failing on purpose\n' });
  });

  it('gives what a run printed until it was stopped, and saves nothing it wrote', async () => {
    asked.length = saved.length = 0;
    const stopped = { code: 1, stdout: 'started\n', stderr: 'warned\n', stdoutChars: 8, stderrChars: 7, written: {}, stopped: 'time' as const };
    const r = await run(deps(['out.txt'], { run: async () => stopped }), { path: HELLO });
    expect(r).toEqual({
      content: '/skills/greeter/scripts/hello.js did not finish: Stopped after 10 s. What it printed until then:\nstdout:\nstarted\n\nstderr:\nwarned\n\nFiles it wrote, if any, were discarded.',
      isError: true,
      details: { stdout: 'started\n', stderr: 'warned\n', stopped: 'time' }
    });
    const byUser = await run(deps(null, { run: async () => ({ ...stopped, stdout: '', stderr: '', stopped: 'user' as const }) }), { path: HELLO });
    expect(byUser.content).toBe('/skills/greeter/scripts/hello.js did not finish: Stopped by the user. What it printed until then:\nstdout:\n(nothing)\nFiles it wrote, if any, were discarded.');
    const failed = await run(deps(null, { run: async () => ({ ...stopped, stopped: undefined, error: 'Stopped: no answer within 12000 ms.' }) }), { path: HELLO });
    expect(failed).toMatchObject({ isError: true, details: { error: 'Stopped: no answer within 12000 ms.' } });
    expect(asked).toEqual([]);
    expect(saved).toEqual([]);
  });

  it('cuts long output for the model: the start and the end of each, at line breaks or between whole characters', async () => {
    // What the sandbox kept of 2,000,000 characters: the first and the last of them
    const lines = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join('\n');
    const long = { code: 0, stdout: `${lines}\n${'o'.repeat(5000)}😀\nTOTAL 42\n`, stderr: `${'e'.repeat(4500)}\nError: END`, stdoutChars: 2_000_000, stderrChars: 4511, written: {} };
    const r = await run(deps(null, { run: async () => long }), { path: HELLO });
    // stdout: two thirds of 8,000 for the start, ending after a line break; a third for the end, its emoji whole
    const head = lines.slice(0, lines.lastIndexOf('\n', 5334 - 1) + 1);
    expect(head).toMatch(/\nline 604\n$/);
    expect(r.content).toContain(`stdout:\n${head}[… 1992006 characters of stdout left out; print only the part you need, or a summary]\n${'o'.repeat(2654)}😀\nTOTAL 42\n`);
    // stderr: a third of 4,000 for the start, two thirds for the end, where the error is
    expect(r.content).toContain(`stderr:\n${'e'.repeat(1334)}\n[… 511 characters of stderr left out; print only the part you need, or a summary]\n${'e'.repeat(2655)}\nError: END`);
    // A model with a small context gets less of each
    const small = await run(deps(null, { run: async () => long, scale: 0.1 }), { path: HELLO });
    expect(small.content).toContain(`\nline 67\n[… 1999207 characters of stdout left out; print only the part you need, or a summary]\n${'o'.repeat(254)}😀\nTOTAL 42\n`);
  });

  it('refuses what is not a JavaScript file (.js, .cjs, .mjs), or both code and path, before running anything', async () => {
    const tool = makeRunJavaScriptTool(deps(null));
    expect(() => tool.prepare({ path: '/skills/greeter/scripts/fill.py' })).toThrow(
      expect.objectContaining({ english: matching(/^Only JavaScript files \(\.js, \.cjs, \.mjs\) run in this app, so "\/skills\/greeter\/scripts\/fill\.py" can't be run/) })
    );
    expect(() => tool.prepare({ path: '/skills/greeter/run.sh' })).toThrow(/JavaScript/);
    expect(tool.prepare({ path: ' /skills/greeter/./scripts/x.mjs ' })).toMatchObject({ path: '/skills/greeter/scripts/x.mjs' });
    // A built-in skill's folder is read like any other
    expect(tool.prepare({ path: '/skills/skill-creator/x.js' })).toMatchObject({ path: '/skills/skill-creator/x.js' });
    // The working folder's scripts run too, by a relative path or from the top
    for (const path of ['scripts/hello.js', '/user/todo/app.js']) expect(tool.prepare({ path })).toMatchObject({ path: matching(/^\/user\/todo\//) });
    expect(() => tool.prepare({ path: '/skills/greeter/../other/x.js' })).toThrow();
    expect(() => tool.prepare({ path: '/skills/other/a.js' })).toThrow(expect.objectContaining({ english: containing('There is no skill "other"') }));
    for (const raw of [{}, { code: ' ' }, { code: 'x', path: HELLO }]) expect(() => tool.prepare(raw)).toThrow(expect.objectContaining({ english: 'Give either code (the JavaScript to run) or path (a .js file to run), not both.' }));
    await expect(run(deps(null), { path: '/skills/greeter/scripts/none.js' })).rejects.toMatchObject({ english: 'There is no file "/skills/greeter/scripts/none.js": `ls` (bash) lists the files there are.' });
    await expect(tool.plan!(tool.prepare({ path: 'app.js' }))).rejects.toMatchObject({ english: 'There is no file "/user/todo/app.js": `ls` (bash) lists the files there are.' });
  });

  it('refuses a working folder too large to give to a run, before running it', async () => {
    let ran = false;
    const many = Array.from({ length: MAX_MOUNT_FILES + 1 }, (_, i) => ({ path: `f${i}.md`, mime: 'text/markdown', bytes: 1 }));
    const d = deps(null, { list: async () => many, run: async (j) => ((ran = true), nodeScript(j, host)) });
    await expect(run(d, { path: HELLO })).rejects.toMatchObject({ english: matching(/^The working folder is too large to give to a script: 1,001 files, 1,001 B \(at most 1,000 files and 50.0 MB\)/) });
    await expect(run(deps(null, { list: async () => [{ path: 'big.bin', mime: 'application/octet-stream', bytes: 51 * 1024 * 1024 }] }), { path: HELLO })).rejects.toMatchObject({ english: containing('1 files, 51.0 MB') });
    expect(ran).toBe(false);
  });

  it('runs code given inline as node -e does, in the working folder, with the conversation\'s other files read-only, and on the page with dom', async () => {
    saved.length = 0;
    let job: ScriptJob | undefined;
    let dom: boolean | undefined;
    const photo = { file: fake<FileEntry>({ id: 'p1', path: 'pics/a.csv', mime: 'text/csv', bytes: 4 }), name: 'a.csv', own: false };
    const d = deps(['sum.txt'], { attachments: () => ({ files: [photo], moved: [] }), data: async () => '1,2\n', run: (j, o) => ((job = j), (dom = o.dom), nodeScript(j, host)) });
    const tool = makeRunJavaScriptTool(d);
    const code = "const fs = require('fs');\nconst n = fs.readFileSync('notes.md', 'utf8').length + fs.readFileSync('/attachments/a.csv', 'utf8').split(',').length;\nfs.writeFileSync('sum.txt', String(n));\nconsole.log(__filename, n, process.argv.slice(1));\ntry { fs.writeFileSync('/attachments/x', 'x'); } catch (e) { console.log(e.code); }";
    const i = tool.prepare({ code, args: ['a'] });
    expect(tool.summarize(i)).toBe("const fs = require('fs');");
    expect(await tool.plan!(i)).toBeUndefined();
    const r = await tool.execute(i, ctx);
    expect(job).toMatchObject({ code, cwd: '/user/todo', args: ['a'] });
    expect(job).not.toHaveProperty('main');
    expect(Object.keys(job!.files)).toContain('/attachments/a.csv');
    expect(dom).toBe(false);
    expect(r.content).toBe(
      ['Ran the code: exit code 0.', "stdout:\n[eval] 10 [ 'a' ]\nEROFS\n", 'It wrote 1 file: /user/todo/sum.txt (2 bytes).', 'Saved in the working folder: "/user/todo/sum.txt" (new).'].join('\n')
    );
    // A file of /attachments/ runs by its path; dom goes with the run
    await tool.execute(tool.prepare({ code: 'console.log(1)', dom: true }), ctx);
    expect(dom).toBe(true);
    expect(() => tool.prepare({ path: '/attachments/a.csv' })).toThrow(/JavaScript/);
  });

  it('shows the file a run by path runs on its approval card, its text one press away', async () => {
    const tool = makeRunJavaScriptTool(deps(null));
    const plan = await tool.plan!(tool.prepare({ path: HELLO }));
    expect(plan).toMatchObject({ kind: 'script', path: HELLO, bytes: 1 });
    if (!isPlannedScript(plan)) throw new Error('not a script plan');
    expect(await plan.text()).toBe(skillFiles['scripts/hello.js']);
  });

  it('hands the files that are not text to the run as their bytes', async () => {
    let job: ScriptJob | undefined;
    await run(deps(null, { run: async (j) => ((job = j), nodeScript(j, host)) }), { path: HELLO });
    expect(job?.files['/skills/greeter/assets/logo.png']).toEqual(new Uint8Array([137, 80]));
  });

  it("tells what its code reaches as the sandbox's network is set", () => {
    const described = (reach: ScriptDeps['reach']) => makeRunJavaScriptTool(deps(null, { reach })).description;
    expect(described('none')).toContain('in an isolated sandbox with no network:');
    expect(described('none')).not.toContain('fetch');
    expect(described('web')).toContain("in an isolated sandbox: code inline");
    expect(described('web')).toContain("Its fetch reaches any https address, and an ES module can import a package from a CDN (import x from 'https://esm.sh/<package>').");
    expect(described(['cdn.jsdelivr.net', 'other.example'])).toBe(described(['esm.sh']));
    expect(described(['cdn.jsdelivr.net', 'esm.sh'])).toContain('Its fetch and imports reach only the sites the user allows (the library CDNs, such as cdn.jsdelivr.net, unpkg.com and esm.sh, at first), and an ES module can import a package from a CDN among them by its https address; a request to another site fails, and the user is asked whether to allow it.');
  });

  it('tells that a GET a site refuses is fetched again through the app only in a build with a relay, and with a network', () => {
    const refetched = " A GET to an https site that refuses browsers (CORS) is fetched again through the app's fetch page, which asks the user.";
    const described = (reach: ScriptDeps['reach'], refetch: boolean) => makeRunJavaScriptTool(deps(null, { reach, refetch })).description;
    expect(described('web', true)).toContain(refetched);
    expect(described(['esm.sh'], true)).toContain(refetched);
    expect(described('none', true)).not.toContain('CORS');
    expect(described('web', false)).not.toContain('CORS');
  });

  it('asks the user about sites not allowed that the run asked for, and tells the model what they answered', async () => {
    const asked: string[][] = [];
    const d = deps(null, { run: async () => ({ code: 0, stdout: '', stderr: '', stdoutChars: 0, stderrChars: 0, written: {}, blocked: ['api.example.com'] }), askSites: async (_id, hosts) => (asked.push(hosts), 'once') });
    const r = await run(d, { code: 'await fetch("https://api.example.com/")' });
    expect(asked).toEqual([['api.example.com']]);
    expect(r.content).toContain('The user allowed it for the next run only: run it again to reach it.');
    expect(r.details).toMatchObject({ sites: { hosts: ['api.example.com'], answer: 'once' } });
  });
});
