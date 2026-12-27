// Where a database is: the one place that says it, for the app's database and the key vault's.
//
// Where the browser has storage buckets (Chromium) and keeps the site's data (persistent storage), a database is in a
// bucket of its own, named after it and persisted; elsewhere in the site's default storage, which Chrome on Android has
// been seen to empty although it was persistent (likely as the phone ran out of space), while a persisted bucket beside
// it survived.
//
// At every step one of the two holds the truth, and which one is on the disk:
//   - until the copy is whole and says so, the old one: the app uses nothing else, and a copy cut off is filled up (what
//     differs in it is written over), never made anew;
//   - from then on the copy, and only then does the app use it. What the old one holds is not looked at any more, only
//     removed, whatever it is: read again, it would bring back what was deleted and put old rows over new ones. Only
//     where the browser removed the bucket first is it all there is; the user is then told of a loss.
// Whichever the browser empties meanwhile, the other is kept: rows are taken away in one function only (empty), which
// ends only once the other place has answered; and what is opened to be read is never made by that (openThere): an empty
// database would pass for the data.
//
// A database found in the default storage is moved at the start:
//   1. the copy in the bucket is filled with what it lacks or holds differently, over and over until nothing is. It has
//      a store `moving`, and is unfinished until that says `whole`;
//   2. the copy is marked whole;
//   3. the old one is emptied, now or at a later start.
// A start cut off before 2, or a copy that does not fit, leaves the old one as it was, in use. Rows are not moved in
// parts, each removed as it is copied: a copy that then did not fit would leave the data in two halves, neither of them
// a database.
//
// Nothing here waits for another tab, or leaves a request that does: an upgrade or a delete waits until every other
// connection is closed, a frozen tab closes none, and until then Chromium lets no one open the database, not even after
// the page that asked is gone. So the old one is emptied, not deleted (rows can be cleared beside other connections);
// and it is sealed, so that an older build stops with an error instead of starting empty, only where the app knows that
// no other tab is open. That none writes to the old one meanwhile is the lock's work (state/tab.ts).
//
// Runs in the key vault too: it imports nothing.

/** Whether a start may begin a move. Off, a database in its bucket is used there, and any other stays where it is */
const MAY_MOVE = true;

/** default: the site's own storage; bucket: a storage bucket named after the database */
export type Place = 'default' | 'bucket';

export interface Placed {
  place: Place;
  /**
   * kept: it was there; moved: it was just moved into the bucket; new: there is none yet; partial: the browser removed
   * the one with all the data, and what had been copied of it, or what it was once copied from, is all there is
   */
  found: 'kept' | 'moved' | 'new' | 'partial';
  /** Whether the bucket the database is in says it is persisted */
  persisted?: boolean;
  /** Why a move that was tried did not succeed (the browser's words): the database stays where it was */
  failed?: string;
}

type Factory = Pick<IDBFactory, 'open' | 'deleteDatabase' | 'databases' | 'cmp'>;

interface Bucket extends Pick<StorageManager, 'getDirectory' | 'persisted'> {
  indexedDB: IDBFactory;
}
interface Buckets {
  keys(): Promise<string[]>;
  open(name: string, o?: { persisted?: boolean }): Promise<Bucket>;
  delete(name: string): Promise<void>;
}
declare global {
  interface Navigator {
    /** Chromium only: not in lib.dom */
    storageBuckets?: Buckets;
  }
}

/** Databases put in a bucket, by name */
const inBucket = new Map<string, Factory>();

/** The storage the database is in, once placeDatabase has said so; the default storage until then */
export const storageOf = (name: string): Factory => inBucket.get(name) ?? indexedDB;

// ---- IndexedDB as promises ----
/** What is asked of a database fails once the browser closes it: Chromium answers nothing any more then */
function asked<T>(db: IDBDatabase | undefined, ask: (resolve: (v: T) => void, reject: (e: unknown) => void) => void): Promise<T> {
  let closed = () => {};
  return new Promise<T>((resolve, reject) => {
    closed = () => reject(new Error('The browser closed the database'));
    db?.addEventListener('close', closed);
    ask(resolve, reject);
  }).finally(() => db?.removeEventListener('close', closed));
}
const result = <T>(req: IDBRequest<T>) =>
  asked<T>(req.transaction?.db, (resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB failed'));
  });
/** A write, on the disk once it resolves */
function writing(db: IDBDatabase, stores: string | string[], ask: (tx: IDBTransaction) => void): Promise<void> {
  const tx = db.transaction(stores, 'readwrite', { durability: 'strict' });
  return asked<void>(db, (resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB aborted a transaction'));
    try {
      ask(tx);
    } catch (e) {
      reject(e);
      tx.abort();
    }
  });
}

const WAIT_MS = 10_000;

/** Fails when no answer comes: Chromium gives none to what is asked of a bucket just as it is removed */
const answered = <T>(asked: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The browser gave no answer about its storage')), WAIT_MS);
    asked.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/** Opens a database, and lets it go when another asks for it. create: makes it when there is none (else: null) */
function open(idb: Factory, name: string, o: { version?: number; create?: boolean; upgrade?: (db: IDBDatabase, tx: IDBTransaction) => void } = {}): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const req = idb.open(name, o.version);
    let none = false;
    req.onupgradeneeded = (e) => {
      if (!req.transaction) return;
      if (e.oldVersion > 0 || o.create) return o.upgrade?.(req.result, req.transaction);
      none = true;
      req.transaction.abort();
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => (none ? resolve(null) : reject(req.error ?? new Error('IndexedDB failed')));
  });
}
/** Opens a database to read it */
const openThere = (idb: Factory, name: string) => open(idb, name);

async function using<T>(db: IDBDatabase, fn: (db: IDBDatabase) => Promise<T> | T): Promise<T> {
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/** The database's version, 0 when there is none (asked without opening it, which would make one) */
const versionIn = async (idb: Factory, name: string) => (await answered(idb.databases())).find((d) => d.name === name)?.version ?? 0;

/** The old one's version once it is sealed, IndexedDB's highest: opening above it, as Dexie does to add the stores it misses, fails */
const SEALED = Number.MAX_SAFE_INTEGER;
/** In the bucket: the store that says, under WHOLE, that the copy is whole */
const MOVING = 'moving';
const WHOLE = 'whole';

// ---- Copying ----
/** What a batch of rows may take in memory before the next one is smaller, and the most rows in one */
const BATCH_BYTES = 4_000_000;
const BATCH_ROWS = 256;
/** Passes over the old one before a copy that still differs is given up: each but the last wrote what it lacked */
const PASSES = 4;

const isPlain = (v: object) => Object.getPrototypeOf(v) === Object.prototype;

/** About how much a value holds */
function sizeOf(v: unknown): number {
  if (typeof v === 'string') return v.length;
  if (typeof v !== 'object' || v === null) return 8;
  if (v instanceof Blob) return v.size;
  if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return v.byteLength;
  return Object.entries(v).reduce((n, [k, x]) => n + k.length + sizeOf(x), 8);
}

/** A value to store again, its Blobs as copies in memory (never one as it was read from IndexedDB: docs/principles.md §5) */
async function own(v: unknown): Promise<unknown> {
  if (v instanceof Blob) return new Blob([await v.arrayBuffer()], { type: v.type });
  if (Array.isArray(v)) return Promise.all(v.map(own));
  // Bytes, dates, a folder's handle: stored as they are
  if (typeof v !== 'object' || v === null || !isPlain(v)) return v;
  return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await own(x)] as const)));
}

/** Whether two stored values hold the same, bytes and all. What can only be read by waiting for it is put in `later` */
function alike(a: unknown, b: unknown, later: (() => Promise<boolean>)[]): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (a instanceof Blob && b instanceof Blob) {
    later.push(async () => indexedDB.cmp(await a.arrayBuffer(), await b.arrayBuffer()) === 0);
    return a.type === b.type && a.size === b.size;
  }
  // Compared as keys are: by the browser itself, much faster than here
  if (a instanceof ArrayBuffer || ArrayBuffer.isView(a) || a instanceof Date) return indexedDB.cmp(a, b) === 0;
  // A folder the user picked
  if (typeof FileSystemHandle !== 'undefined' && a instanceof FileSystemHandle && b instanceof FileSystemHandle) {
    later.push(() => a.isSameEntry(b));
    return true;
  }
  if (!Array.isArray(a) && !isPlain(a)) return false;
  const other = new Map(Object.entries(b));
  const fields = Object.entries(a);
  return fields.length === other.size && fields.every(([k, x]) => other.has(k) && alike(x, other.get(k), later));
}
async function same(a: unknown, b: unknown): Promise<boolean> {
  const later: (() => Promise<boolean>)[] = [];
  if (!alike(a, b, later)) return false;
  for (const l of later) if (!(await l())) return false;
  return true;
}

/** The stores with files' contents: copied last, so that all else is there first when the browser takes the old one away, and read a row at a time */
const LARGE = ['skillFiles', 'fileData', 'versionData', 'python'];
const storesOf = (db: IDBDatabase) => [...db.objectStoreNames].filter((s) => s !== MOVING).sort((a, b) => LARGE.indexOf(a) - LARGE.indexOf(b));
/** The stores as they are made: read in one go, as a transaction with nothing asked of it ends at once */
function schemaOf(db: IDBDatabase) {
  const names = storesOf(db);
  if (!names.length) return [];
  const tx = db.transaction(names);
  return names.map((store) => {
    const { keyPath, autoIncrement, indexNames } = tx.objectStore(store);
    const indexes = [...indexNames].map((n) => {
      const { name, keyPath: path, unique, multiEntry } = tx.objectStore(store).index(n);
      return { name, path, unique, multiEntry };
    });
    return { name: store, keyPath, autoIncrement, indexes };
  });
}
type Schema = ReturnType<typeof schemaOf>;
const keysOf = async (db: IDBDatabase, store: string) => (db.objectStoreNames.contains(store) ? result(db.transaction(store).objectStore(store).getAllKeys()) : []);

/** Whether any row is there */
async function holdsRows(db: IDBDatabase): Promise<boolean> {
  for (const store of storesOf(db)) if (await result(db.transaction(store).objectStore(store).count())) return true;
  return false;
}
/** What a place has under the name */
async function look(idb: Factory, name: string): Promise<'none' | 'empty' | 'rows'> {
  const db = await openThere(idb, name);
  return db ? using(db, async () => ((await holdsRows(db)) ? 'rows' : 'empty')) : 'none';
}

/** Says on the disk that the copy is the database from here on */
const markWhole = (copy: IDBDatabase) => writing(copy, MOVING, (tx) => tx.objectStore(MOVING).put(true, WHOLE));

/** The copy, to be filled: made with the old one's stores, or as an earlier start left it with those it lacks */
async function openCopy(to: Factory, name: string, schema: Schema, version: number): Promise<IDBDatabase> {
  const there = await versionIn(to, name);
  const complete = !there ? false : await using(await opened(to, name), (db) => schema.every((s) => db.objectStoreNames.contains(s.name)));
  const db = await open(to, name, {
    create: true,
    version: Math.max(version, complete ? there : there + 1),
    upgrade: (d, tx) => {
      if (!d.objectStoreNames.contains(MOVING)) d.createObjectStore(MOVING);
      for (const { name: made, keyPath, autoIncrement, indexes } of schema) {
        const s = d.objectStoreNames.contains(made) ? tx.objectStore(made) : d.createObjectStore(made, { keyPath, autoIncrement });
        for (const { name: index, path, unique, multiEntry } of indexes) if (!s.indexNames.contains(index)) s.createIndex(index, path, { unique, multiEntry });
      }
    }
  });
  if (!db) throw new Error('The copy could not be made');
  return db;
}
async function opened(idb: Factory, name: string): Promise<IDBDatabase> {
  const db = await openThere(idb, name);
  if (!db) throw new Error('The database is gone');
  return db;
}

/** A part of a store: its keys and rows, read at one moment */
async function part(db: IDBDatabase, store: string, range: IDBKeyRange) {
  const s = db.transaction(store).objectStore(store);
  const [keys, rows] = await Promise.all([result(s.getAllKeys(range)), result<unknown[]>(s.getAll(range))]);
  return keys.map((key, i) => ({ key, row: rows[i] }));
}

/**
 * Goes through the rows of one and says how many the other lacks or holds differently, writing those (write). Rows only
 * the other has stay: a copy cut off may be all there is of a database the browser removed before an older build made
 * this one. So what was deleted between a move cut off and the next comes back
 */
async function compare(from: IDBDatabase, copy: IDBDatabase, o: { write: boolean }): Promise<number> {
  let differ = 0;
  for (const store of storesOf(from)) {
    const has = copy.objectStoreNames.contains(store);
    const inLine = from.transaction(store).objectStore(store).keyPath !== null;
    let waiting: { key: IDBValidKey; row: unknown }[] = [];
    let bytes = 0;
    const put = async () => {
      if (!waiting.length) return;
      const rows = waiting;
      waiting = [];
      bytes = 0;
      await writing(copy, store, (tx) => {
        for (const { key, row } of rows) tx.objectStore(store).put(row, inLine ? undefined : key);
      });
    };
    const keys = await keysOf(from, store);
    for (let at = 0, n = 1; at < keys.length; ) {
      const ks = keys.slice(at, at + n);
      const range = IDBKeyRange.bound(ks[0], ks.at(-1));
      const [rows, copied] = await Promise.all([part(from, store, range), has ? part(copy, store, range) : []]);
      let size = 0;
      let i = 0;
      // One row after another: a row's Blobs are read into memory here
      for (const { key, row } of rows) {
        const holds = sizeOf(row);
        size += holds;
        while (i < copied.length && indexedDB.cmp(copied[i]?.key, key) < 0) i++;
        const other = copied[i];
        if (other && indexedDB.cmp(other.key, key) === 0 && (await same(row, other.row))) continue;
        differ++;
        if (!o.write) continue;
        waiting.push({ key, row: await own(row) });
        bytes += holds;
        if (bytes > BATCH_BYTES || waiting.length >= BATCH_ROWS) await put();
      }
      at += ks.length;
      n = LARGE.includes(store) ? 1 : Math.max(1, Math.min(n * 2, BATCH_ROWS, Math.floor((n * BATCH_BYTES) / size)));
    }
    await put();
  }
  return differ;
}

/** Fills the copy until it holds all the old one does, as the last pass found */
async function fill(from: IDBDatabase, copy: IDBDatabase) {
  for (let i = 0; i < PASSES; i++) if (!(await compare(from, copy, { write: true }))) return;
  throw new Error('The copy differs from what was copied');
}

/**
 * Takes the rows out of a database: the only code that does, but for the user's own deleting of everything. The other
 * place's holds the truth. They are gone only once the transaction ends, and it ends only after the other place has
 * answered from within it: where that is gone, it fails and takes nothing
 */
async function empty(doomed: IDBDatabase, other: IDBDatabase) {
  const all = storesOf(doomed);
  const first = all[0];
  if (first === undefined) return;
  await writing(doomed, all, (tx) => {
    for (const store of all) tx.objectStore(store).clear();
    let there: boolean | null = null;
    stillThere(other).then(
      () => (there = true),
      () => (there = false)
    );
    // A transaction ends by itself when nothing is asked of it
    const hold = () => {
      if (there === null) tx.objectStore(first).count().onsuccess = hold;
      else if (!there) tx.abort();
    };
    hold();
  });
}
async function stillThere(db: IDBDatabase) {
  const store = db.objectStoreNames[0];
  if (store !== undefined) await result(db.transaction(store).objectStore(store).count());
}

const lockName = (name: string) => `place:${name}`;

/** Moves the database, or goes on with a move: once it returns, the copy is the database. Not where another tab took the data over meanwhile: that one may write to the old one */
async function move(name: string, to: Factory, mine: () => boolean) {
  await using(await opened(indexedDB, name), async (from) =>
    using(await openCopy(to, name, schemaOf(from), from.version), async (copy) => {
      await fill(from, copy);
      if (!mine()) throw new Error('Another tab took the data over');
      await markWhole(copy);
      // tidyDefault tries again
      await empty(from, copy).catch(() => stillThere(copy));
    })
  );
}

/** What the bucket has of the database: null for none */
async function copyIn(idb: Factory, name: string): Promise<'whole' | 'unfinished' | null> {
  const db = (await versionIn(idb, name)) ? await openThere(idb, name) : null;
  if (!db) return null;
  return using(db, async () => {
    // Without the store: made there, or upgraded since by the app (Dexie removes the stores it does not know)
    const whole = !db.objectStoreNames.contains(MOVING) || (await result<unknown>(db.transaction(MOVING).objectStore(MOVING).get(WHOLE))) === true;
    return whole ? 'whole' : 'unfinished';
  });
}

/** Removes a bucket whose copy is not finished, once it was emptied: the old one has every row of it */
async function discard(name: string) {
  const buckets = navigator.storageBuckets;
  // By its name again: the one it was opened as may be gone
  if (!(await buckets?.keys())?.includes(name)) return;
  const idb = (await buckets?.open(name))?.indexedDB;
  if (!idb) return;
  const copy = (await versionIn(idb, name)) ? await openThere(idb, name) : null;
  if (copy) {
    const emptied = await using(copy, async () => {
      const old = await openThere(indexedDB, name);
      return !!old && using(old, async () => !(await compare(copy, old, { write: false })) && (await empty(copy, old), true));
    });
    if (!emptied) return;
  }
  await buckets?.delete(name);
}

// ---- What localStorage remembers ----
/** Whether the database was put in the bucket, so a browser that cannot open the bucket is not taken for one with no data */
const PLACED = 'place';
/** What is there is not all there was, and the user was not told yet */
const UNTOLD = 'partial';
/** Moves begun and not ended, and when the last began */
const TRIES = 'move-tries';
/** After this many the page went away in, or one that failed, the database stays where it is for a day */
const MOST_TRIES = 3;
const DAY = 24 * 60 * 60 * 1000;

function remembered(name: string, what: string): string | null {
  try {
    return globalThis.localStorage?.getItem(`${name}:${what}`) ?? null;
  } catch {
    return null;
  }
}
function remember(name: string, what: string, value: string | null) {
  try {
    if (value === null) globalThis.localStorage?.removeItem(`${name}:${what}`);
    else globalThis.localStorage?.setItem(`${name}:${what}`, value);
  } catch {
    /* full or not available: the seal may say it too */
  }
}

/** Counts a move as begun; false when enough were lately */
function mayTry(name: string): boolean {
  const [tries = 0, at = 0] = (remembered(name, TRIES) ?? '').split(' ').map(Number);
  if (tries >= MOST_TRIES && Date.now() - at < DAY) return false;
  remember(name, TRIES, `${tries + 1} ${Date.now()}`);
  return true;
}

// ---- Deciding ----
/** One page at a time decides or changes where a database is; the others wait */
const inTurn = <T>(name: string, fn: () => Promise<T>): Promise<T> => {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request(lockName(name), fn).then((v) => v) : fn();
};

/** The database's bucket: null where the browser has none, or would not persist one. needed: it is known to be used; make: it may be made */
async function bucketOf(name: string, needed: boolean, make: boolean): Promise<Bucket | null> {
  const buckets = globalThis.navigator?.storageBuckets;
  if (!buckets) return null;
  if (needed || (await buckets.keys()).includes(name)) return buckets.open(name, { persisted: true });
  // Asks nothing: the site has the leave to persist (state/keep-data.ts asks for it) or it has not
  if (!make || !(await navigator.storage.persisted())) return null;
  const bucket = await buckets.open(name, { persisted: true });
  if (await bucket.persisted()) return bucket;
  await buckets.delete(name);
  return null;
}

interface Moves {
  mayMove: boolean;
  /** A move begins, which can take a while */
  onMove: () => void;
  /** Whether the data is still this page's to move (state/tab.ts) */
  mine: () => boolean;
}

/** again: how often it may still be decided anew, once the browser removed the old one meanwhile */
async function decide(name: string, o: Moves, again = 2): Promise<Placed> {
  inBucket.delete(name);
  // The default storage failing is no reason to miss a database in the bucket
  const version = await versionIn(indexedDB, name).catch(() => null);
  const used = remembered(name, PLACED) === 'bucket';
  const needed = used || version === SEALED;
  const orPart = (found: Placed['found']) => (remembered(name, UNTOLD) === null ? found : 'partial');
  const stay = (failed?: string): Placed => ({ place: 'default', found: orPart(version === 0 ? 'new' : 'kept'), ...(failed === undefined ? {} : { failed }) });
  let bucket: Bucket | null;
  try {
    bucket = await bucketOf(name, needed, o.mayMove);
  } catch (e) {
    if (needed) throw e;
    return stay(String(e));
  }
  // The data is there, or may be: starting on the default storage would show an empty app over it
  if (!bucket && needed) throw new Error('The storage bucket that holds the data cannot be opened');
  if (!bucket) return stay();

  const idb = bucket.indexedDB;
  const persisted = await answered(bucket.persisted());
  const put = (found: Placed['found']): Placed => {
    inBucket.set(name, idb);
    remember(name, PLACED, 'bucket');
    remember(name, TRIES, null);
    return { place: 'bucket', found: orPart(found), persisted };
  };
  const copy = await copyIn(idb, name);
  if (copy === 'whole') return put('kept');
  const old = await look(indexedDB, name);
  if (old !== 'rows' && copy) {
    // The browser removed the old one: what was copied is all there is. The disk says so before it is used
    if (old === 'none') remember(name, UNTOLD, 'yes');
    await using(await opened(idb, name), markWhole);
    return put('kept');
  }
  if (old !== 'rows' && (o.mayMove || needed)) return put('new');
  if (!copy && used) {
    // The bucket was in use and went: the old one, not yet emptied, is what it was copied from
    remember(name, UNTOLD, 'yes');
    remember(name, PLACED, null);
  }
  if (!o.mayMove) return stay();
  const giveUp = async (failed?: string) => {
    await discard(name).catch(() => undefined);
    if (failed !== undefined) remember(name, TRIES, `${MOST_TRIES} ${Date.now()}`);
    // Removed by the browser meanwhile: what was copied is all there is
    if (again && (await versionIn(indexedDB, name)) === 0) return decide(name, o, again - 1);
    return stay(failed);
  };
  if (!persisted || !mayTry(name)) return giveUp();
  try {
    if (!copy) {
      const { usage = 0, quota = Infinity } = (await navigator.storage.estimate?.()) ?? {};
      // Both are there for a while. The browser may not say how little the disk has left: a write then fails
      if (quota - usage < usage) throw new Error(`No room for a copy: ${usage} of ${quota} bytes used`);
    }
    o.onMove();
    await move(name, idb, o.mine);
    return put('moved');
  } catch (e) {
    // The mark may be on the disk though writing it was said to have failed
    if ((await copyIn(idb, name).catch(() => null)) === 'whole') return put('moved');
    return o.mine() ? giveUp(String(e)) : stay();
  }
}

/** The user was told that only a part was there (or need not be): not said again */
export const partialTold = (name: string) => remember(name, UNTOLD, null);

/** Says where the database is, moving it into its bucket first where it can be: once at the start, before it is opened */
export const placeDatabase = (name: string, { mayMove = MAY_MOVE, onMove = () => {}, mine = () => true }: Partial<Moves> = {}): Promise<Placed> => inTurn(name, () => decide(name, { mayMove, onMove, mine }));

/**
 * Once the database is in the bucket, the default storage keeps an empty one: made where there is none, and whatever
 * rows are there are removed. They are what the bucket's was copied from, or what an older build stored since. alone:
 * whether no other tab of the site is open: it is sealed then
 */
export const tidyDefault = (name: string, alone: () => Promise<boolean> = async () => false) =>
  inTurn(name, async () => {
    const idb = inBucket.get(name);
    // Removed meanwhile by the browser or another tab: what is in the default storage may be all there is
    if (!idb || (await copyIn(idb, name)) !== 'whole') return;
    // Not waited for longer: another tab's start waits for this turn
    const old = await answered(open(indexedDB, name, { create: true }));
    if (!old) return;
    await using(old, async () => {
      if (await holdsRows(old)) await using(await opened(idb, name), (db) => empty(old, db));
    });
    if (old.version === SEALED || !(await alone())) return;
    const seal = (db: IDBDatabase) => {
      for (const store of Array.from(db.objectStoreNames)) db.deleteObjectStore(store);
      // Dexie does not look for the stores it misses where there is none at all
      db.createObjectStore('moved');
    };
    (await answered(open(indexedDB, name, { version: SEALED, create: true, upgrade: seal })))?.close();
  });

/** The places there are for a database, its bucket first */
async function placesOf(name: string): Promise<Factory[]> {
  const buckets = navigator.storageBuckets;
  const bucket = (await buckets?.keys())?.includes(name) ? await buckets?.open(name) : undefined;
  return bucket ? [bucket.indexedDB, indexedDB] : [indexedDB];
}

/** Whether any place holds rows under the database's name */
export async function isStored(name: string): Promise<boolean> {
  for (const idb of await placesOf(name)) if ((await look(idb, name)) === 'rows') return true;
  return false;
}

/** Deletes a database; false when the browser refuses, or another connection holds it back for too long */
const deleted = (idb: Factory, name: string): Promise<boolean> =>
  answered(
    new Promise<boolean>((resolve) => {
      const req = idb.deleteDatabase(name);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
    })
  ).catch(() => false);

/**
 * Removes what the database holds from every place (the bucket's first: a copy cut off must not be found beside an old one just emptied, which would say that it is whole). One that cannot be read is deleted
 * @returns whether nothing is left: a place that cannot be emptied does not keep the others
 */
export const clearDatabase = (name: string): Promise<boolean> =>
  inTurn(name, async () => {
    const places = await placesOf(name).catch(() => null);
    let gone = !!places;
    for (const idb of places ?? [indexedDB]) {
      const clear = async () => {
        const db = await openThere(idb, name);
        const stores = db ? storesOf(db) : [];
        if (db)
          await using(db, () =>
            stores.length
              ? writing(db, stores, (tx) => {
                  for (const store of stores) tx.objectStore(store).clear();
                })
              : undefined
          );
      };
      const emptied = await answered(clear()).then(
        () => true,
        () => deleted(idb, name)
      );
      gone &&= emptied;
    }
    for (const what of [TRIES, UNTOLD]) remember(name, what, null);
    return gone;
  });

/** Where a database is, for the diagnostics: names, versions and states only */
export interface PlaceInfo {
  /** null: no bucket of that name */
  bucket: { persisted: boolean; databases: IDBDatabaseInfo[] } | null;
  /** The default storage's: none; with rows; without; sealed, which has none */
  old: 'none' | 'rows' | 'empty' | 'sealed';
}
export async function placeInfo(name: string): Promise<PlaceInfo> {
  const buckets = navigator.storageBuckets;
  const bucket = (await buckets?.keys())?.includes(name) ? await buckets?.open(name) : undefined;
  return {
    bucket: bucket ? { persisted: await bucket.persisted(), databases: await bucket.indexedDB.databases() } : null,
    old: (await versionIn(indexedDB, name)) === SEALED ? 'sealed' : await look(indexedDB, name)
  };
}
