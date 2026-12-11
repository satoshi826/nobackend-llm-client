import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { storageBreakdown } from './storage-usage';
import { approxBytes, db } from './schema';
import { seal } from './sealed';
import { createFile, newFile } from './files';

describe('storage breakdown', () => {
  it('counts binary data as is and characters by the bytes they take', () => {
    expect(approxBytes('abc')).toBe(3);
    expect(approxBytes('あい')).toBe(4);
    expect(approxBytes(new Uint8Array(10))).toBe(10);
    expect(approxBytes({ a: 'xy', b: [1] })).toBe(1 + 2 + 1 + 1 + 8);
  });

  it('adds up each kind of data from its tables', async () => {
    await db().conversations.put(await seal('conversations', { id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'p', modelId: 'm', pinned: 0, tags: [] }));
    await db().messages.put(await seal('messages', { id: 'm', conversationId: 'c', parentId: null, role: 'user', parts: [{ type: 'text', text: 'x'.repeat(1000) }], createdAt: 1, status: 'done' }));
    // A file's text lives in fileData (the record itself holds only a preview)
    await db().fileData.put(await seal('fileData', { id: 'f:current', fileId: 'f', text: 'y'.repeat(500) }));
    const b = await storageBreakdown();
    expect(b.conversations.count).toBe(1);
    expect(b.conversations.bytes).toBeGreaterThan(1000);
    // A row whose file is not known (no record) is counted with the other files
    expect(b.others).toMatchObject({ count: 0 });
    expect(b.others.bytes).toBeGreaterThan(500);
    expect(b.texts).toEqual({ count: 0, bytes: 0 });
    expect(b.images).toEqual({ count: 0, bytes: 0 });
    expect(b.videos).toEqual({ count: 0, bytes: 0 });
  });

  it('counts each file by its kind, and no folder', async () => {
    await createFile(newFile({ id: 't', path: 'notes/a.md', origin: { kind: 'made' }, text: 'hello', by: 'model' }), 'hello');
    const b = await storageBreakdown();
    expect(b.texts.count).toBe(1);
    expect(b.texts.bytes).toBeGreaterThan(5);
  });
});
