// Image mode's reference images: those attached in the input box, and what the current model takes of them.
import { effect, signal } from '@preact/signals';
import * as repo from '../../../lib/db/repo';
import { storeBytes } from '../../../lib/db/files';
import type { TranslatedError } from '../../../lib/i18n';
import { currentConv, currentId } from '../../../state/screen/open';
import type { ImageReference } from '../records';
import { referenceRole, referenceTrouble, type ImageModelInfo } from './providers/common';
import { setImageMode } from '../state';

/** A reference image attached in image mode: its file, and its name for the tooltip */
export interface ModeReference {
  fileId: string;
  name?: string;
}

/** Image mode's reference images, in the order attached (the numbers a prompt names them by); at most 16 */
export const modeReferences = signal<ModeReference[]>([]);
// They belong to the conversation they were attached in
effect(() => {
  void currentId.value;
  modeReferences.value = [];
});

const MAX_REFERENCES = 16;

/** Add reference images to image mode (those already attached are left as they are) */
export function addReferences(items: ModeReference[]) {
  const now = modeReferences.peek();
  const added = items.filter((x, i) => !now.some((r) => r.fileId === x.fileId) && items.findIndex((y) => y.fileId === x.fileId) === i);
  modeReferences.value = [...now, ...added].slice(0, MAX_REFERENCES);
}

/** Reference images from the user's device: kept in the Files tab like any file brought into the chat (a temporary chat's in memory) */
export async function addReferenceFiles(files: File[]) {
  const conv = currentConv.peek();
  const stored = await Promise.all(
    files.map(async (file) => {
      const id = repo.newId();
      await storeBytes({ id, mime: file.type, origin: { kind: 'upload' }, conversationId: conv.id, name: file.name }, file, !!conv.temporary);
      return { fileId: id, name: file.name };
    })
  );
  addReferences(stored);
}

export function removeReferences(ids: string[]) {
  modeReferences.value = modeReferences.peek().filter((r) => !ids.includes(r.fileId));
}

/** Image mode with an image as its reference (the viewer, the Files tab) */
export async function addAsReference(fileId: string, name?: string) {
  addReferences([{ fileId, name }]);
  const conv = currentConv.peek();
  if (!conv.imageMode) await setImageMode(conv.id, true);
}

/** The reference images image mode sends to a model, with the role the model takes them in; those it cannot take: why */
export function modeReferencesFor(m: ImageModelInfo | undefined): { references: ImageReference[]; trouble?: TranslatedError } {
  const refs = modeReferences.value;
  const role = referenceRole(m) ?? 'content';
  return { references: refs.map((r) => ({ fileId: r.fileId, role })), trouble: referenceTrouble(m, refs.length) };
}
