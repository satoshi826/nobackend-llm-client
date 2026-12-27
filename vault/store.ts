// Key store: saving keys and sending requests with keys attached. Runs only inside the key vault page.
// Whether that page shares the app's origin or lives on a separate one is decided at deploy time (same code).
import { ACCOUNT_IDS, accountById, type KeyStatus } from '../src/lib/keys/accounts';
import { failureOf, sendOrFail } from '../src/lib/providers/errors';
import { isLoopbackUrl, LOOPBACK_HOSTS } from '../src/lib/providers/loopback';
import { isRecord } from '../src/lib/parse';
import { formatList } from '../src/lib/i18n';
import { t } from './messages';
import { placeDatabase, storageOf, tidyDefault } from '../src/lib/db/place';
import type { FromVault, KeysPlace, KeysRestored } from '../src/lib/vault/protocol';

// ---- Storage (IndexedDB, and a copy in localStorage) ----
// IndexedDB is in a persisted storage bucket where the browser has them (src/lib/db/place.ts).
// Browsers clear a site's IndexedDB without telling it, and localStorage has been seen to survive it. The keys are
// kept in both: whoever can read one can read the other, so the copy shows them to no one more. When one is found
// empty and the other holds keys, it is filled from the other (a restore of IndexedDB is logged)
/** A provider's stored key, by the provider's id */
interface KeyRec {
  id: string;
  key: string;
  createdAt: number;
}

const DB = 'key-vault';
let dbp: Promise<IDBDatabase> | null = null;
/**
 * atStart: the app starts, and this page is its first of the vault. Only then may the keys be moved: a page opened
 * later, beside one that has the database open, would move them away from under it
 */
function openDB(atStart = false): Promise<IDBDatabase> {
  if (!dbp) {
    const opened = placeDatabase(DB, atStart ? {} : { mayMove: false }).then(openPlaced);
    dbp = opened;
    // Not kept when it failed: the next use tries again
    opened.catch(() => {
      if (dbp === opened) dbp = null;
    });
    void opened.then(tidy, () => undefined);
  }
  return dbp;
}

/** Opens the keys as the app starts, moving them into their bucket first where they can be. A failure shows at their first use */
export const openAtStart = () => openDB(true).then(() => undefined, () => undefined);

/**
 * Takes the keys out of the default storage, once the bucket has them: again after one is deleted, where it could not be done before.
 * Not sealed: an older vault finds its place empty, and fills it from the copy in localStorage
 */
const tidy = () => tidyDefault(DB).catch(() => undefined);

function openPlaced(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // At the version it has (a move adds to it), 1 when it is made
    const req = storageOf(DB).open(DB);
    req.onupgradeneeded = () => req.result.createObjectStore('secrets', { keyPath: 'id' });
    req.onsuccess = async () => {
      await matchCopy(req.result).catch(() => undefined);
      // Another tab's newer vault upgrades the store: let it go at once (an open connection would hold the upgrade
      // back), and open again on the next use (an older vault then fails to open instead of writing old records)
      req.result.onversionchange = () => {
        req.result.close();
        dbp = null;
      };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
}

const COPY = 'key-vault:keys';
/** The restores of IndexedDB from the copy, the latest RESTORES_KEPT */
const RESTORES = 'key-vault:restores';
const RESTORES_KEPT = 20;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readJson(key: string): unknown {
  try {
    return JSON.parse(storage()?.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

const readCopy = (): KeyRec[] => {
  const v = readJson(COPY);
  return Array.isArray(v) ? v.flatMap((r: unknown) => parseKeyRec(r) ?? []) : [];
};

/** Writes the copy (none when there is no key); a browser refusing it leaves IndexedDB the only place */
function writeCopy(recs: KeyRec[]) {
  try {
    if (recs.length) storage()?.setItem(COPY, JSON.stringify(recs));
    else storage()?.removeItem(COPY);
  } catch {
    /* full or not available */
  }
}

function parseRestored(v: unknown): KeysRestored | undefined {
  return isRecord(v) && typeof v.at === 'number' && typeof v.keys === 'number' ? { at: v.at, keys: v.keys } : undefined;
}
const readRestores = (): KeysRestored[] => {
  const v = readJson(RESTORES);
  return Array.isArray(v) ? v.flatMap((r: unknown) => parseRestored(r) ?? []) : [];
};

const allOf = (db: IDBDatabase) =>
  new Promise<KeyRec[]>((resolve, reject) => {
    const req = db.transaction('secrets', 'readonly').objectStore('secrets').getAll();
    req.onsuccess = () => {
      const all: unknown = req.result;
      resolve(Array.isArray(all) ? all.flatMap((r: unknown) => parseKeyRec(r) ?? []) : []);
    };
    req.onerror = () => reject(req.error);
  });

/** At open: an empty IndexedDB takes the copy's keys back; an empty copy takes IndexedDB's */
async function matchCopy(db: IDBDatabase) {
  const stored = await allOf(db);
  const copy = readCopy();
  if (!stored.length && copy.length) {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('secrets', 'readwrite', { durability: 'strict' });
      for (const r of copy) tx.objectStore('secrets').put(r);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
    try {
      storage()?.setItem(RESTORES, JSON.stringify([...readRestores(), { at: Date.now(), keys: copy.length }].slice(-RESTORES_KEPT)));
    } catch {
      /* not kept */
    }
  } else if (stored.length && JSON.stringify(stored) !== JSON.stringify(copy)) writeCopy(stored);
}

/** The copy follows IndexedDB after a change */
async function syncCopy() {
  writeCopy(await allOf(await openDB()));
}

/** What a request on the store gives, still unread, once its transaction is through: a full disk refuses a write only then */
async function idb(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<unknown> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('secrets', mode);
    const req = fn(tx.objectStore('secrets'));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error);
  });
}

function parseKeyRec(v: unknown): KeyRec | undefined {
  if (!isRecord(v) || typeof v.id !== 'string') return undefined;
  return typeof v.key === 'string' && typeof v.createdAt === 'number' ? { id: v.id, key: v.key, createdAt: v.createdAt } : undefined;
}

const getRec = async (id: string) => parseKeyRec(await idb('readonly', (s) => s.get(id)));
const putRec = async (r: KeyRec) => {
  await idb('readwrite', (s) => s.put(r));
  await syncCopy();
};
const delRec = async (id: string) => {
  await idb('readwrite', (s) => s.delete(id));
  await syncCopy();
  void tidy();
};

// ---- Telling the other vault pages ----
const listeners = new Set<() => void>();
const bc: BroadcastChannel | null = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('key-vault') : null;

function emit() {
  for (const l of listeners) l();
}

if (bc) bc.onmessage = (e) => {
  if (isRecord(e.data) && e.data.type === 'changed') emit();
};

/** The stored keys changed: tell this page and the other vault pages */
function changed() {
  bc?.postMessage({ type: 'changed' });
  emit();
}

export function onChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

type Result = { ok: boolean; message: string };

// ---- State ----
export function allowedHosts(id: string): string[] {
  const a = accountById(id);
  return !a ? [] : a.loopback ? LOOPBACK_HOSTS : [a.host];
}

export function label(id: string): string {
  return accountById(id)?.label ?? id;
}

/** A key's status, as the app is told it (nothing of the key itself) */
export async function status(id: string): Promise<KeyStatus> {
  const r = await getRec(id);
  return { present: !!r };
}

/** The key's last four characters, for the vault's own page only ('' when there is none) */
export async function lastFour(id: string): Promise<string> {
  const r = await getRec(id);
  return r ? r.key.slice(-4) : '';
}

export async function allStatus(): Promise<Record<string, KeyStatus>> {
  const keys: Record<string, KeyStatus> = {};
  for (const id of ACCOUNT_IDS) keys[id] = await status(id);
  return keys;
}

async function place(): Promise<KeysPlace | undefined> {
  try {
    const bucket = storageOf(DB) !== indexedDB;
    const storage = bucket ? await navigator.storageBuckets?.open(DB) : navigator.storage;
    return storage && { bucket, persisted: await storage.persisted() };
  } catch {
    return undefined;
  }
}

/** The status the app is told: each key's, when the keys were last restored from the copy, and where they are; or that they cannot be read */
export async function statusMessage(): Promise<FromVault> {
  // What was thrown is not told or logged: only that it failed
  const providers = await allStatus().catch(() => null);
  if (!providers) return { type: 'unreadable' };
  const restored = readRestores().at(-1);
  const where = await place();
  return { type: 'status', providers, ...(restored ? { restored } : {}), ...(where ? { place: where } : {}) };
}

// ---- Saving and deleting keys ----
/**
 * Ask the browser to keep this page's storage when it clears data on its own (low on space; Safari clears sites not
 * opened for 7 days). Asked when a key is saved: the user has just pressed save, and now there is something to lose
 */
function keepStorage() {
  void globalThis.navigator?.storage?.persist?.().catch(() => undefined);
}

export async function saveKey(id: string, key: string): Promise<Result> {
  const account = accountById(id);
  if (!account) return { ok: false, message: t('common.unsupportedProvider') };
  const k = key.trim();
  if (!k) return { ok: false, message: t('store.enterKey') };
  if (account.keyCheck) {
    const { url, headers } = account.keyCheck;
    try {
      await sendOrFail(() => keyedFetch(id, url, { method: 'GET', headers: { Accept: 'application/json', ...headers } }, k));
    } catch (e) {
      return { ok: false, message: failureOf(e).message };
    }
  }
  await putRec({ id, key: k, createdAt: Date.now() });
  keepStorage();
  changed();
  return { ok: true, message: t('store.saved') };
}

export async function remove(id: string) {
  await delRec(id);
  changed();
}

/** Delete all keys, their copy and the log of its restores */
export async function clearAll() {
  await idb('readwrite', (s) => s.clear());
  writeCopy([]);
  void tidy();
  try {
    storage()?.removeItem(RESTORES);
  } catch {
    /* not available */
  }
  changed();
}

async function keyFor(id: string): Promise<string | undefined> {
  const r = await getRec(id);
  return r?.key;
}

/** The saved key itself, for showing it on the key page (it never leaves the vault page) */
export async function revealKey(id: string): Promise<{ ok: true; key: string } | { ok: false; message: string }> {
  const key = await keyFor(id);
  return key ? { ok: true, key } : { ok: false, message: t('store.noKey', { name: label(id) }) };
}

// ---- Sending with keys attached ----
/**
 * What a segment of an allowed path is made of: the letters, digits and `-._~:` the API paths and their parameters
 * (ids, model names) use, and nothing a server might decode again or read apart: no `%` (so no encoded, or doubly
 * encoded, `.`, `/` or `\`), no `;` (parameters some servers cut off), no `\`
 */
const SEGMENT = /^[A-Za-z0-9._~:-]+$/;
const DOTS = /^\.+$/;

/** Whether one path segment fits a pattern segment, where `*` stands for one parameter (without `:`, not only dots) */
function segmentFits(pattern: string, seg: string): boolean {
  const [head, tail] = pattern.split('*');
  if (head === undefined || tail === undefined) return seg === pattern;
  const param = seg.slice(head.length, seg.length - tail.length);
  return seg.length > head.length + tail.length && seg.startsWith(head) && seg.endsWith(tail) && !param.includes(':') && !DOTS.test(param);
}

/**
 * Whether a URL's path is one of these patterns (or, with anyPrefix, ends in one), segment by segment as it is sent.
 * A segment outside SEGMENT, a dot segment or an empty one (`//`, a trailing `/`) never matches; the query is not part of it
 */
function pathFits(patterns: string[], pathname: string, anyPrefix = false): boolean {
  const segs = pathname.slice(1).split('/');
  if (!segs.every((seg) => SEGMENT.test(seg) && !DOTS.test(seg))) return false;
  return patterns.some((p) => {
    const ps = p.slice(1).split('/');
    const end = segs.slice(-ps.length);
    return (anyPrefix ? segs.length >= ps.length : segs.length === ps.length) && ps.every((x, i) => end[i] !== undefined && segmentFits(x, end[i]));
  });
}

/** Why this account's key may not be sent to this URL (null when it may) */
export function refusal(id: string, url: string): string | null {
  const a = accountById(id);
  if (!a) return t('common.unsupportedProvider');
  const host = formatList(allowedHosts(id));
  const otherHost = t('store.hostMismatch', { name: a.label, host });
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return otherHost;
  }
  if (a.loopback) {
    // Any port of a loopback host: the address is the user's, set in the app
    if (!isLoopbackUrl(u)) return otherHost;
  } else {
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
    if ((u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) || u.username || u.password || u.host !== a.host) return otherHost;
  }
  return pathFits(a.paths, u.pathname, a.loopback) ? null : t('store.pathMismatch', { name: a.label, host, path: u.pathname });
}

export class KeyError extends Error {
  readonly kind: 'host-mismatch' | 'auth';
  constructor(kind: 'host-mismatch' | 'auth', message: string) {
    super(message);
    this.kind = kind;
  }
}

/**
 * Attaches the key and sends only when the URL is one of the account's API paths on its host.
 * @param candidate key to verify before saving (defaults to the stored key)
 */
export async function keyedFetch(id: string, url: string, init: RequestInit, candidate?: string): Promise<Response> {
  const kh = accountById(id)?.keyHeader;
  const refused = refusal(id, url);
  if (refused || !kh) throw new KeyError('host-mismatch', refused ?? t('common.unsupportedProvider'));
  const key = candidate ?? (await keyFor(id));
  if (!key) throw new KeyError('auth', t('store.noKey', { name: label(id) }));
  const headers = new Headers(init.headers);
  // Drop auth headers coming from the app and attach the key only to this provider's header
  for (const h of ['authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'x-goog-api-key', 'api-key']) headers.delete(h);
  headers.set(kh.name, `${kh.prefix}${key}`);
  return fetch(url, { ...init, headers, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
}
