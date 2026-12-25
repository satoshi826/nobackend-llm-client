import { describe, expect, it } from 'vitest';
import { COMMANDS, FsError, makeShell } from '../src/lib/shell';
import { MAX_FILE_BYTES } from '../src/lib/vfs/names';
import { OverlayFs } from './overlay';
import { WRITE_MAX, type ShellEntry } from './shell-protocol';

const enc = new TextEncoder();
const shell = makeShell({ commands: COMMANDS, missing: () => undefined, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 } });

/** A tree with /user/w (the working folder) holding these files, /skills and an empty /tmp; ids are 'id:' + path */
function tree(files: Record<string, string>): { entries: ShellEntry[]; contents: Map<string, Uint8Array> } {
  const entries: ShellEntry[] = [];
  const contents = new Map<string, Uint8Array>();
  const dir = (path: string) => {
    if (!entries.some((e) => e.path === path)) entries.push({ id: `id:${path}`, path, kind: 'dir', size: 0, mtime: 1, mode: 0o755, owner: 'work' });
  };
  for (const d of ['/', '/user', '/user/w', '/skills', '/tmp']) dir(d);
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

async function run(line: string, files: Record<string, string> = {}) {
  const t = tree(files);
  const reads: string[] = [];
  const fs = new OverlayFs(t.entries, ['/tmp'], async (id) => {
    reads.push(id);
    const data = t.contents.get(id);
    if (!data) throw new FsError('ENOENT');
    return data;
  });
  const r = await shell.run(line, { fs, cwd: '/user/w', env: { HOME: '/user/w' }, signal: new AbortController().signal });
  const dec = new TextDecoder();
  const changes = fs.changes().map((c) => ('data' in c ? { ...c, data: dec.decode(c.data) } : c));
  return { out: dec.decode(r.stdout), err: dec.decode(r.stderr), code: r.code, changes, reads, fs };
}

describe('the sandbox shell filesystem', () => {
  it('says moves by id, into a folder it made, and reads nothing for them', async () => {
    const r = await run('mkdir done && mv a.md b.md done/ && ls done', { 'a.md': 'A', 'b.md': 'B', 'c.md': 'C' });
    expect(r.out).toBe('a.md\nb.md\n');
    expect(r.reads).toEqual([]);
    expect(r.changes).toEqual([
      { op: 'mkdir', id: '+1', parent: 'id:/user/w', name: 'done' },
      { op: 'move', id: 'id:/user/w/a.md', parent: '+1', name: 'a.md' },
      { op: 'move', id: 'id:/user/w/b.md', parent: '+1', name: 'b.md' }
    ]);
  });

  it('says a copy by the file it copies until the copy changes, and reads a file once', async () => {
    const copied = await run('cp a.md b.md && cat b.md a.md', { 'a.md': 'A\n' });
    expect(copied.out).toBe('A\nA\n');
    expect(copied.reads).toEqual(['id:/user/w/a.md']);
    expect(copied.changes).toEqual([{ op: 'copy', id: '+1', parent: 'id:/user/w', name: 'b.md', of: 'id:/user/w/a.md' }]);
    const changed = await run('cp a.md b.md && echo more >> b.md', { 'a.md': 'A\n' });
    expect(changed.changes).toEqual([{ op: 'create', id: '+1', parent: 'id:/user/w', name: 'b.md', data: 'A\nmore\n' }]);
    // Over a file that is there: that file gets the content
    expect((await run('cp a.md b.md', { 'a.md': 'A', 'b.md': 'B' })).changes).toEqual([{ op: 'write', id: 'id:/user/w/b.md', data: 'A' }]);
  });

  it('says a write only when the content changed', async () => {
    const r = await run("sed -i 's/x/y/' a.md b.md", { 'a.md': 'x', 'b.md': 'z' });
    expect(r.changes).toEqual([{ op: 'write', id: 'id:/user/w/a.md', data: 'y' }]);
    expect((await run('echo new > a.md', { 'a.md': 'old' })).changes).toEqual([{ op: 'write', id: 'id:/user/w/a.md', data: 'new\n' }]);
  });

  it('removes what is in a folder before the folder, and a file a move replaced', async () => {
    expect((await run('rm -r d', { 'd/a.md': '', 'd/e/b.md': '' })).changes).toEqual([
      { op: 'remove', id: 'id:/user/w/d/e/b.md' },
      { op: 'remove', id: 'id:/user/w/d/e' },
      { op: 'remove', id: 'id:/user/w/d/a.md' },
      { op: 'remove', id: 'id:/user/w/d' }
    ]);
    expect((await run('mv a.md b.md', { 'a.md': 'A', 'b.md': 'B' })).changes).toEqual([
      { op: 'move', id: 'id:/user/w/a.md', parent: 'id:/user/w', name: 'b.md' },
      { op: 'remove', id: 'id:/user/w/b.md' }
    ]);
  });

  it('keeps a moved folder what it is: a file made in it is in its id', async () => {
    const r = await run('mv d e && echo x > e/new.md && cat e/a.md', { 'd/a.md': 'A' });
    expect(r.out).toBe('A');
    expect(r.changes).toEqual([
      { op: 'move', id: 'id:/user/w/d', parent: 'id:/user/w', name: 'e' },
      { op: 'create', id: '+1', parent: 'id:/user/w/d', name: 'new.md', data: 'x\n' }
    ]);
  });

  it('gives nothing back of /tmp: a file moved there is removed, one moved out of it is made', async () => {
    expect((await run('echo t > /tmp/t && mv a.md /tmp/ && cat /tmp/t', { 'a.md': 'A' })).changes).toEqual([{ op: 'remove', id: 'id:/user/w/a.md' }]);
    expect((await run('echo t > /tmp/t && mv /tmp/t kept.md')).changes).toEqual([{ op: 'create', id: '+1', parent: 'id:/user/w', name: 'kept.md', data: 't\n' }]);
    expect((await run('mv a.md /tmp/ && mv /tmp/a.md ./a.md', { 'a.md': 'A' })).changes).toEqual([]);
  });

  it('compares names with case folded, takes another spelling as a rename, and refuses names a disk refuses', async () => {
    expect((await run('mv a.md A.md && ls', { 'a.md': '' })).changes).toEqual([{ op: 'move', id: 'id:/user/w/a.md', parent: 'id:/user/w', name: 'A.md' }]);
    const d = await run('mv d D && ls', { 'd/b.md': '' });
    expect([d.out, d.err]).toEqual(['D\n', '']);
    expect(d.changes).toEqual([{ op: 'move', id: 'id:/user/w/d', parent: 'id:/user/w', name: 'D' }]);
    const r = await run('cat A.MD; mkdir D; touch "x:y"', { 'a.md': 'A', 'd/b.md': '' });
    expect(r.out).toBe('A');
    expect(r.err).toBe("mkdir: cannot create directory 'D': File exists\ntouch: cannot touch 'x:y': Invalid argument\n");
    expect(r.changes).toEqual([]);
  });

  it('tells a read the app refused, and keeps what a run writes within WRITE_MAX', async () => {
    const r = await run('cat gone.md', {});
    expect(r.err).toBe('cat: gone.md: No such file or directory\n');
    const t = tree({});
    const fs = new OverlayFs(t.entries, ['/tmp'], async () => new Uint8Array());
    await fs.write('/tmp/big', new Uint8Array(WRITE_MAX - 30));
    await fs.write('/user/w/big', new Uint8Array(20));
    await expect(fs.write('/user/w/more', new Uint8Array(11))).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await fs.problemOf(new Map([['/user/w/more', 11]]))).toBe('the files one command line writes may hold 50.0 MB together, and it wrote 0.1 MB: /user/w/more (0.1 MB). Write smaller files, or fewer in one line');
    expect(await fs.problemOf(new Map([['/user/w/more', 11], ['/user/w/big', 19]]))).toBeUndefined();
    await fs.remove('/user/w/big');
    await fs.write('/user/w/more', new Uint8Array(11));
  });

  it('refuses a file the app could not open again however it is made, leaving what was there; /tmp may hold one', async () => {
    const large = MAX_FILE_BYTES + 1;
    const why = '30.1 MB is more than one file may hold (30.0 MB): make it smaller, or write it as several files';
    const roomy = makeShell({ commands: COMMANDS, missing: () => undefined, limits: { stdout: 8000, stderr: 2000, buffer: WRITE_MAX } });
    const after = async (line: string) => {
      const t = tree({ 'a.md': 'A', 'd/b.md': 'B' });
      const fs = new OverlayFs(t.entries, ['/tmp'], async (id) => t.contents.get(id) ?? new Uint8Array());
      await fs.mkdir('/tmp/d');
      await fs.write('/tmp/d/big', new Uint8Array(large));
      const r = await roomy.run(line, { fs, cwd: '/user/w', env: { HOME: '/user/w' }, signal: new AbortController().signal });
      return { err: new TextDecoder().decode(r.stderr), code: r.code, changes: fs.changes(), fs };
    };
    for (const line of ['cat /tmp/d/big > a.md', 'cat /tmp/d/big >> a.md', 'cp /tmp/d/big a.md', 'cp /tmp/d/big new.md', 'mv /tmp/d/big a.md', 'mv /tmp/d moved', 'cat /tmp/d/big | tee a.md > /dev/null']) {
      const r = await after(line);
      expect([line, r.err.includes(why), r.code === 0, r.changes]).toEqual([line, true, false, []]);
    }
    const { fs } = await after('mv /tmp/d/big /tmp/other');
    expect((await fs.stat('/tmp/other'))?.size).toBe(large);
    expect(await fs.problemOf(new Map([['/tmp/x', large], ['/user/w/x.glb', large]]))).toBe('one file may hold 30.0 MB, and it wrote /user/w/x.glb (30.1 MB). Make it smaller, or write it as several files');
  });
});
