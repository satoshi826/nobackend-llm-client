// The desktop app's file store over a stand-in of the shell's Files folder endpoints (desktop/src-tauri/src/files.rs):
// records stay in the database with the version on disk they describe, another program's changes come in as from
// outside (dropping the content before and the thumbnail), and a write over a change it has not heard of is refused.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, type FileRecord } from './schema';
import { fileStore } from './file-store.desktop';
import type { OutsideChange } from './file-store';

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

vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
  const u = new URL(url, 'app://app.nbl.localhost');
  const p = u.searchParams;
  const path = p.get('path') ?? '';
  const header = (n: string) => (init.headers as Record<string, string>)[n];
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
      const paths = JSON.parse(String(init.body)) as string[];
      trashed.push(paths);
      for (const k of paths) disk.delete(k);
      return reply(200, '[]');
    }
  }
  return reply(404);
});

const rec = (id: string, path: string): FileRecord => ({ id, path, mime: 'text/markdown', origin: { kind: 'made' }, createdAt: 1, updatedAt: 1, bytes: 3, current: { at: 1, by: 'model' }, preview: 'one' });

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  disk.clear();
  trashed.length = 0;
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
  it('keeps a file written by the app on disk, its record and the content before in the database', async () => {
    expect(await fileStore.list()).toEqual([]);
    await fileStore.write(rec('a', 'n/a.md'), { current: 'one' });
    await fileStore.write({ ...rec('a', 'n/a.md'), previous: { at: 1, by: 'model' } }, { current: 'two', previous: 'one' });
    expect(new TextDecoder().decode(disk.get('n/a.md')!.data)).toBe('two');
    expect(await fileStore.read('a', 'current', '')).toBe('two');
    expect(await fileStore.read('a', 'previous', '')).toBe('one');
    // Read again as the app opens its data: its own write is no change
    const listed = await fileStore.list();
    expect(listed).toEqual([{ ...rec('a', 'n/a.md'), previous: { at: 1, by: 'model' } }]);
  });

  it('takes in what another program made, changed or removed, as from outside, dropping the content before', async () => {
    await fileStore.list();
    outside('theirs.txt', 'from another program');
    await fileStore.write(rec('a', 'a.md'), { current: 'one' });
    await fileStore.write({ ...rec('a', 'a.md'), previous: { at: 1, by: 'model' } }, { current: 'two', previous: 'one' });
    const [made] = await fileStore.list().then((all) => all.filter((f) => f.path === 'theirs.txt'));
    expect(made).toMatchObject({ mime: 'text/plain', origin: { kind: 'upload' }, current: { by: 'outside' }, preview: 'from another program', bytes: 20 });

    const heard = nextChange();
    outside('a.md', 'changed outside');
    const c = await heard;
    expect(c.removed).toEqual([]);
    expect(c.put).toEqual([expect.objectContaining({ id: 'a', path: 'a.md', origin: { kind: 'upload' }, current: expect.objectContaining({ by: 'outside' }), preview: 'changed outside' })]);
    expect(c.put[0].previous).toBeUndefined();
    expect(await fileStore.read('a', 'previous', '')).toBeUndefined();

    const gone = nextChange();
    outside('theirs.txt', null);
    expect((await gone).removed).toEqual([made.id]);
  });

  it('refuses to write over a change it has not heard of, and over a file another program made at a new path', async () => {
    await fileStore.list();
    await fileStore.write(rec('a', 'a.md'), { current: 'one' });
    disk.set('a.md', { data: new TextEncoder().encode('quietly changed'), version: ++versions });
    await expect(fileStore.write(rec('a', 'a.md'), { current: 'two' })).rejects.toMatchObject({ english: 'a.md changed outside the app. Read it again, then change it.' });
    disk.set('b.md', { data: new Uint8Array(), version: ++versions });
    await expect(fileStore.write(rec('b', 'b.md'), { current: 'new' })).rejects.toMatchObject({ english: 'b.md changed outside the app. Read it again, then change it.' });
    expect(new TextDecoder().decode(disk.get('a.md')!.data)).toBe('quietly changed');
  });

  it('moves files and folders on disk, and removes to the Trash', async () => {
    await fileStore.list();
    await fileStore.write(rec('a', 'x/a.md'), { current: 'a' });
    await fileStore.write(rec('a', 'x/b.md'), {});
    expect([...disk.keys()]).toEqual(['x/b.md']);
    await fileStore.moveFolder('x/', 'y/z/', [rec('a', 'y/z/b.md')]);
    expect(await fileStore.read('a', 'current', '')).toBe('a');
    await fileStore.remove(['a', 'unknown']);
    expect(trashed).toEqual([['y/z/b.md']]);
    expect(await fileStore.list()).toEqual([]);
  });
});
