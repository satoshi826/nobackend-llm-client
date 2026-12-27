// Deleting all data where the browser's storage, or the key vault, does not delete some of it: the rest goes, and the app
// says so once it has started again
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppDB } from '../lib/db/schema';
import { fake, fakeStorage } from '../test-fakes';

const vault = { vaultIsolated: false, vault: { clearAll: vi.fn(async () => {}) } };
vi.mock('../lib/vault/client', () => vault);
/** The fetch page's origin, and what comes of asking it there to forget what it keeps */
const fetchPage = { origin: '', forget: vi.fn(async () => {}) };
vi.mock('../lib/fetcher/config', () => ({ get FETCH_ORIGIN() { return fetchPage.origin; } }));
vi.mock('../lib/fetcher/forget', () => ({ forgetOnFetchPage: () => fetchPage.forget() }));

const KEYS_LEFT = 'API キーを削除できませんでした';
const DATA_LEFT = '一部のデータを削除できませんでした';
const APP = 'nobackend-llm-client';
const DB = 'key-vault';
/** The key vault's database, as one on the app's origin has it, with a key */
const keys = (mode: IDBTransactionMode, ask: (s: IDBObjectStore) => IDBRequest) =>
  new Promise<unknown>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('secrets', { keyPath: 'id' });
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction('secrets', mode);
      const asked = ask(tx.objectStore('secrets'));
      tx.oncomplete = () => (req.result.close(), resolve(asked.result));
    };
  });

/** Asks the app's own table of conversations, in a page of its own */
async function conversations<T>(ask: (table: AppDB['conversations']) => PromiseLike<T>): Promise<T> {
  vi.resetModules();
  const { db } = await import('../lib/db/schema');
  const v = await ask(db().conversations);
  db().close();
  vi.resetModules();
  return v;
}
/** The browser neither empties nor deletes these databases; delete: how it refuses that */
function refuse(names: string[], refusal: () => IDBOpenDBRequest = fails) {
  const { clear } = IDBObjectStore.prototype;
  vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(function (this: IDBObjectStore) {
    if (names.includes(this.transaction.db.name)) throw new DOMException('refused', 'UnknownError');
    return clear.call(this);
  });
  const remove = indexedDB.deleteDatabase.bind(indexedDB);
  vi.spyOn(indexedDB, 'deleteDatabase').mockImplementation((name) => (names.includes(name) ? refusal() : remove(name)));
}
const fails = () => {
  const req = fake<IDBOpenDBRequest>({});
  queueMicrotask(() => void req.onerror?.(new Event('error')));
  return req;
};
const throws = () => {
  throw new DOMException('refused', 'UnknownError');
};

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('localStorage', fakeStorage());
  vi.stubGlobal('sessionStorage', fakeStorage());
  vi.stubGlobal('location', { origin: 'http://localhost', reload: vi.fn() });
  fetchPage.origin = location.origin;
  fetchPage.forget.mockReset().mockResolvedValue(undefined);
  vault.vaultIsolated = false;
  vault.vault.clearAll.mockResolvedValue(undefined);
  vi.stubGlobal('caches', { delete: async () => true });
  await keys('readwrite', (s) => s.put({ id: 'venice', key: 'secret', createdAt: 1 }));
  await conversations((c) => c.put({ id: 'c1', title: 'a chat', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'venice', modelId: 'm', pinned: 0, tags: [] }));
});
afterEach(() => void vi.restoreAllMocks());

/** Deletes everything; what the app then says */
async function wipe() {
  const { wipeEverything } = await import('./data');
  await wipeEverything();
  expect(location.reload).toHaveBeenCalledTimes(1);
  // As after the reload
  vi.resetModules();
  return (await import('./tell')).told.value;
}

it('says nothing once the keys are gone', async () => {
  expect(await wipe()).toBeNull();
  expect(await keys('readonly', (s) => s.count())).toBe(0);
});

it("takes a vault's keys on its own origin away itself, where the vault does not", async () => {
  vault.vault.clearAll.mockRejectedValue(new Error('no answer'));
  expect(await wipe()).toBeNull();
  expect(await keys('readonly', (s) => s.count())).toBe(0);
});

it.each([
  ['without a word', fails],
  ['by an error', throws]
])('says that the keys are left where the browser refuses to delete them %s', async (_, refusal) => {
  refuse([DB], refusal);
  const said = await wipe();
  expect(await keys('readonly', (s) => s.count())).toBe(1);
  expect(await conversations((c) => c.count())).toBe(0);
  expect(said?.title).toBe(KEYS_LEFT);
});

it.each([
  ['without a word', fails],
  ['by an error', throws]
])('says that data is left where the browser refuses to delete it %s, the keys gone', async (_, refusal) => {
  refuse([APP], refusal);
  const said = await wipe();
  expect(await conversations((c) => c.count())).toBe(1);
  expect(await keys('readonly', (s) => s.count())).toBe(0);
  expect(said?.title).toBe(DATA_LEFT);
});

it('says it once where both are left', async () => {
  refuse([APP, DB]);
  expect((await wipe())?.title).toBe(DATA_LEFT);
});

it('deletes what another app shared and was not taken yet, and says so where it cannot', async () => {
  const remove = vi.fn<(name: string) => Promise<boolean>>().mockResolvedValue(true);
  vi.stubGlobal('caches', { delete: remove });
  expect(await wipe()).toBeNull();
  expect(remove.mock.calls).toContainEqual(['shared-v1']);
  vi.stubGlobal('location', { origin: 'http://localhost', reload: vi.fn() });
  remove.mockImplementation((name) => (name === 'shared-v1' ? Promise.reject(new Error('refused')) : Promise.resolve(true)));
  expect((await wipe())?.title).toBe(DATA_LEFT);
});

it("deletes what the fetch page keeps on the app's origin, its Jina Reader key too", async () => {
  localStorage.setItem('nbl-fetch-jina-key', 'secret');
  localStorage.setItem('nbl-fetch-allowed-hosts', '["example.com"]');
  expect(await wipe()).toBeNull();
  expect([localStorage.getItem('nbl-fetch-jina-key'), localStorage.getItem('nbl-fetch-allowed-hosts')]).toEqual([null, null]);
  expect(fetchPage.forget).not.toHaveBeenCalled();
});

it('has a fetch page on another origin forget its own, and says so where it does not', async () => {
  fetchPage.origin = 'https://fetch.test';
  expect(await wipe()).toBeNull();
  expect(fetchPage.forget).toHaveBeenCalledTimes(1);
  vi.stubGlobal('location', { origin: 'http://localhost', reload: vi.fn() });
  fetchPage.forget.mockRejectedValue(new Error('no answer'));
  expect((await wipe())?.title).toBe(DATA_LEFT);
});

it.each([
  ['cannot delete them', () => Promise.reject(new Error('refused'))],
  ['does not answer', () => new Promise<void>(() => {})]
])('says so where a vault on another origin %s', async (_, clearAll) => {
  vault.vaultIsolated = true;
  vault.vault.clearAll.mockImplementation(clearAll);
  expect((await wipe())?.title).toBe(KEYS_LEFT);
});

it('keeps the notice of old keys on this origin where the browser refuses to delete them', async () => {
  vault.vaultIsolated = true;
  refuse([DB]);
  const { checkLeftoverLocalKeys, clearLeftoverLocalKeys, leftoverLocalKeys } = await import('./keys');
  await checkLeftoverLocalKeys();
  expect(await clearLeftoverLocalKeys()).toBe(false);
  expect(leftoverLocalKeys.value).toBe(true);
  vi.restoreAllMocks();
  expect(await clearLeftoverLocalKeys()).toBe(true);
  expect(leftoverLocalKeys.value).toBe(false);
});
