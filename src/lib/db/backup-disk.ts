// A backup's zip written on the disk, in the site's own file system (OPFS), so the bytes of every file can be copied as
// they are read, one file at a time: a Blob that holds them all would be in memory whole. The browser saves the
// download from there, and the file goes a moment after.
import './place';
import type { ZipOutput } from '../zip';
import { typedBytes } from './bytes';
import { databaseName } from './schema';

const folderName = () => `${databaseName()}-backups`;
/** A file this old is saved by now: its page was closed before it could remove it */
const LEFT_MS = 10 * 60_000;

/** A new file for a zip, and what removes it. Rejects where the browser cannot write one (no OPFS or no writable files, private browsing) */
export async function zipOnDisk(): Promise<ZipOutput & { remove(): Promise<void> }> {
  const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(folderName(), { create: true });
  const name = `${crypto.randomUUID()}.zip`;
  const file = await folder.getFileHandle(name, { create: true });
  const remove = () => folder.removeEntry(name).catch(() => undefined);
  try {
    const to = await file.createWritable();
    return {
      write: (part) => to.write(part),
      async close() {
        await to.close();
        return typedBytes(await file.getFile(), 'application/zip');
      },
      async remove() {
        // Still open when the writing failed: a file open for writing cannot be removed
        await to.abort().catch(() => undefined);
        await remove();
      }
    };
  } catch (e) {
    await remove();
    throw e;
  }
}

/** Removes the backups a page left on the disk as it was closed */
export async function removeLeftBackups(): Promise<void> {
  try {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(folderName());
    for await (const [name, h] of folder.entries()) if (h.kind === 'file' && Date.now() - (await h.getFile()).lastModified > LEFT_MS) await folder.removeEntry(name);
  } catch {
    // No such storage, or none left; one that cannot be removed now goes at the next start
  }
}

/** Removes every backup on the disk, those being saved too (all data is being deleted) */
export async function removeBackups(): Promise<void> {
  if (!navigator.storage?.getDirectory) return;
  try {
    await (await navigator.storage.getDirectory()).removeEntry(folderName(), { recursive: true });
  } catch (e) {
    if (!(e instanceof DOMException && e.name === 'NotFoundError')) throw e;
  }
}
