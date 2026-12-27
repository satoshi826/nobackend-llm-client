import 'fake-indexeddb/auto';
import { forceCloseDatabase, IDBFactory } from 'fake-indexeddb';
import { fake } from '../../test-fakes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { AppDB } from './schema';

// A browser with storage buckets: a default storage and named ones, each an IndexedDB of its own, and Web Locks. A
// page can go away at any step of its work with a database (`dieAt`): nothing it asks for from then on is done.
const NAME = 'app';
const open: IDBDatabase[] = [];
let step = 0;
let dieAt = Infinity;
/** The package's type for what it takes is the class, not a database */
const forceClose = (db: IDBDatabase) => void Reflect.apply(forceCloseDatabase, undefined, [db]);
class Gone extends Error {}
const running = new Set<IDBTransaction>();
/** The browser removes a place before this step */
let evictAt = Infinity;
let evicted: 'site' | 'bucket' = 'site';
const evictors = new WeakMap<IDBFactory, () => void>();
/** Those of buckets removed: Chromium opens nothing through one it gave out before (measured) */
const stale = new WeakSet<IDBFactory>();
function evict() {
  evictAt = Infinity;
  const idb = evicted === 'site' ? site : buckets.get(NAME)?.indexedDB;
  if (idb) evictors.get(idb)?.();
  if (idb && evicted === 'bucket') {
    stale.add(idb);
    buckets.delete(NAME);
  }
}
function alive() {
  if (step + 1 === evictAt) evict();
  if (++step < dieAt) return;
  // What it had not ended is taken back
  for (const tx of running) tx.abort();
  running.clear();
  throw new Gone('The page is gone');
}
function storage(): IDBFactory {
  let real = new IDBFactory();
  const mine: IDBDatabase[] = [];
  const self: IDBFactory = new Proxy(real, {
    get(_, key) {
      if (key === 'open')
        return (name: string, version?: number) => {
          alive();
          if (stale.has(self)) throw new DOMException('Internal error.', 'UnknownError');
          const req = real.open(name, version);
          req.addEventListener('success', () => {
            const db = req.result;
            open.push(db);
            mine.push(db);
            const transaction = db.transaction.bind(db);
            db.transaction = (...a: Parameters<typeof transaction>) => {
              alive();
              const tx = transaction(...a);
              running.add(tx);
              for (const end of ['complete', 'abort']) tx.addEventListener(end, () => running.delete(tx));
              return tx;
            };
          });
          return req;
        };
      if (key === 'deleteDatabase')
        return (name: string) => {
          alive();
          return real.deleteDatabase(name);
        };
      if (key === 'databases')
        return async () => {
          alive();
          if (stale.has(self)) throw new DOMException('Internal error.', 'UnknownError');
          return real.databases();
        };
      if (key === 'cmp') return real.cmp.bind(real);
      return undefined;
    }
  });
  // Connections are closed under the page's feet, and what is opened next finds nothing
  evictors.set(self, () => {
    for (const db of mine.splice(0)) forceClose(db);
    real = new IDBFactory();
  });
  return self;
}

let site: IDBFactory;
let buckets: Map<string, { indexedDB: IDBFactory; persisted: () => Promise<boolean> }>;
let persist: boolean;
let full: boolean;
let local: Map<string, string>;
const noBuckets = () => vi.stubGlobal('navigator', { ...navigator, storageBuckets: undefined });

beforeEach(() => {
  step = 0;
  dieAt = Infinity;
  evictAt = Infinity;
  site = storage();
  buckets = new Map();
  persist = true;
  full = false;
  local = new Map();
  vi.stubGlobal('indexedDB', site);
  vi.stubGlobal('localStorage', { getItem: (k: string) => local.get(k) ?? null, setItem: (k: string, v: string) => void (step < dieAt && local.set(k, v)), removeItem: (k: string) => void (step < dieAt && local.delete(k)) });
  vi.stubGlobal('navigator', {
    storage: { persisted: async () => persist, estimate: async () => ({ usage: full ? 60 : 1, quota: 100 }) },
    storageBuckets: {
      keys: async () => {
        alive();
        return [...buckets.keys()];
      },
      open: async (name: string) => {
        alive();
        const persisted = persist;
        const b = buckets.get(name) ?? { indexedDB: storage(), persisted: async () => persisted };
        buckets.set(name, b);
        return b;
      },
      delete: async (name: string) => {
        alive();
        buckets.delete(name);
      }
    },
    locks: {
      request: (_: string, fn: () => unknown) => Promise.resolve(fn())
    }
  });
});

afterEach(() => void vi.restoreAllMocks());

/** The page before is gone, and its connections with it */
function leave() {
  dieAt = Infinity;
  evictAt = Infinity;
  for (const db of open.splice(0)) db.close();
}
/** A page opened anew: its modules start over, and the connections of the one before are closed */
async function page() {
  leave();
  vi.resetModules();
  return import('./place');
}

/** The app's database as a build before this one leaves it: the same Dexie code, in the default storage */
async function oldBuild(write: (db: AppDB) => Promise<unknown>) {
  const db = new AppDB(NAME);
  // Dexie takes the default storage; the place module of this test file's own imports knows no bucket
  try {
    await db.open();
    await write(db);
  } finally {
    db.close();
  }
}
const conversation = (id: string) => ({ id, title: `About ${id}`, createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0 as const, tags: ['a', 'b'] });
const bytes = new Uint8Array(5000).map((_, i) => i % 251);
const fill = () =>
  oldBuild(async (db) => {
    await db.conversations.bulkPut([conversation('c1'), conversation('c2')]);
    await db.messages.bulkPut(Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, conversationId: 'c1', parentId: null, createdAt: i, status: 'done' as const, role: 'user' as const, parts: [{ type: 'text' as const, text: `Message ${i}` }] })));
    await db.tasks.put({ id: 't1', kind: 'video', conversationId: 'c1', messageId: 'm3', createdAt: 5, fileId: 'v' });
    await db.fileData.bulkPut([
      { id: 'f:current', fileId: 'f', data: new Blob([bytes], { type: 'image/png' }) },
      { id: 'g:current', fileId: 'g', text: 'plain' }
    ]);
    await db.settings.put({ key: 'background', value: { picture: new Blob(['x'], { type: 'image/webp' }), dim: 0.4, list: [1, undefined, new Date(5)] } });
  });

/** What the database holds, read with the app's own Dexie code from where `place` says it is */
async function read(place: Awaited<ReturnType<typeof page>>) {
  const db = new Dexie(NAME, { indexedDB: place.storageOf(NAME) });
  await db.open();
  const out: Record<string, unknown[]> = {};
  for (const t of db.tables) if (t.name !== 'moving') out[t.name] = await t.toArray();
  const file: unknown = await db.table('fileData').get('f:current');
  const data = typeof file === 'object' && file !== null && 'data' in file && file.data instanceof Blob ? new Uint8Array(await file.data.arrayBuffer()) : null;
  const tagged = await db.table('conversations').where('tags').equals('b').count();
  const version = db.verno;
  db.close();
  return { rows: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length])), data, tagged, version, title: out.conversations?.[0] };
}
const versionOf = async (idb: IDBFactory) => (await idb.databases()).find((d) => d.name === NAME)?.version;
const inBucket = () => {
  const b = buckets.get(NAME);
  if (!b) throw new Error('No bucket');
  return b.indexedDB;
};

describe('moving a database to its bucket', () => {
  it('moves everything, version and indexes with it; the old one is emptied then, and the default storage removed after that loses nothing', async () => {
    await fill();
    let place = await page();
    const before = await read(place);
    expect(before.rows).toMatchObject({ conversations: 2, messages: 40, fileData: 2, settings: 1, tasks: 1 });
    let placed = await place.placeDatabase(NAME);
    expect(placed).toEqual({ place: 'bucket', found: 'moved', persisted: true });
    expect(await read(place)).toEqual(before);
    expect((await place.placeInfo(NAME)).old).toBe('empty');

    place = await page();
    placed = await place.placeDatabase(NAME);
    expect(placed).toEqual({ place: 'bucket', found: 'kept', persisted: true });
    await place.tidyDefault(NAME);
    expect(await place.placeInfo(NAME)).toMatchObject({ old: 'empty', bucket: { persisted: true } });

    // As Chrome does: the default storage goes, the bucket stays
    vi.stubGlobal('indexedDB', (site = storage()));
    place = await page();
    placed = await place.placeDatabase(NAME);
    expect(placed.found).toBe('kept');
    expect(await read(place)).toEqual(before);
    await place.tidyDefault(NAME);
    expect((await place.placeInfo(NAME)).old).toBe('empty');
  });

  it('seals the old one only where no other tab is open: an older build then stops with an error', async () => {
    await fill();
    let place = await page();
    await place.placeDatabase(NAME);
    await place.tidyDefault(NAME, async () => false);
    expect((await place.placeInfo(NAME)).old).toBe('empty');
    await place.tidyDefault(NAME, async () => true);
    expect((await place.placeInfo(NAME)).old).toBe('sealed');
    await page();
    await expect(oldBuild(async () => undefined)).rejects.toThrow();
    place = await page();
    expect((await place.placeDatabase(NAME)).found).toBe('kept');
    expect((await read(place)).rows.messages).toBe(40);
    // The seal says where the data was, whatever localStorage remembers and wherever new data may go
    buckets.clear();
    local.clear();
    persist = false;
    place = await page();
    expect(await place.placeDatabase(NAME)).toMatchObject({ place: 'bucket', found: 'new' });
  });

  it('loses nothing wherever the page goes away, however often, and an older build finds everything as long as the copy is not whole', async () => {
    await fill();
    const before = await read(await page());
    let whole = false;
    let emptied = 0;
    for (let cut = 1; !whole; cut++) {
      vi.stubGlobal('indexedDB', (site = storage()));
      buckets.clear();
      local.clear();
      await page();
      await fill();
      // Twice cut off at the same step, then a start that is let go on
      for (let i = 0; i < 2; i++) {
        const place = await page();
        step = 0;
        dieAt = cut;
        whole = await place.placeDatabase(NAME).then((p) => p.found === 'moved' && dieAt > step, () => false);
        if (whole) break;
      }
      await page();
      // The old build started between the two
      if ((await versionOf(site)) && Object.keys(await rowsIn(site)).length) await oldBuild(async (db) => expect(await db.conversations.count()).toBe(2));
      else emptied++;
      const place = await page();
      const placed = await place.placeDatabase(NAME);
      expect([cut, await read(place)]).toEqual([cut, before]);
      expect([cut, placed.place]).toEqual([cut, 'bucket']);
      expect([cut, await versionOf(inBucket())]).toEqual([cut, before.version * 10]);
      expect(cut).toBeLessThan(2000);
    }
    // Some of the cuts were after the old one was emptied
    expect(emptied).toBeGreaterThan(0);
  });

  it('takes what another tab wrote until the last pass found nothing left to copy', async () => {
    await fill();
    const place = await page();
    const real = IDBObjectStore.prototype.getAllKeys;
    let looks = 0;
    // As the second pass begins
    vi.spyOn(IDBObjectStore.prototype, 'getAllKeys').mockImplementation(function (this: IDBObjectStore, ...a) {
      if (this.name === 'conversations' && !this.transaction.db.objectStoreNames.contains('moving') && ++looks === 3) {
        const tx = this.transaction.db.transaction('conversations', 'readwrite');
        tx.objectStore('conversations').put(conversation('late'));
        tx.objectStore('conversations').put({ ...conversation('c1'), title: 'Changed late' });
      }
      return real.apply(this, a);
    });
    expect((await place.placeDatabase(NAME)).found).toBe('moved');
    const after = await read(place);
    expect(looks).toBeGreaterThan(3);
    expect(after.rows.conversations).toBe(3);
    expect(after.title).toMatchObject({ title: 'Changed late' });
  });

  it('finishes with what was copied when the browser removed the old one before the copy was whole', async () => {
    await fill();
    let place = await page();
    step = 0;
    // Among the messages
    dieAt = 40;
    await expect(place.placeDatabase(NAME)).rejects.toThrow();
    vi.stubGlobal('indexedDB', (site = storage()));
    place = await page();
    expect(await place.placeDatabase(NAME)).toEqual({ place: 'bucket', found: 'partial', persisted: true });
    expect((await read(place)).rows.conversations).toBe(2);
  });
});

/** Every row a storage has, by the store's plain name and the key, looked at as nothing the page does */
async function rowsIn(idb: IDBFactory | undefined): Promise<Record<string, string>> {
  const version = idb && (await versionOf(idb));
  if (!idb || !version) return {};
  const wait = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));
  const db = await wait(idb.open(NAME));
  const out: Record<string, string> = {};
  for (const store of db.objectStoreNames) {
    if (store === 'moving') continue;
    const s = db.transaction(store).objectStore(store);
    const [keys, rows] = await Promise.all([wait(s.getAllKeys()), wait<unknown[]>(s.getAll())]);
    for (const [i, k] of keys.entries()) out[`${store} ${JSON.stringify(k)}`] = JSON.stringify(rows[i], (_, v: unknown) => (v instanceof Blob ? `${v.size} ${v.type}` : v));
  }
  db.close();
  return out;
}

describe('whichever place the browser removes, before whichever step', () => {
  /** A start cut off so that it leaves the move there: null leaves the data as an older build had it */
  type From = 'as it was' | 'half copied' | 'finished, not emptied';
  const state = async (): Promise<From> => {
    const [a, b] = [Object.keys(await rowsIn(site)).length, Object.keys(await rowsIn(buckets.get(NAME)?.indexedDB)).length];
    if (!a || !b) return 'as it was';
    const db = await new Promise<IDBDatabase>((ok) => { const r = inBucket().open(NAME); r.onsuccess = () => ok(r.result); });
    const whole = await new Promise<unknown>((ok) => { const r = db.transaction('moving').objectStore('moving').get('whole'); r.onsuccess = () => ok(r.result); });
    db.close();
    return whole === true ? 'finished, not emptied' : 'half copied';
  };
  let place: Awaited<ReturnType<typeof page>> | undefined;
  /** A few stores, one with keys of its own: the steps are the same for each, and all are gone through */
  const fillSmall = () =>
    new Promise<void>((ok, no) => {
      const req = site.open(NAME, 200);
      req.onerror = () => no(req.error);
      req.onupgradeneeded = () => {
        const db = req.result;
        const chats = db.createObjectStore('conversations', { keyPath: 'id' });
        chats.createIndex('tags', 'tags', { multiEntry: true });
        const files = db.createObjectStore('fileData', { keyPath: 'id' });
        const other = db.createObjectStore('other');
        for (let n = 0; n < 6; n++) chats.put(conversation(`c${n}`));
        for (let n = 0; n < 2; n++) files.put({ id: `f${n}`, data: new Blob([bytes]) });
        other.put('a value', 'its key');
      };
      req.onsuccess = () => {
        req.result.close();
        ok();
      };
    });
  const setUp = async (cut: number) => {
    vi.stubGlobal('indexedDB', (site = storage()));
    buckets.clear();
    local.clear();
    leave();
    await fillSmall();
    if (cut) await run({ die: cut });
  };
  /** A start, cut off or with a place removed before a step; how many steps it took */
  async function run(o: { die?: number; evict?: number }) {
    leave();
    // Loaded once: all it keeps is where the database is, which each start says anew
    place ??= await import('./place');
    step = 0;
    dieAt = o.die ?? Infinity;
    evictAt = o.evict ?? Infinity;
    const at = place;
    let shown: Record<string, string> | null = null;
    const placed = await at.placeDatabase(NAME).then(
      async (p) => {
        // What the app opens now, when a place was removed by then
        if (o.evict !== undefined && evictAt === Infinity) {
          const was = step;
          shown = await rowsIn(p.place === 'bucket' ? buckets.get(NAME)?.indexedDB : site);
          step = was;
        }
        await at.tidyDefault(NAME).catch(() => undefined);
        return p;
      },
      () => null
    );
    const steps = step;
    leave();
    return { placed, steps, shown };
  }

  it.each<From>(['as it was', 'half copied', 'finished, not emptied'])('keeps all the other had, and one of them always has everything: %s', async (from) => {
    await setUp(0);
    const all = await rowsIn(site);
    expect(Object.keys(all).length).toBe(9);
    let cut = 0;
    if (from !== 'as it was')
      for (cut = 1; ; cut++) {
        expect(cut).toBeLessThan(1000);
        await setUp(cut);
        if ((await state()) === from) break;
      }
    // Until a start ends before the step it was to be cut off at
    let at = 1;
    for (let ended = false; !ended; at++) {
      await setUp(cut);
      ended = (await run({ die: at })).steps < at;
      const [old, copy] = [await rowsIn(site), await rowsIn(buckets.get(NAME)?.indexedDB)];
      const whole = [old, copy].filter((p) => Object.entries(all).every(([k, v]) => p[k] === v));
      expect([at, whole.length > 0]).toEqual([at, true]);
      for (const which of ['site', 'bucket'] as const)
        for (const then of ['alive', 'restarted'] as const) {
          await setUp(cut);
          evicted = which;
          const { placed: first, shown } = await run(then === 'alive' ? { evict: at } : { die: at });
          if (then === 'restarted') evict();
          const kept = which === 'site' ? copy : old;
          if (shown) expect([at, which, 'shown at once', Object.entries(kept).filter(([k, v]) => shown[k] !== v)]).toEqual([at, which, 'shown at once', []]);
          const { placed } = await run({});
          const now = await rowsIn(placed?.place === 'bucket' ? buckets.get(NAME)?.indexedDB : site);
          expect([at, which, then, placed !== null, Object.entries(kept).filter(([k, v]) => now[k] !== v)]).toEqual([at, which, then, true, []]);
          // What went with the only place that had it is told
          if (Object.keys(now).length < Object.keys(all).length) expect([at, which, then, first?.found, placed?.found]).toContainEqual(expect.stringMatching(/^(partial|new)$/));
        }
    }
    expect(at).toBeGreaterThan(7);
  });
});

describe('a move cut off, and what happens before the next start', () => {
  const failingWrites = (after: number) => {
    let writes = 0;
    return vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (++writes > after) throw new DOMException('No space on the disk', 'QuotaExceededError');
      return this.add(value, key);
    });
  };
  /** Cut off at the first step after which `there` holds */
  const cutWhen = async (there: () => Promise<boolean>) => {
    for (let cut = 1; cut < 1000; cut++) {
      vi.stubGlobal('indexedDB', (site = storage()));
      buckets.clear();
      local.clear();
      await page();
      await fill();
      const place = await page();
      step = 0;
      dieAt = cut;
      await place.placeDatabase(NAME).catch(() => undefined);
      await page();
      if (await there()) return;
    }
    throw new Error('Never so');
  };
  const copied = async () => Object.keys(await rowsIn(buckets.get(NAME)?.indexedDB)).length;
  /** All is copied, and the copy does not say so yet */
  const complete = async () => (await copied()) === 46;

  it('takes what an older build changed meanwhile', async () => {
    await cutWhen(async () => (await copied()) > 20);
    await oldBuild((db) => db.conversations.put({ ...conversation('c1'), title: 'Changed' }));
    const place = await page();
    expect(await place.placeDatabase(NAME)).toMatchObject({ place: 'bucket', found: 'moved' });
    expect(await read(place)).toMatchObject({ rows: { conversations: 2, messages: 40 }, title: { title: 'Changed' } });
  });

  it('keeps the rows of both when the browser removed the old one and an older build made another', async () => {
    await cutWhen(async () => (await copied()) > 20);
    const before = Object.keys(await rowsIn(inBucket()));
    vi.stubGlobal('indexedDB', (site = storage()));
    await page();
    await oldBuild((db) => db.conversations.put(conversation('new')));
    // Not to be moved now: the copy is not removed for it
    persist = false;
    buckets.set(NAME, { indexedDB: inBucket(), persisted: async () => persist });
    expect(await (await page()).placeDatabase(NAME)).toMatchObject({ place: 'default' });
    expect(Object.keys(await rowsIn(inBucket()))).toEqual(before);
    persist = true;
    expect(await (await page()).placeDatabase(NAME)).toMatchObject({ place: 'bucket', found: 'moved' });
    expect(Object.keys(await rowsIn(inBucket()))).toEqual(expect.arrayContaining([...before, 'conversations "new"']));
  });

  /** Changes made in the app: c1 is given another title, c2 is deleted */
  const useBucket = async () => {
    const db = new Dexie(NAME, { indexedDB: inBucket() });
    await db.open();
    await db.table('conversations').put({ ...conversation('c1'), title: 'Changed in the bucket' });
    await db.table('conversations').delete('c2');
    db.close();
  };
  const changed = { rows: { conversations: 1, messages: 40 }, title: { title: 'Changed in the bucket' } };
  const clearsRefused = () =>
    vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(() => {
      throw new DOMException('No space on the disk', 'QuotaExceededError');
    });

  it('does not use a copy that cannot be marked whole, and moves at a later start', async () => {
    await cutWhen(complete);
    const refused = failingWrites(0);
    expect(await (await page()).placeDatabase(NAME)).toEqual({ place: 'default', found: 'kept', failed: 'QuotaExceededError: No space on the disk' });
    refused.mockRestore();
    local.delete(`${NAME}:move-tries`);
    const place = await page();
    expect(await place.placeDatabase(NAME)).toMatchObject({ place: 'bucket', found: 'moved' });
    await useBucket();
    expect(await (await page()).placeDatabase(NAME)).toMatchObject({ place: 'bucket', found: 'kept' });
    expect(await read(place)).toMatchObject(changed);
  });

  it('uses the copy when the mark is on the disk although writing it was said to have failed', async () => {
    await fill();
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      const req = this.add(value, key);
      if (key !== 'whole') return req;
      this.transaction.abort = () => {};
      throw new DOMException('No space on the disk', 'QuotaExceededError');
    });
    const place = await page();
    expect(await place.placeDatabase(NAME)).toMatchObject({ place: 'bucket', found: 'moved' });
    put.mockRestore();
    expect((await read(place)).rows).toMatchObject({ conversations: 2, messages: 40 });
  });

  it('leaves the old one alone when what the bucket has by then is not whole', async () => {
    await fill();
    const place = await page();
    const refused = clearsRefused();
    await place.placeDatabase(NAME);
    refused.mockRestore();
    const db = await new Promise<IDBDatabase>((ok) => {
      const req = inBucket().open(NAME);
      req.onsuccess = () => ok(req.result);
    });
    db.transaction('moving', 'readwrite').objectStore('moving').clear();
    db.close();
    await place.tidyDefault(NAME);
    expect((await place.placeInfo(NAME)).old).toBe('rows');
  });

  it('tells of the loss when the bucket goes before the old one was emptied, and all there is is what it was copied from', async () => {
    await fill();
    const refused = clearsRefused();
    expect(await (await page()).placeDatabase(NAME)).toMatchObject({ place: 'bucket', found: 'moved' });
    refused.mockRestore();
    await useBucket();
    buckets.clear();
    const place = await page();
    expect(await place.placeDatabase(NAME)).toMatchObject({ place: 'bucket', found: 'partial' });
    expect((await read(place)).rows.conversations).toBe(2);
  });

  describe('another tab holds the old one open', () => {
    const heldTab = () =>
      new Promise<IDBDatabase>((ok) => {
        const req = site.open(NAME);
        req.onsuccess = () => {
          open.splice(open.indexOf(req.result), 1);
          ok(req.result);
        };
      });
    /** Whether anything waits for that tab: an open would never be answered then */
    const waits = async () => {
      const opened = heldTab().then((db) => (db.close(), false));
      return Promise.race([opened, new Promise<boolean>((r) => setTimeout(r, 10_000, true))]);
    };

    it('moves at once, removes what it writes later, and leaves no request that waits for it', async () => {
      await fill();
      const held = await heldTab();
      let place = await page();
      expect(await place.placeDatabase(NAME)).toMatchObject({ place: 'bucket', found: 'moved' });
      await place.tidyDefault(NAME, async () => false);
      expect(await waits()).toBe(false);
      await useBucket();
      held.transaction('conversations', 'readwrite').objectStore('conversations').put(conversation('late'));
      for (let i = 0; i < 2; i++) {
        place = await page();
        expect(await place.placeDatabase(NAME)).toMatchObject({ found: 'kept' });
        expect(await read(place)).toMatchObject(changed);
        await place.tidyDefault(NAME, async () => false);
        expect(await rowsIn(site)).toEqual({});
        expect(await waits()).toBe(false);
      }
      held.close();
    });

    it('leaves none wherever the page goes away', async () => {
      for (let cut = 1, done = false; !done; cut++) {
        vi.stubGlobal('indexedDB', (site = storage()));
        buckets.clear();
        local.clear();
        await page();
        await fill();
        const held = await heldTab();
        const at = await page();
        step = 0;
        dieAt = cut;
        done = await at.placeDatabase(NAME).then(() => at.tidyDefault(NAME, async () => false)).then(() => step < cut, () => false);
        await page();
        // Never answered, if something waited
        (await heldTab()).close();
        held.close();
      }
    });

    it('deletes everything, in both places', async () => {
      await fill();
      const held = await heldTab();
      let place = await page();
      const refused = clearsRefused();
      await place.placeDatabase(NAME);
      refused.mockRestore();
      expect(await place.isStored(NAME)).toBe(true);
      await place.clearDatabase(NAME);
      expect(await place.isStored(NAME)).toBe(false);
      expect(await rowsIn(site)).toEqual({});
      expect(await waits()).toBe(false);
      place = await page();
      expect(await place.placeDatabase(NAME)).toMatchObject({ place: 'bucket', found: 'kept' });
      expect((await read(place)).rows).toMatchObject({ conversations: 0, messages: 0, fileData: 0 });
      held.close();
    });
  });

  it('leaves the old one in use when another tab takes the data over meanwhile, and goes on at the next start', async () => {
    await fill();
    let mine = true;
    let place = await page();
    expect(await place.placeDatabase(NAME, { onMove: () => (mine = false), mine: () => mine })).toEqual({ place: 'default', found: 'kept' });
    await oldBuild((db) => db.conversations.put(conversation('written there')));
    place = await page();
    expect(await place.placeDatabase(NAME)).toMatchObject({ place: 'bucket', found: 'moved' });
    expect((await read(place)).rows.conversations).toBe(3);
  });

  it('reads one file’s contents at a time', async () => {
    await oldBuild((db) => db.fileData.bulkPut(Array.from({ length: 300 }, (_, i) => ({ id: `${i}:current`, fileId: `${i}`, ...(i < 200 ? { text: 'x' } : { data: new Blob([new Uint8Array(1000)]) }) }))));
    let now = 0;
    let most = 0;
    const real = Blob.prototype.arrayBuffer;
    const spy = vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementation(async function (this: Blob) {
      most = Math.max(most, ++now);
      const b = await real.call(this);
      now--;
      return b;
    });
    expect((await (await page()).placeDatabase(NAME)).found).toBe('moved');
    spy.mockRestore();
    expect(most).toBe(1);
  });
});

describe('what the browser does while it is asked', () => {
  it('goes on where it was when the bucket is removed and its requests are never answered', async () => {
    await fill();
    const place = await page();
    // Chromium: the connection is told of its close, the request of nothing
    const real = IDBObjectStore.prototype.getAllKeys;
    let went = false;
    vi.spyOn(IDBObjectStore.prototype, 'getAllKeys').mockImplementation(function (this: IDBObjectStore) {
      const req = real.call(this);
      const { db } = this.transaction;
      if (!went && db.objectStoreNames.contains('moving')) {
        went = true;
        Object.defineProperty(req, 'onsuccess', { set() {} });
        evicted = 'bucket';
        setTimeout(evict);
      }
      return req;
    });
    expect(await place.placeDatabase(NAME)).toMatchObject({ place: 'default', found: 'kept' });
    expect(went).toBe(true);
    expect((await read(place)).rows.messages).toBe(40);
  });

  it('says that only a part is there until it was told', async () => {
    await fill();
    const place = await page();
    step = 0;
    dieAt = 60;
    await expect(place.placeDatabase(NAME)).rejects.toThrow();
    vi.stubGlobal('indexedDB', (site = storage()));
    // The page goes away before it could tell
    for (let i = 0; i < 2; i++) expect((await (await page()).placeDatabase(NAME)).found).toBe('partial');
    (await page()).partialTold(NAME);
    expect((await (await page()).placeDatabase(NAME)).found).toBe('kept');
  });
});

describe('staying on the default storage', () => {
  it('without buckets, without leave to persist, or without room: the database stays where it is, usable, and no bucket is left', async () => {
    await fill();
    persist = false;
    let place = await page();
    expect(await place.placeDatabase(NAME)).toEqual({ place: 'default', found: 'kept' });
    expect((await read(place)).rows.messages).toBe(40);
    expect(buckets.size).toBe(0);

    persist = true;
    full = true;
    place = await page();
    expect((await place.placeDatabase(NAME)).failed).toMatch(/No room/);
    expect((await read(place)).rows.messages).toBe(40);
    expect(buckets.size).toBe(0);

    full = false;
    noBuckets();
    place = await page();
    expect(await place.placeDatabase(NAME)).toEqual({ place: 'default', found: 'kept' });
    expect(await place.isStored(NAME)).toBe(true);
  });

  it('when a write of the copy fails halfway: the database stays as it was, the half copy is gone, and a day later it is tried again', async () => {
    await fill();
    const before = await read(await page());
    const place = await page();
    let writes = 0;
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (++writes > 20) throw new DOMException('No space on the disk', 'QuotaExceededError');
      return this.add(value, key);
    });
    const placed = await place.placeDatabase(NAME);
    put.mockRestore();
    expect(placed).toMatchObject({ place: 'default', found: 'kept' });
    expect(placed.failed).toMatch(/No space/);
    expect(writes).toBe(21);
    expect(buckets.size).toBe(0);
    expect(await read(place)).toEqual(before);
    // Not tried at every start: each try takes space the phone lacks
    expect(await (await page()).placeDatabase(NAME)).toEqual({ place: 'default', found: 'kept' });
    local.set(`${NAME}:move-tries`, `3 ${Date.now() - 2 * 24 * 60 * 60 * 1000}`);
    const later = await page();
    expect((await later.placeDatabase(NAME)).found).toBe('moved');
    expect(await read(later)).toEqual(before);
  });

  it('does not move into a bucket there already that is not persisted', async () => {
    await fill();
    buckets.set(NAME, { indexedDB: storage(), persisted: async () => false });
    const place = await page();
    expect(await place.placeDatabase(NAME)).toEqual({ place: 'default', found: 'kept' });
    expect((await read(place)).rows.messages).toBe(40);
  });

  it('after three moves that did not end, waits a day before the next', async () => {
    await fill();
    for (let i = 0; i < 3; i++) {
      const place = await page();
      step = 0;
      dieAt = 30;
      await expect(place.placeDatabase(NAME)).rejects.toThrow();
    }
    expect(await (await page()).placeDatabase(NAME)).toEqual({ place: 'default', found: 'kept' });
    expect(buckets.size).toBe(0);
    const [tries, at] = (local.get(`${NAME}:move-tries`) ?? '').split(' ').map(Number);
    local.set(`${NAME}:move-tries`, `${tries} ${(at ?? 0) - 2 * 24 * 60 * 60 * 1000}`);
    expect((await (await page()).placeDatabase(NAME)).found).toBe('moved');
  });
});

describe('a bucket that cannot be opened', () => {
  it('fails the start, whether the seal or only localStorage says the data is in it, rather than show an empty app', async () => {
    await fill();
    let place = await page();
    await place.placeDatabase(NAME);
    await place.tidyDefault(NAME, async () => true);
    const kept = new Map(local);
    local.clear();
    noBuckets();
    await expect((await page()).placeDatabase(NAME)).rejects.toThrow(/bucket/);
    local = kept;
    vi.stubGlobal('indexedDB', (site = storage()));
    place = await page();
    await expect(place.placeDatabase(NAME)).rejects.toThrow(/bucket/);
  });
});

describe('a new database', () => {
  it('is made in the bucket, with an empty one left in the default storage, on which the app can go on without buckets', async () => {
    let place = await page();
    expect(await place.placeDatabase(NAME)).toEqual({ place: 'bucket', found: 'new', persisted: true });
    const db = new Dexie(NAME, { indexedDB: place.storageOf(NAME) });
    db.version(21).stores({ conversations: 'id' });
    await db.open();
    db.close();
    await place.tidyDefault(NAME);
    expect((await place.placeInfo(NAME)).old).toBe('empty');
    local.clear();
    noBuckets();
    place = await page();
    expect(await place.placeDatabase(NAME)).toMatchObject({ place: 'default' });
    await oldBuild((d) => d.conversations.put(conversation('c1')));
  });

  it('found again with one an older build made after the seal was removed: uses its own, and removes the other', async () => {
    await fill();
    let place = await page();
    await place.placeDatabase(NAME);
    await place.tidyDefault(NAME);
    vi.stubGlobal('indexedDB', (site = storage()));
    await page();
    await oldBuild((db) => db.conversations.put(conversation('elsewhere')));
    for (let i = 0; i < 2; i++) {
      place = await page();
      await place.placeDatabase(NAME);
      expect((await read(place)).rows.conversations).toBe(2);
      await place.tidyDefault(NAME);
      expect((await place.placeInfo(NAME)).old).toBe('empty');
    }
  });

  it('is emptied in every place', async () => {
    await fill();
    const place = await page();
    await place.placeDatabase(NAME);
    await place.clearDatabase(NAME);
    expect(await place.isStored(NAME)).toBe(false);
    expect(await (await page()).placeDatabase(NAME)).toEqual({ place: 'bucket', found: 'kept', persisted: true });
  });
});

describe('deleting everything where the browser refuses', () => {
  const refuseClears = () =>
    vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(() => {
      throw new DOMException('Internal error.', 'UnknownError');
    });
  /** A connection that does not close when the database is to be deleted */
  const held = () =>
    new Promise<IDBDatabase>((ok) => {
      const req = site.open(NAME);
      req.onsuccess = () => ok(req.result);
    });

  it('deletes what it cannot empty', async () => {
    await fill();
    refuseClears();
    expect(await (await page()).clearDatabase(NAME)).toBe(true);
    expect(await site.databases()).toEqual([]);
  });

  it('empties the other place, and says that something is left', async () => {
    await fill();
    const place = await page();
    await place.placeDatabase(NAME);
    await oldBuild((db) => db.conversations.put(conversation('written there')));
    const fails = () => {
      throw new DOMException('Internal error.', 'UnknownError');
    };
    buckets.set(NAME, { indexedDB: fake<IDBFactory>({ open: fails, deleteDatabase: fails }), persisted: async () => true });
    expect(await place.clearDatabase(NAME)).toBe(false);
    expect(await rowsIn(site)).toEqual({});
  });

  it('empties the default storage where the buckets cannot be told', async () => {
    noBuckets();
    await fill();
    vi.stubGlobal('navigator', { ...navigator, storageBuckets: { keys: () => Promise.reject(new Error('Internal error.')) } });
    expect(await (await page()).clearDatabase(NAME)).toBe(false);
    expect(await rowsIn(site)).toEqual({});
  });

  it('waits for a connection that holds the deletion back, but not for ever', async () => {
    await fill();
    refuseClears();
    const place = await page();
    const first = await held();
    setTimeout(() => first.close(), 100);
    expect(await place.clearDatabase(NAME)).toBe(true);
    vi.restoreAllMocks();
    await fill();
    refuseClears();
    const second = await held();
    expect(await place.clearDatabase(NAME)).toBe(false);
    second.close();
  }, 30_000);
});

describe('no move may begin', () => {
  const off = { mayMove: false };
  it('uses a finished bucket, and leaves everything else where it is, a move cut off too', async () => {
    let place = await page();
    expect(await place.placeDatabase(NAME, off)).toEqual({ place: 'default', found: 'new' });
    expect(buckets.size).toBe(0);
    await fill();
    place = await page();
    expect(await place.placeDatabase(NAME, off)).toEqual({ place: 'default', found: 'kept' });
    expect(buckets.size).toBe(0);
    place = await page();
    step = 0;
    dieAt = 30;
    await expect(place.placeDatabase(NAME)).rejects.toThrow();
    place = await page();
    expect(await place.placeDatabase(NAME, off)).toEqual({ place: 'default', found: 'kept' });
    expect((await read(place)).rows.messages).toBe(40);
    place = await page();
    await place.placeDatabase(NAME);
    place = await page();
    expect(await place.placeDatabase(NAME, off)).toEqual({ place: 'bucket', found: 'kept', persisted: true });
    expect((await read(place)).rows.messages).toBe(40);
    // Sealed, the default storage is of no use: a bucket that went is made again
    await place.tidyDefault(NAME, async () => true);
    buckets.clear();
    place = await page();
    expect(await place.placeDatabase(NAME, off)).toEqual({ place: 'bucket', found: 'new', persisted: true });
  });

  it('goes on with the old one when the bucket went before that was emptied, and tells of the loss once', async () => {
    await fill();
    const clear = vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(() => {
      throw new DOMException('No space on the disk', 'QuotaExceededError');
    });
    await (await page()).placeDatabase(NAME);
    clear.mockRestore();
    buckets.clear();
    let place = await page();
    expect(await place.placeDatabase(NAME, off)).toEqual({ place: 'default', found: 'partial' });
    place.partialTold(NAME);
    place = await page();
    expect(await place.placeDatabase(NAME, off)).toEqual({ place: 'default', found: 'kept' });
  });
});
