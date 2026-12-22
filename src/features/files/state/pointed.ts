// Objects of a scene pointed at in the scene editor for the next message ("make this bigger"): they wait in the input
// box as a chip, go with the message sent (MessageRecord.pointed), and are named to the model before its text
import { catalogFile, folderPath, type FileEntry } from '../../../lib/db/catalog';
import type { Conversation, MessageRecord, Pointed } from '../../../lib/db/schema';
import { userPath } from '../../../lib/model-path';
import { isInside } from '../../../lib/paths';
import { leaveComposerMode } from '../../../components/extensions';
import { touchDevice } from '../../../components/device';
import { currentConv } from '../../../state/conversations';
import { changeDraft, changeDrafts, draftOf } from '../../../state/drafts';
import { composerFocus } from '../../../state/ui';
import { attachedPathOf } from './attachments';

/** Point at objects (by their paths of names) in the open conversation's input box, in place of those before */
export async function pointAt(f: FileEntry, objects: string[]) {
  const conv = currentConv.peek();
  // Image and video prompts point at nothing: back to chat
  await leaveComposerMode(conv);
  changeDraft(conv.id, (d) => ({ ...d, pointed: { fileId: f.id, objects } }));
  // What comes next is typing; on touch the keyboard would come up over the scene
  if (!touchDevice) composerFocus.value++;
}

export const unpoint = (conv: Conversation) => changeDraft(conv.id, ({ pointed: _gone, ...d }) => d);

/** Objects no longer in the scene (`there` says which are) leave the input boxes */
export function keepPointed(fileId: string, there: (path: string) => boolean) {
  changeDrafts((d) => {
    if (d.pointed?.fileId !== fileId || d.pointed.objects.every(there)) return d;
    const { pointed, ...rest } = d;
    const objects = pointed.objects.filter(there);
    return objects.length ? { ...rest, pointed: { fileId, objects } } : rest;
  });
}

/** What was pointed at, taken out of the input box to go with the message */
export function takePointed(conv: Conversation): Pointed | undefined {
  const { pointed } = draftOf(conv.id);
  if (!pointed) return undefined;
  unpoint(conv);
  const f = catalogFile(pointed.fileId);
  if (!f) return undefined;
  const dir = folderPath(conv.workDirId);
  return { fileId: f.id, name: f.path, ...(dir && isInside(f.path, dir) ? { path: userPath(f.path) } : {}), objects: pointed.objects };
}

/** Objects named to the model at most: the rest are counted */
const NAMED = 30;

/** What the model is told a message points at, before its text */
export function pointedText(p: Pointed, history: readonly MessageRecord[]): string {
  // Names come from the file: quoted, so a name reads as data
  const names = p.objects.slice(0, NAMED).map((x) => JSON.stringify(x));
  if (p.objects.length > NAMED) names.push(`and ${p.objects.length - NAMED} more`);
  return `[Selected in the 3D editor, meant by "this": ${p.objects.length === 1 ? 'object' : 'objects'} ${names.join(', ')} in ${attachedPathOf(history, p) ?? p.name}]`;
}
