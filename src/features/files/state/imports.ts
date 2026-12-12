// Bringing files in: from the device into a folder, and as attachments of the next message
import { signal } from '@preact/signals';
import * as fdb from '../../../lib/db/files';
import { folderPath, withTakenPaths, type FileEntry } from '../../../lib/db/catalog';
import { userPath } from '../../../lib/model-path';
import { cleanFileName, fileMime, fitPath, freePath, isInside, isTextMime } from '../../../lib/paths';
import { newId } from '../../../lib/db/repo';
import type { Attachment, Conversation, Origin } from '../../../lib/db/schema';
import { currentConv, currentId, openConversation, showChat, startNewChat } from '../../../state/conversations';
import { changeDraft, changeDrafts, draftOf, type PendingAttachment } from '../../../state/drafts';
import { closePreview } from '../../../state/preview';
import { showToast } from '../../../state/ui';
import { formatNumber } from '../../../lib/i18n';
import { t } from '../messages';
import { leaveComposerMode } from '../../../components/extensions';
import { textOf } from './lists';
import { messageOf } from '../../../lib/parse';

/** Characters of an attached file put directly into the message; the rest is read with read_file */
export const ATTACH_INLINE_CHARS = 60_000;

/**
 * A file attached in input boxes, once read: changed in every draft that holds it, wherever that draft went meanwhile
 * (a new chat's goes to the one that takes its place)
 */
const setPending = (id: string, patch: Partial<PendingAttachment> | null) =>
  changeDrafts((d) =>
    d.attachments.some((a) => a.fileId === id)
      ? { ...d, attachments: patch === null ? d.attachments.filter((a) => a.fileId !== id) : d.attachments.map((a) => (a.fileId === id ? { ...a, ...patch } : a)) }
      : d
  );

const addPending = (conv: Conversation, list: PendingAttachment[]) => changeDraft(conv.id, (d) => ({ ...d, attachments: [...d.attachments, ...list] }));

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
    showToast(messageOf(e), 'error');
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
    showToast(messageOf(e), 'error');
    return null;
  }
}

/**
 * Read files of any type from the user's device, keep them in the Files tab as brought into `conv` (they go with it),
 * and attach them to its next message
 */
export async function uploadFiles(files: File[], conv: Conversation) {
  await Promise.all(
    files.map(async (file) => {
      const id = newId();
      addPending(conv, [{ fileId: id, name: file.name, reading: true }]);
      const rec = await importFile(file, id, { origin: { kind: 'upload' }, conversationId: conv.id, temporary: !!conv.temporary });
      const size = rec && (await sizeOf(rec));
      setPending(id, size ? { reading: false, ...size } : null);
    })
  );
}

/**
 * Attach files already in the Files tab to the next message of `conv`, the open conversation: they show in its input
 * box at once, and their sizes once read
 */
export async function attachExisting(files: readonly FileEntry[], conv: Conversation) {
  // Image and video prompts take no files: back to chat, where the attachment shows and is sent
  await leaveComposerMode(conv);
  const have = new Set(draftOf(conv.id).attachments.map((a) => a.fileId));
  const added = files.filter((f) => !have.has(f.id));
  if (!added.length) return;
  addPending(conv, added.map((f) => ({ fileId: f.id, name: f.path, reading: true })));
  await Promise.all(
    added.map(async (f) => {
      const size = await sizeOf(f);
      setPending(f.id, size ? { reading: false, ...size } : null);
    })
  );
}

/**
 * Attach files from the Files tab to the next message of the conversation chosen (`to`, its id), or of a new chat
 * (null): the one not yet saved, unless that is a temporary chat. It shows, and the preview, if open, closes first
 */
export async function attachTo(files: readonly FileEntry[], to: string | null) {
  closePreview();
  if (to !== null) void openConversation(to);
  else if (currentId.peek() !== null || currentConv.peek().temporary) startNewChat();
  else showChat();
  await attachExisting(files, currentConv.peek());
}

/** Take a file off a conversation's input box */
export function detach(conv: Conversation, id: string) {
  changeDraft(conv.id, (d) => ({ ...d, attachments: d.attachments.filter((a) => a.fileId !== id) }));
}

/**
 * Snapshot the files attached to `conv`'s next message as it is sent, and take them off its input box (not those still
 * read): each with the path and version it is sent by from now on
 */
export async function takeAttachments(conv: Conversation): Promise<Attachment[]> {
  const ready = draftOf(conv.id).attachments.filter((a) => !a.reading);
  if (!ready.length) return [];
  changeDraft(conv.id, (d) => ({ ...d, attachments: d.attachments.filter((a) => a.reading) }));
  const dir = folderPath(conv.workDirId);
  const out: Attachment[] = [];
  for (const a of ready) {
    const f = await fdb.getFile(a.fileId);
    if (!f) continue;
    const sent = { fileId: f.id, name: f.path, mime: f.mime, version: f.current.at, ...(dir && isInside(f.path, dir) ? { path: userPath(f.path) } : {}) };
    if (!asText(f)) {
      out.push({ ...sent, bytes: f.bytes });
      continue;
    }
    const text = await textOf(f).catch(() => '');
    // A long one is cut after a whole line, so the model can go on with read_file from the next line
    const cut = text.length > ATTACH_INLINE_CHARS ? text.slice(0, text.lastIndexOf('\n', ATTACH_INLINE_CHARS) + 1 || ATTACH_INLINE_CHARS) : text;
    out.push({ ...sent, text: cut, totalChars: text.length });
  }
  return out;
}
