// Files and a scene's objects picked on the screen for a message: they go to the open conversation's input box, or that
// of the one chosen, which then opens
import type { FileEntry } from '../../../../lib/db/catalog';
import type { Conversation } from '../../../../lib/db/schema';
import { touchDevice } from '../../../../components/device';
import { leaveComposerMode } from '../../../../components/extensions';
import { changeDraft } from '../../../../state/drafts';
import { currentConv, isDraft, openConversation, showChat, startNewChat } from '../../../../state/screen/open';
import { closePreview } from '../../../../state/screen/preview';
import { composerFocus } from '../../../../state/screen/ui';
import { attach } from '../imports';

/** Attach files already in the Files tab to the next message of `conv`, the open conversation */
export async function attachExisting(files: readonly FileEntry[], conv: Conversation) {
  // Image and video prompts take no files: back to chat, where the attachment shows and is sent
  await leaveComposerMode(conv);
  await attach(files, conv);
}

/**
 * Attach files from the Files tab to the next message of the conversation chosen (`to`, its id), or of a new chat
 * (null): the one not yet saved, unless that is a temporary chat. It shows, and the preview, if open, closes first
 */
export async function attachTo(files: readonly FileEntry[], to: string | null) {
  closePreview();
  if (to !== null) void openConversation(to);
  else if (!isDraft.peek() || currentConv.peek().temporary) startNewChat();
  else showChat();
  await attachExisting(files, currentConv.peek());
}

/** Point at objects (by their paths of names) in the open conversation's input box, in place of those before */
export async function pointAt(f: FileEntry, objects: string[]) {
  const conv = currentConv.peek();
  // Image and video prompts point at nothing: back to chat
  await leaveComposerMode(conv);
  changeDraft(conv.id, (d) => ({ ...d, pointed: { fileId: f.id, objects } }));
  // What comes next is typing; on touch the keyboard would come up over the scene
  if (!touchDevice) composerFocus.value++;
}
