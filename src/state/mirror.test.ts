import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../lib/db/schema';
import { readStored, writeStored } from '../lib/db/mirror';
import { checkStoredData, closeLoss, loss, storedDataInfo } from './mirror';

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

beforeEach(() => vi.stubGlobal('localStorage', fakeStorage()));

describe('the loss history', () => {
  it('records each start, and a loss with what was stored, the run before and the database events; declining the copy keeps it', async () => {
    await checkStoredData();
    let info = storedDataInfo();
    expect(info.starts).toHaveLength(1);
    expect(info.events.map((e) => [e.kind, e.by])).toEqual([['created', 'check']]);
    expect(info.losses).toEqual([]);

    // Dexie makes the database: noted too
    await db().open();
    expect(storedDataInfo().events.map((e) => [e.kind, e.by])).toEqual([
      ['created', 'check'],
      ['created', 'dexie']
    ]);

    writeStored('marker', { conversations: 20, messages: 300, skills: 2, files: 4, at: 1000 });
    await checkStoredData();
    info = storedDataInfo();
    expect(info.starts).toHaveLength(2);
    expect(info.losses).toMatchObject([
      { before: { conversations: 20, messages: 300, skills: 2, files: 4 }, markerAt: 1000, lastRun: info.starts[0], build: { version: 'dev', commit: 'dev' }, anew: false }
    ]);
    expect(loss.value).not.toBeNull();

    closeLoss();
    expect(readStored('lost')).toBeNull();
    expect(storedDataInfo().losses).toHaveLength(1);
  });

  it('keeps the newest starts only', async () => {
    for (let i = 0; i < 12; i++) await checkStoredData();
    expect(storedDataInfo().starts).toHaveLength(10);
  });
});
