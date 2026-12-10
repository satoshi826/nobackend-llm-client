// A store that other programs change (a folder on disk) tells the catalog what changed; lists, path checks and
// listeners see it as they see the app's own saves, and a catalog that was reset hears nothing more.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from './schema';
import { atPath, filesIn, folderAt, resetCatalog } from './catalog';
import { createFile, getFile, listFiles, newFile } from './files';
import { onFilesChange } from './changes';
import { nodeOf } from './nodes';
import type { OutsideChange } from '../vfs/store';

const watching = vi.hoisted((): { tell: ((c: OutsideChange) => void) | null } => ({ tell: null }));
vi.mock('./file-store.web', async (load) => {
  const mod = await load<typeof import('./file-store.web')>();
  const { fileStore } = mod;
  return {
    ...mod,
    fileStore: {
      ...fileStore,
      watch(changed: (c: OutsideChange) => void) {
        watching.tell = changed;
        return () => (watching.tell = null);
      }
    }
  };
});

const file = (id: string, path: string, text: string) => newFile({ id, path, origin: { kind: 'upload' }, text, by: 'upload' });

beforeEach(async () => {
  await Promise.all(db().tables.map((t) => t.clear()));
  resetCatalog();
});

describe('changes outside the app', () => {
  it('reach lists, path checks and listeners', async () => {
    await createFile(file('a', 'notes/a.md', 'one'), 'one');
    const heard = vi.fn();
    const stop = onFilesChange(heard);
    const notes = folderAt('notes/')!.id;
    watching.tell!({ put: [nodeOf(file('b', 'notes/b.md', 'two'), notes, 'b.md'), nodeOf({ ...file('a', 'notes/a.md', 'changed'), updatedAt: 5 }, notes, 'a.md')], removed: [] });
    await vi.waitFor(() => expect(heard).toHaveBeenCalled());
    expect(atPath('NOTES/B.md')?.id).toBe('b');
    expect((await getFile('a'))?.updatedAt).toBe(5);

    watching.tell!({ put: [], removed: ['a'] });
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2));
    expect((await listFiles()).map((f) => f.id)).toEqual(['b']);
    stop();
  });

  it('stop being heard once the catalog is reset', async () => {
    await listFiles();
    expect(watching.tell).not.toBeNull();
    resetCatalog();
    expect(watching.tell).toBeNull();
  });
});

describe('a folder’s files', () => {
  it('are those in it and in the folders inside it, whatever the case of its path, most recently changed first', async () => {
    await createFile({ ...file('a', 'notes/a.md', 'one'), updatedAt: 1 }, 'one');
    await createFile({ ...file('b', 'notes/deep/b.md', 'two'), updatedAt: 2 }, 'two');
    await createFile(file('c', 'notes-old/c.md', 'three'), 'three');
    expect(filesIn('NOTES/').map((f) => f.id)).toEqual(['b', 'a']);
    expect(filesIn('none/')).toEqual([]);
  });
});
