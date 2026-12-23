import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isRecord } from '../src/lib/parse';
import { clearAll, lastFour, remove, revealKey, saveKey, status } from './store';

/** localStorage as a browser has it (Node has none) */
function fakeStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear()
  };
}

const deleteVaultDatabase = () =>
  new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('key-vault');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
/** The store as a vault page opened anew loads it */
const freshStore = async () => {
  vi.resetModules();
  return import('./store');
};
const copied = (): { id: string; key: string }[] => {
  const v: unknown = JSON.parse(localStorage.getItem('key-vault:keys') ?? '[]');
  return Array.isArray(v) ? v.flatMap((r: unknown) => (isRecord(r) && typeof r.id === 'string' && typeof r.key === 'string' ? [{ id: r.id, key: r.key }] : [])) : [];
};

beforeEach(() => vi.stubGlobal('localStorage', fakeStorage()));
afterEach(() => vi.unstubAllGlobals());

// tavily does no key check (network) on save, so only the store's behaviour is exercised
describe('key vault store', () => {
  it('stores a key as it is, shows it on the key page, and deletes every key', async () => {
    await clearAll();
    expect((await revealKey('tavily')).ok).toBe(false);
    expect((await saveKey('tavily', ' tvly-1 ')).ok).toBe(true);
    expect(await status('tavily')).toEqual({ present: true });
    expect(await lastFour('tavily')).toBe('vly-1'.slice(-4));
    expect(await revealKey('tavily')).toEqual({ ok: true, key: 'tvly-1' });
    await clearAll();
    expect((await status('tavily')).present).toBe(false);
  });

  it('keeps a copy of the keys in localStorage, in step with saves, deletes and deleting all', async () => {
    await clearAll();
    await saveKey('tavily', 'tvly-1');
    // The key check on save answers yes
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{}')));
    await saveKey('openai', 'sk-1');
    expect(copied().map((r) => [r.id, r.key])).toEqual([
      ['openai', 'sk-1'],
      ['tavily', 'tvly-1']
    ]);
    await remove('openai');
    expect(copied().map((r) => r.id)).toEqual(['tavily']);
    await clearAll();
    expect(localStorage.getItem('key-vault:keys')).toBeNull();
  });

  it('brings the keys back from the copy when IndexedDB is found empty, logs it, and fills an empty copy from IndexedDB', async () => {
    await clearAll();
    await saveKey('tavily', 'tvly-1');
    await deleteVaultDatabase();
    let store = await freshStore();
    expect(await store.revealKey('tavily')).toEqual({ ok: true, key: 'tvly-1' });
    const m = await store.statusMessage();
    expect(m).toMatchObject({ type: 'status', providers: { tavily: { present: true } }, restored: { keys: 1 } });

    localStorage.removeItem('key-vault:keys');
    store = await freshStore();
    expect(await store.status('tavily')).toEqual({ present: true });
    expect(copied().map((r) => r.key)).toEqual(['tvly-1']);
    await store.clearAll();
  });

  it('tells no restore when none was made', async () => {
    const store = await freshStore();
    await store.clearAll();
    expect(await store.statusMessage()).not.toHaveProperty('restored');
  });
});

describe('keys moved to a storage bucket while another tab holds the default storage’s', () => {
  const site = () => indexedDB;
  const opened = (idb: IDBFactory) =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open('key-vault');
      req.onupgradeneeded = () => req.result.createObjectStore('secrets', { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const holds = async (idb: IDBFactory) => {
    const db = await opened(idb);
    const rows: unknown[] = [];
    for (const store of db.objectStoreNames)
      rows.push(
        ...(await new Promise<unknown[]>((resolve) => {
          const req = db.transaction(store).objectStore(store).getAll();
          req.onsuccess = () => resolve(req.result);
        }))
      );
    db.close();
    return JSON.stringify(rows);
  };
  const buckets = new Map<string, { indexedDB: IDBFactory; persisted: () => Promise<boolean> }>();
  let persisted = true;
  beforeEach(() => {
    buckets.clear();
    persisted = true;
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('navigator', {
      storage: { persisted: async () => persisted, persist: async () => true, estimate: async () => ({ usage: 1, quota: 100 }) },
      storageBuckets: {
        keys: async () => [...buckets.keys()],
        open: async (name: string) => {
          const b = buckets.get(name) ?? { indexedDB: new IDBFactory(), persisted: async () => true };
          buckets.set(name, b);
          return b;
        },
        delete: async (name: string) => void buckets.delete(name)
      }
    });
  });
  // What a store still does after it opened runs on this test's storage, not the next one's
  afterEach(() => new Promise((r) => setTimeout(r, 50)));

  it('moves them only as the app starts: a page opened beside one that has them open leaves them there', async () => {
    persisted = false;
    const sending = await freshStore();
    await sending.openAtStart();
    await sending.saveKey('tavily', 'SECRET');
    // The leave to persist comes while the app is open
    persisted = true;
    const settings = await freshStore();
    expect(await settings.status('tavily')).toEqual({ present: true });
    await settings.saveKey('tavily', 'OTHER');
    expect([...buckets.keys()]).toEqual([]);
    expect(await sending.revealKey('tavily')).toEqual({ ok: true, key: 'OTHER' });
    const next = await freshStore();
    await next.openAtStart();
    expect(await next.revealKey('tavily')).toEqual({ ok: true, key: 'OTHER' });
    expect([...buckets.keys()]).toEqual(['key-vault']);
  });

  it.each(['one by one', 'all at once'])('leaves none of those deleted anywhere: %s', async (how) => {
    const held = await opened(site());
    held.transaction('secrets', 'readwrite').objectStore('secrets').put({ id: 'tavily', key: 'SECRET', createdAt: 1 });

    let store = await freshStore();
    await store.openAtStart();
    expect(await store.status('tavily')).toEqual({ present: true });
    if (how === 'all at once') await store.clearAll();
    else await store.remove('tavily');
    expect(await store.status('tavily')).toEqual({ present: false });
    expect(await holds(site())).not.toContain('SECRET');
    // Written there after the move, by the older vault in that tab: removed once a key is deleted here
    held.transaction('secrets', 'readwrite').objectStore('secrets').put({ id: 'tavily', key: 'SECRET', createdAt: 1 });
    await store.remove('tavily');
    await vi.waitFor(async () => expect(await holds(site())).not.toContain('SECRET'));
    for (let i = 0; i < 2; i++) {
      store = await freshStore();
      await store.openAtStart();
      expect(await store.status('tavily')).toEqual({ present: false });
      // The browser removes the bucket
      buckets.clear();
    }
    held.close();
  });
});
