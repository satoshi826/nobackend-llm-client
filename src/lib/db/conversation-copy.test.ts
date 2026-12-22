import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, type Conversation, type MessageRecord } from './schema';
import * as repo from './repo';
import { clearConversationCopy, conversationOf, copiedConversations, restoreConversationCopy, unmatchedConversations, writeConversationCopy } from './conversation-copy';

/** Cache Storage as a browser has it, in memory (Node has none): what each cache holds by address */
function fakeCaches() {
  const all = new Map<string, Map<string, string>>();
  const open = (name: string) => {
    const held = all.get(name) ?? new Map<string, string>();
    all.set(name, held);
    return Promise.resolve({
      keys: () => Promise.resolve([...held.keys()].map((u) => new Request(u))),
      match: (u: string) => Promise.resolve(held.has(u) ? new Response(held.get(u)) : undefined),
      put: async (u: string, r: Response) => void held.set(u, await r.text()),
      delete: (u: string) => Promise.resolve(held.delete(u))
    });
  };
  vi.stubGlobal('caches', { open });
  vi.stubGlobal('location', new URL('https://app.example/'));
  return all;
}

const conversation = (id: string, over: Partial<Conversation> = {}): Conversation => ({ id, title: `Trip ${id}`, createdAt: 1, updatedAt: 1, currentLeafId: null, providerId: 'venice', modelId: 'm', pinned: 0, tags: [], ...over });
const message = (id: string, conversationId: string, text: string): MessageRecord => ({
  id,
  conversationId,
  parentId: null,
  createdAt: 1,
  status: 'done',
  role: 'user',
  parts: [{ type: 'text', text }]
});
const emptyDatabase = () => Promise.all(db().tables.map((t) => t.clear()));

let held: Map<string, Map<string, string>>;
beforeEach(() => {
  held = fakeCaches();
});
afterEach(async () => {
  await emptyDatabase();
  vi.unstubAllGlobals();
});

describe('the copy of conversations in Cache Storage', () => {
  it('keeps each conversation with its messages as one entry, and brings them back into an emptied database', async () => {
    await repo.putConversation(conversation('c1', { workDirId: 'd1' }));
    await repo.putMessage(message('m1', 'c1', 'Plan a trip to Kyoto'));
    await repo.putMessage({ ...message('m2', 'c1', 'Day 1: Fushimi Inari'), role: 'assistant', parentId: 'm1', parts: [{ type: 'text', text: 'Day 1' }, { type: 'tool', toolCallId: 't1', name: 'fetch_url', argsText: '{}', state: 'output-available' }] });
    await repo.putConversation(conversation('c2'));
    await writeConversationCopy(['c1', 'c2']);
    expect((await copiedConversations()).sort()).toEqual(['c1', 'c2']);
    expect([...held.get('data-copy-v1')!.keys()][0]).toMatch(/^https:\/\/app\.example\/data-copy\/[^/]+\/c1$/);

    await emptyDatabase();
    expect(await restoreConversationCopy()).toEqual({ conversations: 2, messages: 2 });
    expect(await repo.getConversation('c1')).toMatchObject({ title: 'Trip c1', workDirId: 'd1' });
    // As stored: tool calls too
    expect((await repo.getMessage('m2'))?.parts).toHaveLength(2);
  });

  it('writes again only the conversations named, and drops one that is gone', async () => {
    await repo.putConversation(conversation('c1'));
    await repo.putConversation(conversation('c2'));
    await writeConversationCopy(['c1', 'c2']);
    await db().conversations.delete('c2');
    await writeConversationCopy(['c2']);
    expect(await copiedConversations()).toEqual(['c1']);
  });

  it('finds the conversations the copy and the database do not agree on', async () => {
    await repo.putConversation(conversation('c1'));
    await repo.putConversation(conversation('c2'));
    await writeConversationCopy(['c1']);
    await db().conversations.delete('c1');
    expect((await unmatchedConversations()).sort()).toEqual(['c1', 'c2']);
  });

  it('leaves out temporary chats, keeps a conversation already in the database, and skips an entry it cannot read', async () => {
    await repo.putConversation(conversation('c1'));
    await db().conversations.put(conversation('t1', { temporary: true }));
    await writeConversationCopy(['c1', 't1']);
    expect(await copiedConversations()).toEqual(['c1']);
    const cache = held.get('data-copy-v1')!;
    cache.set(`${[...cache.keys()][0]!.replace(/c1$/, 'bad')}`, '{"conversation":{}}');
    await repo.putConversation(conversation('c1', { title: 'Renamed' }));
    expect(await restoreConversationCopy()).toEqual({ conversations: 0, messages: 0 });
    expect((await repo.getConversation('c1'))?.title).toBe('Renamed');
  });

  it('tells the conversation of a row, and is removed whole', async () => {
    expect(conversationOf('conversations', { id: 'c1' })).toBe('c1');
    expect(conversationOf('messages', { id: 'm1', conversationId: 'c1' })).toBe('c1');
    expect(conversationOf('skills', { id: 's1' })).toBeNull();
    await repo.putConversation(conversation('c1'));
    await writeConversationCopy(['c1']);
    await clearConversationCopy();
    expect(await copiedConversations()).toEqual([]);
  });
});
