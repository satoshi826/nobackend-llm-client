// The file store of the browser's database: files and folders as nodes in the nodes table, contents in fileData
// (contents.ts), both encrypted with a passphrase (sealed.ts). Nothing changes them outside the app. A commit is one
// transaction. A folder's store (folder-store.ts) keeps its nodes and the contents other than the current one here.
import { db, type StoredRow } from './schema';
import { currentDataKey, seal, unseal } from './sealed';
import { contentRows, readContent, readCurrentTexts, resealContents } from './contents';
import type { Store } from '../vfs/store';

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
    const steps = await Promise.all(
      ops.map(async (op): Promise<{ node: StoredRow<'nodes'>; rows: StoredRow<'fileData'>[] } | { ids: string[] }> =>
        op.op === 'put' ? { node: await seal('nodes', op.node, key), rows: await contentRows(op.node.id, op.contents ?? {}, key) } : { ids: op.ids }
      )
    );
    await db().transaction('rw', db().nodes, db().fileData, async () => {
      for (const s of steps) {
        if ('ids' in s) {
          await db().nodes.bulkDelete(s.ids);
          await db().fileData.where('fileId').anyOf(s.ids).delete();
          continue;
        }
        if (s.rows.length) await db().fileData.bulkPut(s.rows);
        await db().nodes.put(s.node);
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
