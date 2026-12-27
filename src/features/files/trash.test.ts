import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { createFile, getFile, listFiles, newFile, readText, readVersion, setText, storeBytes } from '../../lib/db/files';
import { exportBackup, importBackup } from '../../lib/db/export';
import { storedFileIds } from '../../lib/db/contents';
import * as stored from '../../lib/db/trash';
import { filesVersion } from '../../state/stored';
import * as repo from '../../lib/db/repo';
import type { MessageRecord } from '../../lib/db/schema';
import { fieldsOf, listOf } from '../../lib/parse';
import { deleteFiles } from './state/screen/manage';
import { deleteForGood, emptyTrash, refreshTrash, restoreTrashed, trashList } from './state/trash';

const { expiredTrash, listTrash, TRASH_DAYS } = stored;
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

/** The files the Files tab lists as recently deleted */
const listed = () => trashList.value?.map((e) => e.id);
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

  it('gives a file back as it was deleted, not as an older backup has it, when that backup is imported', async () => {
    await createFile(newFile({ id: 'worked-on', path: 'plan.md', origin: { kind: 'made' }, text: 'in the backup', by: 'user' }), 'in the backup');
    const backup = await exportBackup();
    await setText('worked-on', 'since then', 'user');
    await deleteFiles(['worked-on']);
    expect(await importBackup(backup)).toMatchObject({ tables: { files: 1 } });
    const back = (await getFile('worked-on'))!;
    expect(await readText('worked-on')).toBe('since then');
    expect(await readVersion('worked-on', back.previous!.at)).toBe('in the backup');
    expect(await listTrash()).toEqual([]);
    await deleteFiles(['worked-on']);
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

  it('lists a file deleted while the trash is read for the first time', async () => {
    await createFile(newFile({ id: 'meanwhile', path: 'meanwhile.md', origin: { kind: 'made' }, text: 'x', by: 'user' }), 'x');
    trashList.value = null;
    vi.spyOn(stored, 'listTrash').mockImplementationOnce(async () => {
      const read = await listTrash();
      const told = filesVersion.value;
      await deleteFiles(['meanwhile']);
      await vi.waitFor(() => expect(filesVersion.value).toBeGreaterThan(told));
      return read;
    });
    await refreshTrash();
    await vi.waitFor(() => expect(listed()).toEqual(['meanwhile']));
    await emptyTrash();
  });

  it('follows a long write whose every frame changes the files, with one read at a time, however slow', async () => {
    await refreshTrash();
    let [reading, most, reads] = [0, 0, 0];
    const slow = vi.spyOn(stored, 'listTrash').mockImplementation(async () => {
      most = Math.max(most, ++reading);
      const at = ++reads;
      await new Promise((r) => setTimeout(r, 25));
      reading--;
      return [{ id: `read ${at}`, path: 'x.md', at, kind: 'text', bytes: 1 }];
    });
    let shown = 0;
    const stop = trashList.subscribe(() => void shown++);
    shown = 0;
    let answered = false;
    for (let frame = 0; frame < 60; frame++) {
      filesVersion.value++;
      if (frame === 20) void refreshTrash().then(() => (answered = true));
      await new Promise((r) => setTimeout(r, 5));
    }
    const during = { most, shown: shown > 3, answered };
    const begun = reads;
    await vi.waitFor(() => expect([reading, listed()]).toEqual([0, [`read ${reads}`]]));
    await new Promise((r) => setTimeout(r, 60));
    stop();
    slow.mockRestore();
    expect(during).toEqual({ most: 1, shown: true, answered: true });
    // One more after the last change, and what it read is shown
    expect(reads - begun).toBeLessThanOrEqual(1);
    expect(listed()).toEqual([`read ${reads}`]);
    await refreshTrash();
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
    expect(listed()).toEqual(['late']);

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
