// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { conversations, liveMessages, loadConversations, newChat, pathTo, saveConversation, saveMessage, updateConversation } from '../conversations';
import { currentConv, currentDraft, currentId, currentPath, deleteConversation, followInAddress, isDraft, messages, messagesLoaded, openConversation, shownId, startNewChat, takeWriting, whenMessagesLoaded, writingOf } from './open';
import { restoreRoute } from './router';
import { draftOf, setDraftText } from '../drafts';
import { chatOptionsOf, DEFAULT_CHAT_OPTIONS, setChatOptions } from '../chat-options';
import { DEFAULT_SETTINGS, settings } from '../settings';
import { beginRun, endRun, runs } from '../runs';
import { mainView } from './ui';
import { toast } from '../toast';
import * as repo from '../../lib/db/repo';
import { db, type Conversation, type MessageRecord } from '../../lib/db/schema';

const conv = (id: string, extra: Partial<Conversation> = {}): Conversation => ({
  id,
  title: id,
  createdAt: 1,
  updatedAt: 1,
  currentLeafId: null,
  providerId: 'venice',
  modelId: 'm',
  pinned: 0,
  tags: [],
  ...extra
});
const msg = (id: string, parentId: string | null, createdAt: number, extra: Partial<MessageRecord> = {}): MessageRecord => ({
  id,
  conversationId: 'c',
  parentId,
  role: parentId ? 'assistant' : 'user',
  parts: [{ type: 'text', text: id }],
  createdAt,
  status: 'done',
  ...extra
});

async function store(c: Conversation, list: MessageRecord[] = []) {
  await repo.putConversation(c);
  for (const m of list) await repo.putMessage(m);
  await loadConversations();
}

beforeAll(() => void followInAddress());
beforeEach(() => {
  settings.value = { ...DEFAULT_SETTINGS };
  startNewChat();
});
afterEach(async () => {
  vi.restoreAllMocks();
  liveMessages.clear();
  for (const c of await repo.listConversations()) await repo.deleteConversation(c.id);
  await Promise.all(['conversations', 'messages'].map((t) => db().table(t).clear()));
  conversations.value = [];
});

it('keeps a change made to a conversation while the list is read (after an import)', async () => {
  await store(conv('c'));
  const { listConversations } = repo;
  vi.spyOn(repo, 'listConversations').mockImplementationOnce(async () => {
    const read = await listConversations();
    await updateConversation({ title: 'Renamed' }, 'c');
    return read;
  });
  await loadConversations();
  expect(conversations.value.map((c) => c.title)).toEqual(['Renamed']);
});

describe('new chats (drafts)', () => {
  it('start as a draft with no address', () => {
    expect(isDraft.value).toBe(true);
    expect(currentConv.value).toMatchObject({ currentLeafId: null });
    expect(currentConv.value.temporary).toBeUndefined();
    expect(currentPath.value).toEqual([]);
    expect(location.hash).toBe('');
        startNewChat(true);
    expect(newChat.value.temporary).toBe(true);
  });

  it('change only the draft until it is saved', async () => {
    const id = newChat.value.id;
    await updateConversation({ title: 'Other' }, id);
    expect(newChat.value).toMatchObject({ id, title: 'Other' });
    expect(await repo.listConversations()).toEqual([]);
  });

  it('are saved on the first send with the id they had, titled from the first message, and get an address', async () => {
    const id = newChat.value.id;
    await setChatOptions({ maxTokens: 2000 }, currentId.value);
    const c = await saveConversation(currentConv.value, `  Hello\n\n world ${'x'.repeat(60)} `);
    expect(c.title).toBe(`Hello world ${'x'.repeat(28)}…`);
    expect(c.id).toBe(id);
    expect(currentId.value).toBe(c.id);
    expect(conversations.value[0]!.id).toBe(c.id);
    expect(await repo.getConversation(c.id)).toMatchObject({ id });
    expect(location.hash).toBe(`#/c/${c.id}`);
    // What was chosen for it stays with it, and the next new chat starts from the defaults
    expect(chatOptionsOf(c).maxTokens).toBe(2000);
    expect((await repo.getConversation(c.id))?.options).toEqual({ maxTokens: 2000 });
    startNewChat();
    expect(chatOptionsOf(newChat.value).maxTokens).toBeNull();
    await openConversation(c.id);
    // already saved: the same conversation comes back
    expect((await saveConversation(currentConv.value, 'again')).id).toBe(c.id);
    // A change along the way is saved with it; back at the defaults, nothing is stored
    await setChatOptions({ off: new Set(['web']), maxTokens: null }, currentId.value);
    expect((await repo.getConversation(c.id))?.options).toEqual({ off: ['web'] });
    expect(chatOptionsOf(conversations.value[0]!).off).toEqual(new Set(['web']));
    await setChatOptions(DEFAULT_CHAT_OPTIONS, currentId.value);
    expect((await repo.getConversation(c.id))?.options).toBeUndefined();
  });

  it('as a temporary chat, keep a task started before the first message out of the database', async () => {
    startNewChat(true);
    const task = { id: 'early', kind: 'render', conversationId: currentConv.value.id, createdAt: 1, fileId: 'f' };
    await repo.saveTask(task);
    expect(await repo.listTasks()).toEqual([]);
    startNewChat();
    await repo.saveTask(task);
    expect(await repo.listTasks()).toEqual([task]);
    await repo.removeTask(task.id);
  });

  it('as a temporary chat, are never written and get no address', async () => {
    startNewChat(true);
    const c = await saveConversation(currentConv.value, 'secret');
    expect(c.temporary).toBe(true);
    expect(await db().conversations.get(c.id)).toBeUndefined();
    expect(location.hash).toBe('');
  });

  it('get a default title from an empty first message', async () => {
    expect((await saveConversation(currentConv.value, '   ')).title).toBe('新しいチャット');
  });
});

describe("each conversation's input box", () => {
  it('keeps its own draft: another opened shows its own (empty when it has none), and the first is there again', async () => {
    await store(conv('a'));
    await store(conv('b'));
    await openConversation('a');
    setDraftText(currentConv.value.id, 'for a');
    void openConversation('b');
    // At once, before its messages are read
    expect(currentDraft.value.text).toBe('');
    setDraftText(currentConv.value.id, 'for b');
    void openConversation('a');
    expect(currentDraft.value.text).toBe('for a');
    expect(draftOf('b').text).toBe('for b');
    await deleteConversation('a');
    await deleteConversation('b');
    expect(draftOf('a').text).toBe('');
    expect(draftOf('b').text).toBe('');
  });

  it("of a new chat stays with it once saved, and goes to a new chat that takes its place before (a temporary chat turned on and off)", async () => {
    setDraftText(newChat.value.id, 'hello');
    startNewChat(true);
    expect(currentDraft.value.text).toBe('hello');
    startNewChat(false);
    expect(currentDraft.value.text).toBe('hello');
    const c = await saveConversation(currentConv.value, 'hello');
    expect(currentDraft.value.text).toBe('hello');
    // Saved, it keeps its own: the next new chat starts empty
    startNewChat();
    expect(currentDraft.value.text).toBe('');
    expect(draftOf(c.id).text).toBe('hello');
    await deleteConversation(c.id);
    expect(draftOf(c.id).text).toBe('');
  });
});

describe('opening a conversation', () => {
  it('treats replies left streaming by a reload as stopped, and prefers newer copies in memory', async () => {
    await store(conv('c', { currentLeafId: 'a1' }), [msg('u1', null, 1), msg('a1', 'u1', 2, { status: 'streaming' }), msg('a2', 'u1', 3, { status: 'streaming' })]);
    liveMessages.set('a2', msg('a2', 'u1', 3, { status: 'streaming', parts: [{ type: 'text', text: 'live' }] }));
    liveMessages.set('a3', msg('a3', 'u1', 4, { status: 'streaming' }));
    await openConversation('c');
    const byId = Object.fromEntries(messages.value.map((m) => [m.id, m]));
    // Not told, to the user or the model, as the user's stop
    expect(byId.a1).toMatchObject({ status: 'aborted', meta: { finishReason: 'closed' } });
    expect(byId.a2!.parts).toEqual([{ type: 'text', text: 'live' }]);
    expect(byId.a3!.status).toBe('streaming');
    expect(location.hash).toBe('#/c/c');
    expect(mainView.value).toEqual({ kind: 'chat' });
  });

  it('repairs a leaf that points at a message that was never written', async () => {
    await store(conv('c', { currentLeafId: 'missing' }), [msg('u1', null, 1), msg('a1', 'u1', 2)]);
    await openConversation('c');
    expect(currentConv.value.currentLeafId).toBe('a1');
    expect((await repo.getConversation('c'))?.currentLeafId).toBe('a1');
    expect(currentPath.value.map((m) => m.id)).toEqual(['u1', 'a1']);
  });

  it('keeps its path while other conversations, or its own fields but the leaf, change', async () => {
    await store(conv('c', { currentLeafId: 'a1' }), [msg('u1', null, 1), msg('a1', 'u1', 2)]);
    await store(conv('d'));
    await openConversation('c');
    const path = currentPath.value;
    await updateConversation({ title: 'renamed' }, 'd');
    await updateConversation({ pinned: 1 }, 'c');
    expect(currentPath.value).toBe(path);
    await updateConversation({ currentLeafId: 'u1' }, 'c');
    expect(currentPath.value.map((m) => m.id)).toEqual(['u1']);
  });

  it('opens from the address after a reload, and ignores addresses of conversations that do not exist', async () => {
    await store(conv('c', { currentLeafId: 'u1' }), [msg('u1', null, 1)]);
    await restoreRoute('#/c/nope');
    expect(isDraft.value).toBe(true);
    await restoreRoute('#/c/c');
    expect(currentId.value).toBe('c');
  });
});

/** A conversation of `n` messages in a line (`<id>-0` … `<id>-<n-1>`), with a second version of its last message */
async function storeLong(id: string, n: number) {
  const list = Array.from({ length: n }, (_, i) => msg(`${id}-${i}`, i ? `${id}-${i - 1}` : null, i + 1, { conversationId: id }));
  list.push(msg(`${id}-v`, `${id}-${n - 2}`, n + 1, { conversationId: id }));
  await store(conv(id, { currentLeafId: `${id}-${n - 1}` }), list);
}

/** What the messages held each time they changed: whose, which, and whether they were all read */
function watchMessages() {
  const seen: { shown: string | null; ids: string[]; loaded: boolean; list: MessageRecord[] }[] = [];
  const stop = messages.subscribe((list) => seen.push({ shown: shownId.peek(), ids: list.map((m) => m.id), loaded: messagesLoaded.peek(), list }));
  seen.length = 0;
  return { seen, stop };
}

describe('opening a long conversation', () => {
  it('chooses it at once, shows the latest of its path with their versions, then the rest, keeping what is shown', async () => {
    await storeLong('c', 40);
    const { seen, stop } = watchMessages();
    const opened = openConversation('c');
    // Chosen before anything is read; nothing of it is shown yet
    expect(currentId.value).toBe('c');
    expect(shownId.value).toBe(newChat.value.id);
    expect(messagesLoaded.value).toBe(false);
    await opened;
    stop();
    expect(seen).toHaveLength(2);
    // First the latest 16 of the path and the other version of the last one; the whole path waits for the rest
    expect(seen[0]!.shown).toBe('c');
    expect(seen[0]!.loaded).toBe(false);
    expect(seen[0]!.ids.sort()).toEqual([...Array.from({ length: 16 }, (_, i) => `c-${24 + i}`), 'c-v'].sort());
    // Then every message, with the objects already shown kept (what shows them is not drawn again)
    expect(seen[1]!.ids).toHaveLength(41);
    expect(seen[1]!.loaded).toBe(true);
    const last = (s: (typeof seen)[number]) => s.list.find((m) => m.id === 'c-39');
    expect(last(seen[1]!)).toBe(last(seen[0]!));
    expect(currentPath.value.map((m) => m.id)).toEqual(Array.from({ length: 40 }, (_, i) => `c-${i}`));
  });

  it('reads a short one in one go', async () => {
    await storeLong('c', 6);
    const { seen, stop } = watchMessages();
    await openConversation('c');
    stop();
    expect(seen.map((s) => [s.ids.length, s.loaded])).toEqual([[7, true]]);
  });

  it('shows the messages saved while it was read, not the older copies read', async () => {
    await storeLong('c', 40);
    const opened = openConversation('c');
    // Saved after the reading began: the copy read may be the older one
    await saveMessage(msg('c-39', 'c-38', 40, { conversationId: 'c', parts: [{ type: 'text', text: 'newer' }] }));
    await saveMessage(msg('c-new', 'c-39', 41, { conversationId: 'c' }));
    await opened;
    expect(messages.value.find((m) => m.id === 'c-39')?.parts).toEqual([{ type: 'text', text: 'newer' }]);
    expect(messages.value.some((m) => m.id === 'c-new')).toBe(true);
  });

  it('drops a conversation still being read when another is chosen: nothing of it shows', async () => {
    await storeLong('a', 40);
    await storeLong('b', 40);
    const { seen, stop } = watchMessages();
    const first = openConversation('a');
    const second = openConversation('b');
    await Promise.all([first, second]);
    stop();
    expect(seen.every((s) => s.shown === 'b' && s.ids.every((id) => id.startsWith('b-')))).toBe(true);
    expect(messagesLoaded.value).toBe(true);
    expect(messages.value).toHaveLength(41);
  });

  it('goes back to the one shown at once when it is chosen again while another is read', async () => {
    await storeLong('a', 40);
    await storeLong('b', 40);
    await openConversation('a');
    const { seen, stop } = watchMessages();
    const toB = openConversation('b');
    await openConversation('a');
    await toB;
    stop();
    expect(seen).toEqual([]);
    expect([currentId.value, shownId.value, messagesLoaded.value]).toEqual(['a', 'a', true]);
  });

  it('lets what needs the whole history wait for it, and reads the path of a conversation not shown', async () => {
    await storeLong('a', 40);
    await storeLong('b', 40);
    const opened = openConversation('a');
    await whenMessagesLoaded();
    expect(messagesLoaded.value).toBe(true);
    expect(currentPath.value).toHaveLength(40);
    await opened;
    expect((await pathTo('b', 'b-v')).map((m) => m.id)).toEqual([...Array.from({ length: 39 }, (_, i) => `b-${i}`), 'b-v']);
  });
});

describe('conversation list', () => {
  it('lists pinned conversations first, then the most recently updated', async () => {
    await repo.putConversation(conv('old', { updatedAt: 1 }));
    await repo.putConversation(conv('pinned', { updatedAt: 0, pinned: 1 }));
    await repo.putConversation(conv('new', { updatedAt: 9 }));
    await loadConversations();
    expect(conversations.value.map((c) => c.id)).toEqual(['pinned', 'new', 'old']);
  });

  it('goes back to a new chat when the open conversation is deleted', async () => {
    await store(conv('c'), [msg('u1', null, 1)]);
    await openConversation('c');
    beginRun('c');
    await deleteConversation('c');
    expect(runs.value.get('c')?.signal.aborted).toBe(true);
    endRun('c');
    expect(isDraft.value).toBe(true);
    expect(conversations.value).toEqual([]);
    expect(await repo.listMessages('c')).toEqual([]);
  });

  it('leaves the list at once, and comes back to its place with a toast saying why when it cannot be deleted', async () => {
    await store(conv('a', { updatedAt: 3 }));
    await store(conv('b', { updatedAt: 2 }));
    await store(conv('c', { updatedAt: 1 }));
    const order = conversations.value.map((c) => c.id);
    vi.spyOn(repo, 'deleteConversation').mockRejectedValueOnce(new Error('The disk is full'));
    const removing = deleteConversation('b');
    expect(conversations.value.map((c) => c.id)).toEqual(['a', 'c']);
    await removing;
    expect(conversations.value.map((c) => c.id)).toEqual(order);
    expect(toast.value).toEqual({ text: 'The disk is full', kind: 'error' });
    expect(await repo.getConversation('b')).toMatchObject({ id: 'b' });
  });
});

describe('a message being written', () => {
  it('grows in its own signal; the messages change only when it starts and ends', () => {
    const m = (text: string, status: 'streaming' | 'done'): MessageRecord => ({ id: 'w1', conversationId: 'c', parentId: null, role: 'assistant', createdAt: 1, status, parts: [{ type: 'text', text }] });
    // It starts: the messages take it, and it gets its own signal
    expect([...takeWriting(new Map([['w1', m('a', 'streaming')]])).keys()]).toEqual(['w1']);
    expect(writingOf('w1')?.value).toMatchObject({ status: 'streaming' });
    // It grows: only its signal changes
    expect(takeWriting(new Map([['w1', m('ab', 'streaming')]])).size).toBe(0);
    expect(writingOf('w1')!.value.parts).toEqual([{ type: 'text', text: 'ab' }]);
    // It ends: the messages take the last copy, and the signal goes
    expect([...takeWriting(new Map([['w1', m('abc', 'done')]])).keys()]).toEqual(['w1']);
    expect(writingOf('w1')).toBeUndefined();
  });
});

describe('saving a message', () => {
  it('adds it to the open conversation, replaces its older copy, and keeps one being written in memory until it ends', async () => {
    await store(conv('c'), [msg('u1', null, 1)]);
    await openConversation('c');
    await saveMessage(msg('a1', 'u1', 2, { status: 'streaming' }));
    expect(messages.value.map((m) => m.id)).toEqual(['u1', 'a1']);
    expect(liveMessages.get('a1')?.status).toBe('streaming');
    await saveMessage(msg('a1', 'u1', 2, { parts: [{ type: 'text', text: 'done' }] }));
    expect(messages.value.map((m) => m.parts)).toEqual([[{ type: 'text', text: 'u1' }], [{ type: 'text', text: 'done' }]]);
    expect(liveMessages.has('a1')).toBe(false);
    expect((await repo.listMessages('c')).map((m) => m.id).sort()).toEqual(['a1', 'u1']);
  });

  it('shows a message being written once a frame, as a copy that keeps the parts that did not change', async () => {
    await store(conv('c'), [msg('u1', null, 1)]);
    await openConversation('c');
    const w: MessageRecord = msg('a1', 'u1', 2, { status: 'streaming', parts: [{ type: 'text', text: 'a' }] });
    await saveMessage(w);
    const first = messages.value[1]!;
    expect(first).not.toBe(w);
    // The writer goes on changing its own object: the screen takes a copy of it at the next frame
    w.parts.push({ type: 'text', text: 'b' });
    await saveMessage(w);
    w.parts[1] = { type: 'text', text: 'bc' };
    await saveMessage(w);
    expect(writingOf('a1')?.value ?? first).toBe(first);
    await new Promise((r) => requestAnimationFrame(r));
    const shown = writingOf('a1')!.value;
    expect(shown.parts).toEqual([{ type: 'text', text: 'a' }, { type: 'text', text: 'bc' }]);
    expect(shown.parts[0]).toBe(first.parts[0]);
    expect(liveMessages.get('a1')).toBe(w);
  });

  it('only saves a message of a conversation that is not open, and keeps a temporary chat’s out of the database', async () => {
    await store(conv('c'), [msg('u1', null, 1)]);
    await store(conv('t', { temporary: true }));
    await openConversation('c');
    await saveMessage(msg('t1', null, 1, { conversationId: 't' }));
    expect(messages.value.map((m) => m.id)).toEqual(['u1']);
    expect((await repo.listMessages('t')).map((m) => m.id)).toEqual(['t1']);
    expect(await db().messages.get('t1')).toBeUndefined();
  });
});
