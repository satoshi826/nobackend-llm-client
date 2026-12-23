// The desktop app's file store over a stand-in of the shell's Files folder endpoints (desktop/src-tauri/src/files.rs):
// nodes stay in the database with the version on disk they describe, another program's changes come in as from
// outside (dropping the content before and the thumbnail), a write over a change it has not heard of is refused, and a
// folder is on disk only while files are in it.
import 'fake-indexeddb/auto';
import { assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { fieldsOf, isStrings } from '../parse';
import { db } from './schema';
import { fileStore } from './file-store.desktop';
import { resetCatalog, tree } from './catalog';
import { changeFiles, readStored, readText, readTexts, readVersion, restoreFile, setContent, setText, type NodeChange } from './files';
import type { OutsideChange } from '../vfs/store';
import type { DirNode, FileNode } from '../vfs/types';

/** The folder: content and version by path; another program changes it with outside() */
const disk = new Map<string, { data: Uint8Array; version: number }>();
let versions = 0;
let at = 0;
const trashed: string[][] = [];
let tellChange: (() => void) | null = null;

function outside(path: string, text: string | null) {
  if (text === null) disk.delete(path);
  else disk.set(path, { data: new TextEncoder().encode(text), version: ++versions });
  at++;
  tellChange?.();
}

const reply = (status: number, body?: BodyInit | null, headers?: Record<string, string>) => new Response(body ?? null, { status, headers });

vi.mock('#file-store', () => import('./file-store.desktop'));

vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
  const u = new URL(url, 'app://app.nbl.localhost');
  const p = u.searchParams;
  const path = p.get('path') ?? '';
  const header = (n: string) => new Headers(init.headers).get(n) ?? undefined;
  switch (u.pathname) {
    case '/__files/list':
      return reply(200, JSON.stringify({ root: '~/Documents/nobackend-llm-client', at, files: [...disk].map(([path, f]) => ({ path, size: f.data.length, mtime: 1000 + f.version, version: String(f.version) })) }));
    case '/__files/changes': {
      const after = Number(p.get('after'));
      if (at > after) return reply(200, JSON.stringify({ at }));
      return new Promise((ok, fail) => {
        init.signal?.addEventListener('abort', () => fail(new DOMException('aborted', 'AbortError')));
        tellChange = () => ok(reply(200, JSON.stringify({ at })));
      });
    }
    case '/__files/read': {
      const f = disk.get(path);
      if (!f) return reply(404);
      const limit = Number(p.get('limit') ?? f.data.length);
      return reply(200, f.data.slice(0, limit), { ETag: String(f.version) });
    }
    case '/__files/write': {
      const f = disk.get(path);
      if (header('If-None-Match') === '*' ? f : f?.version !== Number(header('If-Match'))) return reply(412);
      const data = new Uint8Array(await new Response(init.body).arrayBuffer());
      disk.set(path, { data, version: ++versions });
      return reply(200, null, { ETag: String(versions) });
    }
    case '/__files/move': {
      const [from, to] = [p.get('from')!, p.get('to')!];
      if (disk.has(to)) return reply(412);
      const moving = [...disk].filter(([k]) => k === from || (from.endsWith('/') && k.startsWith(from)));
      for (const [k, f] of moving) {
        disk.delete(k);
        disk.set(to + k.slice(from.length), f);
      }
      return reply(200);
    }
    case '/__files/trash': {
      const paths: unknown = JSON.parse(String(init.body));
      assert(isStrings(paths));
      trashed.push(paths);
      for (const k of paths) disk.delete(k);
      return reply(200, '[]');
    }
  }
  return reply(404);
});

const file = (id: string, name: string, parent: string | null = null, extra: Partial<FileNode> = {}): FileNode => ({
  id,
  parent,
  name,
  kind: 'file',
  attrs: { origin: { kind: 'made' } },
  mime: 'text/markdown',
  createdAt: 1,
  updatedAt: 1,
  bytes: 3,
  current: { at: 1, by: 'model' },
  preview: 'one',
  ...extra
});
const dir = (id: string, name: string, parent: string | null = null): DirNode => ({ id, parent, name, kind: 'dir', attrs: {}, createdAt: 1, updatedAt: 1 });
const files = async () => (await fileStore.list()).filter((n) => n.kind === 'file');

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  disk.clear();
  trashed.length = 0;
  resetCatalog();
});

/** Watch from a listing until one change comes */
async function nextChange(): Promise<OutsideChange> {
  let stop = () => {};
  const c = await new Promise<OutsideChange>((ok) => {
    stop = fileStore.watch(ok);
  });
  stop();
  return c;
}

describe('the desktop file store', () => {
  it('keeps a file written by the app on disk, its node in the database', async () => {
    expect(await fileStore.list()).toEqual([]);
    await fileStore.commit([
      { op: 'put', node: dir('n', 'n') },
      { op: 'put', node: file('a', 'a.md', 'n'), contents: { current: 'one' } }
    ]);
    await fileStore.commit([{ op: 'put', node: file('a', 'a.md', 'n', { previous: { at: 1, by: 'model' } }), contents: { current: 'two' } }]);
    expect(new TextDecoder().decode(disk.get('n/a.md')!.data)).toBe('two');
    expect(await fileStore.read('a', 'current', '')).toBe('two');
    // Read again as the app opens its data: its own write is no change
    const listed = await fileStore.list();
    expect(listed).toHaveLength(2);
    expect(listed).toEqual(expect.arrayContaining([dir('n', 'n'), file('a', 'a.md', 'n', { previous: { at: 1, by: 'model' } })]));
  });

  it('takes in what another program made, changed or removed, as from outside, dropping the thumbnail', async () => {
    await fileStore.list();
    outside('theirs/notes.txt', 'from another program');
    await fileStore.commit([{ op: 'put', node: file('a', 'a.md'), contents: { current: 'one' } }]);
    await fileStore.commit([{ op: 'put', node: file('a', 'a.md', null, { previous: { at: 1, by: 'model' } }), contents: { current: 'two', thumb: new Blob(['picture']) } }]);
    const listed = await fileStore.list();
    // A folder another program made comes in with its first file
    const theirs = listed.find((n) => n.name === 'theirs')!;
    expect(theirs).toMatchObject({ kind: 'dir', parent: null });
    const made = listed.find((n) => n.name === 'notes.txt')!;
    expect(made).toMatchObject({ parent: theirs.id, mime: 'text/plain', attrs: { origin: { kind: 'upload' } }, current: { by: 'outside' }, preview: 'from another program', bytes: 20 });

    const heard = nextChange();
    outside('a.md', 'changed outside');
    const c = await heard;
    expect(c.removed).toEqual([]);
    const byOutside: unknown = expect.objectContaining({ by: 'outside' });
    const changed: unknown = expect.objectContaining({ id: 'a', name: 'a.md', attrs: { origin: { kind: 'upload' } }, current: byOutside, preview: 'changed outside' });
    expect(c.put).toEqual([changed]);
    expect(fieldsOf(c.put[0]).previous).toBeUndefined();
    expect(await fileStore.read('a', 'thumb', '')).toBeUndefined();

    const gone = nextChange();
    outside('theirs/notes.txt', null);
    expect((await gone).removed).toEqual([made.id]);
  });

  it('refuses to write over a change it has not heard of, and over a file another program made at a new path', async () => {
    await fileStore.list();
    await fileStore.commit([{ op: 'put', node: file('a', 'a.md'), contents: { current: 'one' } }]);
    disk.set('a.md', { data: new TextEncoder().encode('quietly changed'), version: ++versions });
    await expect(fileStore.commit([{ op: 'put', node: file('a', 'a.md'), contents: { current: 'two' } }])).rejects.toMatchObject({ english: 'a.md changed outside the app. Read it again, then change it.' });
    disk.set('b.md', { data: new Uint8Array(), version: ++versions });
    await expect(fileStore.commit([{ op: 'put', node: file('b', 'b.md'), contents: { current: 'new' } }])).rejects.toMatchObject({ english: 'b.md changed outside the app. Read it again, then change it.' });
    expect(new TextDecoder().decode(disk.get('a.md')!.data)).toBe('quietly changed');
    // Refused in a commit that made its folder too: the folder is not kept either
    disk.set('new/c.md', { data: new Uint8Array(), version: ++versions });
    await expect(fileStore.commit([{ op: 'put', node: dir('n', 'new') }, { op: 'put', node: file('c', 'c.md', 'n'), contents: { current: 'x' } }])).rejects.toThrow();
    expect(await db().nodes.get('n')).toBeUndefined();
  });

  it('refuses to write over a change it heard of after the writer read the file', async () => {
    await fileStore.list();
    await fileStore.commit([{ op: 'put', node: file('a', 'a.md'), contents: { current: 'one' } }]);
    const heard = nextChange();
    outside('a.md', 'theirs');
    const [theirs] = (await heard).put;
    // Its writer replaces the version before it
    await expect(fileStore.commit([{ op: 'put', node: file('a', 'a.md', null, { previous: { at: 1, by: 'model' } }), contents: { current: 'two' } }])).rejects.toMatchObject({ english: 'a.md changed outside the app. Read it again, then change it.' });
    expect(new TextDecoder().decode(disk.get('a.md')!.data)).toBe('theirs');
    if (theirs?.kind !== 'file') throw new Error('No file');
    await fileStore.commit([{ op: 'put', node: file('a', 'a.md', null, { previous: theirs.current }), contents: { current: 'two' } }]);
    expect(new TextDecoder().decode(disk.get('a.md')!.data)).toBe('two');
  });

  it('moves files and folders on disk, keeps a folder with nothing in it in the database alone, and removes to the Trash', async () => {
    await fileStore.list();
    await fileStore.commit([
      { op: 'put', node: dir('x', 'x') },
      { op: 'put', node: file('a', 'a.md', 'x'), contents: { current: 'a' } }
    ]);
    await fileStore.commit([{ op: 'put', node: file('a', 'b.md', 'x') }]);
    expect([...disk.keys()]).toEqual(['x/b.md']);
    // The folder's entry changes: its file moves with it on disk
    await fileStore.commit([
      { op: 'put', node: dir('y', 'y') },
      { op: 'put', node: dir('x', 'z', 'y') }
    ]);
    expect([...disk.keys()]).toEqual(['y/z/b.md']);
    expect(await fileStore.read('a', 'current', '')).toBe('a');
    // An empty folder is the app's alone: moving it touches nothing on disk
    await fileStore.commit([{ op: 'put', node: dir('e', 'empty') }]);
    await fileStore.commit([{ op: 'put', node: dir('e', 'still-empty', 'y') }]);
    await fileStore.commit([{ op: 'remove', ids: ['a', 'unknown'] }]);
    expect(trashed).toEqual([['y/z/b.md']]);
    expect(await files()).toEqual([]);
    expect((await fileStore.list()).map((n) => n.name).sort()).toEqual(['still-empty', 'y', 'z']);
  });

  it('puts a file in the trash out of the folder, its content kept in the database; restored, it is on disk again and only there', async () => {
    await fileStore.list();
    await fileStore.commit([{ op: 'put', node: file('a', 'a.md'), contents: { current: 'one' } }]);
    await fileStore.commit([{ op: 'trash', files: [{ node: file('a', 'a.md'), path: 'a.md', at: 5 }] }]);
    expect(trashed).toEqual([['a.md']]);
    expect(await files()).toEqual([]);
    expect(await db().trash.get('a')).toMatchObject({ id: 'a', at: 5, path: 'a.md' });
    expect(await db().fileData.get('a:current')).toMatchObject({ text: 'one' });
    await fileStore.commit([{ op: 'put', node: file('a', 'b.md'), contents: { current: 'one' } }]);
    expect(new TextDecoder().decode(disk.get('b.md')!.data)).toBe('one');
    expect(await db().fileData.get('a:current')).toBeUndefined();
  });
});

describe('the files on disk', () => {
  /** The folder's files with their texts, marks kept */
  const onDisk = (): Record<string, string> => Object.fromEntries([...disk].map(([path, f]) => [path, new TextDecoder('utf-8', { ignoreBOM: true }).decode(f.data)]));
  const idOf = (path: string) => {
    const n = tree.at(path);
    if (!n) throw new Error(`No ${path}`);
    return n.id;
  };
  const change = (...changes: NodeChange[]) => changeFiles(changes, { by: 'model', expect: new Map(), temporary: false });
  const start = async (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) outside(path, text);
    await readTexts([]);
    await readStored('');
  };
  const create = (id: string, name: string, data: string): NodeChange => ({ op: 'create', id, parent: null, name, data, mime: 'text/markdown', origin: { kind: 'made' } });

  it("keeps a text's byte order mark where its writer never saw it, and writes what a command line gives as it is", async () => {
    await start({ 'b.csv': '\ufeffname\nrose\n' });
    const b = idOf('b.csv');
    expect([await readText(b), (await readTexts([b])).get(b)]).toEqual(['name\nrose\n', 'name\nrose\n']);
    expect(await readStored(b)).toBe('\ufeffname\nrose\n');
    const f = await setText(b, 'name\nfern\n', 'model');
    expect(f).toMatchObject({ bytes: 13, preview: 'name\nfern\n' });
    await setContent(b, 'name\nmoss\n', 'text/csv', 'user');
    expect(onDisk()).toEqual({ 'b.csv': '\ufeffname\nmoss\n' });
    expect(await readVersion(b, f.current.at)).toBe('name\nfern\n');
    await change({ op: 'write', id: b, data: 'name\n', mime: 'text/csv' }, create('n', 'n.md', '\ufeffnew'));
    expect(onDisk()).toEqual({ 'b.csv': 'name\n', 'n.md': '\ufeffnew' });
    // From the trash too
    await change({ op: 'remove', id: 'n' });
    await restoreFile('n');
    expect(onDisk()['n.md']).toBe('\ufeffnew');
  });
});
