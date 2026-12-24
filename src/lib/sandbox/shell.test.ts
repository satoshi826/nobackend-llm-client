import { MessagePort as NodeMessagePort, Worker } from 'node:worker_threads';
import { assert, describe, expect, it } from 'vitest';
import { fieldsOf } from '../parse';
import { cleanResult, MAX_READ_FILES, serveReads, Tree, type ShellEntry, type ShellJob, type ShellRun } from './shell';

// The worker's script as the app hands it to the sandbox: bundled into one script (vite.config.ts)
const source = (await import('../../../sandbox/shell-worker.ts?sandbox-worker')).default;

const enc = new TextEncoder();

/** A tree with /user/w holding these files, and an empty /tmp; ids are 'id:' + path */
function tree(files: Record<string, string>): { entries: ShellEntry[]; contents: Map<string, Uint8Array> } {
  const entries: ShellEntry[] = [];
  const contents = new Map<string, Uint8Array>();
  const dir = (path: string) => entries.some((e) => e.path === path) || entries.push({ id: `id:${path}`, path, kind: 'dir', size: 0, mtime: 1, mode: 0o755, owner: 'work' });
  for (const d of ['/', '/user', '/user/w', '/tmp']) dir(d);
  for (const [p, text] of Object.entries(files)) {
    const path = `/user/w/${p}`;
    const parts = path.split('/');
    for (let i = 4; i < parts.length; i++) dir(parts.slice(0, i).join('/'));
    const data = enc.encode(text);
    entries.push({ id: `id:${path}`, path, kind: 'file', size: data.length, mtime: 1, mode: 0o644, owner: 'work' });
    contents.set(`id:${path}`, data);
  }
  return { entries, contents };
}

/** Run a line as the sandbox does, in a worker of its own started from the bundled script (Node's, here) */
async function run(line: string, files: Record<string, string>, printed?: (last: string) => void): Promise<ShellRun> {
  const t = tree(files);
  const job: ShellJob = { line, cwd: '/user/w', env: { HOME: '/user/w' }, tty: false, tree: t.entries, scratch: ['/tmp'], missing: {}, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 }, code: 'dry', languages: ['javascript', 'python'], curl: true, sees: false };
  // What a browser worker has: onmessage and postMessage on its global
  const w = new Worker(`const { parentPort } = require('node:worker_threads'); globalThis.onmessage = null; globalThis.postMessage = (m) => parentPort.postMessage(m); parentPort.on('message', (data) => onmessage({ data }));\n${source}`, { eval: true });
  try {
    const shellTree = new Tree(t.entries);
    const ch = new MessageChannel();
    const served = serveReads(ch.port1, shellTree, async (e) => t.contents.get(e.id)!, { printed });
    // Node's MessageChannel is the browser's, typed apart from its own: its port is Node's
    const port = ch.port2;
    assert(port instanceof NodeMessagePort);
    w.postMessage({ job, port }, [port]);
    const d = await new Promise<unknown>((done, fail) => {
      w.once('message', done);
      w.once('error', fail);
    });
    ch.port1.close();
    return { ...cleanResult({ ...fieldsOf(d), type: 'shellResult' }, shellTree), read: [...served], limitMs: 10_000 };
  } finally {
    await w.terminate();
  }
}

describe('the shell in the sandbox', () => {
  it('runs in a worker from its bundled script, reads over the port only what its commands read, and says the changes with their paths', async () => {
    const r = await run('grep -rl apple . | sort; mkdir done && mv a.md done/ && cp b.md done/c.md && rm d/old.md', { 'a.md': 'apple', 'b.md': 'pear', 'd/old.md': 'apple pie' });
    expect(r.stdout).toBe('./a.md\n./d/old.md\n');
    expect(r.read.sort()).toEqual(['id:/user/w/a.md', 'id:/user/w/b.md', 'id:/user/w/d/old.md']);
    expect(r.changes).toEqual([
      { op: 'mkdir', id: '+1', parent: 'id:/user/w', name: 'done', path: '/user/w/done' },
      { op: 'move', id: 'id:/user/w/a.md', parent: '+1', name: 'a.md', path: '/user/w/done/a.md', from: '/user/w/a.md' },
      { op: 'copy', id: '+2', parent: '+1', name: 'c.md', path: '/user/w/done/c.md', of: 'id:/user/w/b.md' },
      { op: 'remove', id: 'id:/user/w/d/old.md', path: '/user/w/d/old.md' }
    ]);
  });

  it('tells what the line printed last while it runs', async () => {
    const told: string[] = [];
    await run('seq 1 9; sleep 1', {}, (last) => told.push(last));
    expect(told).toEqual(['5\n6\n7\n8\n9']);
  });

  it(`refuses to give more than ${MAX_READ_FILES} files to one line`, async () => {
    const files = Object.fromEntries(Array.from({ length: MAX_READ_FILES + 1 }, (_, i) => [`f${i}.txt`, 'x']));
    const r = await run('cat *.txt > /dev/null; echo $?', files);
    expect(r.stderr).toMatch(/^cat: f999\.txt: more than 2000 files or 100 MB read by one command line\n$/);
    expect(r.stdout).toBe('1\n');
  });
});

describe('what the sandbox sends back', () => {
  const t = new Tree(tree({ 'a.md': 'A', 'd/b.md': 'B' }).entries);
  const unexpected: unknown = expect.stringMatching(/^The sandbox sent an unexpected result/);
  const result = (changes: unknown[], more: Record<string, unknown> = {}) => cleanResult({ code: 0, stdout: new Uint8Array(), stderr: new Uint8Array(), cut: {}, changes, scripts: [], ...more }, t);

  it('works out where a node made in a moved folder ends up', () => {
    const r = result([
      { op: 'move', id: 'id:/user/w/d', parent: 'id:/user/w', name: 'e' },
      { op: 'mkdir', id: '+1', parent: 'id:/user/w/d', name: 'f' },
      { op: 'create', id: '+2', parent: '+1', name: 'g.md', data: enc.encode('x') }
    ]);
    expect(r.changes.map((c) => c.path)).toEqual(['/user/w/e', '/user/w/e/f', '/user/w/e/f/g.md']);
  });

  it('takes only changes to nodes of the tree or made before, into folders, each once', () => {
    const bad: unknown[][] = [
      [{ op: 'move', id: 'id:/elsewhere', parent: 'id:/user/w', name: 'x' }],
      [{ op: 'move', id: 'id:/', parent: 'id:/user/w', name: 'x' }],
      [{ op: 'create', id: '+1', parent: 'id:/user/w/a.md', name: 'x', data: new Uint8Array() }],
      [{ op: 'create', id: 'id:/user/w/a.md', parent: 'id:/user/w', name: 'x', data: new Uint8Array() }],
      [{ op: 'create', id: '+1', parent: '+2', name: 'x', data: new Uint8Array() }],
      [{ op: 'write', id: 'id:/user/w/a.md', data: 'text' }],
      [{ op: 'write', id: 'id:/user/w/d', data: new Uint8Array() }],
      [{ op: 'copy', id: '+1', parent: 'id:/user/w', name: 'x', of: 'id:/user/w/d' }],
      [{ op: 'mkdir', id: '+1', parent: 'id:/user/w', name: '../x' }],
      [{ op: 'remove', id: 'id:/user/w/a.md' }, { op: 'remove', id: 'id:/user/w/a.md' }],
      [
        { op: 'mkdir', id: '+1', parent: 'id:/user/w/d', name: 'e' },
        { op: 'move', id: 'id:/user/w/d', parent: '+1', name: 'd' }
      ],
      [{ op: 'chmod', id: 'id:/user/w/a.md' }]
    ];
    for (const changes of bad) expect(result(changes), JSON.stringify(changes)).toMatchObject({ changes: [], error: unexpected });
  });

  it('takes the scripts a line ran in their shape only, and the sites its code was refused as host names', () => {
    const script = { argv: ['python3', 'a.py'], kind: 'file', path: '/user/w/a.py', text: 'print(1)' };
    const node = { argv: ['node', '-e', 'x'], kind: 'code', text: 'x' };
    const shell = { argv: ['bash', 'a.sh'], kind: 'shell', path: '/user/w/a.sh', text: 'ls' };
    expect(result([], { scripts: [script, node, shell] }).scripts).toEqual([script, node, shell]);
    const bad = [undefined, [{ argv: 'python3', kind: 'code' }], [{ argv: [], kind: 'program' }], [{ argv: [], kind: 'file', path: 'a.py' }], [{ argv: [], kind: 'code', text: 1 }], Array.from({ length: 101 }, () => ({ argv: [], kind: 'code' }))];
    for (const scripts of bad) expect(result([], { scripts }), JSON.stringify(scripts)?.slice(0, 80)).toMatchObject({ error: unexpected });
    expect(result([], { blocked: ['cdn.example.com', 'not a host', 7] }).blocked).toEqual(['cdn.example.com']);
    expect(result([], { blocked: [] })).not.toHaveProperty('blocked');
  });

  it('takes where an output was cut only when it fits the output, counting what was kept before it in characters', () => {
    const out = enc.encode('héllo\nworld\n');
    const gap = { at: 7, bytes: 100, from: 2, to: 9 };
    expect(result([], { stdout: out, cut: { stdout: gap } })).toMatchObject({ stdout: 'héllo\nworld\n', cut: { stdout: { ...gap, at: 6 } } });
    for (const cut of [undefined, { stdout: { ...gap, at: 14 } }, { stdout: { ...gap, bytes: 0 } }, { stdout: { ...gap, to: 1 } }, { stderr: { ...gap, at: 1 } }])
      expect(result([], { stdout: out, cut }), JSON.stringify(cut)).toMatchObject({ error: 'The sandbox sent an unexpected result (its output).' });
  });

  it('gives what a run that was stopped printed and changed until then, when that came', () => {
    expect(cleanResult({ stopped: 'time' }, t)).toEqual({ code: 1, stdout: '', stderr: '', cut: {}, changes: [], scripts: [], starts: [], stops: [], stopped: 'time' });
    const printed = { code: 143, stdout: enc.encode('step 1\n'), stderr: enc.encode('warn\n'), cut: {} };
    expect(cleanResult({ ...printed, stopped: 'time', changes: [{ op: 'remove', id: 'id:/user/w/a.md' }], scripts: [] }, t)).toEqual({ code: 143, stdout: 'step 1\n', stderr: 'warn\n', cut: {}, changes: [{ op: 'remove', id: 'id:/user/w/a.md', path: '/user/w/a.md' }], scripts: [], starts: [], stops: [], stopped: 'time' });
  });
});
