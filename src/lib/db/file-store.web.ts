// The file store of the web: records in the files table, contents in fileData (contents.ts), both encrypted with a
// passphrase (sealed.ts). Nothing changes them outside the app. Records stored in an older shape are converted as
// they are listed (convert.ts).
import { db, type FileRecord } from './schema';
import { currentDataKey, seal, unseal } from './sealed';
import { readContent, readCurrentTexts, removeContents, resealContents, writeContents } from './contents';
import { convertFile, convertImage, convertTextAsBytes, isOldFile, isTextAsBytes } from './convert';
import { spaceOf } from '../paths';
import type { FileStore } from './file-store';

export const fileStore: FileStore = {
  async list() {
    // Opened together (decrypting is cheap); only records in an older shape are converted, one by one
    const opened = await Promise.all((await db().files.toArray()).map((r) => unseal(r)));
    const out: FileRecord[] = [];
    for (const f of opened) out.push(isOldFile(f) ? await convertFile(f) : isTextAsBytes(f) ? await convertTextAsBytes(f) : f);
    // Images and videos from the table before files held them all, one by one, so one given a path takes it before
    // the next one looks for a free one
    for (const id of (await db().blobs.toCollection().primaryKeys()) as string[]) {
      const f = await convertImage(id, spaceOf(out));
      if (f) out.push(f);
    }
    return out;
  },
  read: readContent,
  readTexts: readCurrentTexts,
  async write(f, contents) {
    const key = currentDataKey();
    const rec = await seal('files', f, key);
    await writeContents(f.id, contents, key, () => db().files.put(rec));
  },
  saveThumb: (id, thumb) => writeContents(id, { thumb }, currentDataKey()),
  // Only the records change: contents are kept by id
  async moveFolder(_from, _to, moved) {
    const recs = await Promise.all(moved.map((f) => seal('files', f)));
    if (recs.length) await db().files.bulkPut(recs);
  },
  remove: (ids) => removeContents(ids, () => db().files.bulkDelete(ids)),
  watch: () => () => {},
  async reseal(from, to, onProgress) {
    const rows = await db().files.toArray();
    let done = 0;
    for (const raw of rows) {
      const rec = await seal('files', await unseal(raw, from), to);
      await resealContents(raw.id, from, to, () => db().files.put(rec));
      onProgress?.(++done, rows.length);
    }
  }
};
