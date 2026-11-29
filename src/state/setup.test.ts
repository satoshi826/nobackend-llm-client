// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { conversations, loadConversations, openConversation, startNewChat } from './conversations';
import { keyInfos } from './keys';
import { DEFAULT_SETTINGS, settings } from './settings';
import { chatSetup, needsSetup, shownSetup } from './setup';
import { editUserMessage, regenerate } from './generation';
import { heldEdit, modal } from './ui';
import * as repo from '../lib/db/repo';
import { db, type Conversation, type MessageRecord } from '../lib/db/schema';

const conv = (id: string): Conversation => ({ id, title: id, createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'venice', modelId: 'm', systemPrompt: '', webSearch: 'off', pinned: 0, tags: [] });

beforeEach(async () => {
  settings.value = { ...DEFAULT_SETTINGS };
  keyInfos.value = {};
  await repo.putConversation(conv('a'));
  await repo.putConversation(conv('b'));
  await loadConversations();
  startNewChat();
});
afterEach(async () => {
  await Promise.all(['conversations', 'messages'].map((t) => db().table(t).clear()));
  conversations.value = [];
  modal.value = null;
  heldEdit.value = null;
});

describe('setup before sending', () => {
  it('shows the first-run choice in a new chat', () => {
    expect(shownSetup.value).toBe('choose');
  });

  it('opens a saved conversation without a key, and asks for one only when the user sends', async () => {
    await openConversation('a');
    expect(chatSetup.value).toBe('choose');
    expect(shownSetup.value).toBeNull();
    expect(needsSetup()).toBe(true);
    expect(shownSetup.value).toBe('choose');
    // Opening another conversation goes back to reading
    await openConversation('b');
    expect(shownSetup.value).toBeNull();
  });

  it('follows a key set from there with the passphrase offer, which never holds a message back', async () => {
    await openConversation('a');
    needsSetup();
    keyInfos.value = { venice: { present: true, encrypted: false, locked: false } };
    settings.value = { ...settings.value, enabledProviders: ['venice'] };
    expect(shownSetup.value).toBe('passphrase');
    expect(needsSetup()).toBe(false);
    settings.value = { ...settings.value, passphrasePrompted: true };
    expect(shownSetup.value).toBeNull();
  });

  it('asks the same way when the user regenerates an answer or sends an edited message, and sends nothing', async () => {
    const question: MessageRecord = { id: 'q', conversationId: 'a', parentId: null, role: 'user', parts: [{ type: 'text', text: 'Hi' }], createdAt: 1, status: 'done' };
    const answer: MessageRecord = { id: 'r', conversationId: 'a', parentId: 'q', role: 'assistant', parts: [{ type: 'text', text: 'Hello' }], createdAt: 2, status: 'done' };
    await repo.putMessage(question);
    await repo.putMessage(answer);
    await repo.putConversation({ ...conv('a'), currentLeafId: 'r' });
    await loadConversations();
    for (const ask of [() => regenerate('r'), () => editUserMessage('q', 'Hi again')]) {
      await openConversation('b');
      await openConversation('a');
      await ask();
      expect(shownSetup.value).toBe('choose');
      // Not Settings and a toast, as before a key was needed here
      expect(modal.value).toBeNull();
    }
    expect(await db().table('messages').count()).toBe(2);
    // The edited text is kept for when the conversation shows again
    expect(heldEdit.value).toEqual({ messageId: 'q', text: 'Hi again' });
  });
});
