import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { exportBackup } from '../lib/db/export';
import { readBytes, storeBytes } from '../lib/db/files';
import { resetCatalog } from '../lib/db/catalog';
import { db } from '../lib/db/schema';
import { importFromFile } from './data';

const chat = () => db().conversations.put({ id: 'c1', title: 'a chat', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'venice', modelId: 'm', pinned: 0, tags: [] });

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
});

describe('importing a backup', () => {
  it('brings back a zip backup with its images', async () => {
    await chat();
    await storeBytes({ id: 'i1', mime: 'image/png', origin: { kind: 'made' }, conversationId: 'c1', name: 'cat.png' }, new Blob(['png bytes'], { type: 'image/png' }), false);
    const backup = await exportBackup(true);
    expect(backup.type).toBe('application/zip');
    await Promise.all(db().tables.map((t) => t.clear()));
    resetCatalog();
    const r = await importFromFile(new File([backup], 'b.zip'));
    expect(r).toMatchObject({ conversations: 1, tables: { files: 1 } });
    expect((await db().conversations.get('c1'))?.title).toBe('a chat');
    expect(await (await readBytes('i1'))?.text()).toBe('png bytes');
  });

});

describe('backups the browser cannot hold', () => {
  it('says the backup is too large instead of showing the engine\'s error', async () => {
    class Huge extends File {
      override text(): Promise<string> {
        throw new RangeError('Invalid string length');
      }
    }
    await expect(importFromFile(new Huge(['{"format":"nobackend-llm-client/export"}'], 'backup.json'))).rejects.toThrow(/大きすぎて/);
  });
});
