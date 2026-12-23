// A mark left in each kind of storage the browser keeps for the site, and looked for at the next start before the app
// makes any of them anew: which kinds are gone together tells what removed them (the whole site's data, the database
// alone, the Service Worker alone). localStorage, which holds the losses' log, remembers which marks were left.
// A mark says nothing but that it is there.
import { isOneOf, stringsOf } from '../parse';
import './place';
import { databaseName } from './schema';
import { openedAnew, readStored, writeStored } from './mirror';

/**
 * indexedDB: the default storage's (the database, or the empty one left where it was); bucket: a storage bucket of its own
 * (Chromium), kept apart from the site's other data; database: the database in its bucket (place.ts); worker: the
 * Service Worker's registration
 */
export const STORAGE_KINDS = ['indexedDB', 'caches', 'opfs', 'bucket', 'database', 'worker'] as const;
export type StorageKind = (typeof STORAGE_KINDS)[number];

/** Kinds as stored */
export const kindsOf = (v: unknown): StorageKind[] => stringsOf(v).filter((k) => isOneOf(STORAGE_KINDS, k));

/** The Service Worker keeps this cache when it removes those of older builds (sw/sw.js) */
const CACHE = 'storage-mark';
const MARK = 'storage-mark';
const KEY = 'marks';
/** How long a kind that does not answer holds the start up */
const LIMIT_MS = 2000;

/** Takes only what a bucket's name may hold (lowercase letters, digits, - and _), as the databases' names do */
const markName = () => `${databaseName()}-${MARK}`;
const cacheAddress = () => new URL(`${import.meta.env.BASE_URL}${markName()}`, location.href).href;

async function fileIn(dir: Promise<FileSystemDirectoryHandle>): Promise<boolean> {
  try {
    await (await dir).getFileHandle(markName());
    return true;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'NotFoundError') return false;
    throw e;
  }
}

type Opened = Awaited<ReturnType<typeof openedAnew>>;

/** Whether each kind's mark is there; undefined: this browser has no such storage. Makes none of them */
const LOOK: Record<StorageKind, (opened: Promise<Opened>) => Promise<boolean> | undefined> = {
  indexedDB: (opened) => opened.then((o) => !o.anew),
  caches: () => (typeof caches === 'undefined' ? undefined : caches.has(CACHE).then(async (has) => has && !!(await caches.match(cacheAddress(), { cacheName: CACHE })))),
  opfs: () => (navigator.storage?.getDirectory ? fileIn(navigator.storage.getDirectory()) : undefined),
  bucket: () => {
    const buckets = navigator.storageBuckets;
    return buckets && buckets.keys().then(async (names) => names.includes(markName()) && fileIn((await buckets.open(markName())).getDirectory()));
  },
  database: () => {
    const buckets = navigator.storageBuckets;
    const name = databaseName();
    return buckets && buckets.keys().then(async (names) => names.includes(name) && (await (await buckets.open(name)).indexedDB.databases()).some((d) => d.name === name));
  },
  worker: () => navigator.serviceWorker?.getRegistration().then((r) => !!r)
};

/** Leaves each kind's mark; the databases and the Service Worker's registration are marks themselves */
const LEAVE: Partial<Record<StorageKind, () => Promise<unknown>>> = {
  caches: async () => (await caches.open(CACHE)).put(cacheAddress(), new Response('')),
  opfs: async () => (await navigator.storage.getDirectory()).getFileHandle(markName(), { create: true }),
  bucket: async () => (await (await navigator.storageBuckets?.open(markName(), { persisted: true }))?.getDirectory())?.getFileHandle(markName(), { create: true })
};

export interface StorageSurvey {
  opened: Opened;
  /** The kinds whose mark was left before: still there, or gone. A kind that did not answer is in neither */
  kept: StorageKind[];
  gone: StorageKind[];
}

const inTime = <T>(p: Promise<T>): Promise<T | undefined> => Promise.race([p.catch(() => undefined), new Promise<undefined>((resolve) => setTimeout(resolve, LIMIT_MS, undefined))]);

async function look(opened: Promise<Opened>): Promise<Map<StorageKind, boolean>> {
  const seen = new Map<StorageKind, boolean>();
  await Promise.all(
    STORAGE_KINDS.map(async (kind) => {
      const there = await inTime(Promise.resolve().then(() => LOOK[kind](opened)));
      if (there !== undefined) seen.set(kind, there);
    })
  );
  return seen;
}

/** Looks for the marks. Called first of all at start: before the database is opened or the Service Worker registered */
export async function surveyStorage(): Promise<StorageSurvey> {
  const opened = openedAnew();
  // Never answered while another tab keeps the database from being opened: unknown then
  const told = inTime(opened);
  const seen = await look(opened);
  const left = kindsOf(readStored(KEY));
  const marked = STORAGE_KINDS.filter((k) => left.includes(k));
  return { opened: (await told) ?? { anew: false }, kept: marked.filter((k) => seen.get(k) === true), gone: marked.filter((k) => seen.get(k) === false) };
}

/** Leaves the marks that are missing, and remembers which are there. Once the app has started */
export async function leaveMarks() {
  const there: StorageKind[] = [];
  for (const [kind, found] of await look(openedAnew())) {
    const leave = LEAVE[kind];
    if (found || (leave && (await leave().then(() => true, () => false)))) there.push(kind);
  }
  writeStored(KEY, there);
}

/** Removes the marks (all data is being deleted) */
export async function removeMarks() {
  writeStored(KEY, null);
  await Promise.all([
    typeof caches === 'undefined' ? undefined : caches.delete(CACHE).catch(() => undefined),
    navigator.storage?.getDirectory?.().then((dir) => dir.removeEntry(markName())).catch(() => undefined),
    navigator.storageBuckets?.delete(markName()).catch(() => undefined)
  ]);
}
