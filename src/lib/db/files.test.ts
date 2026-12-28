// An HTML page's picture is its file's thumbnail only for the version it was taken of: a change of the text in any way
// leaves it unshown until the page is pictured again. And a content too large to be opened again is not written.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from './schema';
import { resetCatalog } from './catalog';
import { fake } from '../../test-fakes';
import { changeFiles, createBytes, createFile, filesTable, getFile, hasPageThumb, listFiles, MAX_FILE_BYTES, newFile, putFile, readText, readThumb, setContent, setPageThumb, setText } from './files';

/** A canvas that draws nothing and writes its size, so a test sees how large the picture was drawn again */
vi.stubGlobal(
  'OffscreenCanvas',
  class {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    getContext = () => ({ drawImage() {} });
    convertToBlob = async (o: { type: string }) => new Blob([`${this.width}x${this.height}`], { type: o.type });
  }
);
/** A picture as the sandbox sends it */
function view(width = 1024, height = 768) {
  const v = fake<ImageBitmap & { closed: boolean }>({ width, height, closed: false, close: () => void (v.closed = true) });
  return v;
}

const page = (id: string, path: string, text: string) => createFile(newFile({ id, path, origin: { kind: 'made' }, text, by: 'model' }), text);
const thumbText = async (id: string) => (await readThumb(id))?.text() ?? null;

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  resetCatalog();
});

describe('a picture of an HTML page', () => {
  it('is kept for the version shown, drawn again at most 480 px long, the record\'s times as they were', async () => {
    const f = await page('p', 'site/index.html', '<h1>One</h1>');
    expect(await readThumb('p')).toBeNull();
    const v = view();
    await setPageThumb('p', f.current.at, v);
    expect(v.closed).toBe(true);
    expect(await thumbText('p')).toBe('480x360');
    const now = (await getFile('p'))!;
    expect(hasPageThumb(now)).toBe(true);
    expect(now.updatedAt).toBe(f.updatedAt);
  });

  it('is not shown once the text changes, by the user, a tool or a command, and is taken again for the new version', async () => {
    const f = await page('p', 'index.html', 'one');
    await setPageThumb('p', f.current.at, view());
    const edited = await setText('p', 'two', 'user', false, f.current.at + 1000);
    expect(hasPageThumb(edited)).toBe(false);
    expect(await readThumb('p')).toBeNull();

    await setPageThumb('p', edited.current.at, view());
    expect(await thumbText('p')).toBe('480x360');
    await changeFiles([{ op: 'write', id: 'p', data: 'three', mime: 'text/html' }], { by: 'model', expect: new Map(), temporary: false });
    expect(hasPageThumb((await getFile('p'))!)).toBe(false);
    expect(await readThumb('p')).toBeNull();
  });

  it('of a version the file no longer has is not kept', async () => {
    const f = await page('p', 'index.html', 'one');
    const edited = await setText('p', 'two', 'model', false, f.current.at + 1000);
    await setPageThumb('p', f.current.at, view());
    expect((await getFile('p'))!.thumbOf).toBeUndefined();
    expect(await readThumb('p')).toBeNull();
    expect(edited.thumbOf).toBeUndefined();
  });

  it('stays through a rename, and is left out of a backup', async () => {
    const f = await page('p', 'index.html', 'one');
    await setPageThumb('p', f.current.at, view(375, 812));
    await putFile({ ...(await getFile('p'))!, path: 'home.html' });
    expect(await thumbText('p')).toBe('222x480');
    for await (const row of filesTable.exportRows({ includeBinary: true })) expect(row).not.toHaveProperty('thumbOf');
    expect.assertions(2);
  });
});

describe('a content larger than a file may hold', () => {
  it('is refused before anything is written, with its size, the limit and what to do', async () => {
    await page('a', 'Notes/a.html', 'old');
    const large = fake<Blob>({ size: MAX_FILE_BYTES + 1 });
    const mime = 'application/octet-stream';
    const why = /30\.1 MB.*30 MB/;
    await expect(createBytes({ id: 'b', path: 'Notes/b.bin', mime, origin: { kind: 'made' }, by: 'model' }, large)).rejects.toThrow(why);
    await expect(setContent('a', large, mime, 'user')).rejects.toThrow(why);
    const create = (id: string, data: string | Blob) => ({ op: 'create' as const, id, parent: null, name: `${id}.bin`, data, mime, origin: { kind: 'made' as const } });
    await expect(changeFiles([create('c', 'small'), create('d', large)], { by: 'model', expect: new Map(), temporary: false })).rejects.toThrow(why);
    await expect(changeFiles([create('c', 'small'), { op: 'write', id: 'a', data: large, mime }], { by: 'model', expect: new Map(), temporary: false })).rejects.toThrow(why);
    expect((await listFiles()).map((f) => f.path)).toEqual(['Notes/a.html']);
    expect(await readText('a')).toBe('old');
  });
});
