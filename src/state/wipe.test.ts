// Deleting all data where the browser's storage, or the key vault, does not delete the API keys: the app says so once it has started again
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fake, fakeStorage } from '../test-fakes';

const vault = { vaultIsolated: false, vault: { clearAll: vi.fn(async () => {}) } };
vi.mock('../lib/vault/client', () => vault);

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

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('localStorage', fakeStorage());
  vi.stubGlobal('sessionStorage', fakeStorage());
  vi.stubGlobal('location', { origin: 'http://localhost', reload: vi.fn() });
  vault.vaultIsolated = false;
  vault.vault.clearAll.mockResolvedValue(undefined);
  await keys('readwrite', (s) => s.put({ id: 'venice', key: 'secret', createdAt: 1 }));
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
  [
    'without a word',
    () => {
      const req = fake<IDBOpenDBRequest>({});
      queueMicrotask(() => void req.onerror?.(new Event('error')));
      return req;
    }
  ],
  [
    'by an error',
    () => {
      throw new DOMException('refused', 'UnknownError');
    }
  ]
])('says that the keys are left where the browser refuses to delete them %s', async (_, refuse) => {
  vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(() => {
    throw new DOMException('refused', 'UnknownError');
  });
  const remove = indexedDB.deleteDatabase.bind(indexedDB);
  vi.spyOn(indexedDB, 'deleteDatabase').mockImplementation((name) => (name === DB ? refuse() : remove(name)));
  const said = await wipe();
  expect(await keys('readonly', (s) => s.count())).toBe(1);
  expect(said?.title).toBe('API キーを削除できませんでした');
});

it.each([
  ['cannot delete them', () => Promise.reject(new Error('refused'))],
  ['does not answer', () => new Promise<void>(() => {})]
])('says so where a vault on another origin %s', async (_, clearAll) => {
  vault.vaultIsolated = true;
  vault.vault.clearAll.mockImplementation(clearAll);
  expect((await wipe())?.title).toBe('API キーを削除できませんでした');
});
