// A folder picked in the browser, over a stand-in of the File System Access API: it lists and writes as the desktop
// app's Files folder does (names folded, the system's files and dot folders left out, a write over a change refused),
// waits for the user's leave, and the files move into it and back with their nodes. The copy of the data kept there
// is written by groups, by one database, and comes back whole. Where the browser forgets the leave (Android), the
// folder is a backup: written with only what changed, and a folder still set as the files' place is brought in. A file
// too large to open that another program put in the folder stays there, named, and stops nothing.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, type Conversation, type MessageRecord, type SettingRecord, type TaskRecord } from './schema';
import { forgetsFolderLeave, pickedDisk } from './picked-folder';
import { StaleWrite } from './folder-store';
import { groupOf, readCopy, readCopyInfo, restoreCopy, writeCopy } from './folder-copy';
import { onTableWrite } from './changes';
import { MAX_FILE_BYTES } from '../paths';
import { unzip } from '../zip';
import { fieldsOf } from '../parse';
import { fake } from '../../test-fakes';

// A browser that lets the user pick a folder (the page's events are not needed here)
vi.stubGlobal('showDirectoryPicker', () => undefined);
vi.stubGlobal('addEventListener', () => undefined);

let clock = 1000;

class FakeFile {
  kind = 'file' as const;
  data: Blob = new Blob([]);
  at = clock++;
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  async getFile() {
    return new File([this.data], this.name, { lastModified: this.at });
  }
  async createWritable() {
    const parts: (string | Blob)[] = [];
    return fake<FileSystemWritableFileStream>({
      write: async (d: string | Blob) => void parts.push(d),
      close: async () => {
        this.data = new Blob(parts);
        this.at = clock++;
      },
      abort: async () => {}
    });
  }
  async isSameEntry(other: unknown) {
    return other === this;
  }
}

class FakeDir {
  kind = 'directory' as const;
  children = new Map<string, FakeDir | FakeFile>();
  leave: PermissionState = 'granted';
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  async *values(): AsyncGenerator<FileSystemDirectoryHandle | FileSystemFileHandle> {
    for (const e of this.children.values()) yield e.kind === 'directory' ? asHandle(e) : fake<FileSystemFileHandle>(e);
  }
  async getDirectoryHandle(name: string, o: { create?: boolean } = {}) {
    const e = this.children.get(name);
    if (e?.kind === 'directory') return asHandle(e);
    if (e || !o.create) throw new DOMException(name, 'NotFoundError');
    const d = new FakeDir(name);
    this.children.set(name, d);
    return asHandle(d);
  }
  async getFileHandle(name: string, o: { create?: boolean } = {}) {
    const e = this.children.get(name);
    if (e?.kind === 'file') return fake<FileSystemFileHandle>(e);
    if (e || !o.create) throw new DOMException(name, 'NotFoundError');
    const f = new FakeFile(name);
    this.children.set(name, f);
    return fake<FileSystemFileHandle>(f);
  }
  async removeEntry(name: string) {
    if (!this.children.delete(name)) throw new DOMException(name, 'NotFoundError');
  }
  async isSameEntry(other: unknown) {
    return other === this;
  }
  async queryPermission() {
    return this.leave;
  }
  async requestPermission() {
    this.leave = 'granted';
    return this.leave;
  }
  /** Puts a file at a path, as another program would */
  put(path: string, data: string | Blob): void {
    const [first, ...rest] = path.split('/');
    if (rest.length) {
      let d = this.children.get(first!);
      if (!(d instanceof FakeDir)) this.children.set(first!, (d = new FakeDir(first!)));
      return d.put(rest.join('/'), data);
    }
    const f = new FakeFile(first!);
    f.data = new Blob([data]);
    this.children.set(f.name, f);
  }
  /** Every file's path and text */
  async texts(prefix = ''): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const e of this.children.values()) {
      if (e.kind === 'directory') Object.assign(out, await e.texts(`${prefix}${e.name}/`));
      else out[prefix + e.name] = await e.data.text();
    }
    return out;
  }
}

// The browser's handle class, as the app tells a stored handle by it
vi.stubGlobal('FileSystemDirectoryHandle', FakeDir);

/** The handle the code under test sees: the stand-in itself, so a test reads what was written through it */
function asHandle(d: FakeDir): FileSystemDirectoryHandle {
  return fake<FileSystemDirectoryHandle>(d);
}

describe('the disk of a picked folder', () => {
  it('lists files as the app names them: folded, in NFC, without the system files and dot folders', async () => {
    const root = new FakeDir('notes');
    root.put('a.md', 'one');
    root.put('A.MD', 'shadowed');
    root.put('.DS_Store', '');
    root.put('.git/config', '');
    root.put('\u304b\u3099/b.txt', 'two');
    root.put('x.md.crswap', '');
    const listing = await pickedDisk(asHandle(root)).list();
    expect(listing!.files.map((f) => f.path).sort()).toEqual(['A.MD', '\u304c/b.txt']);
  });

  it('writes a new file only where none is, and over a file only the version it read', async () => {
    const root = new FakeDir('notes');
    const disk = pickedDisk(asHandle(root));
    const v1 = await disk.write('trip/plan.md', 'one', undefined);
    await expect(disk.write('trip/Plan.md', 'again', undefined)).rejects.toBeInstanceOf(StaleWrite);
    const v2 = await disk.write('trip/plan.md', 'two', v1);
    await expect(disk.write('trip/plan.md', 'three', v1)).rejects.toBeInstanceOf(StaleWrite);
    expect((await disk.read('TRIP/PLAN.md'))?.version).toBe(v2);
    expect(await root.texts()).toEqual({ 'trip/plan.md': 'two' });
    await expect(disk.write('.git/x', 'no', undefined)).rejects.toThrow();
  });

  it('moves files and folders (copying where the browser cannot move), and removes, leaving no empty folder', async () => {
    const root = new FakeDir('notes');
    root.put('a/one.md', '1');
    root.put('a/b/two.md', '2');
    root.put('a/.git/HEAD', 'kept');
    const disk = pickedDisk(asHandle(root));
    await disk.move('a/one.md', 'a/One.md');
    await disk.move('a/', 'c/');
    expect(await root.texts()).toEqual({ 'a/.git/HEAD': 'kept', 'c/One.md': '1', 'c/b/two.md': '2' });
    await disk.remove(['c/b/two.md']);
    expect(await root.texts()).toEqual({ 'a/.git/HEAD': 'kept', 'c/One.md': '1' });
    const c = root.children.get('c');
    expect(c instanceof FakeDir && c.children.has('b')).toBe(false);
  });

  it("waits for the user's leave: no listing, every read refused, until it is given", async () => {
    const root = new FakeDir('notes');
    root.put('a.md', 'one');
    root.leave = 'prompt';
    const heard: boolean[] = [];
    const disk = pickedDisk(asHandle(root), (a) => heard.push(a));
    expect(await disk.list()).toBeNull();
    await expect(disk.read('a.md')).rejects.toThrow('notes');
    const changed = disk.changed(0, new AbortController().signal);
    expect(await disk.allow()).toBe(true);
    expect(await changed).toBeGreaterThan(0);
    expect((await disk.list())!.files.map((f) => f.path)).toEqual(['a.md']);
    expect(heard).toEqual([false, true]);
  });
});

/**
 * The modules as on a new start, with the folder's handle read back as it is (the stand-in database copies what it
 * stores, and a copy of the stand-in handle has none of its methods)
 */
async function start(root: FakeDir) {
  vi.resetModules();
  const d = (await import('./schema')).db();
  d.settings.hook('reading', (row: SettingRecord | undefined) => (row?.key === 'here:filesFolder' ? { ...row, value: root } : row));
  return { files: await import('./files'), catalog: await import('./catalog'), d };
}

describe('moving the files into a folder and back', () => {
  beforeEach(async () => {
    await Promise.all(db().tables.map((t) => t.clear()));
  });

  it('keeps the files, their ids and their contents', async () => {
    const root = new FakeDir('notes');
    const { files } = await start(root);
    await files.createFile(files.newFile({ id: 'a', path: 'trip/plan.md', origin: { kind: 'upload' }, text: 'plan', by: 'upload' }), 'plan');
    await files.folderChoice!.useFolder(asHandle(root));
    expect(await root.texts()).toEqual({ 'trip/plan.md': 'plan' });
    expect(await db().fileData.get('a:current')).toBeUndefined();

    // The next start: the folder's store, the files as they were, and one another program put there
    root.put('more.md', 'more');
    const { files: again, catalog, d } = await start(root);
    const { atPath } = catalog;
    await again.listFiles();
    expect(again.filesFolder()).toBeDefined();
    expect(atPath('trip/plan.md')?.id).toBe('a');
    expect(await again.readText('a')).toBe('plan');
    expect(atPath('more.md')).toBeDefined();

    await again.folderChoice!.useBrowser();
    expect(await d.settings.where('key').equals('here:filesFolder').count()).toBe(0);
    const { files: back } = await start(root);
    await back.listFiles();
    expect(back.filesFolder()).toBeUndefined();
    expect(await back.readText('a')).toBe('plan');
    expect(await root.texts()).toEqual({ 'trip/plan.md': 'plan', 'more.md': 'more' });
  });
});

describe('files over the limit of what comes in', () => {
  const large = () => new Blob([new Uint8Array(MAX_FILE_BYTES + 1)], { type: 'video/mp4' });
  /** The files kept in a folder: a video a chat made and a note, moved there, and what another program put there */
  async function inFolder(theirs: Record<string, string | Blob>) {
    const root = new FakeDir('notes');
    const { files } = await start(root);
    await files.storeBytes({ id: 'v', mime: 'video/mp4', origin: { kind: 'made' }, folder: 'Videos/', name: 'made.mp4' }, large(), false);
    await files.createFile(files.newFile({ id: 'n', path: 'note.md', origin: { kind: 'upload' }, text: 'note', by: 'upload' }), 'note');
    await files.folderChoice!.useFolder(asHandle(root));
    for (const [path, data] of Object.entries(theirs)) root.put(path, data);
    const next = await start(root);
    await next.files.listFiles();
    return { root, ...next };
  }

  beforeEach(async () => {
    await Promise.all(db().tables.map((t) => t.clear()));
  });

  it("opens and deletes the app's own there, and brings it back; one another program put there stays there alone, and is named", async () => {
    const { root, files, catalog } = await inFolder({ 'theirs/movie.mp4': large(), 'theirs/list.txt': 'one' });
    expect((await files.readBytes('v'))?.size).toBe(MAX_FILE_BYTES + 1);
    await files.deleteFiles(['v']);
    expect(Object.keys(await root.texts())).not.toContain('Videos/made.mp4');
    expect((await files.restoreFile('v'))?.path).toBe('Videos/made.mp4');
    await expect(files.readBytes(catalog.atPath('theirs/movie.mp4')!.id)).rejects.toThrow('theirs/movie.mp4');

    expect(await files.folderChoice!.useBrowser()).toEqual(['theirs/movie.mp4']);
    expect(Object.keys(await root.texts()).sort()).toEqual(['Videos/made.mp4', 'note.md', 'theirs/list.txt', 'theirs/movie.mp4']);
    const { files: back } = await start(root);
    expect((await back.listFiles()).map((f) => f.path).sort()).toEqual(['Videos/made.mp4', 'note.md', 'theirs/list.txt']);
    expect(back.filesFolder()).toBeUndefined();
    expect((await back.readBytes('v'))?.size).toBe(MAX_FILE_BYTES + 1);
  });

  it('deletes the others chosen with one too large to open, which stays, named', async () => {
    const { root, files, catalog } = await inFolder({ 'movie.mp4': large() });
    await expect(files.deleteFiles([catalog.atPath('movie.mp4')!.id, 'n'])).rejects.toThrow('movie.mp4');
    expect(Object.keys(await root.texts()).sort()).toEqual(['Videos/made.mp4', 'movie.mp4']);
    expect((await files.listFiles()).map((f) => f.path).sort()).toEqual(['Videos/made.mp4', 'movie.mp4']);
  });

  it('are left out of a backup, named, and the rest is in it', async () => {
    const { files } = await inFolder({ 'movie.mp4': large(), 'log.txt': new Blob(['x'.repeat(MAX_FILE_BYTES + 1)]) });
    const { exportBackup } = await import('./export');
    const names = [...(await unzip(await exportBackup(true), { entries: 10, bytes: MAX_FILE_BYTES })).keys()];
    expect(names).toEqual(['media/1.mp4', 'backup.json']);
    expect((await files.leftOutOfBackup(true)).sort()).toEqual(['log.txt', 'movie.mp4']);
    expect(await files.leftOutOfBackup(false)).toEqual(['log.txt']);
  });

  it('come back from a backup into the folder, each version, and the files after them', async () => {
    const { files } = await inFolder({});
    const { importAll, EXPORT_FORMAT, EXPORT_VERSION } = await import('./export');
    const version = (at: number) => ({ at, by: 'model', data: { file: 'media/1.mp4' } });
    const row = { origin: { kind: 'made' }, createdAt: 1, updatedAt: 1 };
    const rows = [
      { ...row, id: 'a', path: 'a.mp4', mime: 'video/mp4', current: version(3), previous: version(2) },
      { ...row, id: 'b', path: 'b.md', mime: 'text/markdown', current: { at: 1, by: 'user', text: 'last' } }
    ];
    const r = await importAll({ format: EXPORT_FORMAT, version: EXPORT_VERSION, conversations: [], messages: [], files: rows }, new Map([['media/1.mp4', large()]]));
    expect(r.tables.files).toBe(2);
    expect((await files.readBytes('a'))?.size).toBe(MAX_FILE_BYTES + 1);
    expect((await files.listVersions('a')).map((v) => v.at)).toEqual([3, 2]);
    expect(await files.readText('b')).toBe('last');
  });
});

describe('the copy of the data in the folder', () => {
  const conv = (id: string, title: string): Conversation => ({ id, title, createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0, tags: [] });
  const msg = (id: string, conversationId: string, text: string): MessageRecord => ({ id, conversationId, parentId: null, createdAt: 1, status: 'done', role: 'user', parts: [{ type: 'text', text }] });
  const copyFiles = async (root: FakeDir) => Object.keys(await root.texts()).filter((p) => p.startsWith('.nobackend-llm-client/')).sort();

  beforeEach(async () => {
    await Promise.all(db().tables.map((t) => t.clear()));
  });

  it('a delete tells the rows it removed, so their groups are known', async () => {
    await db().messages.bulkPut([msg('m1', 'c1', 'hi'), msg('m2', 'c2', 'yo')]);
    const heard: [string, unknown][] = [];
    const off = onTableWrite((table, rows) => heard.push([table, rows && rows.map((r) => fieldsOf(r).conversationId)]));
    await db().messages.where('conversationId').equals('c2').delete();
    await db().usage.clear();
    off();
    expect(heard).toEqual([
      ['messages', ['c2']],
      ['usage', null]
    ]);
  });

  it('writes a group per conversation, skill, content and month, and only the groups changed', async () => {
    const root = new FakeDir('notes');
    await db().conversations.bulkPut([conv('c1', 'one'), conv('c2', 'two')]);
    await db().messages.bulkPut([msg('m1', 'c1', 'hi'), msg('m2', 'c2', 'yo')]);
    await db().fileData.bulkPut([{ id: 'f:previous', fileId: 'f', text: 'old' }, { id: 'f:thumb', fileId: 'f', data: new Blob(['x']) }]);
    await db().usage.put({ id: 'u', at: Date.UTC(2026, 11, 3), providerId: 'p', model: 'm', kind: 'chat', inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 });
    await db().settings.bulkPut([{ key: 'settings', value: { lang: 'ja' } }, { key: 'here:filesFolder', value: 'handle' }]);
    const anyNumber: unknown = expect.any(Number);
    expect(await writeCopy(asHandle(root), 'all')).toMatchObject({ at: anyNumber });
    expect(await copyFiles(root)).toEqual([
      '.nobackend-llm-client/app.json',
      '.nobackend-llm-client/contents/f.previous.json',
      '.nobackend-llm-client/conversations/c1.json',
      '.nobackend-llm-client/conversations/c2.json',
      '.nobackend-llm-client/settings.json',
      '.nobackend-llm-client/usage/2026-12.json'
    ]);
    expect((await root.texts())['.nobackend-llm-client/settings.json']).not.toContain('here:');

    await db().conversations.delete('c2');
    await db().messages.delete('m2');
    await db().messages.put(msg('m1', 'c1', 'changed'));
    await writeCopy(asHandle(root), ['conversations/c1', 'conversations/c2']);
    const texts = await root.texts();
    expect(texts['.nobackend-llm-client/conversations/c1.json']).toContain('changed');
    expect(texts['.nobackend-llm-client/conversations/c2.json']).toBeUndefined();
  });

  it('is written by one database: another leaves it as it is, unless it takes it over', async () => {
    const root = new FakeDir('notes');
    await db().conversations.put(conv('c1', 'one'));
    await writeCopy(asHandle(root), 'all');
    const before = await readCopyInfo(asHandle(root));
    // Another browser's database: a writer of its own
    await db().settings.put({ key: 'here:copyWriter', value: 'other' });
    expect(await writeCopy(asHandle(root), ['conversations/c1'])).toBe('other');
    expect((await readCopyInfo(asHandle(root)))?.writer).toBe(before?.writer);
    await writeCopy(asHandle(root), 'all', true);
    expect((await readCopyInfo(asHandle(root)))?.writer).toBe('other');
  });

  it('comes back whole into an emptied database', async () => {
    const root = new FakeDir('notes');
    await db().conversations.put(conv('c1', 'a title'));
    await db().messages.put(msg('m1', 'c1', 'hi'));
    await writeCopy(asHandle(root), 'all');

    await Promise.all(db().tables.map((t) => t.clear()));
    const copy = await readCopy(asHandle(root));
    await restoreCopy(asHandle(root), copy!, 'files');

    expect(await db().conversations.get('c1')).toMatchObject({ title: 'a title' });
    expect(await db().messages.get('m1')).toMatchObject({ parts: [{ text: 'hi' }] });
    expect(await db().settings.get('here:filesFolder')).toBeDefined();
  });

  it('holds every table but those that are fetched again or only of this browser', () => {
    const row = { id: 'x', key: 'x', at: 1, conversationId: 'c', skillId: 's', fileId: 'f' };
    expect(db().tables.map((t) => t.name).filter((name) => groupOf(name, row) === null).sort()).toEqual(['fetchLog', 'models', 'python']);
  });

  it('brings a task that was going on back, and none of those there were', async () => {
    const root = new FakeDir('notes');
    const task = (id: string): TaskRecord => ({ id, kind: 'video', conversationId: 'c1', createdAt: 1, fileId: `${id}-file` });
    await db().tasks.put(task('paid'));
    await writeCopy(asHandle(root), 'all');
    await db().tasks.clear();
    await db().tasks.put(task('later'));
    await restoreCopy(asHandle(root), (await readCopy(asHandle(root)))!, 'files');
    expect(await db().tasks.toArray()).toEqual([task('paid')]);
  });

  it("does not say of a page that it has a picture, which the copy leaves out: one is taken when it is next shown", async () => {
    const root = new FakeDir('notes');
    await db().nodes.put({ id: 'page', parent: null, name: 'a.html', kind: 'file', mime: 'text/html', bytes: 1, createdAt: 1, updatedAt: 1, current: { at: 5, by: 'model' }, attrs: { conversationId: 'c1', thumbOf: 5 } });
    await writeCopy(asHandle(root), 'all');
    await restoreCopy(asHandle(root), (await readCopy(asHandle(root)))!, 'files');
    expect((await db().nodes.get('page'))?.attrs).toEqual({ conversationId: 'c1' });
  });
});

describe('backing up to a folder, where the browser forgets its leave', () => {
  const files = (texts: Record<string, string>) => Object.fromEntries(Object.entries(texts).filter(([p]) => !p.startsWith('.nobackend-llm-client/')));

  beforeEach(async () => {
    await Promise.all(db().tables.map((t) => t.clear()));
  });

  it('tells such a browser by Android: its client hints where it gives them, else its user agent', () => {
    const android = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
    expect(forgetsFolderLeave({ userAgent: android, userAgentData: { platform: 'Android' } })).toBe(true);
    expect(forgetsFolderLeave({ userAgent: android })).toBe(true);
    expect(forgetsFolderLeave({ userAgent: mac, userAgentData: { platform: 'macOS' } })).toBe(false);
    expect(forgetsFolderLeave({ userAgent: mac })).toBe(false);
  });

  it('writes the files as they are, then only what changed: a new, a changed and a moved file, and removes a deleted one', async () => {
    const root = new FakeDir('backup');
    const { files: f } = await start(root);
    const { backUpFiles } = await import('./folder-backup');
    const disk = pickedDisk(asHandle(root));
    const add = (id: string, path: string, text: string) => f.createFile(f.newFile({ id, path, origin: { kind: 'upload' }, text, by: 'upload' }), text);
    await add('a', 'trip/plan.md', 'plan');
    await add('b', 'notes.md', 'notes');
    await add('c', 'old/gone.md', 'gone');
    expect(await backUpFiles(asHandle(root), disk)).toEqual({ written: 3, removed: 0 });
    expect(files(await root.texts())).toEqual({ 'trip/plan.md': 'plan', 'notes.md': 'notes', 'old/gone.md': 'gone' });
    expect(await backUpFiles(asHandle(root), disk)).toEqual({ written: 0, removed: 0 });

    await f.setText('a', 'plan, again', 'user');
    await f.putFile({ ...(await f.getFile('b'))!, path: 'archive/notes.md' });
    await f.deleteFiles(['c']);
    await add('d', 'new.md', 'new');
    // Another app's file: never touched
    root.put('theirs.md', 'from elsewhere');
    expect(await backUpFiles(asHandle(root), disk)).toEqual({ written: 3, removed: 2 });
    expect(files(await root.texts())).toEqual({ 'trip/plan.md': 'plan, again', 'archive/notes.md': 'notes', 'new.md': 'new', 'theirs.md': 'from elsewhere' });
    expect(root.children.has('old')).toBe(false);

    // A file the backup wrote that another app deleted is written again
    root.children.delete('new.md');
    expect(await backUpFiles(asHandle(root), disk)).toEqual({ written: 1, removed: 0 });
    expect((await root.texts())['new.md']).toBe('new');
  });

  it('leaves a deleted file another app changed in the folder', async () => {
    const root = new FakeDir('backup');
    const { files: f } = await start(root);
    const { backUpFiles } = await import('./folder-backup');
    const disk = pickedDisk(asHandle(root));
    await f.createFile(f.newFile({ id: 'a', path: 'a.md', origin: { kind: 'upload' }, text: 'mine', by: 'upload' }), 'mine');
    await backUpFiles(asHandle(root), disk);
    root.put('a.md', 'edited elsewhere');
    await f.deleteFiles(['a']);
    expect(await backUpFiles(asHandle(root), disk)).toEqual({ written: 0, removed: 0 });
    expect(files(await root.texts())).toEqual({ 'a.md': 'edited elsewhere' });
  });

  it('refuses a folder that has a file at one of the paths of the files', async () => {
    const root = new FakeDir('backup');
    const { files: f } = await start(root);
    const { checkBackupFolder } = await import('./folder-backup');
    await f.createFile(f.newFile({ id: 'a', path: 'trip/plan.md', origin: { kind: 'upload' }, text: 'plan', by: 'upload' }), 'plan');
    root.put('other.md', 'fine');
    await expect(checkBackupFolder(asHandle(root), pickedDisk(asHandle(root)))).resolves.toBeUndefined();
    root.put('trip/Plan.md', 'in the way');
    await expect(checkBackupFolder(asHandle(root), pickedDisk(asHandle(root)))).rejects.toThrow('trip/plan.md');
  });

  it("comes back from a backup's copy with the files in the app, the folder then the backup folder", async () => {
    const root = new FakeDir('backup');
    const { files: f } = await start(root);
    const { backUpFiles } = await import('./folder-backup');
    await f.createFile(f.newFile({ id: 'a', path: 'plan.md', origin: { kind: 'upload' }, text: 'plan', by: 'upload' }), 'plan');
    await backUpFiles(asHandle(root), pickedDisk(asHandle(root)));
    await writeCopy(asHandle(root), 'all', true);

    await Promise.all(db().tables.map((t) => t.clear()));
    const copy = await readCopy(asHandle(root));
    expect(copy?.backup).toBe(true);
    await restoreCopy(asHandle(root), copy!, 'backup');
    expect(await db().settings.get('here:filesFolder')).toBeUndefined();
    expect((await db().settings.get('here:backupFolder'))?.value).toMatchObject({ at: copy!.info.at });
    const { files: back } = await start(root);
    expect(await back.readText('a')).toBe('plan');
  });

  it('brings the files of a folder still set as their place into the app once it may be used, and keeps it as the backup folder', async () => {
    const root = new FakeDir('notes');
    const { files: f } = await start(root);
    await f.createFile(f.newFile({ id: 'a', path: 'trip/plan.md', origin: { kind: 'upload' }, text: 'plan', by: 'upload' }), 'plan');
    await f.folderChoice!.useFolder(asHandle(root));
    root.leave = 'prompt';

    const reload = vi.fn();
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 14)', userAgentData: { platform: 'Android' } });
    vi.stubGlobal('location', Object.assign(new URL('https://app.example/'), { reload }));
    try {
      const { files: again } = await start(root);
      const backup = await import('../../state/folder-backup');
      expect(backup.backsUpToFolder).toBe(true);
      backup.watchFolderBackup();
      await again.listFiles();
      expect(reload).not.toHaveBeenCalled();
      // The user's tap in the Files tab
      await again.folderChoice!.allow();
      await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal('showDirectoryPicker', () => undefined);
      vi.stubGlobal('addEventListener', () => undefined);
      vi.stubGlobal('FileSystemDirectoryHandle', FakeDir);
    }
    expect(await db().settings.get('here:filesFolder')).toBeUndefined();
    expect(await db().settings.get('here:backupFolder')).toBeDefined();
    const { files: back } = await start(root);
    await back.listFiles();
    expect(back.filesFolder()).toBeUndefined();
    expect(await back.readText('a')).toBe('plan');
  });
});
