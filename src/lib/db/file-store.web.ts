// The file store of the web: files and folders as nodes in the nodes table, contents in fileData (contents.ts), both
// encrypted with a passphrase (sealed.ts). Nothing changes them outside the app. A commit is one transaction. Records
// stored before files were nodes are converted as they are listed (convert.ts).
import { db, type FileData, type NodeRecord } from './schema';
import { currentDataKey, seal, unseal } from './sealed';
import { contentRows, readContent, readCurrentTexts, resealContents } from './contents';
import { convertFiles } from './convert';
import type { Store } from '../vfs/store';

export const fileStore: Store = {
  async list() {
    // Opened together (decrypting is cheap)
    const nodes = await Promise.all((await db().nodes.toArray()).map((r) => unseal(r)));
    return convertFiles(nodes);
  },
  read: readContent,
  readTexts: readCurrentTexts,
  async commit(ops) {
    // Encrypted first: a transaction ends as soon as it waits on anything but the database
    const key = currentDataKey();
    const steps = await Promise.all(
      ops.map(async (op): Promise<{ node: NodeRecord; rows: FileData[] } | { ids: string[] }> =>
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
