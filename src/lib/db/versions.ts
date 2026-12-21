// Files' versions in the browser's database (lib/vfs/versions.ts): a row per version (versions), and each content a
// version names once, by its key (its SHA-256: lib/vfs/version-rules.ts), from when it stops being a file's current
// content (versionData), and so each picture of a version's view.
import { approxBytes, db, type VersionData } from './schema';
import { storedBytes, typedBytes } from './bytes';
import { contentKey } from '../vfs/version-rules';
import type { Content } from '../vfs/store';
import type { VersionStore } from '../vfs/versions';

const rowId = (v: { fileId: string; at: number }) => `${v.fileId}:${v.at}`;

async function dataRow(key: string, content: Content): Promise<VersionData> {
  return typeof content === 'string' ? { id: key, text: content } : { id: key, data: await storedBytes(content) };
}

export const dbVersions: VersionStore = {
  list: (fileId) => db().versions.where('fileId').equals(fileId).toArray(),
  key: contentKey,
  has: async (key) => (await db().versionData.where('id').equals(key).count()) > 0,
  async read(key, mime) {
    const row = await db().versionData.get(key);
    if (!row) return undefined;
    return 'data' in row ? typedBytes(row.data, mime) : row.text;
  },
  async commit(c) {
    // Read first: a transaction ends as soon as it waits on anything but the database
    const rows = c.put.map((v) => ({ id: rowId(v), ...v }));
    const data = await Promise.all(c.contents.map(([key, content]) => dataRow(key, content)));
    await db().transaction('rw', db().versions, db().versionData, async () => {
      if (data.length) await db().versionData.bulkPut(data);
      await db().versions.bulkDelete(c.remove.map(rowId));
      if (rows.length) await db().versions.bulkPut(rows);
      await dropUnnamed(c.remove);
    });
  },
  async drop(fileIds) {
    await db().transaction('rw', db().versions, db().versionData, async () => {
      const rows = await db().versions.where('fileId').anyOf(fileIds).toArray();
      await db().versions.bulkDelete(rows.map((r) => r.id));
      await dropUnnamed(rows);
    });
  }
};

/** Remove the contents and pictures of these rows that no version names any more (in a transaction on both tables) */
async function dropUnnamed(rows: { key: string; thumb?: string }[]): Promise<void> {
  const v = db().versions;
  for (const key of new Set(rows.flatMap((r) => [r.key, r.thumb ?? '']))) {
    if (key && (await v.where('key').equals(key).count()) + (await v.where('thumb').equals(key).count()) === 0) await db().versionData.delete(key);
  }
}

/** Every version of these files goes, with the contents no other version names (a file purged from the trash) */
export const dropVersions = (fileIds: string[]) => dbVersions.drop(fileIds);

/** The rough stored size of the contents kept for versions, read one at a time */
export async function versionBytes(): Promise<number> {
  let bytes = 0;
  await db().versionData.each((r) => void (bytes += approxBytes(r)));
  return bytes;
}
