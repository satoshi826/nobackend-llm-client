// Bringing files in: from the device into a folder, and as attachments of the next message
import { signal } from '@preact/signals';
import * as fdb from '../../../lib/db/files';
import { withTakenPaths, type FileEntry } from '../../../lib/db/catalog';
import { cleanFileName, fileMime, fitPath, freePath, isTextMime } from '../../../lib/paths';
import { newId } from '../../../lib/db/repo';
import type { Attachment, Conversation, Origin } from '../../../lib/db/schema';
import { currentConv, showChat } from '../../../state/conversations';
import { showToast } from '../../../state/ui';
import { formatNumber } from '../../../lib/i18n';
import { t } from '../messages';
import { leaveComposerMode } from '../../../components/extensions';
import { textOf } from './lists';

/** Characters of an attached file put directly into the message; the rest is read with read_file */
export const ATTACH_INLINE_CHARS = 60_000;

export interface PendingAttachment {
  fileId: string;
  name: string;
  /** Known once it is read */
  mime?: string;
  bytes?: number;
  /** Longer than is sent whole (the rest is read with read_file) */
  long?: boolean;
  reading?: boolean;
  /** Uploaded from this input box: it becomes a file of the conversation it is sent in */
  uploaded?: boolean;
}

export const pendingAttachments = signal<PendingAttachment[]>([]);

const setPending = (id: string, patch: Partial<PendingAttachment> | null) => {
  pendingAttachments.value = patch === null ? pendingAttachments.value.filter((a) => a.fileId !== id) : pendingAttachments.value.map((a) => (a.fileId === id ? { ...a, ...patch } : a));
};

/** Files being read from the device (shown as placeholders in the file manager) */
export const importing = signal<{ id: string; name: string }[]>([]);

/** Where a file brought in goes, and where it came from */
export interface Into {
  origin: Origin;
  /** The conversation it was brought into */
  conversationId?: string;
  /** The folder ('' or 'a/') */
  folder?: string;
  temporary?: boolean;
}

/**
 * Keep a file from the user's device (or the web) as it is, of any type, at a free path in its folder ('notes (2).md'
 * when the name is taken). A text file is kept as text (its beginning, when it is too long), anything else as its
 * bytes. Returns the file, or null after a toast
 */
export async function importFile(file: File, id: string, into: Into): Promise<FileEntry | null> {
  try {
    if (file.size > fdb.MAX_FILE_BYTES) throw new Error(t('extract.tooBig', { max: formatNumber(fdb.MAX_FILE_BYTES / 1024 / 1024) }));
    const mime = await fileMime(file.name, file, file.type);
    const base = { origin: into.origin, conversationId: into.conversationId };
    if (!isTextMime(mime)) return await fdb.storeBytes({ id, mime, ...base, folder: into.folder, name: file.name }, file, !!into.temporary);
    const whole = await file.text();
    const text = whole.slice(0, fdb.MAX_FILE_CHARS);
    const rec = await withTakenPaths(async (space) => {
      const path = freePath(fitPath(cleanFileName((into.folder ?? '') + file.name, 'txt')), space);
      return fdb.createFile(fdb.newFile({ id, path, mime, text, by: 'upload', ...base }), text, into.temporary);
    });
    if (text.length < whole.length) showToast(t('import.truncated', { name: file.name, n: formatNumber(fdb.MAX_FILE_CHARS) }), 'error');
    return rec;
  } catch (e) {
    showToast((e as Error).message, 'error');
    return null;
  }
}

/** Upload from the file manager into `folder` ('' is the top; not attached to anything) */
export async function importFromDevice(files: File[], folder = '') {
  const jobs = files.map((f) => ({ id: newId(), file: f }));
  importing.value = [...importing.value, ...jobs.map((j) => ({ id: j.id, name: j.file.name }))];
  const done = await Promise.all(
    jobs.map(async (j) => {
      const r = !!(await importFile(j.file, j.id, { origin: { kind: 'upload' }, folder }));
      importing.value = importing.value.filter((x) => x.id !== j.id);
      return r;
    })
  );
  const n = done.filter(Boolean).length;
  if (n) showToast(n === 1 ? t('import.doneOne') : t('import.done', { n: formatNumber(n) }));
}

/** Files sent with a message as their text: text files, and PDFs (whose text a model that takes no PDF reads) */
const asText = (f: FileEntry) => f.kind === 'text' || f.kind === 'pdf';

/**
 * An attachment's size as the input box shows it: bytes, and whether only the beginning of its text goes with the
 * message (counted in characters). Null when the text of a PDF cannot be read (after a toast)
 */
async function sizeOf(f: FileEntry): Promise<Pick<PendingAttachment, 'mime' | 'bytes' | 'long'> | null> {
  if (!asText(f)) return { mime: f.mime, bytes: f.bytes };
  try {
    return { mime: f.mime, bytes: f.bytes, long: (await textOf(f)).length > ATTACH_INLINE_CHARS };
  } catch (e) {
    showToast((e as Error).message, 'error');
    return null;
  }
}

/** Read files of any type from the user's device, keep them in the Files tab, and attach them to the next message */
export async function uploadFiles(files: File[], conv: Conversation) {
  await Promise.all(
    files.map(async (file) => {
      const id = newId();
      pendingAttachments.value = [...pendingAttachments.value, { fileId: id, name: file.name, reading: true, uploaded: true }];
      const rec = await importFile(file, id, { origin: { kind: 'upload' }, temporary: !!conv.temporary });
      const size = rec && (await sizeOf(rec));
      setPending(id, size ? { reading: false, ...size } : null);
    })
  );
}

/** Attach several saved files and go back to the chat */
export async function attachToChat(ids: string[]) {
  for (const id of ids) await attachExisting(id);
  showChat();
}

/** Attach a file that is already in the Files tab */
export async function attachExisting(id: string) {
  // Image and video prompts take no files: back to chat, where the attachment shows and is sent
  await leaveComposerMode(currentConv.value);
  if (pendingAttachments.value.some((a) => a.fileId === id)) return;
  const f = await fdb.getFile(id);
  const size = f && (await sizeOf(f));
  if (f && size) pendingAttachments.value = [...pendingAttachments.value, { fileId: f.id, name: f.path, ...size }];
}

export function detach(id: string) {
  setPending(id, null);
}

/**
 * Snapshot the attached files for the message being sent in `conv`, and clear the input box's list. A file uploaded
 * here is recorded as brought into `conv` (its record only), so it goes with the conversation like what was made in it
 */
export async function takeAttachments(conv: Conversation): Promise<Attachment[]> {
  const ready = pendingAttachments.value.filter((a) => !a.reading);
  if (!ready.length) return [];
  pendingAttachments.value = pendingAttachments.value.filter((a) => a.reading);
  const out: Attachment[] = [];
  for (const a of ready) {
    const found = await fdb.getFile(a.fileId);
    if (!found) continue;
    const f = a.uploaded ? await fdb.putFile({ ...found, conversationId: conv.id }) : found;
    if (!asText(f)) {
      out.push({ fileId: f.id, name: f.path, mime: f.mime, bytes: f.bytes });
      continue;
    }
    const text = await textOf(f).catch(() => '');
    // A long one is cut after a whole line, so the model can go on with read_file from the next line
    const cut = text.length > ATTACH_INLINE_CHARS ? text.slice(0, text.lastIndexOf('\n', ATTACH_INLINE_CHARS) + 1 || ATTACH_INLINE_CHARS) : text;
    out.push({ fileId: f.id, name: f.path, mime: f.mime, text: cut, totalChars: text.length });
  }
  return out;
}
