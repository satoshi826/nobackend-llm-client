import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { closeDatabaseCleanly, db } from './schema';

describe('closing the database before a reload', () => {
  it('asks for writes that reach the disk, lets a write under way commit, then refuses new ones', async () => {
    const asked = vi.spyOn(IDBDatabase.prototype, 'transaction');
    await db().settings.put({ key: 'a', value: 1 });
    expect(asked.mock.calls.some((c) => c[1] === 'readwrite' && c[2]?.durability === 'strict')).toBe(true);

    const pending = db().transaction('rw', db().settings, async () => {
      await db().settings.put({ key: 'b', value: 2 });
      await db().settings.put({ key: 'c', value: 3 });
    });
    await Promise.resolve();
    await closeDatabaseCleanly();
    await pending;
    expect(db().isOpen()).toBe(false);
    await expect(db().settings.get('b')).rejects.toThrow();

    // Opened again from outside: both writes are there
    const raw = await new Promise<IDBDatabase>((ok) => {
      const r = indexedDB.open('nobackend-llm-client');
      r.onsuccess = () => ok(r.result);
    });
    const got = await new Promise((ok) => {
      const r = raw.transaction('settings').objectStore('settings').getAll();
      r.onsuccess = () => ok(r.result.map((x: unknown) => (x && typeof x === 'object' && 'key' in x ? x.key : null)));
    });
    expect(got).toEqual(['a', 'b', 'c']);
  });
});
