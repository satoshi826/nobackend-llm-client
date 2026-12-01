// Development only, goes before the first release: stored data in shapes from before, converted to today's as the
// catalog loads them (they are encrypted, so this cannot run in a database upgrade). Each record is written back at
// once, so a stop halfway leaves the rest for the next load: files and folders become nodes (convertFiles), and
// conversations name their working folder by its id (lib/db/paths.ts convertWorkDirs). Also the old names of message
// fields (renameFields), read as today's wherever messages are read.
import { db, PREVIEW_CHARS, textBytes, type BlobRecord, type FileRecord, type MessageRecord, type Origin, type Stamp } from './schema';
import { currentDataKey, DataLockedError, seal, unseal } from './sealed';
import { moveStoredBytes, readContent, writeContents } from './contents';
import { nodeOf } from './nodes';
import { openJSON } from '../crypto/data';
import { cleanFileName, extOfMime, fileMime, freePath, isTextMime, spaceOf, timeName, type PathSpace } from '../paths';
import { Tree } from '../vfs/tree';
import { pathKey, portableName } from '../vfs/names';
import type { DirNode, Node } from '../vfs/types';

/**
 * Development only, goes before the first release with the files table: the stored nodes, with the files kept before
 * files were nodes (their records in the files table, images in blobs, each in whatever older shape it has) made into
 * nodes: every folder of a record's path a folder node (one per path, as paths compare), the record a file node in
 * it, its names made ones every disk takes (a name taken in that folder gets a number). Folders are written as they are made, each file with its record's removal in one transaction, so a
 * stop halfway goes on from there at the next load. Contents stay where they are: they are kept by the same id
 */
export async function convertFiles(nodes: Node[]): Promise<Node[]> {
  const rows = await db().files.toArray();
  const blobIds = (await db().blobs.toCollection().primaryKeys()) as string[];
  if (!rows.length && !blobIds.length) return nodes;
  const key = currentDataKey();
  const records: FileRecord[] = [];
  for (const r of rows) {
    const f = await unseal(r);
    records.push(isOldFile(f) ? await convertFile(f) : isTextAsBytes(f) ? await convertTextAsBytes(f) : f);
  }
  // One given a path takes it before the next one looks for a free one
  for (const id of blobIds) {
    const f = await convertImage(id, spaceOf(records));
    if (f) records.push(f);
  }
  const tree = new Tree();
  tree.put(nodes);
  const out = [...nodes];
  const free = (parent: string | null, name: string) => {
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    const base = parent === null ? '' : pathKey(tree.pathOf(parent));
    let n = name;
    for (let i = 2; tree.has(pathKey(base + n)) || tree.has(`${pathKey(base + n)}/`); i++) n = `${stem} (${i})${ext}`;
    return n;
  };
  for (const r of records) {
    const parts = r.path.split('/').map(portableName);
    const name = parts.pop()!;
    let parent: string | null = null;
    for (const part of parts) {
      const there = tree.at(`${parent === null ? '' : tree.pathOf(parent)}${part}/`);
      if (there?.kind === 'dir') {
        parent = there.id;
        continue;
      }
      const dir: DirNode = { id: crypto.randomUUID(), parent, name: free(parent, part), kind: 'dir', createdAt: r.createdAt, updatedAt: r.createdAt, attrs: {} };
      await db().nodes.put(await seal('nodes', dir, key));
      tree.put([dir]);
      out.push(dir);
      parent = dir.id;
    }
    // The desktop store's version on disk the record describes stays with it (file-store.desktop.ts)
    const disk = (r as { disk?: string }).disk;
    const node = { ...nodeOf(r, parent, free(parent, name)), ...(disk !== undefined ? { disk } : {}) };
    const sealed = await seal('nodes', node, key);
    await db().transaction('rw', db().nodes, db().files, async () => {
      await db().nodes.put(sealed);
      await db().files.delete(r.id);
    });
    tree.put([node]);
    out.push(node);
  }
  return out;
}

/** A conversation as stored before its working folder was a folder's id: the folder's path ('todo-app/') */
export const oldWorkDir = (c: object): string | undefined => {
  const dir = (c as { workDir?: unknown }).workDir;
  return typeof dir === 'string' ? dir : undefined;
};

/** A file record in a shape from before: named (not given a path), texts inside it, versions, a history, kind / source / url */
export const isOldFile = (r: object): boolean => !('path' in r) || !('origin' in r) || 'versions' in r || 'history' in r || !('bytes' in r);

type Old = Record<string, any>;
const stamp = (v: Old): Stamp => ({ at: Number(v?.at) || Date.now(), by: v?.by === 'user' || v?.by === 'upload' ? v.by : 'model' });

/**
 * Convert an opened file record and write it back: its texts as its contents, then its record without them (a stop
 * between leaves the record in its old shape, converted again at the next load)
 */
export async function convertFile(r: Old): Promise<FileRecord> {
  const key = currentDataKey();
  const { name, fromPdf: _p, size: _s, ...rest } = r;
  // The shape before every file had a path: only the name changes (sized in characters before that: its size too)
  if ('origin' in r && !('versions' in r) && !('history' in r)) {
    let bytes = r.bytes;
    if (typeof bytes !== 'number') {
      const text = await readContent(r.id, 'current', '');
      bytes = textBytes(typeof text === 'string' ? text : '');
    }
    const record = { ...rest, path: r.path ?? name, bytes } as FileRecord;
    await db().files.put(await seal('files', record, key));
    return record;
  }
  let current: Old;
  let previous: Old | undefined;
  let previousText: string | undefined;
  if (Array.isArray(r.versions)) {
    // Before v9: every version inside
    current = r.versions[r.versions.length - 1] ?? { text: '' };
    previous = r.versions[r.versions.length - 2];
    previousText = previous?.text;
  } else {
    current = r.current ?? { text: '' };
    // v9: a list of earlier versions, their texts in rows '<id>:<v>'; then one previous text in a row '<id>'
    const last = Array.isArray(r.history) ? r.history[r.history.length - 1] : r.previous;
    const row = last && (await db().fileVersions.get(Array.isArray(r.history) ? `${r.id}:${last.v}` : r.id));
    if (row) {
      previous = last;
      previousText = (await unseal(row, key)).text;
    }
  }
  const text = typeof current.text === 'string' ? current.text : '';
  const origin: Origin = typeof r.url === 'string' ? { kind: 'web', url: r.url } : r.kind === 'upload' ? { kind: 'upload' } : { kind: 'made' };
  const record: FileRecord = {
    id: r.id,
    path: name,
    mime: r.mime,
    origin,
    ...(r.conversationId ? { conversationId: r.conversationId } : {}),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    bytes: textBytes(text),
    preview: text.slice(0, PREVIEW_CHARS),
    current: stamp(current),
    ...(previousText !== undefined ? { previous: stamp(previous ?? {}) } : {})
  };
  const rec = await seal('files', record, key);
  await writeContents(r.id, { current: text, ...(previousText !== undefined ? { previous: previousText } : {}) }, key);
  await db().transaction('rw', db().files, db().fileVersions, async () => {
    await db().fileVersions.where('fileId').equals(r.id).delete();
    await db().files.put(rec);
  });
  return record;
}

/**
 * A file whose type says text but whose contents are kept as bytes: saved while its type was not taken as text
 * (application/javascript, say). Every text record has a preview; no record kept as bytes has one
 */
export const isTextAsBytes = (r: FileRecord): boolean => isTextMime(r.mime) && r.preview === undefined;

/**
 * Keep such a file as text and write it back: its type as a file coming in gets it from its name and bytes, its
 * contents as texts when that type is text, else its bytes stay, under that type
 */
export async function convertTextAsBytes(r: FileRecord): Promise<FileRecord> {
  const key = currentDataKey();
  const asText = async (c: string | Blob | undefined) => (c instanceof Blob ? c.text() : c);
  const stored = await readContent(r.id, 'current', r.mime);
  const current = stored ?? '';
  const mime = typeof current === 'string' ? r.mime : await fileMime(r.path, current, r.mime);
  if (!isTextMime(mime)) {
    const record = { ...r, mime };
    await db().files.put(await seal('files', record, key));
    return record;
  }
  const text = (await asText(current)) ?? '';
  const previous = r.previous ? await asText(await readContent(r.id, 'previous', r.mime)) : undefined;
  const record: FileRecord = { ...r, mime, bytes: textBytes(text), preview: text.slice(0, PREVIEW_CHARS) };
  const rec = await seal('files', record, key);
  await writeContents(r.id, { current: text, ...(previous !== undefined ? { previous } : {}) }, key, () => db().files.put(rec));
  return record;
}

/**
 * Move an image or a video from the table before files held every file (blobs) into files, and return its record
 * (undefined when it is gone). Its bytes and thumbnail move as they are (encrypted or not), without their type, which
 * is in the record now, then its record (a stop between leaves the old row, moved again at the next load). One made
 * before images had paths is named by the time it was saved (at the top), as images made now are
 */
export async function convertImage(id: string, space: PathSpace): Promise<FileRecord | undefined> {
  const rec: BlobRecord | undefined = await db().blobs.get(id);
  if (!rec) return undefined;
  const key = currentDataKey();
  let info: Old | undefined = rec.info;
  if (rec.infoEnc) {
    if (!key) throw new DataLockedError();
    info = await openJSON<Old>(key, rec.infoEnc);
  }
  const s = info?.origin ?? info?.source ?? {};
  const origin: Origin = s.kind === 'web' && typeof s.url === 'string' ? { kind: 'web', url: s.url } : s.kind === 'upload' ? { kind: 'upload' } : { kind: 'made' };
  const named = typeof info?.path === 'string' ? info.path : typeof info?.name === 'string' ? cleanFileName(info.name, extOfMime(rec.mime)) : undefined;
  const record: FileRecord = {
    id: rec.id,
    path: named ?? freePath(timeName(rec.createdAt, extOfMime(rec.mime)), space),
    mime: rec.mime,
    origin,
    ...(rec.conversationId ? { conversationId: rec.conversationId } : {}),
    ...(rec.messageId ? { messageId: rec.messageId } : {}),
    createdAt: rec.createdAt,
    updatedAt: rec.createdAt,
    bytes: rec.size,
    current: { at: rec.createdAt, by: origin.kind === 'made' ? 'model' : 'upload' }
  };
  const untyped = <T extends Blob | { iv: Uint8Array<ArrayBuffer>; data: Blob }>(d: T) => (d instanceof Blob ? new Blob([d]) : { iv: d.iv, data: new Blob([d.data]) });
  const bytes = rec.blob ?? rec.enc;
  const sealed = await seal('files', record, key);
  await moveStoredBytes(id, { ...(bytes ? { current: untyped(bytes) } : {}), ...(rec.thumb ? { thumb: untyped(rec.thumb) } : {}) });
  await db().transaction('rw', db().files, db().blobs, async () => {
    await db().files.put(sealed);
    await db().blobs.delete(id);
  });
  return record;
}

/**
 * An image request in a shape from before: an edit by instructions (op 'edit', its image in sourceFileId) is a
 * generation from that image as its one reference
 */
export function editAsGeneration<T>(p: T): T {
  const old = p as Old;
  if (old?.op !== 'edit') return p;
  const { sourceFileId, ...rest } = old;
  return { ...rest, op: 'generate', ...(typeof sourceFileId === 'string' ? { references: [{ fileId: sourceFileId, role: 'content' }] } : {}) } as T;
}

/**
 * A message with the fields that named stored files by their old names (blobId, sourceBlobId, ...) renamed, and an
 * image edit as a generation from its image (editAsGeneration)
 */
export function renameFields<T extends Partial<MessageRecord>>(m: T): T {
  const old = m as Old;
  const parts = old.parts?.map((p: Old) => {
    if (p?.type === 'file' && 'blobId' in p) {
      const { blobId, ...rest } = p;
      return { ...rest, fileId: blobId };
    }
    if (p?.type === 'tool' && Array.isArray(p.uiDetails?.blobIds)) {
      const { blobIds, ...rest } = p.uiDetails;
      return { ...p, uiDetails: { ...rest, fileIds: blobIds } };
    }
    return p;
  });
  const params = (x: Old | undefined, from: string, to: string) => {
    if (!x || !(from in x)) return x;
    const { [from]: v, ...rest } = x;
    return { ...rest, [to]: v };
  };
  const changed =
    parts?.some((p: unknown, i: number) => p !== old.parts[i]) ||
    'sourceBlobId' in (old.imageRequest ?? {}) ||
    'sourceBlobId' in (old.image?.params ?? {}) ||
    'startBlobId' in (old.videoRequest ?? {}) ||
    'startBlobId' in (old.video?.params ?? {}) ||
    old.imageRequest?.op === 'edit' ||
    old.image?.params?.op === 'edit';
  if (!changed) return m;
  return {
    ...m,
    ...(parts ? { parts } : {}),
    ...(old.imageRequest ? { imageRequest: editAsGeneration(params(old.imageRequest, 'sourceBlobId', 'sourceFileId')) } : {}),
    ...(old.image ? { image: { ...old.image, params: editAsGeneration(params(old.image.params, 'sourceBlobId', 'sourceFileId')) } } : {}),
    ...(old.videoRequest ? { videoRequest: params(old.videoRequest, 'startBlobId', 'startFileId') } : {}),
    ...(old.video ? { video: { ...old.video, params: params(old.video.params, 'startBlobId', 'startFileId') } } : {})
  };
}
