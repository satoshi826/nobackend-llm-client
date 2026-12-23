// Stored images and videos (files: lib/db/files.ts), whatever made them: an image or video answer, the generate_image
// tool, a chat model's own image output, or the user. Here: storing a reply's images, what features act on, and
// deleting files, whose answers keep an empty slot once a file is gone for good.
import type { Conversation, MessageRecord } from '../lib/db/schema';
import type { Part } from '../lib/providers/types';
import { deleteFiles, getFile, readBytes, readThumb, storeBytes } from '../lib/db/files';
import { catalogFile, folderPath, isTemporary, type FileEntry } from '../lib/db/catalog';
import { baseName, folderOf, isInside } from '../lib/paths';
import { userPath } from '../lib/model-path';
import * as repo from '../lib/db/repo';
import { base64ToBlob } from '../lib/base64';
import { conversations, saveMessage } from './conversations';
import { currentId, messages, messagesLoaded, openConversation, startNewChat } from './screen/open';
import { dropFromPreview } from './preview';
import { isRecord, stringsOf } from '../lib/parse';

type FilePart = Extract<Part, { type: 'file' }>;

/** An image's pixel size (empty when it cannot be decoded) */
async function imageSizeOf(blob: Blob): Promise<{ width?: number; height?: number }> {
  try {
    const bmp = await createImageBitmap(blob);
    const r = { width: bmp.width, height: bmp.height };
    bmp.close();
    return r;
  } catch {
    return {};
  }
}

/**
 * Store images made for a message, in `folder` (by default the chat's working folder; the top without one), at
 * `paths` in it when given (a taken one gets a number), else named by the time they are saved
 */
export async function storeImages(conv: Conversation, messageId: string, blobs: Blob[], paths?: string[], folder = folderPath(conv.workDirId)): Promise<FilePart[]> {
  const parts: FilePart[] = [];
  for (const [i, blob] of blobs.entries()) {
    const fileId = repo.newId();
    const mime = blob.type || 'image/png';
    const at = paths?.[i];
    const named = at ? { folder: folder + folderOf(at), name: baseName(at) } : { folder };
    const f = await storeBytes({ id: fileId, conversationId: conv.id, messageId, mime, origin: { kind: 'made' }, ...named }, blob, !!conv.temporary);
    const dir = folderPath(conv.workDirId);
    // Named to models by where it was made, so moving it later leaves what was sent as it was
    const path = dir && isInside(f.path, dir) ? { path: userPath(f.path) } : {};
    parts.push({ type: 'file', fileId, name: baseName(f.path), mimeType: mime, ...(await imageSizeOf(blob)), ...path });
  }
  return parts;
}

/** Store one image from a chat reply (native image output; base64 or a data: URL) and return the file part for the message */
export async function saveReplyImage(conv: Conversation, messageId: string, data: string, mimeType: string): Promise<FilePart | null> {
  const mime = /^image\/(png|jpeg|webp|gif)$/.test(mimeType) ? mimeType : 'image/png';
  const blob = base64ToBlob(data.replace(/^data:[^,]*,/, ''), mime);
  if (!blob.size) return null;
  const [part] = await storeImages(conv, messageId, [blob]);
  return part ?? null;
}

/** A stored image or video, as features act on it (the chat it was made in, the answer that made it) */
export interface MediaItem {
  fileId: string;
  conversationId?: string;
  messageId?: string;
}

/** What a feature adds to the copy of a stored file the user downloads (an image's prompt and settings); the stored file stays as it is */
export type DownloadTransform = (file: FileEntry, blob: Blob) => Promise<Blob>;
const downloadTransforms: DownloadTransform[] = [];
export const registerDownloadTransform = (t: DownloadTransform) => {
  if (!downloadTransforms.includes(t)) downloadTransforms.push(t);
};

/** Download a stored file's bytes, as every feature's transform leaves them, under its name */
export async function downloadStored(id: string) {
  const file = await getFile(id);
  let blob = file && (await readBytes(id));
  if (!file || !blob) return;
  for (const t of downloadTransforms) blob = await t(file, blob);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = baseName(file.path);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** An item's bytes: the whole, or the small copy grids show (null when not stored in this browser) */
export const loadMedia = (id: string, size: 'full' | 'thumb' = 'full'): Promise<Blob | null> => (size === 'thumb' ? readThumb(id) : readBytes(id));

/** Where an item is saved in the Files tab */
export const savedPathOf = (id: string): string | undefined => catalogFile(id)?.path;

/** The prompt a feature's answer was made from (an image or video answer's); undefined: none of that feature's */
export type PromptSource = (m: MessageRecord) => string | undefined;
const promptSources: PromptSource[] = [];
export const registerPromptSource = (s: PromptSource) => {
  if (!promptSources.includes(s)) promptSources.push(s);
};

/** The prompt an item was made from ('' when it was not made from one here) */
export function promptOf(item: MediaItem): string {
  const m = messages.value.find((x) => x.id === item.messageId);
  return (m && promptSources.map((s) => s(m)).find((p) => !!p)) || '';
}

/** The conversation an item was made in, while it exists */
function chatOf(item: MediaItem): string | undefined {
  const id = item.conversationId;
  return id && (currentId.value === id || conversations.value.some((c) => c.id === id)) ? id : undefined;
}

/** Go where work on an item runs: its chat (saved items outlive theirs, and brought-in ones have none: a new chat then) */
export async function openChatOf(item: MediaItem) {
  const chat = chatOf(item);
  if (chat && currentId.value === chat) return;
  if (chat) await openConversation(chat);
  else startNewChat();
}

/**
 * Delete files: into the trash, from which they can be restored. A temporary chat's are gone at once, and the answers
 * that showed one (an image or a video a chat made) keep an empty slot ("deleted"), so the conversation still reads
 * correctly; those of a file in the trash are emptied when it is purged
 */
export async function removeFiles(ids: string[]) {
  await emptySlots((await Promise.all(ids.map((id) => getFile(id)))).filter((f): f is FileEntry => f !== undefined && isTemporary(f.id)));
  await deleteFiles(ids);
  dropFromPreview(ids);
}

/** The answers that showed these files, deleted for good (or being deleted), keep an empty slot */
export async function emptySlots(files: readonly { id: string; conversationId?: string; messageId?: string }[]) {
  const gone = new Set(files.map((f) => f.id));
  const byConv = new Map<string, Set<string>>();
  for (const f of files) {
    // Brought-in files belong to no answer
    if (!f.conversationId || !f.messageId) continue;
    const g = byConv.get(f.conversationId) ?? new Set<string>();
    g.add(f.messageId);
    byConv.set(f.conversationId, g);
  }
  for (const [convId, g] of byConv) {
    const list = convId === currentId.value && messagesLoaded.value ? messages.value : await repo.listMessages(convId);
    for (const m of list) {
      if (!g.has(m.id)) continue;
      const parts = m.parts
        .filter((p) => !(p.type === 'file' && gone.has(p.fileId)))
        .map((p) => {
          if (p.type !== 'tool' || !isRecord(p.uiDetails) || !Array.isArray(p.uiDetails.fileIds)) return p;
          return { ...p, uiDetails: { ...p.uiDetails, fileIds: stringsOf(p.uiDetails.fileIds).filter((b) => !gone.has(b)), deleted: true } };
        });
      await saveMessage({ ...m, parts });
    }
  }
}
