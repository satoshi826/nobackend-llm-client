// The file store of the browser's database: files and folders as nodes in the nodes table, contents in fileData
// (contents.ts), both encrypted with a passphrase (sealed.ts). Nothing changes them outside the app. A commit is one
// transaction. A file put in the trash leaves the nodes for the trash table (trash.ts), its contents staying as they
// are. A folder's store (folder-store.ts) keeps its nodes and the contents other than the current one here.
import { db, type StoredRow } from './schema';
import { currentDataKey, seal, unseal } from './sealed';
import { contentRows, readContent, readCurrentTexts, resealContents } from './contents';
import { Tree } from '../vfs/tree';
import type { Store } from '../vfs/store';
import type { FileNode } from '../vfs/types';

export const dbStore: Store = {
  async list() {
    // Opened together (decrypting is cheap)
    return Promise.all((await db().nodes.toArray()).map((r) => unseal(r)));
  },
  read: readContent,
  readTexts: readCurrentTexts,
  async commit(ops) {
    // Encrypted first: a transaction ends as soon as it waits on anything but the database
    const key = currentDataKey();
    type Step = { node: StoredRow<'nodes'>; rows: StoredRow<'fileData'>[] } | { ids: string[] } | { trashed: StoredRow<'trash'>[] };
    const steps = await Promise.all(
      ops.map(async (op): Promise<Step> => {
        if (op.op === 'put') return { node: await seal('nodes', op.node, key), rows: await contentRows(op.node.id, op.contents ?? {}, key) };
        if (op.op === 'remove') return { ids: op.ids };
        return { trashed: await Promise.all(op.files.map((f) => seal('trash', { id: f.node.id, at: f.at, path: f.path, node: f.node }, key))) };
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
  caps: { atomic: true, emptyDirs: true },
  async reseal(from, to, onProgress) {
    const rows = await db().nodes.toArray();
    let done = 0;
    for (const raw of rows) {
      const rec = await seal('nodes', await unseal(raw, from), to);
      await resealContents(raw.id, from, to, () => db().nodes.put(rec));
      onProgress?.(++done, rows.length);
    }
  }
};

/** The files with their paths, as the database keeps them */
export async function storedFiles(): Promise<{ node: FileNode; path: string }[]> {
  const nodes = await dbStore.list();
  const tree = new Tree();
  tree.put(nodes);
  return nodes.filter((n): n is FileNode => n.kind === 'file').map((node) => ({ node, path: tree.pathOf(node.id) }));
}
