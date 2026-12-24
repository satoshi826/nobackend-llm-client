// Objects of a scene pointed at in its 3D view or the scene editor for the next message ("make this bigger"): they wait in the input
// box as a chip, go with the message sent (MessageRecord.pointed), and are named to the model before its text
import { catalogFile, folderPath } from '../../../lib/db/catalog';
import type { Conversation, MessageRecord, Pointed } from '../../../lib/db/schema';
import { userPath } from '../../../lib/model-path';
import { formatNumber } from '../../../lib/i18n';
import { isInside } from '../../../lib/paths';
import { changeDraft, changeDrafts, type Draft, type SendExtras } from '../../../state/drafts';
import { t } from '../messages';
import { attachedPathOf } from './attachments';

/** Objects of a scene in a few words: the first one's own name, and how many more */
export function pointedName(objects: readonly string[]): string {
  const name = (objects[0] ?? '').split('/').at(-1) ?? '';
  return objects.length > 1 ? t('pointed.more', { name, n: formatNumber(objects.length - 1) }) : name;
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

/** What a message points at, as it is sent */
export function pointedOf({ pointed }: Draft, conv: Conversation): SendExtras {
  const f = pointed && catalogFile(pointed.fileId);
  if (!f) return {};
  const dir = folderPath(conv.workDirId);
  return { pointed: { fileId: f.id, name: f.path, ...(dir && isInside(f.path, dir) ? { path: userPath(f.path) } : {}), objects: pointed.objects } };
}

/** Objects named to the model at most: the rest are counted */
const NAMED = 30;

/** What the model is told a message points at, before its text */
export function pointedText(p: Pointed, history: readonly MessageRecord[]): string {
  // Names come from the file: quoted, so a name reads as data
  const names = p.objects.slice(0, NAMED).map((x) => JSON.stringify(x));
  if (p.objects.length > NAMED) names.push(`and ${p.objects.length - NAMED} more`);
  return `[Selected in the 3D view, meant by "this": ${p.objects.length === 1 ? 'object' : 'objects'} ${names.join(', ')} in ${attachedPathOf(history, p) ?? p.name}]`;
}
