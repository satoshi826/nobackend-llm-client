// The conversation's files outside its working folder, as its model reaches them at /attachments/<name>: those its
// messages attached, and those made in it (an image answer, generate_image's images), named in the order they first
// appear (lib/model-path.ts attachmentNames). Read from the file catalog, loaded with the data
import { catalogFile } from '../../../lib/db/catalog';
import type { MessageRecord } from '../../../lib/db/schema';
import { attachmentNames, attachmentPath, userPath, type AttachmentName } from '../../../lib/model-path';
import { baseName, isInside } from '../../../lib/paths';
import { conversations } from '../../../state/conversations';
import type { OutsideFile } from '../tools';

/** The files these messages attached or made, each once, in the order they first appear, with the name each had then */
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
      else if (p.type === 'tool') for (const id of (p.uiDetails as { fileIds?: string[] } | undefined)?.fileIds ?? []) add(id, '', false);
    }
  }
  return [...out.values()];
}

/**
 * The conversation's files outside its working folder (as it is now), by their names under /attachments/: those its
 * messages attached (wherever they are), and those made in it that lie in no other chat's working folder (theirs
 * now), which a move may take into the working folder. Every file the messages show is named, also one in the working
 * folder or gone, so a name stays the same as files come and go. `also`: files that joined since (made in this answer)
 */
export function attachmentsOf(convId: string, history: readonly MessageRecord[], also: string[] = []): OutsideFile[] {
  const dir = conversations.value.find((c) => c.id === convId)?.workDir ?? '';
  const listed = messageFiles(history);
  for (const id of also) if (!listed.some((x) => x.id === id)) listed.push({ id, name: '', attached: false });
  const names = attachmentNames(listed.map((x) => baseName(catalogFile(x.id)?.path ?? x.name)));
  return listed.flatMap((x, i) => {
    const file = catalogFile(x.id);
    if (!file || (dir && isInside(file.path, dir))) return [];
    const theirs = conversations.value.some((c) => c.id !== convId && !!c.workDir && isInside(file.path, c.workDir));
    if (theirs && !x.attached) return [];
    return [{ file, name: names[i], movable: !theirs && file.conversationId === convId }];
  });
}

/** The conversation's files outside its working folder as lib/model-path.ts takes them */
export const attachmentNamesOf = (outside: OutsideFile[]): AttachmentName[] => outside.map((a) => ({ id: a.file.id, name: a.name, movable: a.movable }));

/**
 * A file's path as the conversation's model sees it: /user/… in its working folder, /attachments/… among its other
 * files (one that joined in this answer too), else undefined
 */
export function modelPathOf(convId: string, history: readonly MessageRecord[], fileId: string): string | undefined {
  const dir = conversations.value.find((c) => c.id === convId)?.workDir ?? '';
  const f = catalogFile(fileId);
  if (f && dir && isInside(f.path, dir)) return userPath(f.path);
  const a = attachmentsOf(convId, history, [fileId]).find((x) => x.file.id === fileId);
  return a && attachmentPath(a.name);
}
