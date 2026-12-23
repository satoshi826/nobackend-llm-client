// What the user does to the open conversation's messages: another answer, an edit, another version, another model
import { effect } from '@preact/signals';
import { childrenOf, deepestLatestLeaf } from '../../lib/chat/tree';
import type { MessageRecord } from '../../lib/db/schema';
import * as repo from '../../lib/db/repo';
import { saveMessage, updateConversation } from '../conversations';
import { ensureKey, generateReply } from '../generation';
import { beginRun, endRun } from '../runs';
import { saveSettings } from '../settings';
import { needsSetup } from '../setup';
import { requestHandlerFor } from '../tool-registry';
import { heldEdit, messageToSee } from '../ui';
import { currentConv, currentId, messages, messagesById, shownPath, whenMessagesLoaded } from './open';

export async function regenerate(assistantId: string) {
  const conv = currentConv.value;
  const m = messagesById.value.get(assistantId);
  if (!m?.parentId) return;
  // Requests a feature answers itself (e.g. images) go back to that feature
  const handler = requestHandlerFor(messagesById.value.get(m.parentId));
  if (handler) return handler.run(conv.id, m.parentId);
  if (needsSetup() || !ensureKey(conv.providerId)) return;
  await generateReply(conv.id, m.parentId);
}

/** Regenerate with another model: switch the conversation's model, then add an answer to the same question as a new version */
export async function regenerateWith(assistantId: string, providerId: string, modelId: string) {
  if (!ensureKey(providerId)) return;
  await chooseModel(providerId, modelId);
  await regenerate(assistantId);
}

/** Edit a user message: create a new message as a sibling and generate an answer */
export async function editUserMessage(userId: string, newText: string) {
  const conv = currentConv.value;
  const orig = messagesById.value.get(userId);
  const handler = requestHandlerFor(orig);
  if (!orig || !newText.trim()) return;
  // Not sendable now (no key, say: the first-run screen takes the conversation's place): the edit is kept to open again
  if (handler ? !handler.ready(orig) : needsSetup() || !ensureKey(conv.providerId)) {
    heldEdit.value = { messageId: userId, text: newText };
    return;
  }
  // Claimed before the edit is saved, so none is left without an answer; a feature's request claims its own
  const run = handler ? undefined : beginRun(conv.id);
  if (run === null) return;
  // Its notes are taken when it is answered
  const { notes: _notes, ...copied } = orig;
  const user: MessageRecord = {
    ...copied,
    id: repo.newId(),
    parts: [{ type: 'text', text: newText }],
    createdAt: Date.now(),
    ...handler?.edit?.(orig, newText)
  };
  try {
    await saveMessage(user);
    await updateConversation({ currentLeafId: user.id }, conv.id);
  } catch (e) {
    if (run) endRun(conv.id);
    throw e;
  }
  if (handler) return handler.run(conv.id, user.id);
  await generateReply(conv.id, user.id, run);
}

/** Under each message shown in this tab, the child shown under it last: switching back to a version goes where it was */
const shownUnder = new Map<string, string>();
effect(() => {
  for (const m of shownPath.value) if (m.parentId) shownUnder.set(m.parentId, m.id);
});

/** Switch between sibling nodes (< 1/3 >): to the answers last seen under the target, else its latest */
export async function switchSibling(msgId: string, dir: -1 | 1) {
  await whenMessagesLoaded();
  const all = messages.value;
  const m = all.find((x) => x.id === msgId);
  if (!m) return;
  const sibs = childrenOf(all, m.parentId);
  const target = sibs[sibs.findIndex((s) => s.id === msgId) + dir];
  if (target) await updateConversation({ currentLeafId: deepestLatestLeaf(all, target.id, shownUnder) }, currentId.value);
}

/** Bring a message of the open conversation into view, from another version when it is not in the one shown */
export async function seeMessage(id: string) {
  await whenMessagesLoaded();
  if (!shownPath.value.some((m) => m.id === id)) await updateConversation({ currentLeafId: deepestLatestLeaf(messages.value, id, shownUnder) }, currentId.value);
  messageToSee.value = id;
}

/** Change the conversation's model (also becomes the default for new chats) */
export async function chooseModel(providerId: string, modelId: string) {
  await updateConversation({ providerId, modelId }, currentId.value);
  await saveSettings({ lastProviderId: providerId, lastModelId: modelId });
}
