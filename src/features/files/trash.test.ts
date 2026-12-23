import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createFile, getFile, listFiles, newFile, readText, readVersion, setText, storeBytes } from '../../lib/db/files';
import { exportBackup } from '../../lib/db/export';
import { storedFileIds } from '../../lib/db/contents';
import { expiredTrash, listTrash, TRASH_DAYS } from '../../lib/db/trash';
import * as repo from '../../lib/db/repo';
import type { MessageRecord } from '../../lib/db/schema';
import { fieldsOf, listOf } from '../../lib/parse';
import { deleteFiles } from './state/screen/manage';
import { deleteForGood, emptyTrash, refreshTrash, restoreTrashed, trashList } from './state/trash';

const DAY = 86_400_000;

/** An answer of conversation `conv` that shows the image `fileId` */
const answer = (id: string, conv: string, fileId: string): MessageRecord => ({
  id,
  conversationId: conv,
  parentId: null,
  role: 'assistant',
  parts: [{ type: 'file', fileId, name: 'a.png', mimeType: 'image/png' }],
  createdAt: 1,
  status: 'done'
});

const shows = async (conv: string, fileId: string) => (await repo.listMessages(conv)).some((m) => m.parts.some((p) => p.type === 'file' && p.fileId === fileId));

describe('the trash', () => {
  it('keeps a deleted file out of the files and backups, and restores it with its id, its versions and the answer that shows it', async () => {
    const img = await storeBytes({ id: 'pic', mime: 'image/png', origin: { kind: 'made' }, conversationId: 'c1', messageId: 'm1', folder: 'trip/', name: 'a.png' }, new Blob([new Uint8Array([137, 80])], { type: 'image/png' }), false);
    await repo.putMessage(answer('m1', 'c1', img.id));
    await createFile(newFile({ id: 'note', path: 'trip/notes.md', origin: { kind: 'made' }, text: 'one', by: 'model' }), 'one');
    await setText('note', 'two', 'user');

    await deleteFiles(['pic', 'note']);
    expect((await listFiles()).map((f) => f.id)).not.toContain('pic');
    expect((await listTrash()).map((e) => [e.id, e.path])).toEqual(expect.arrayContaining([['pic', 'trip/a.png'], ['note', 'trip/notes.md']]));
    // Kept, with the answer that shows it, until it is purged; not in a backup
    expect(await storedFileIds()).toEqual(expect.arrayContaining(['pic', 'note']));
    expect(await shows('c1', 'pic')).toBe(true);
    const dump: unknown = JSON.parse(await (await exportBackup()).text());
    expect(listOf(fieldsOf(dump).files).map((x) => fieldsOf(x).id)).not.toContain('note');

    const back = await restoreTrashed(['pic', 'note']);
    expect(back.map((f) => [f.id, f.path])).toEqual([['pic', 'trip/a.png'], ['note', 'trip/notes.md']]);
    expect(await readText('note')).toBe('two');
    expect(await readVersion('note', back[1]!.previous!.at)).toBe('one');
    expect(await shows('c1', 'pic')).toBe(true);
    expect(await listTrash()).toEqual([]);
    await deleteFiles(['pic', 'note']);
    await emptyTrash();
  });

  it('restores next to a file that took its path since, and makes its folder again', async () => {
    await createFile(newFile({ id: 'old', path: 'gone/x.md', origin: { kind: 'made' }, text: 'old', by: 'model' }), 'old');
    await deleteFiles(['old']);
    expect((await listFiles()).some((f) => f.path.startsWith('gone/'))).toBe(false);
    await createFile(newFile({ id: 'new', path: 'gone/x.md', origin: { kind: 'made' }, text: 'new', by: 'model' }), 'new');
    const [f] = await restoreTrashed(['old']);
    expect(f?.path).toBe('gone/x (2).md');
    expect(await readText('old')).toBe('old');
    expect((await getFile('new'))?.path).toBe('gone/x.md');
    await deleteFiles(['old', 'new']);
    await emptyTrash();
  });

  it(`purges a file after ${TRASH_DAYS} days, or at once when asked: its contents go, and the answer that showed it keeps an empty slot`, async () => {
    await storeBytes({ id: 'late', mime: 'image/png', origin: { kind: 'made' }, conversationId: 'c2', messageId: 'm2', name: 'late.png' }, new Blob([new Uint8Array([137, 80])], { type: 'image/png' }), false);
    await repo.putMessage(answer('m2', 'c2', 'late'));
    await createFile(newFile({ id: 'now', path: 'now.md', origin: { kind: 'made' }, text: 'x', by: 'model' }), 'x');
    await deleteFiles(['late', 'now']);
    expect(await expiredTrash(Date.now() + (TRASH_DAYS - 1) * DAY)).toEqual([]);
    expect(await expiredTrash(Date.now() + (TRASH_DAYS + 1) * DAY)).toEqual(['late', 'now']);

    await deleteForGood(['now']);
    expect(await storedFileIds()).not.toContain('now');
    expect(trashList.value?.map((e) => e.id)).toEqual(['late']);

    const realNow = Date.now;
    Date.now = () => realNow() + (TRASH_DAYS + 1) * DAY;
    try {
      await refreshTrash();
    } finally {
      Date.now = realNow;
    }
    expect(trashList.value).toEqual([]);
    expect(await storedFileIds()).not.toContain('late');
    expect(await shows('c2', 'late')).toBe(false);
  });
});
