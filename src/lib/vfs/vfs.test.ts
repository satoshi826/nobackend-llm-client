// The filesystem over a store: folders are entries of their own (an empty one stays), a rename or a move of a folder
// changes its one entry and its contents' paths follow, the tree refuses what no store may keep, held nodes never
// reach the store, and listeners hear each change before the call that made it settles.
import { describe, expect, it } from 'vitest';
import { memoryStore } from './memory';
import { MOUNTS, mountOf, mountTable } from './mounts';
import { nameProblem, portableName } from './names';
import type { Store, StoreOp } from './store';
import { Tree } from './tree';
import { Vfs } from './vfs';
import { memoryVersions } from './version-rules';
import type { DirNode, FileNode, Node, VfsEvent } from './types';

const dir = (id: string, name: string, parent: string | null = null): DirNode => ({ id, parent, name, kind: 'dir', createdAt: 1, updatedAt: 1, attrs: {} });
const file = (id: string, name: string, parent: string | null = null): FileNode => ({
  id,
  parent,
  name,
  kind: 'file',
  createdAt: 1,
  updatedAt: 1,
  attrs: {},
  mime: 'text/plain',
  bytes: 1,
  current: { at: 1, by: 'model' }
});
const put = (node: Node, current?: string): StoreOp => ({ op: 'put', node, ...(current !== undefined ? { contents: { current } } : {}) });

/** A store in memory that records its commits */
function recording(): Store & { commits: StoreOp[][] } {
  const inner = memoryStore();
  const commits: StoreOp[][] = [];
  return { ...inner, commits, commit: (ops) => (commits.push(ops), inner.commit(ops)) };
}

async function fs(nodes: Node[] = []) {
  const store = recording();
  await store.commit(nodes.map((n) => put(n)));
  store.commits.length = 0;
  const vfs = new Vfs(store);
  const heard: VfsEvent[] = [];
  vfs.on((e) => heard.push(e));
  const { nodes: loaded } = await vfs.load();
  const tree = new Tree();
  tree.put(loaded);
  vfs.on((e) => {
    if (e.kind === 'put') tree.put(e.nodes);
    if (e.kind === 'removed') tree.remove(e.ids);
  });
  return { store, vfs, heard, tree };
}

describe('names', () => {
  it('are refused when some disk would not take them, and made into ones every disk takes when they come in', () => {
    for (const bad of ['a:b.md', 'what?.txt', 'x|y', 'quote".md', 'star*', '<tag>', 'end.', 'end ', 'CON', 'nul.txt', 'Com1.md', 'lpt9', '', '.', '..', 'a\u0001b'])
      expect(nameProblem(bad), bad).not.toBeNull();
    for (const ok of ['notes.md', '.hidden', 'con-tract.md', 'console.log', 'COM10', 'a b.md', '日本語.txt']) expect(nameProblem(ok), ok).toBeNull();
    expect(['a:b.md', 'end. ', 'CON', 'nul.txt', '???'].map(portableName)).toEqual(['a_b.md', 'end', 'CON_', 'nul_.txt', '___']);
  });
});

describe('the tree', () => {
  it('works out paths from entries, a folder with a closing slash, and finds them as paths compare', () => {
    const t = new Tree();
    // A file put before its folder still gets its path once the folder comes
    t.put([file('f', 'Notes.md', 'b')]);
    t.put([dir('a', 'Trip'), dir('b', 'Days', 'a')]);
    expect([t.pathOf('a'), t.pathOf('b'), t.pathOf('f')]).toEqual(['Trip/', 'Trip/Days/', 'Trip/Days/Notes.md']);
    expect(t.at('trip/days/notes.MD')?.id).toBe('f');
    expect(t.at('TRIP/days')?.id).toBe('b');
    expect(t.children('a').map((n) => n.id)).toEqual(['b']);
    expect(t.descendants('a').map((n) => n.id).sort()).toEqual(['b', 'f']);
  });
});

describe('the filesystem', () => {
  it('keeps an empty folder, and moves a folder as one entry: what is inside follows, nothing else is written', async () => {
    const { store, vfs, tree, heard } = await fs([dir('a', 'a'), dir('b', 'b', 'a'), file('f', 'x.md', 'b'), dir('e', 'empty')]);
    await vfs.commit([put(dir('t', 'top')), put(dir('a', 'renamed', 't'))]);
    expect(store.commits).toEqual([[put(dir('t', 'top')), put(dir('a', 'renamed', 't'))]]);
    expect(tree.pathOf('f')).toBe('top/renamed/b/x.md');
    expect(tree.pathOf('e')).toBe('empty/');
    // Told before the call settled: the two nodes put, none held
    expect(heard.at(-1)).toEqual({ kind: 'put', nodes: [dir('t', 'top'), dir('a', 'renamed', 't')], held: [] });
  });

  it('refuses a name no disk takes, one taken in the folder, a folder that is not there or is a file, a move into itself, and a folder removed with things in it', async () => {
    const { vfs, store } = await fs([dir('a', 'a'), file('f', 'x.md', 'a'), dir('b', 'b', 'a')]);
    const refused = (ops: StoreOp[]) => expect(vfs.commit(ops)).rejects.toHaveProperty('code', expect.any(String));
    await refused([put(file('g', 'a:b.md', 'a'))]);
    await expect(vfs.commit([put(file('g', 'X.MD', 'a'))])).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(vfs.commit([put(dir('g', 'x.md', 'a'))])).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(vfs.commit([put(file('g', 'y.md', 'nowhere'))])).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(vfs.commit([put(file('g', 'y.md', 'f'))])).rejects.toMatchObject({ code: 'ENOTDIR' });
    await expect(vfs.commit([put(dir('a', 'a', 'b'))])).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(vfs.commit([{ op: 'remove', ids: ['a'] }])).rejects.toMatchObject({ code: 'ENOTEMPTY' });
    // Two names swapped in one commit, a change of case, and a folder removed with all it holds
    await vfs.commit([put(file('f', 'b', 'a')), put(dir('b', 'x.md', 'a'))]);
    await vfs.commit([put(dir('b', 'X.md', 'a'))]);
    await vfs.commit([{ op: 'remove', ids: ['a', 'b', 'f'] }]);
    expect(store.commits).toHaveLength(3);
    expect((await vfs.load()).nodes).toEqual([]);
  });

  it('makes a commit only when the nodes it expects are as they were read: one changed or gone since refuses it all', async () => {
    const { vfs, store } = await fs([dir('a', 'a'), file('f', 'x.md', 'a')]);
    const changed = { ...file('f', 'x.md', 'a'), updatedAt: 2 };
    await expect(vfs.commit([put(changed), put(file('g', 'y.md', 'a'))], { expect: new Map([['f', 2]]) })).rejects.toMatchObject({ code: 'EAGAIN', subject: 'a/x.md' });
    await expect(vfs.commit([put(dir('a', 'b'))], { expect: new Map([['gone', 1]]) })).rejects.toMatchObject({ code: 'EAGAIN' });
    expect(store.commits).toEqual([]);
    await vfs.commit([put(changed)], { expect: new Map([['f', 1], ['a', 1]]) });
    expect(store.commits).toHaveLength(1);
  });

  it('holds nodes in memory only, and stores a held folder once a stored node is put in it', async () => {
    const { store, vfs, heard } = await fs();
    await vfs.commit([put(dir('t', 'tmp')), put(file('h', 'held.md', 't'), 'secret')], { held: true });
    expect(store.commits).toEqual([]);
    expect(await vfs.read('h', 'current')).toBe('secret');
    expect(heard.at(-1)).toMatchObject({ held: ['t', 'h'] });
    await vfs.commit([put(file('s', 'kept.md', 't'), 'kept')]);
    expect(store.commits).toEqual([[put(dir('t', 'tmp')), put(file('s', 'kept.md', 't'), 'kept')]]);
    expect(heard.at(-1)).toMatchObject({ kind: 'put', held: [] });
    // A reset forgets what came from the store; held nodes stay
    await vfs.reset();
    expect((await vfs.load()).held).toEqual(['h']);
  });

  it('takes in what the store heard changed outside the app', async () => {
    let tell: (c: { put: Node[]; removed: string[] }) => void = () => {};
    const store = { ...memoryStore(), watch: (fn: typeof tell) => ((tell = fn), () => {}) };
    const vfs = new Vfs(store);
    const heard: VfsEvent[] = [];
    vfs.on((e) => heard.push(e));
    await vfs.load();
    tell({ put: [file('o', 'outside.md')], removed: [] });
    expect(heard).toEqual([{ kind: 'put', nodes: [file('o', 'outside.md')], held: [] }]);
    expect((await vfs.load()).nodes).toEqual([file('o', 'outside.md')]);
  });
});

describe('versions', () => {
  const at = (n: FileNode, t: number, previous?: number): FileNode => ({ ...n, updatedAt: t, current: { at: t, by: 'model' }, ...(previous ? { previous: { at: previous, by: 'model' } } : {}) });
  /** Small files keep three, others two: a limit may depend on the file */
  const limit = (n: FileNode) => (n.bytes < 100 ? 3 : 2);

  it('are kept as a file changes, as many as its limit, in memory for a held one, and go with a file removed for good', async () => {
    const kept = memoryVersions();
    const vfs = new Vfs(memoryStore(), { store: async () => kept, limit });
    await vfs.load();
    const a = file('a', 'a.md');
    await vfs.commit([put(at(a, 1), 'one')]);
    await vfs.commit([put(at(a, 2, 1), 'two')]);
    await vfs.commit([put(at(a, 3, 2), 'three')]);
    expect(await vfs.readVersion('a', 1)).toBe('one');
    expect(await vfs.readVersion('a', 3)).toBe('three');
    await vfs.commit([put({ ...at(a, 4, 3), bytes: 500 }, 'four, larger')]);
    expect(await vfs.readVersion('a', 2)).toBeUndefined();
    expect(await vfs.readVersion('a', 3)).toBe('three');
    const h = file('h', 'h.md');
    await vfs.commit([put(at(h, 1), 'held one')], { held: true });
    await vfs.commit([put(at(h, 2, 1), 'held two')]);
    expect(await vfs.readVersion('h', 1)).toBe('held one');
    expect(await kept.list('h')).toEqual([]);
    await vfs.commit([{ op: 'remove', ids: ['a'] }]);
    expect(await kept.list('a')).toEqual([]);
  });

  it('take back what they added when the store refuses the change', async () => {
    const kept = memoryVersions();
    const inner = memoryStore();
    let refuse = false;
    const vfs = new Vfs({ ...inner, commit: (ops) => (refuse ? Promise.reject(new Error('disk full')) : inner.commit(ops)) }, { store: async () => kept, limit });
    await vfs.load();
    const a = file('a', 'a.md');
    await vfs.commit([put(at(a, 1), 'one')]);
    refuse = true;
    await expect(vfs.commit([put(at(a, 2, 1), 'two')])).rejects.toThrow('disk full');
    expect((await kept.list('a')).map((v) => v.at)).toEqual([1]);
  });

  it('keep the picture of a version taken while it was current, and let it go with the last version naming it', async () => {
    const kept = memoryVersions();
    const vfs = new Vfs(memoryStore(), { store: async () => kept, limit: () => 2, picture: { of: (n) => n.attrs.thumbOf === n.current.at, mime: 'image/webp' } });
    await vfs.load();
    const a = file('a', 'a.html');
    await vfs.commit([put(at(a, 1), 'one')]);
    const pic = new Blob(['picture of one'], { type: 'image/webp' });
    await vfs.commit([{ op: 'put', node: { ...at(a, 1), attrs: { thumbOf: 1 } }, contents: { thumb: pic } }]);
    expect(await (await vfs.readPicture('a', 1))?.text()).toBe('picture of one');
    await vfs.commit([put({ ...at(a, 2, 1), attrs: { thumbOf: 1 } }, 'two')]);
    expect(await (await vfs.readPicture('a', 1))?.text()).toBe('picture of one');
    expect(await vfs.readPicture('a', 2)).toBeUndefined();
    expect((await vfs.listVersions('a')).map((v) => [v.at, !!v.thumb])).toEqual([
      [2, false],
      [1, true]
    ]);
    const key = (await vfs.listVersions('a')).find((v) => v.thumb)?.thumb ?? '';
    expect(await kept.has(key)).toBe(true);
    await vfs.commit([put(at(a, 3, 2), 'three')]);
    await vfs.commit([put(at(a, 4, 3), 'four')]);
    expect(await vfs.readPicture('a', 1)).toBeUndefined();
    expect(await kept.has(key)).toBe(false);
  });
});

describe('the mount table', () => {
  it('says which mount a path is under, as names compare, and what keeps each', () => {
    expect(mountOf(['User', 'a', 'b.md'])).toEqual({ mount: 'user', inner: ['a', 'b.md'] });
    expect(mountOf(['skills', 'x'])).toEqual({ mount: 'skills', inner: ['x'] });
    expect(mountOf(['etc', 'passwd'])).toBeUndefined();
    const user = memoryStore();
    const table = mountTable({ user, skills: memoryStore(), attachments: { entries: () => [] }, tmp: memoryStore() });
    expect(table.user).toEqual({ at: MOUNTS.user, source: { store: user }, mode: 'rw' });
    expect(table.attachments.mode).toBe('ro');
  });
});
