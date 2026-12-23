// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conversations, currentConv, currentId, draft, loadConversations, openConversation, removeConversation, startNewChat } from './conversations';
import { compactConversation, compacting } from './compaction';
import { continueReply, regenerate, seeMessage, sendMessage, stopAndSend, switchSibling } from './generation';
import { keyInfos } from './keys';
import { models } from './models';
import { runs, stopGeneration } from './runs';
import { DEFAULT_SETTINGS, settings } from './settings';
import { setChatOptions } from './chat-options';
import { registerToolProvider } from './tool-registry';
import type { Tool } from '../lib/tools/types';
import { fake } from '../test-fakes';
import { messageToSee } from './ui';
import { pathToLeaf } from '../lib/chat/tree';
import * as repo from '../lib/db/repo';
import type { RunOptions } from '../lib/chat/runner';
import { db, type Conversation, type Draft, type MessageRecord } from '../lib/db/schema';
import { draftOf, setDraftText } from './drafts';
import { takeBack, turnOf, waitingIn } from './waiting';

/** Holds the next answer (or summary) until it is let go */
let held: Promise<void> | undefined;
/** What each request was given: its conversation, its history and how many tools */
const asked: { conv: string; history: string[]; tools: number; followed?: () => boolean }[] = [];
/** How the next request ends in place of an answer */
let failing: ((o: RunOptions) => Partial<MessageRecord>) | undefined;

// The model's answer, with no provider asked
vi.mock('../lib/chat/runner', async (original) => ({
  ...(await original<typeof import('../lib/chat/runner')>()),
  runAssistant: async (o: RunOptions) => {
    asked.push({ conv: o.draft.conversationId, history: o.history.map((m) => m.id), tools: o.tools?.length ?? 0, followed: o.followed });
    await held;
    const m: MessageRecord = { ...o.draft, status: o.signal.aborted ? 'aborted' : 'done', parts: [{ type: 'text', text: 'ok' }], ...failing?.(o) };
    failing = undefined;
    o.onUpdate(m);
    await o.persist(m);
    return m;
  }
}));

const said = (text: string): Draft => ({ text, attachments: [] });

const msg = (id: string, parentId: string | null, role: 'user' | 'assistant', createdAt: number): MessageRecord => ({ id, conversationId: 'c', parentId, role, parts: [{ type: 'text', text: id }], createdAt, status: 'done' });

afterEach(async () => {
  await Promise.all(['conversations', 'messages'].map((t) => db().table(t).clear()));
  conversations.value = [];
  held = undefined;
  failing = undefined;
  asked.length = 0;
  vi.unstubAllGlobals();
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

  it('sends one of two first messages of a new chat, and gives the other back', async () => {
    startNewChat();
    const chat = { ...draft.value, providerId: 'venice', modelId: 'm' };
    draft.value = chat;
    expect(await Promise.all([sendMessage(chat, said('one')), sendMessage(chat, said('two'))])).toEqual([true, false]);
    await vi.waitFor(() => expect(runs.value.has(chat.id)).toBe(false));
    expect((await repo.listMessages(chat.id)).filter((m) => m.role === 'user').map(textOf)).toEqual(['one']);
  });
});

const textOf = (m: MessageRecord) => m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');

describe('a message sent while an answer is being written', () => {
  const conv: Conversation = { id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 'a1', providerId: 'venice', modelId: 'm', pinned: 0, tags: [] };
  let go = () => {};
  /** Holds the next answer until go() */
  const hold = () => {
    held = new Promise((r) => (go = r));
  };
  /** The path as the database has it, each message by its role and text */
  const path = async () => {
    const leaf = (await db().conversations.get('c'))?.currentLeafId ?? null;
    return pathToLeaf(new Map((await repo.listMessages('c')).map((m) => [m.id, m])), leaf).map((m) => `${m.role}: ${textOf(m)}`);
  };
  const waiting = () => waitingIn('c').map((d) => d.text);
  const idle = () => vi.waitFor(() => expect(runs.value.has('c')).toBe(false));
  /** One answer being written, and what is sent meanwhile */
  const during = async (...texts: string[]) => {
    hold();
    await sendMessage(conv, said('first'));
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    for (const text of texts) expect(await sendMessage(conv, said(text))).toBe(true);
  };
  beforeEach(async () => {
    settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice'], autoCompact: false, replySuggestions: false };
    keyInfos.value = { venice: { present: true } };
    models.value = [{ providerId: 'venice', id: 'm', name: 'm', capabilities: {}, contextLength: 100_000, source: 'fetched' }];
    await repo.putMessage(msg('q', null, 'user', 1));
    await repo.putMessage(msg('a1', 'q', 'assistant', 2));
    await repo.putConversation(conv);
    await loadConversations();
    await openConversation('c');
  });

  it('waits, then goes as the user\'s own message once the answer ends, with no moment in which nothing runs', async () => {
    await during('second');
    expect([waiting(), turnOf('c')]).toEqual([['second'], 'next']);
    const busy: boolean[] = [];
    const watch = runs.subscribe((r) => void busy.push(r.has('c')));
    go();
    await idle();
    watch();
    // Busy with the first answer, then with the second, then not
    expect(busy).toEqual([true, true, false]);
    expect(await path()).toEqual(['user: q', 'assistant: a1', 'user: first', 'assistant: ok', 'user: second', 'assistant: ok']);
    expect([waiting(), turnOf('c')]).toEqual([[], undefined]);
    expect((await db().conversations.get('c'))?.waiting).toBeUndefined();
  });

  it('closes the answer at its next pause', async () => {
    await during();
    const { followed } = asked[0]!;
    expect(followed?.()).toBe(false);
    await sendMessage(conv, said('second'));
    expect(followed?.()).toBe(true);
    await takeBack('c', waitingIn('c')[0]!);
    expect(followed?.()).toBe(false);
    go();
    await idle();
  });

  it('goes with the others that wait, each a message of its own, answered once', async () => {
    await during('second', 'third');
    go();
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    await idle();
    expect((await path()).slice(3)).toEqual(['assistant: ok', 'user: second', 'user: third', 'assistant: ok']);
  });

  it('is kept with the conversation, so a reload has it', async () => {
    await during('second');
    expect((await db().conversations.get('c'))?.waiting).toEqual([said('second')]);
    go();
    await idle();
  });

  it('stays unsent when the answer is stopped, and goes with what is sent next', async () => {
    await during('second');
    stopGeneration('c');
    go();
    await idle();
    expect([waiting(), turnOf('c'), asked.length]).toEqual([['second'], undefined, 1]);
    held = undefined;
    // Nothing typed: what waits is sent
    expect(await sendMessage(conv, said(''))).toBe(true);
    await idle();
    expect((await path()).slice(-2)).toEqual(['user: second', 'assistant: ok']);
  });

  it('stays unsent when the answer fails', async () => {
    failing = () => ({ status: 'error', error: { kind: 'server', message: 'no' } });
    await during('second');
    go();
    await idle();
    expect([waiting(), turnOf('c'), asked.length]).toEqual([['second'], undefined, 1]);
  });

  it('stays unsent when the connection can no longer be used as the answer ends', async () => {
    await during('second');
    keyInfos.value = {};
    go();
    await idle();
    expect([waiting(), turnOf('c')]).toEqual([['second'], undefined]);
  });

  it('goes at once when the answer is stopped for it', async () => {
    await during('second');
    stopAndSend('c');
    go();
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    await idle();
    expect((await path()).slice(-2)).toEqual(['user: second', 'assistant: ok']);
  });

  it('comes back into the input box, before what was typed since', async () => {
    await during('second', 'third');
    setDraftText('c', 'typed');
    await takeBack('c', waitingIn('c')[0]!);
    expect([draftOf('c').text, waiting()]).toEqual(['second\n\ntyped', ['third']]);
    go();
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    await idle();
    expect((await path()).slice(-2)).toEqual(['user: third', 'assistant: ok']);
    setDraftText('c', '');
  });

  it('stays unsent when it cannot be saved, without trying again and again', async () => {
    await during('second');
    const put = vi.spyOn(repo, 'putMessage').mockImplementation(async (m) => {
      if (m.role === 'user') throw new Error('full');
    });
    go();
    await idle();
    put.mockRestore();
    expect([waiting(), turnOf('c'), asked.length]).toEqual([['second'], undefined, 1]);
  });

  it('goes with the message a summary is made for, and stays with it when that is stopped', async () => {
    for (const [i, m] of [msg('q2', 'a1', 'user', 3), msg('a2', 'q2', 'assistant', 4), msg('q3', 'a2', 'user', 5), msg('a3', 'q3', 'assistant', 6)].entries()) await repo.putMessage({ ...m, createdAt: i + 3 });
    await repo.putConversation({ ...conv, currentLeafId: 'a3' });
    await loadConversations();
    startNewChat();
    await openConversation('c');
    settings.value = { ...settings.value, autoCompact: true, compactThreshold: 0.0001 };
    hold();
    const sent = sendMessage(conv, said('one'));
    await vi.waitFor(() => expect(compacting.value.has('c')).toBe(true));
    expect(await sendMessage(conv, said('two'))).toBe(true);
    // Kept while the summary is made
    expect((await db().conversations.get('c'))?.waiting).toEqual([said('one'), said('two')]);
    stopGeneration('c');
    go();
    await sent;
    await idle();
    expect([waiting(), turnOf('c')]).toEqual([['one', 'two'], undefined]);
    held = undefined;
    settings.value = { ...settings.value, autoCompact: false };
    await sendMessage(conv, said(''));
    await idle();
    expect((await path()).slice(-3)).toEqual(['user: one', 'user: two', 'assistant: ok']);
  });

  it('waits for a summary asked for by hand too', async () => {
    const more = [msg('q2', 'a1', 'user', 3), msg('a2', 'q2', 'assistant', 4), msg('q3', 'a2', 'user', 5), msg('a3', 'q3', 'assistant', 6)];
    for (const m of more) await repo.putMessage(m);
    const longer = { ...conv, currentLeafId: 'a3' };
    await repo.putConversation(longer);
    await loadConversations();
    hold();
    const done = compactConversation(longer);
    await vi.waitFor(() => expect(compacting.value.has('c')).toBe(true));
    await sendMessage(longer, said('after'));
    expect(turnOf('c')).toBe('next');
    go();
    await done;
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    await idle();
    expect((await path()).slice(-2)).toEqual(['user: after', 'assistant: ok']);
  });

  it('stays in memory only in a temporary chat, and goes there as well', async () => {
    startNewChat(true);
    const chat = { ...draft.value, providerId: 'venice', modelId: 'm' };
    draft.value = chat;
    hold();
    await sendMessage(chat, said('one'));
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await sendMessage(chat, said('two'));
    expect(waitingIn(chat.id)).toEqual([said('two')]);
    expect(await db().conversations.get(chat.id)).toBeUndefined();
    go();
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    await vi.waitFor(() => expect(runs.value.has(chat.id)).toBe(false));
    expect(asked[1]!.history).toHaveLength(3);
  });

  it('is gone with its conversation', async () => {
    await during('second');
    await removeConversation('c', { beforeRemove: stopGeneration });
    go();
    await idle();
    expect([await repo.listMessages('c').then((l) => l.filter((m) => textOf(m) === 'second')), asked.length, turnOf('c')]).toEqual([[], 1, undefined]);
  });
});

describe('a server on this machine', () => {
  const conv: Conversation = { id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 'a1', providerId: 'local', modelId: 'm', pinned: 0, tags: [] };
  let chats = 0;
  beforeEach(async () => {
    registerToolProvider({ id: 'test', label: () => 'T', tools: () => [fake<Tool>({ name: 't', description: 't', parameters: {}, risk: 'read' })] });
    chats = 0;
    vi.stubGlobal('fetch', async (url: string) => (url.endsWith('/chat/completions') && chats++, Response.json({ models: [{ model: 'm', capabilities: ['completion', 'tools'] }] })));
    settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['local'], autoCompact: false };
    await repo.putMessage(msg('q', null, 'user', 1));
    await repo.putMessage(msg('a1', 'q', 'assistant', 2));
    await repo.putConversation(conv);
    await loadConversations();
    await openConversation('c');
  });

  it('that refuses tools is sent none from then on, also in a chat that asked for them', async () => {
    await setChatOptions({ tools: true });
    failing = (o) => {
      o.onEvent?.({ type: 'tools-refused' });
      return {};
    };
    await regenerate('a1');
    await regenerate('a1');
    expect(asked.map((x) => x.tools > 0)).toEqual([true, false]);
    expect(currentConv.value.options).toBeUndefined();
  });

  it('writes reply suggestions only once its connection says so, or a model was chosen for them', async () => {
    /** The requests for suggestions (the answers' are not sent) after one more answer with these settings */
    const after = async (patch: Partial<typeof settings.value>, count: number) => {
      settings.value = { ...settings.value, ...patch };
      await regenerate('a1');
      await vi.waitFor(() => expect(chats).toBe(count));
    };
    await after({}, 0);
    await after({ suggestionModel: 'local|m' }, 1);
    await after({ suggestionModel: '', providerSettings: { local: { suggestions: true } } }, 2);
  });
});

describe('while another conversation is open', () => {
  /** A conversation of three questions and answers */
  const long = async (id: string) => {
    const all = [0, 1, 2].flatMap((i) => [msg(`${id}q${i}`, i ? `${id}a${i - 1}` : null, 'user', 2 * i + 1), msg(`${id}a${i}`, `${id}q${i}`, 'assistant', 2 * i + 2)]);
    for (const m of all) await repo.putMessage({ ...m, conversationId: id });
    const conv: Conversation = { id, title: id, createdAt: 1, updatedAt: 1, currentLeafId: `${id}a2`, providerId: 'venice', modelId: 'm', pinned: 0, tags: [] };
    await repo.putConversation(conv);
    return conv;
  };
  const ended = (id: string) => vi.waitFor(() => expect(runs.value.has(id)).toBe(false));
  const pathOf = async (id: string) => {
    const conv = conversations.value.find((c) => c.id === id);
    return pathToLeaf(new Map((await repo.listMessages(id)).map((m) => [m.id, m])), conv?.currentLeafId ?? null);
  };
  let one: Conversation;
  let two: Conversation;
  beforeEach(async () => {
    settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice'], autoCompact: true, compactThreshold: 0.0001 };
    keyInfos.value = { venice: { present: true } };
    models.value = [{ providerId: 'venice', id: 'm', name: 'm', capabilities: {}, contextLength: 100_000, source: 'fetched' }];
    [one, two] = [await long('one'), await long('two')];
    await loadConversations();
  });

  it('compacts and answers a conversation that was left as it was sent in, and one never opened', async () => {
    await openConversation('one');
    const sent = [sendMessage(one, said('more')), sendMessage(two, said('other'))];
    await openConversation('two');
    startNewChat();
    expect(await Promise.all(sent)).toEqual([true, true]);
    await Promise.all([ended('one'), ended('two')]);
    for (const [id, text] of [['one', 'more'], ['two', 'other']] as const) {
      const path = await pathOf(id);
      expect(path.filter((m) => m.compaction)).toHaveLength(1);
      expect(path.slice(-2).map((m) => [m.role, m.parts])).toEqual([['user', [{ type: 'text', text }]], ['assistant', [{ type: 'text', text: 'ok' }]]]);
      expect(path.every((m) => m.conversationId === id)).toBe(true);
    }
    expect(currentId.value).toBeNull();
  });

  it('compacts by hand the conversation it was asked for', async () => {
    let go = () => {};
    held = new Promise((r) => (go = r));
    await openConversation('one');
    const done = [compactConversation(one), compactConversation(two)];
    await vi.waitFor(() => expect(compacting.value).toEqual(new Set(['one', 'two'])));
    await openConversation('two');
    go();
    expect(await Promise.all(done)).toEqual([true, true]);
    expect(compacting.value.size).toBe(0);
    expect((await pathOf('one')).map((m) => (m.compaction ? 'summary' : m.id))).toEqual(['oneq0', 'onea0', 'oneq1', 'onea1', 'summary', 'oneq2', 'onea2']);
  });

  it('sends nothing in a conversation deleted while it was compacted', async () => {
    let go = () => {};
    held = new Promise((r) => (go = r));
    await openConversation('one');
    const sent = sendMessage(one, said('more'));
    await vi.waitFor(() => expect(compacting.value.has('one')).toBe(true));
    await removeConversation('one', { beforeRemove: stopGeneration });
    go();
    await sent;
    expect(await repo.listMessages('one')).toEqual([]);
  });

  it('goes on with an answer of a conversation not open', async () => {
    const m: MessageRecord = { ...msg('onea2', 'oneq2', 'assistant', 6), conversationId: 'one', meta: { providerId: 'venice', model: 'm', finishReason: 'limit' } };
    await repo.putMessage(m);
    await openConversation('two');
    await continueReply(m);
    expect(asked.at(-1)).toMatchObject({ conv: 'one', history: ['oneq0', 'onea0', 'oneq1', 'onea1', 'oneq2'] });
    expect((await repo.getMessage('onea2'))?.parts).toEqual([{ type: 'text', text: 'ok' }]);
  });

  it('saves a new chat it was sent in without opening it again', async () => {
    startNewChat();
    const chat = { ...draft.value, providerId: 'venice', modelId: 'm' };
    draft.value = chat;
    await openConversation('two');
    expect(await sendMessage(chat, said('hello'))).toBe(true);
    await ended(chat.id);
    expect(currentId.value).toBe('two');
    expect((await pathOf(chat.id)).map((m) => m.role)).toEqual(['user', 'assistant']);
  });
});
