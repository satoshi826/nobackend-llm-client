import 'fake-indexeddb/auto';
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
