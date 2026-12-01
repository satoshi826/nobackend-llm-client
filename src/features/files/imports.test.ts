// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createFile, getFile, isTemporaryFile, newFile } from '../../lib/db/files';
import { currentConv, persistDraft, removeConversation, startNewChat } from '../../state/conversations';
import { attachExisting, pendingAttachments, takeAttachments, uploadFiles } from './state/imports';

/** Upload a text file from the input box of the open chat, read and ready to send; its id */
async function upload(name: string): Promise<string> {
  await uploadFiles([new File([`text of ${name}`], name, { type: 'text/markdown' })], currentConv.value);
  return pendingAttachments.value.find((a) => a.name === name)!.fileId;
}

/** Send what the input box holds, as the input box does: attachments taken for the open chat, then the chat saved */
async function send() {
  const attachments = await takeAttachments(currentConv.value);
  const conv = await persistDraft('a message');
  return { conv, attachments };
}

beforeEach(() => {
  pendingAttachments.value = [];
  startNewChat();
});

describe('files uploaded from the input box', () => {
  it('belong to the conversation they are sent in from then on, and go with it when its files are deleted with it', async () => {
    const id = await upload('notes.md');
    // Not sent yet: it belongs to no conversation
    expect((await getFile(id))?.conversationId).toBeUndefined();
    const { conv, attachments } = await send();
    expect(attachments).toMatchObject([{ fileId: id, name: 'notes.md', text: 'text of notes.md' }]);
    expect((await getFile(id))?.conversationId).toBe(conv.id);
    await removeConversation(conv.id);
    expect(await getFile(id)).toBeDefined();

    startNewChat();
    const again = await upload('again.md');
    const second = (await send()).conv;
    await removeConversation(second.id, { withItems: true });
    expect(await getFile(again)).toBeUndefined();
  });

  it('are not taken from a file attached from the Files tab, which stays where it was', async () => {
    const kept = await createFile(newFile({ id: 'kept', path: 'kept.md', origin: { kind: 'upload' }, text: 'kept', by: 'upload' }), 'kept');
    await attachExisting(kept.id);
    const { conv } = await send();
    expect((await getFile(kept.id))?.conversationId).toBeUndefined();
    await removeConversation(conv.id, { withItems: true });
    expect(await getFile(kept.id)).toBeDefined();
  });

  it('of a temporary chat stay in memory and go with it', async () => {
    startNewChat(true);
    const id = await upload('secret.md');
    expect(isTemporaryFile(id)).toBe(true);
    const { conv } = await send();
    expect((await getFile(id))?.conversationId).toBe(conv.id);
    await removeConversation(conv.id);
    expect(await getFile(id)).toBeUndefined();
  });
});
