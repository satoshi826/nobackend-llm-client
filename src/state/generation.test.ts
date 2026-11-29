// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { conversations, currentConv, loadConversations, openConversation } from './conversations';
import { switchSibling } from './generation';
import * as repo from '../lib/db/repo';
import { db, type MessageRecord } from '../lib/db/schema';

const msg = (id: string, parentId: string | null, role: 'user' | 'assistant', createdAt: number): MessageRecord => ({ id, conversationId: 'c', parentId, role, parts: [{ type: 'text', text: id }], createdAt, status: 'done' });

afterEach(async () => {
  await Promise.all(['conversations', 'messages'].map((t) => db().table(t).clear()));
  conversations.value = [];
});

describe('switching versions', () => {
  it('goes back to the answer last seen under a version, not to its latest', async () => {
    // q has two answers; under the first, a follow-up with two answers of its own, the older one being read
    const all = [msg('q', null, 'user', 1), msg('a1', 'q', 'assistant', 2), msg('f', 'a1', 'user', 3), msg('f1', 'f', 'assistant', 4), msg('f2', 'f', 'assistant', 5), msg('a2', 'q', 'assistant', 6)];
    for (const m of all) await repo.putMessage(m);
    await repo.putConversation({ id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 'f2', providerId: 'venice', modelId: 'm', systemPrompt: '', webSearch: 'off', pinned: 0, tags: [] });
    await loadConversations();
    await openConversation('c');
    await switchSibling('f2', -1);
    expect(currentConv.value.currentLeafId).toBe('f1');
    await switchSibling('a1', 1);
    expect(currentConv.value.currentLeafId).toBe('a2');
    await switchSibling('a2', -1);
    expect(currentConv.value.currentLeafId).toBe('f1');
  });
});
