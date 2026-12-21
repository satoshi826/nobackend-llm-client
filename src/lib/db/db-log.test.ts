import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { appendLog, dbEventOf, readLog, upgradeOf, watchedIndexedDB } from './db-log';

beforeEach(() => {
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
});

const events = (name: string) => readLog(name, 'events').map(dbEventOf);

describe('database events', () => {
  it('notes the open that makes a database, the one that upgrades it, and a delete', async () => {
    const a = new Dexie('log-a', { indexedDB: watchedIndexedDB() });
    a.version(1).stores({ t: 'id' });
    await a.open();
    a.close();
    const b = new Dexie('log-a', { indexedDB: watchedIndexedDB() });
    b.version(2).stores({ t: 'id', u: 'id' });
    await b.open();
    await b.delete();
    expect(events('log-a')).toEqual([
      expect.objectContaining({ kind: 'created', by: 'dexie', from: 0, to: 10 }),
      expect.objectContaining({ kind: 'upgraded', from: 10, to: 20 }),
      expect.objectContaining({ kind: 'deleted' })
    ]);
  });

  it('reads Chrome’s data loss from the upgrade event, and leaves "none" out', () => {
    const e = (f: object) => Object.assign(new Event('upgradeneeded'), f);
    expect(upgradeOf(e({ oldVersion: 0, newVersion: 200, dataLoss: 'total', dataLossMessage: 'corrupted' }))).toEqual({ kind: 'created', from: 0, to: 200, dataLoss: 'total', message: 'corrupted' });
    expect(upgradeOf(e({ oldVersion: 0, newVersion: 200, dataLoss: 'none' }))).toEqual({ kind: 'created', from: 0, to: 200 });
  });

  it('keeps the newest entries, and drops what does not parse', () => {
    for (let i = 0; i < 25; i++) appendLog('log-b', 'events', { at: i, kind: 'closed', by: 'dexie', where: 'page', build: 'x' });
    const kept = events('log-b');
    expect(kept).toHaveLength(20);
    expect(kept[0]?.at).toBe(5);
    expect(dbEventOf({ at: 1, kind: 'gone', by: 'dexie', where: 'page' })).toBeNull();
  });
});
