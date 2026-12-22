// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conversations, currentConv, loadConversations, openConversation } from './conversations';
import { regenerate, seeMessage, sendMessage, switchSibling } from './generation';
import { keyInfos } from './keys';
import { models } from './models';
import { runs } from './runs';
import { DEFAULT_SETTINGS, settings } from './settings';
import { messageToSee } from './ui';
import * as repo from '../lib/db/repo';
import type { RunOptions } from '../lib/chat/runner';
import { db, type Conversation, type MessageRecord } from '../lib/db/schema';

// The model's answer, with no provider asked
vi.mock('../lib/chat/runner', async (original) => ({
  ...(await original<typeof import('../lib/chat/runner')>()),
  runAssistant: async (o: RunOptions) => {
    const m: MessageRecord = { ...o.draft, status: 'done', parts: [{ type: 'text', text: 'ok' }] };
    o.onUpdate(m);
    await o.persist(m);
    return m;
  }
}));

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
    await repo.putConversation({ id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 'f2', providerId: 'venice', modelId: 'm', pinned: 0, tags: [] });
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

describe('showing a message of another version', () => {
  it('goes to the version it is in, and asks its list to bring it into view', async () => {
    for (const m of [msg('s-q', null, 'user', 1), msg('s-a1', 's-q', 'assistant', 2), msg('s-f', 's-a1', 'user', 3), msg('s-a2', 's-q', 'assistant', 4)]) await repo.putMessage({ ...m, conversationId: 'see' });
    await repo.putConversation({ id: 'see', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 's-a2', providerId: 'venice', modelId: 'm', pinned: 0, tags: [] });
    await loadConversations();
    await openConversation('see');
    await seeMessage('s-a1');
    expect([currentConv.value.currentLeafId, messageToSee.value]).toEqual(['s-f', 's-a1']);
  });
});

describe('two answers started at once', () => {
  const conv: Conversation = { id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 'a1', providerId: 'venice', modelId: 'm', pinned: 0, tags: [] };
  beforeEach(async () => {
    settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice'], autoCompact: false };
    keyInfos.value = { venice: { present: true } };
    models.value = [{ providerId: 'venice', id: 'm', name: 'm', capabilities: {}, source: 'fetched' }];
    await repo.putMessage(msg('q', null, 'user', 1));
    await repo.putMessage(msg('a1', 'q', 'assistant', 2));
    await repo.putConversation(conv);
    await loadConversations();
    await openConversation('c');
  });

  it('makes one new version when regenerating is asked twice', async () => {
    await Promise.all([regenerate('a1'), regenerate('a1')]);
    expect((await repo.listMessages('c')).filter((m) => m.role === 'assistant')).toHaveLength(2);
    expect(runs.value.has('c')).toBe(false);
  });

  it('saves and answers one of two sends, and gives the other back', async () => {
    const sent = await Promise.all([sendMessage('one'), sendMessage('two')]);
    expect(sent).toEqual([true, false]);
    await vi.waitFor(() => expect(runs.value.has('c')).toBe(false));
    const all = await repo.listMessages('c');
    expect(all.flatMap((m) => (m.role === 'user' && m.id !== 'q' ? m.parts : []))).toEqual([{ type: 'text', text: 'one' }]);
    expect(all.filter((m) => m.role === 'assistant')).toHaveLength(2);
  });
});
