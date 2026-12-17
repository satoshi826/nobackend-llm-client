// How much each kind of stored data takes, for Settings → プライバシーとデータ. Sizes are estimates of the records;
// the browser's own files are larger (it frees deleted data only later, and keeps its own bookkeeping)
import { approxBytes, db } from './schema';
import { eachContentSize } from './contents';
import { catalogFile, ensureCatalog, type FileKind } from './catalog';
import { listTrash } from './trash';

export interface StorageUse {
  count: number;
  bytes: number;
}

export interface StorageBreakdown {
  /** Conversations and their messages (count: conversations) */
  conversations: StorageUse;
  /** Text files with pages' pictures (count: files) */
  texts: StorageUse;
  /** Images with their thumbnails */
  images: StorageUse;
  /** Videos with their thumbnails */
  videos: StorageUse;
  /** Other files (PDFs, archives, other apps' documents) */
  others: StorageUse;
  /** Bytes of the files' earlier versions (lib/db/versions.ts) */
  versions: number;
  /** Bytes of the settings, the model lists, the usage log and skills with their files */
  other: number;
  /** Bytes of the Python installed and its packages (lib/sandbox/python.ts) */
  python: number;
}

/** Reads every record once, one at a time (a cursor, so memory stays flat with tens of thousands of messages) */
async function measure(tables: string[], counted: string): Promise<StorageUse> {
  let bytes = 0;
  for (const name of tables) await db().table(name).each((r) => void (bytes += approxBytes(r)));
  return { count: await db().table(counted).count(), bytes };
}

/**
 * Files by what they hold (text files, images, videos, others), with their current contents and thumbnails, those in the trash among them. Kinds come from the catalog: with a passphrase a file's type is encrypted in its record
 */
async function files(): Promise<Pick<StorageBreakdown, 'texts' | 'images' | 'videos' | 'others'>> {
  const out = { texts: { count: 0, bytes: 0 }, images: { count: 0, bytes: 0 }, videos: { count: 0, bytes: 0 }, others: { count: 0, bytes: 0 } };
  const into = (kind: FileKind | undefined) => (kind === 'image' ? out.images : kind === 'video' ? out.videos : kind === 'text' ? out.texts : out.others);
  await ensureCatalog();
  const kinds = new Map<string, FileKind>();
  await db().nodes.each((r) => {
    const kind = catalogFile(r.id)?.kind;
    // A folder
    if (!kind) return;
    kinds.set(r.id, kind);
    const use = into(kind);
    use.count++;
    use.bytes += approxBytes(r);
  });
  // Those in the trash too, until they are purged
  for (const f of await listTrash()) {
    if (kinds.has(f.id)) continue;
    kinds.set(f.id, f.kind);
    into(f.kind).count++;
  }
  await eachContentSize((fileId, bytes) => void (into(kinds.get(fileId)).bytes += bytes));
  return out;
}

export async function storageBreakdown(): Promise<StorageBreakdown> {
  return {
    conversations: await measure(['conversations', 'messages'], 'conversations'),
    ...(await files()),
    versions: await (await import('./versions')).versionBytes(),
    other: (await measure(['settings', 'models', 'usage', 'fetchLog', 'skills', 'skillFiles'], 'settings')).bytes,
    python: (await db().python.toArray()).reduce((n, r) => n + r.data.size, 0)
  };
}
