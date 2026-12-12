// The conversation's files outside its working folder, as its model reaches them at /attachments/<name>: those its
// messages attached, and those made in it (an image answer, generate_image's images), named in the order they first
// appear (lib/model-path.ts attachmentNames); each the conversation's own (made or uploaded in it, still at the top of
// the Files tab) or attached from elsewhere. Read from the file catalog, loaded with the data. And what else deleting
// a file takes away from conversations (for the approval card of a bash line that deletes it)
import { catalogFile, folderPath, type FileEntry } from '../../../lib/db/catalog';
import { conversationsAttaching } from '../../../lib/db/repo';
import type { MessageRecord } from '../../../lib/db/schema';
import { attachmentNames, attachmentPath, userPath } from '../../../lib/model-path';
import { fieldsOf, stringsOf } from '../../../lib/parse';
import { baseName, folderOf, isInside } from '../../../lib/paths';
import { conversations } from '../../../state/conversations';
import type { View } from '../../../lib/vfs/mounts';
import type { FileUses, OutsideFiles } from '../tools';

/** The files these messages attached or made, each once, in the order they first appear, with the name each had then ('' for a tool's) */
function messageFiles(history: readonly MessageRecord[]): { id: string; name: string; attached: boolean }[] {
  const out = new Map<string, { id: string; name: string; attached: boolean }>();
  const add = (id: string, name: string, attached: boolean) => {
    const had = out.get(id);
    if (had) had.attached ||= attached;
    else out.set(id, { id, name, attached });
  };
  for (const m of history) {
    for (const a of m.attachments ?? []) add(a.fileId, a.name, true);
    for (const p of m.parts) {
      if (p.type === 'file') add(p.fileId, p.name, false);
      // A tool's card that shows the files it made (generate_image)
      else if (p.type === 'tool') for (const id of stringsOf(fieldsOf(p.uiDetails).fileIds)) add(id, '', false);
    }
  }
  return [...out.values()];
}

/** The names of these files under /attachments/: by the name a message gave it (attached or shown), which a rename or a move leaves as it was; a tool's file by its own */
const namesOf = (listed: { id: string; name: string }[]) => attachmentNames(listed.map((x) => baseName(x.name || (catalogFile(x.id)?.path ?? ''))));

/**
 * The conversation's files outside its working folder (as it is now), by their names under /attachments/: those its
 * messages attached (wherever they are), and those made in it that lie in no other chat's working folder (theirs
 * now); each its own when it was made or uploaded in it and is still at the top of the Files tab. Every file the
 * messages show is named, also one in the working folder (moved: its name, told where it is now) or gone, so a name
 * stays the same as files come and go. `also`: files that joined since (made in this answer)
 */
export function attachmentsOf(convId: string, history: readonly MessageRecord[], also: string[] = []): OutsideFiles {
  const dir = folderPath(conversations.value.find((c) => c.id === convId)?.workDirId);
  const theirs = conversations.value.flatMap((c) => (c.id !== convId && folderPath(c.workDirId) ? [folderPath(c.workDirId)] : []));
  const listed = messageFiles(history);
  for (const id of also) if (!listed.some((x) => x.id === id)) listed.push({ id, name: '', attached: false });
  const names = namesOf(listed);
  const out: OutsideFiles = { files: [], moved: [] };
  listed.forEach((x, i) => {
    const file = catalogFile(x.id);
    const name = names[i];
    if (!file || name === undefined) return;
    if (dir && isInside(file.path, dir)) out.moved.push({ name, path: userPath(file.path) });
    else if (x.attached || !theirs.some((d) => isInside(file.path, d)))
      out.files.push({ file, name, own: file.conversationId === convId && !folderOf(file.path) });
  });
  return out;
}

/**
 * A file's path as the conversation's model sees it: /user/… in its working folder, /attachments/… among its other
 * files (one that joined in this answer too), else undefined
 */
export function modelPathOf(convId: string, history: readonly MessageRecord[], fileId: string): string | undefined {
  const dir = folderPath(conversations.value.find((c) => c.id === convId)?.workDirId);
  const f = catalogFile(fileId);
  if (f && dir && isInside(f.path, dir)) return userPath(f.path);
  const a = attachmentsOf(convId, history, [fileId]).files.find((x) => x.file.id === fileId);
  return a && attachmentPath(a.name);
}

/**
 * The path a message's file (attached, or an image an answer made) is sent by: in the working folder when it was sent
 * or made (its path), else its name under /attachments/, which a move into the working folder or a delete leaves as it
 * was (the model is told where it is now)
 */
export function attachedPathOf(history: readonly MessageRecord[], a: { fileId: string; path?: string }): string | undefined {
  if (a.path) return a.path;
  const listed = messageFiles(history);
  const name = namesOf(listed)[listed.findIndex((x) => x.id === a.fileId)];
  return name === undefined ? undefined : attachmentPath(name);
}

/**
 * What else deleting a file takes away, seen from a conversation: its place in this conversation's answer that shows
 * it, and the other conversations that attach it or show it in an answer (the one that made it, in a working folder
 * shared with this one)
 */
export async function fileUses(convId: string, f: FileEntry): Promise<FileUses> {
  const others = await conversationsAttaching(f.id);
  const shownIn = f.messageId && conversations.value.some((c) => c.id === f.conversationId) ? f.conversationId : undefined;
  if (shownIn) others.add(shownIn);
  others.delete(convId);
  return { here: shownIn === convId, others: others.size };
}

/** The conversation's files outside its working folder as the filesystem's view at /attachments/: each name, and the file it names */
export const attachmentsView = (o: OutsideFiles): View => ({ entries: () => o.files.map((a) => ({ name: a.name, target: a.file.id })) });
