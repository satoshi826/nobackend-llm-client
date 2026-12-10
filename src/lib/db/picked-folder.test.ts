// A folder picked in the browser, over a stand-in of the File System Access API: it lists and writes as the desktop
// app's Files folder does (names folded, the system's files and dot folders left out, a write over a change refused),
// waits for the user's leave, and the files move into it and back with their nodes.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from './schema';
import { pickedDisk } from './picked-folder';
import { StaleWrite } from './folder-store';

// A browser that lets the user pick a folder (the page's events are not needed here)
vi.stubGlobal('showDirectoryPicker', () => undefined);
vi.stubGlobal('addEventListener', () => undefined);

let clock = 1000;

class FakeFile {
  kind = 'file' as const;
  data: Blob = new Blob([]);
  at = clock++;
  constructor(public name: string) {}
  async getFile() {
    return new File([this.data], this.name, { lastModified: this.at });
  }
  async createWritable() {
    const parts: (string | Blob)[] = [];
    return {
      write: async (d: string | Blob) => void parts.push(d),
      close: async () => {
        this.data = new Blob(parts);
        this.at = clock++;
      },
      abort: async () => {}
    };
  }
  async isSameEntry(other: unknown) {
    return other === this;
  }
}

class FakeDir {
  kind = 'directory' as const;
  entries = new Map<string, FakeDir | FakeFile>();
  leave: PermissionState = 'granted';
  constructor(public name: string) {}
  async *values() {
    yield* this.entries.values();
  }
  async getDirectoryHandle(name: string, o: { create?: boolean } = {}) {
    const e = this.entries.get(name);
    if (e?.kind === 'directory') return e;
    if (e || !o.create) throw new DOMException(name, 'NotFoundError');
    const d = new FakeDir(name);
    this.entries.set(name, d);
    return d;
  }
  async getFileHandle(name: string, o: { create?: boolean } = {}) {
    const e = this.entries.get(name);
    if (e?.kind === 'file') return e;
    if (e || !o.create) throw new DOMException(name, 'NotFoundError');
    const f = new FakeFile(name);
    this.entries.set(name, f);
    return f;
  }
  async removeEntry(name: string) {
    if (!this.entries.delete(name)) throw new DOMException(name, 'NotFoundError');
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
  put(path: string, text: string) {
    const [first, ...rest] = path.split('/');
    if (rest.length) {
      let d = this.entries.get(first);
      if (!d) this.entries.set(first, (d = new FakeDir(first)));
      return (d as FakeDir).put(rest.join('/'), text);
    }
    const f = new FakeFile(first);
    f.data = new Blob([text]);
    this.entries.set(f.name, f);
  }
  /** Every file's path and text */
  async texts(prefix = ''): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const e of this.entries.values()) {
      if (e.kind === 'directory') Object.assign(out, await e.texts(`${prefix}${e.name}/`));
      else out[prefix + e.name] = await e.data.text();
    }
    return out;
  }
}

const asHandle = (d: FakeDir) => d as unknown as FileSystemDirectoryHandle;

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
    expect(root.entries.get('c')!.kind === 'directory' && (root.entries.get('c') as FakeDir).entries.has('b')).toBe(false);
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
  const get = d.settings.get.bind(d.settings);
  vi.spyOn(d.settings, 'get').mockImplementation((async (key: string) => {
    const row = await get(key);
    return key === 'here:filesFolder' && row ? { ...row, value: root } : row;
  }) as never);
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
