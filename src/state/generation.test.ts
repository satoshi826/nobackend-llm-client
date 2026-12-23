// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conversations, currentConv, currentId, draft, loadConversations, openConversation, removeConversation, startNewChat } from './conversations';
import { compactConversation, compacting } from './compaction';
import { continueReply, regenerate, seeMessage, sendMessage, switchSibling } from './generation';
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
import { db, type Conversation, type MessageRecord } from '../lib/db/schema';

/** Holds the next answer (or summary) until it is let go */
let held: Promise<void> | undefined;
/** What each request was given: its conversation, its history and how many tools */
const asked: { conv: string; history: string[]; tools: number }[] = [];
/** How the next request ends in place of an answer */
let failing: ((o: RunOptions) => Partial<MessageRecord>) | undefined;

// The model's answer, with no provider asked
vi.mock('../lib/chat/runner', async (original) => ({
  ...(await original<typeof import('../lib/chat/runner')>()),
  runAssistant: async (o: RunOptions) => {
    asked.push({ conv: o.draft.conversationId, history: o.history.map((m) => m.id), tools: o.tools?.length ?? 0 });
    await held;
    const m: MessageRecord = { ...o.draft, status: 'done', parts: [{ type: 'text', text: 'ok' }], ...failing?.(o) };
    failing = undefined;
    o.onUpdate(m);
    await o.persist(m);
    return m;
  }
}));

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

  it('saves and answers one of two sends, and gives the other back', async () => {
    const sent = await Promise.all([sendMessage(conv, 'one'), sendMessage(conv, 'two')]);
    expect(sent).toEqual([true, false]);
    await vi.waitFor(() => expect(runs.value.has('c')).toBe(false));
    const all = await repo.listMessages('c');
    expect(all.flatMap((m) => (m.role === 'user' && m.id !== 'q' ? m.parts : []))).toEqual([{ type: 'text', text: 'one' }]);
    expect(all.filter((m) => m.role === 'assistant')).toHaveLength(2);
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
    const sent = [sendMessage(one, 'more'), sendMessage(two, 'other')];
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
    const sent = sendMessage(one, 'more');
    await vi.waitFor(() => expect(compacting.value.has('one')).toBe(true));
    await removeConversation('one', { beforeRemove: stopGeneration });
    go();
    expect(await sent).toBe(false);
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
    expect(await sendMessage(chat, 'hello')).toBe(true);
    await ended(chat.id);
    expect(currentId.value).toBe('two');
    expect((await pathOf(chat.id)).map((m) => m.role)).toEqual(['user', 'assistant']);
  });
});
