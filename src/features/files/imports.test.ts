// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createFile, getFile, newFile, readText, setText } from '../../lib/db/files';
import { isTemporary, resetCatalog, userFs } from '../../lib/db/catalog';
import { db } from '../../lib/db/schema';
import { saveConversation } from '../../state/conversations';
import { currentConv, currentId, deleteConversation, isDraft, openConversation, startNewChat } from '../../state/screen/open';
import { changeDraft, draftOf, takeDraft } from '../../state/drafts';
import { openPreview, preview } from '../../state/screen/preview';
import { mainView } from '../../state/screen/ui';
import { snapshotAttachments, uploadFiles } from './state/imports';
import { attachExisting, attachTo } from './state/screen/attach';
import { deleteFiles } from './state/screen/manage';

/** What waits in a conversation's input box (the open one's by default) */
const attached = (id = currentConv.value.id) => draftOf(id).attachments;

/** Upload a text file from the input box of the open chat, read and ready to send; its id */
async function upload(name: string): Promise<string> {
  await uploadFiles([new File([`text of ${name}`], name, { type: 'text/markdown' })], currentConv.value);
  return attached().find((a) => a.name === name)!.fileId;
}

/** Send what the input box holds, as the input box does: attachments taken for the open chat, then the chat saved */
async function send() {
  const { attachments = [] } = await snapshotAttachments(takeDraft(currentConv.value.id), currentConv.value);
  const conv = await saveConversation(currentConv.value, 'a message');
  return { conv, attachments };
}

const saved = (id: string) => createFile(newFile({ id, path: `${id}.md`, origin: { kind: 'upload' }, text: id, by: 'upload' }), id);

beforeEach(() => {
  startNewChat();
  changeDraft(currentConv.value.id, () => ({ text: '', attachments: [] }));
});

describe('files uploaded from the input box', () => {
  it('belong to the conversation they are brought into, and go with it when its files are deleted with it', async () => {
    const id = await upload('notes.md');
    const { conv, attachments } = await send();
    // With the version it was sent as; by its name under /attachments/ (no path: not in a working folder)
    expect(attachments).toEqual([{ fileId: id, name: 'notes.md', mime: 'text/markdown', text: 'text of notes.md', totalChars: 16, version: (await getFile(id))?.current.at }]);
    expect((await getFile(id))?.conversationId).toBe(conv.id);
    await deleteConversation(conv.id);
    expect(await getFile(id)).toBeDefined();

    startNewChat();
    const again = await upload('again.md');
    const second = (await send()).conv;
    await deleteConversation(second.id, true);
    expect(await getFile(again)).toBeUndefined();
  });

  it('are not taken from a file attached from the Files tab, which stays where it was', async () => {
    const kept = await saved('kept');
    await attachExisting([kept], currentConv.value);
    const { conv } = await send();
    expect((await getFile(kept.id))?.conversationId).toBeUndefined();
    await deleteConversation(conv.id, true);
    expect(await getFile(kept.id)).toBeDefined();
  });

  it('of a temporary chat stay in memory and go with it', async () => {
    startNewChat(true);
    const id = await upload('secret.md');
    expect(isTemporary(id)).toBe(true);
    const { conv } = await send();
    expect((await getFile(id))?.conversationId).toBe(conv.id);
    await deleteConversation(conv.id);
    expect(await getFile(id)).toBeUndefined();
  });

  it('attached before the chat was made temporary leave the database once it is sent, and go with it', async () => {
    startNewChat();
    const id = await upload('later-secret.md');
    await setText(id, 'changed', 'user');
    startNewChat(true);
    const { conv } = await send();
    expect(isTemporary(id)).toBe(true);
    expect(await readText(id)).toBe('changed');
    expect(await db().nodes.get(id)).toBeUndefined();
    expect(await db().fileData.where('fileId').equals(id).count()).toBe(0);
    expect(await db().versions.where('fileId').equals(id).count()).toBe(0);
    expect((await userFs.listVersions(id)).map((v) => v.by)).toEqual(['user', 'upload']);
    await deleteConversation(conv.id);
    expect(await getFile(id)).toBeUndefined();
  });

  it('attached while the chat was temporary are stored once it is sent as one that is kept', async () => {
    startNewChat(true);
    const id = await upload('kept-after-all.md');
    startNewChat();
    const { conv } = await send();
    expect(isTemporary(id)).toBe(false);
    expect(await db().nodes.get(id)).toBeDefined();
    resetCatalog();
    expect(await readText(id)).toBe('text of kept-after-all.md');
    await deleteConversation(conv.id, true);
  });
});

describe("each conversation's attachments", () => {
  it('stay in the input box of the conversation they were attached in, and sending takes only its own', async () => {
    await upload('first.md');
    const { conv: a } = await send();
    const kept = await saved('for-a');
    await attachExisting([kept], a);
    startNewChat();
    expect(attached()).toEqual([]);
    const own = await upload('for-b.md');
    const { conv: b, attachments } = await send();
    expect(attachments.map((x) => x.fileId)).toEqual([own]);
    expect(attached(b.id)).toEqual([]);
    expect(attached(a.id)).toMatchObject([{ fileId: kept.id, name: 'for-a.md', reading: false }]);
    await deleteConversation(a.id);
    expect(attached(a.id)).toEqual([]);
    await deleteConversation(b.id);
  });

  it("of a new chat still being read stay with it once it is saved, and with the new chat that takes its place before", async () => {
    let reading = uploadFiles([new File(['x'], 'slow.md', { type: 'text/markdown' })], currentConv.value);
    expect(attached()).toMatchObject([{ name: 'slow.md', reading: true }]);
    // Turned into a temporary chat while it is read: it goes along, and is read there
    startNewChat(true);
    await reading;
    expect(attached()).toMatchObject([{ name: 'slow.md', reading: false }]);
    changeDraft(currentConv.value.id, () => ({ text: '', attachments: [] }));
    startNewChat();
    reading = uploadFiles([new File(['y'], 'later.md', { type: 'text/markdown' })], currentConv.value);
    const conv = await saveConversation(currentConv.value, 'a message');
    await reading;
    expect(attached(conv.id)).toMatchObject([{ name: 'later.md', reading: false }]);
    await deleteConversation(conv.id, true);
  });

  it('leave every input box when the file is deleted', async () => {
    await upload('one.md');
    const { conv } = await send();
    const gone = await saved('gone');
    await attachExisting([gone], conv);
    startNewChat();
    await attachExisting([gone], currentConv.value);
    await deleteFiles([gone.id]);
    expect(attached()).toEqual([]);
    expect(attached(conv.id)).toEqual([]);
    await deleteConversation(conv.id);
  });
});

describe('attaching from the Files tab to the conversation chosen', () => {
  it('adds the files to its input box, closes the preview and opens it; a new chat is the one not yet saved', async () => {
    await upload('first.md');
    const { conv } = await send();
    const file = await saved('chosen');
    startNewChat();
    mainView.value = { kind: 'files' };
    openPreview([{ fileId: file.id }]);
    await attachTo([file], conv.id);
    expect(preview.value).toBeNull();
    expect(mainView.value.kind).toBe('chat');
    expect(currentId.value).toBe(conv.id);
    expect(attached()).toMatchObject([{ fileId: file.id, reading: false }]);

    // A new chat: what was typed in the one not yet saved is kept
    startNewChat();
    changeDraft(currentConv.value.id, (d) => ({ ...d, text: 'half written' }));
    await openConversation(conv.id);
    mainView.value = { kind: 'files' };
    const other = await saved('other');
    await attachTo([other], null);
    expect(isDraft.value).toBe(true);
    expect(mainView.value.kind).toBe('chat');
    expect(draftOf(currentConv.value.id)).toMatchObject({ text: 'half written', attachments: [{ fileId: other.id }] });
    // Shown already, it stays as it is
    const shown = currentConv.value.id;
    mainView.value = { kind: 'files' };
    await attachTo([file], null);
    expect(currentConv.value.id).toBe(shown);
    expect(attached().map((a) => a.fileId)).toEqual([other.id, file.id]);
    // Not a temporary chat: one shown is left for a new one
    startNewChat(true);
    mainView.value = { kind: 'files' };
    await attachTo([other], null);
    expect(currentConv.value.temporary).toBeUndefined();
    expect(attached().map((a) => a.fileId)).toEqual([other.id, file.id]);
    await deleteConversation(conv.id);
  });
});
