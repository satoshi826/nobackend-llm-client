import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, type Conversation, type MessageRecord } from './schema';
import * as repo from './repo';
import { clearConversationCopy, conversationOf, copiedConversations, COPY_LIMIT, restoreConversationCopy, writeConversationCopy } from './conversation-copy';
import { MIRROR_LIMIT } from './mirror';

/** localStorage as a browser has it, in memory, refusing what passes its size */
function fakeStorage(): Storage & { size: () => number } {
  const m = new Map<string, string>();
  const size = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    size,
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => {
      if (size() - (m.get(k)?.length ?? -k.length) + v.length > 5_242_880) throw new DOMException('full', 'QuotaExceededError');
      m.set(k, v);
    },
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear()
  };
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
/** Text that does not compress (its size in the copy is about its length) */
const noise = (chars: number) => Array.from({ length: Math.ceil(chars / 60_000) }, () => Buffer.from(crypto.getRandomValues(new Uint8Array(45_000))).toString('base64')).join('').slice(0, chars);
const emptyDatabase = () => Promise.all(db().tables.map((t) => t.clear()));
const write = (...ids: string[]) => writeConversationCopy(new Set(ids));
const copied = () => copiedConversations().ids.sort();

let storage: ReturnType<typeof fakeStorage>;
beforeEach(() => {
  storage = fakeStorage();
  vi.stubGlobal('localStorage', storage);
});
afterEach(async () => {
  await emptyDatabase();
  vi.unstubAllGlobals();
});

describe('the copy of conversations in localStorage', () => {
  it('keeps each conversation with its messages, and brings them back into an emptied database', async () => {
    await repo.putConversation(conversation('c1', { workDirId: 'd1' }));
    await repo.putMessage(message('m1', 'c1', 'Plan a trip to 京都 🏯'));
    await repo.putMessage({ ...message('m2', 'c1', ''), role: 'assistant', parentId: 'm1', parts: [{ type: 'text', text: 'Day 1' }, { type: 'tool', toolCallId: 't1', name: 'fetch_url', argsText: '{}', state: 'output-available' }] });
    await repo.putConversation(conversation('c2'));
    // Not named, and copied all the same: the copy did not have them
    await write();
    expect(copied()).toEqual(['c1', 'c2']);

    await emptyDatabase();
    expect(await restoreConversationCopy()).toEqual({ conversations: 2, messages: 2 });
    expect(await repo.getConversation('c1')).toMatchObject({ title: 'Trip c1', workDirId: 'd1' });
    expect(await repo.getMessage('m1')).toEqual(message('m1', 'c1', 'Plan a trip to 京都 🏯'));
    // As stored: tool calls too
    expect((await repo.getMessage('m2'))?.parts).toHaveLength(2);
  });

  it('writes again only the conversations named, and drops one that is gone', async () => {
    await repo.putConversation(conversation('c1'));
    await repo.putConversation(conversation('c2'));
    await write();
    await repo.putConversation(conversation('c1', { title: 'Renamed' }));
    const set = vi.spyOn(storage, 'setItem');
    await write();
    expect(set).not.toHaveBeenCalled();
    await write('c1');
    expect(set).toHaveBeenCalledTimes(1);
    await db().conversations.delete('c2');
    await write('c2');
    expect(copied()).toEqual(['c1']);
  });

  it('leaves out pictures a message holds itself, which are no text', async () => {
    await repo.putConversation(conversation('c1'));
    await repo.putMessage({ ...message('m1', 'c1', ''), parts: [{ type: 'tool', toolCallId: 't1', name: 'preview_page', argsText: '{}', state: 'output-available', modelMedia: [{ type: 'media', name: 'shot', mimeType: 'image/png', text: 'A screenshot', data: noise(200_000) }] }] });
    await write();
    expect(copiedConversations().size).toBeLessThan(1000);
    await emptyDatabase();
    await restoreConversationCopy();
    expect((await repo.getMessage('m1'))?.parts[0]).toMatchObject({ modelMedia: [{ name: 'shot', text: 'A screenshot' }] });
  });

  it('holds the newest that fit, drops the oldest first, and takes them back when there is room again', async () => {
    for (let i = 1; i <= 5; i++) {
      await repo.putConversation(conversation(`c${i}`, { updatedAt: i }));
      await repo.putMessage(message(`m${i}`, `c${i}`, noise(700_000)));
    }
    await write();
    expect(copied()).toEqual(['c2', 'c3', 'c4', 'c5']);
    expect(copiedConversations().size).toBeLessThan(COPY_LIMIT);
    // The oldest is written to again: the newest now
    await repo.putConversation(conversation('c1', { updatedAt: 6 }));
    await write('c1');
    expect(copied()).toEqual(['c1', 'c3', 'c4', 'c5']);
    await db().conversations.delete('c5');
    await write('c5');
    expect(copied()).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  it('leaves out one conversation too large for the copy, and keeps the older ones', async () => {
    await repo.putConversation(conversation('c1', { updatedAt: 1 }));
    await repo.putConversation(conversation('c2', { updatedAt: 2 }));
    await repo.putMessage(message('m2', 'c2', noise(2_000_000)));
    await write();
    expect(copied()).toEqual(['c1']);
    // Known not to fit: not read again until it changes
    const get = vi.spyOn(db().conversations, 'get');
    await write();
    expect(get).not.toHaveBeenCalled();
  });

  it('gives way to what else localStorage holds, with room left for the skills copy to grow', async () => {
    for (let i = 1; i <= 4; i++) {
      await repo.putConversation(conversation(`c${i}`, { updatedAt: i }));
      await repo.putMessage(message(`m${i}`, `c${i}`, noise(700_000)));
    }
    await write();
    expect(copied()).toHaveLength(4);
    storage.setItem('something else', noise(1_500_000));
    await write('c4');
    expect(copied()).toEqual(['c3', 'c4']);
    storage.setItem('nobackend-llm-client:mirror:skills', 'x'.repeat(MIRROR_LIMIT));
    storage.setItem('a log', 'x'.repeat(100_000));
    await write('c4');
    expect(copied()).toEqual(['c3', 'c4']);
  });

  it('leaves out temporary chats, keeps a conversation already in the database, and skips an entry it cannot read', async () => {
    await repo.putConversation(conversation('c1'));
    await db().conversations.put(conversation('t1', { temporary: true }));
    await write('c1', 't1');
    expect(copied()).toEqual(['c1']);
    storage.setItem('nobackend-llm-client:conversation:bad', 'AAAA');
    await repo.putConversation(conversation('c1', { title: 'Renamed' }));
    expect(await restoreConversationCopy()).toEqual({ conversations: 0, messages: 0 });
    expect((await repo.getConversation('c1'))?.title).toBe('Renamed');
  });

  it('tells the conversation of a row, and is removed whole', async () => {
    expect(conversationOf('conversations', { id: 'c1' })).toBe('c1');
    expect(conversationOf('messages', { id: 'm1', conversationId: 'c1' })).toBe('c1');
    expect(conversationOf('skills', { id: 's1' })).toBeNull();
    await repo.putConversation(conversation('c1'));
    await write();
    clearConversationCopy();
    expect(storage).toHaveLength(0);
  });
});
