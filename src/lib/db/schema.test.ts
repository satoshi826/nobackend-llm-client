import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import { db, onDatabaseReplaced, setDatabaseName } from './schema';

describe('another tab upgrading the database', () => {
  it('makes this tab close it for good and say so, instead of opening it again with the old code', async () => {
    setDatabaseName('replaced-test');
    await db().open();
    let told = 0;
    onDatabaseReplaced(() => told++);
    // A newer version of the app in another tab
    const newer = new Dexie('replaced-test');
    newer.version(db().verno + 1).stores({ conversations: 'id' });
    await newer.open();
    expect(told).toBe(1);
    await expect(db().conversations.toArray()).rejects.toThrow();
    newer.close();
  });
});
