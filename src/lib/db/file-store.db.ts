// The file store of the browser's database: files and folders as nodes in the nodes table, contents in fileData
// (contents.ts). Nothing changes them outside the app. A commit is one
// transaction. A file put in the trash leaves the nodes for the trash table (trash.ts), its contents staying as they
// are. A folder's store (folder-store.ts) keeps its nodes and the contents other than the current one here.
import { db, type FileData, type NodeRecord, type TrashRecord } from './schema';
import { contentRows, readContent, readCurrentTexts } from './contents';
import { Tree } from '../vfs/tree';
import type { Store } from '../vfs/store';
import type { FileNode } from '../vfs/types';

export const dbStore: Store = {
  list: () => db().nodes.toArray(),
  read: readContent,
  readTexts: readCurrentTexts,
  async commit(ops) {
    // Contents read first: a transaction ends as soon as it waits on anything but the database
    type Step = { node: NodeRecord; rows: FileData[] } | { ids: string[] } | { trashed: TrashRecord[] };
    const steps = await Promise.all(
      ops.map(async (op): Promise<Step> => {
        if (op.op === 'put') return { node: op.node, rows: await contentRows(op.node.id, op.contents ?? {}) };
        if (op.op === 'remove') return { ids: op.ids };
        return { trashed: op.files.map((f) => ({ id: f.node.id, at: f.at, path: f.path, node: f.node })) };
      })
    );
    await db().transaction('rw', db().nodes, db().fileData, db().trash, async () => {
      for (const s of steps) {
        if ('ids' in s) {
          await db().nodes.bulkDelete(s.ids);
          await db().fileData.where('fileId').anyOf(s.ids).delete();
        } else if ('trashed' in s) {
          await db().nodes.bulkDelete(s.trashed.map((r) => r.id));
          await db().trash.bulkPut(s.trashed);
        } else {
          if (s.rows.length) await db().fileData.bulkPut(s.rows);
          await db().nodes.put(s.node);
        }
      }
    });
  },
  watch: () => () => {},
  caps: { atomic: true, emptyDirs: true }
};

/** The files with their paths, as the database keeps them */
export async function storedFiles(): Promise<{ node: FileNode; path: string }[]> {
  const nodes = await dbStore.list();
  const tree = new Tree();
  tree.put(nodes);
  return nodes.filter((n): n is FileNode => n.kind === 'file').map((node) => ({ node, path: tree.pathOf(node.id) }));
}
