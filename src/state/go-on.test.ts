// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { conversations, loadConversations } from './conversations';
import { currentConv, deleteConversation, openConversation } from './screen/open';
import { sendMessage } from './generation';
import { goOnLater, letGoOn, nextAfterTasks } from './go-on';
import { askedToGoOn } from './screen/context';
import { keyInfos } from './keys';
import { models } from './models';
import { whenIdle } from './runs';
import { DEFAULT_SETTINGS, settings } from './settings';
import { activeTasks, dropTasks, registerTaskRunner, startTask, stopTask } from './tasks';
import { registerUserRequestHandler } from './tool-registry';
import { buildRequestMessages } from '../lib/chat/request';
import { buildTranscript, planCompaction } from '../lib/chat/compact';
import { pathToLeaf } from '../lib/chat/tree';
import type { RunOptions } from '../lib/chat/runner';
import { db, type Conversation, type MessageRecord, type TaskEnd } from '../lib/db/schema';
import * as repo from '../lib/db/repo';

/** How the next answers end */
const answer = vi.hoisted((): { end: { status: 'done' | 'error' | 'aborted' }; asked: string[]; held?: Promise<void> } => ({ end: { status: 'done' }, asked: [] }));
vi.mock('../lib/chat/runner', async (original) => ({
  ...(await original<typeof import('../lib/chat/runner')>()),
  runAssistant: async (o: RunOptions) => {
    answer.asked.push(o.draft.conversationId);
    await answer.held;
    const m: MessageRecord = { ...o.draft, ...answer.end, parts: [{ type: 'text', text: 'ok' }] };
    o.onUpdate(m);
    await o.persist(m);
    return m;
  }
}));

const DONE: TaskEnd = { how: 'done', at: 100 };
let at = 0;
const message = (id: string, role: 'user' | 'assistant', o: Partial<MessageRecord> = {}): MessageRecord => ({ id, conversationId: 'c', parentId: null, role, parts: [{ type: 'text', text: id }], createdAt: ++at, status: 'done', ...o });
const card = (n: number, ended?: TaskEnd, o: Partial<NonNullable<MessageRecord['task']>> = {}) => message(`card${n}`, 'assistant', { parts: [], task: { id: `t${n}`, kind: 'test', n, ended, ...o } });
const wake = (id: string, by: 'pressed' | 'itself', told: number[]) => message(id, 'user', { parts: [], wake: by, notes: Object.fromEntries(told.map((n) => [`notice:t${n}@100`, `Task ${n} ended.`])) });

registerUserRequestHandler({ id: 'test-image', matches: (m) => m.id.startsWith('image'), run: async () => {}, ready: () => true });

describe('what to do once nothing is written', () => {
  const chat = [message('meanwhile', 'user'), message('a', 'assistant')];
  /** Three answers the app started by itself, each on another task */
  const thrice = [1, 2, 3].flatMap((n) => [wake(`w${n}`, 'itself', [n]), message(`wa${n}`, 'assistant')]);
  const all = [1, 2, 3, 4].map((n) => card(n, DONE));
  it.each<[string, MessageRecord[], number[], 'none' | 'ask' | 'start']>([
    ['a task ended and the model answered beside it', [card(1, DONE), ...chat], [], 'start'],
    ['one failed', [card(1, { how: 'failed', at: 100 }), ...chat], [], 'start'],
    ['one the user stopped', [card(1, { how: 'stopped', at: 100 }), ...chat], [], 'none'],
    ['one lost at a reload', [card(1, { how: 'lost', at: 100 }), ...chat], [], 'none'],
    ['none ended', [card(1), ...chat], [1], 'none'],
    ['no answer since it began', [card(1, DONE)], [], 'none'],
    ['another still runs', [card(1, DONE), card(2), ...chat], [2], 'none'],
    ['one failed while another runs', [card(1, { how: 'failed', at: 100 }), card(2), ...chat], [2], 'start'],
    ['told already', [card(1, DONE), message('q', 'user', { notes: { 'notice:t1@100': '' } }), message('a', 'assistant')], [], 'none'],
    ['the user said later', [card(1, DONE, { later: true }), ...chat], [], 'none'],
    ['the user said later, then another ended', [card(1, DONE, { later: true }), card(2, DONE), ...chat], [], 'start'],
    ['the answer was stopped', [card(1, DONE), message('q', 'user'), message('a', 'assistant', { status: 'aborted' })], [], 'none'],
    ['the answer failed', [card(1, DONE), message('q', 'user'), message('a', 'assistant', { status: 'error' })], [], 'none'],
    ['the answer has its own button to go on', [card(1, DONE), message('q', 'user'), message('a', 'assistant', { meta: { finishReason: 'limit' } })], [], 'none'],
    ['the last answer is an image', [card(1, DONE), message('image', 'user'), message('made', 'assistant')], [], 'none'],
    ['it went on twice by itself', [...all, ...chat, ...thrice.slice(0, 4)], [], 'start'],
    ['it went on three times by itself', [...all, ...chat, ...thrice], [], 'ask'],
    ['it went on three times, and the user pressed since', [...all, card(5, DONE), ...chat, ...thrice, wake('p', 'pressed', [4]), message('pa', 'assistant')], [], 'start'],
    ['it went on three times, and the user wrote since', [...all, ...chat, ...thrice, message('q', 'user'), message('b', 'assistant')], [], 'start']
  ])('%s', (_, path, running, expected) => {
    const running_ = (id: string) => running.includes(Number(id.slice(1)));
    expect(nextAfterTasks(path, { always: true, running: running_ })).toBe(expected);
    // Without the user's word it asks wherever it would go on
    expect(nextAfterTasks(path, { always: false, running: running_ })).toBe(expected === 'none' ? 'none' : 'ask');
  });
});

describe('what is sent', () => {
  const path = [message('q', 'user'), card(1, DONE), message('m', 'user'), message('a', 'assistant'), wake('w', 'itself', [1]), message('wa', 'assistant')];

  it('the notices and what to do, with nothing of the user, also where the notices are gone (a backup)', () => {
    const sent = (p: MessageRecord[]) => buildRequestMessages(p, '').messages.find((m) => m.id === 'w')?.parts.map((x) => (x.type === 'text' ? x.text : '')).join('');
    expect(sent(path)).toMatch(/^<app-context>\nNotice from the app[^\n]*\nTask 1 ended\.\n\nThe user wrote nothing here: [^<]*\n<\/app-context>\s*$/);
    expect(sent(path.map((m) => ({ ...m, notes: undefined })))).toMatch(/^<app-context>\nThe user wrote nothing here: /);
  });

  it('a summary by another model has what was told, not words of the user, and keeps no part that begins there', () => {
    const more = [1, 2].flatMap((n) => [message(`q${n}`, 'user'), message(`a${n}`, 'assistant')]);
    const plan = planCompaction([...path, ...more])!;
    expect(buildTranscript(plan)).toContain('[App]\nTask 1 ended.');
    expect(buildTranscript(plan)).not.toContain('[User]\n\n');
    expect(planCompaction([...path, message('q1', 'user'), message('a1', 'assistant')], 4)?.toSummarize.at(-1)?.id).not.toBe('a');
  });
});

describe('in a conversation', () => {
  const conv: Conversation = { id: 'c', title: 'c', createdAt: 1, updatedAt: 1, currentLeafId: 'a', providerId: 'venice', modelId: 'm', pinned: 0, tags: [] };
  /** How each running task ends, when the test says */
  const ends = new Map<string, (how: 'done' | 'failed') => void>();
  registerTaskRunner('test', {
    ready: () => true,
    resumable: () => false,
    run: (t) => new Promise((resolve) => ends.set(t.id, (how) => resolve(how === 'done' ? { task: t, file: { type: 'file', fileId: t.fileId, name: 'f.mp4', mimeType: 'video/mp4' } } : { task: t, error: { kind: 'server', message: 'no' } }))),
    card: () => ({}),
    again: () => '',
    named: () => ({ kind: 'video', title: 'film' }),
    wrote: () => ({ path: '/attachments/f.mp4', about: '' })
  });
  const path = async () => pathToLeaf(new Map((await repo.listMessages('c')).map((m) => [m.id, m])), conversations.value.find((c) => c.id === 'c')?.currentLeafId ?? null);
  const wakes = async () => (await path()).filter((m) => m.wake);
  const end = async (n: number, how: 'done' | 'failed') => {
    await vi.waitFor(() => expect(ends.has(`t${n}`)).toBe(true));
    ends.get(`t${n}`)!(how);
    await vi.waitFor(() => expect(activeTasks.value.some((t) => t.id === `t${n}`)).toBe(false));
  };

  /** q → the tasks' cards → a question and its answer beside them */
  const start = async (tasks: number) => {
    let parentId = 'q';
    for (const m of [message('q', 'user'), message('meanwhile', 'user', { parentId: `card${tasks}` }), message('a', 'assistant', { parentId: 'meanwhile' })]) await repo.putMessage(m);
    await repo.putConversation(conv);
    await repo.putConversation({ ...conv, id: 'other', title: 'other', currentLeafId: null });
    await loadConversations();
    for (let n = 1; n <= tasks; n++) {
      await startTask({ id: `t${n}`, kind: 'test', conversationId: 'c', messageId: `card${n}`, createdAt: n, fileId: `f${n}` }, { ...card(n), parentId });
      parentId = `card${n}`;
    }
    await openConversation('c');
  };

  beforeEach(async () => {
    dropTasks();
    ends.clear();
    Object.assign(answer, { end: { status: 'done' }, asked: [], held: undefined });
    await Promise.all(db().tables.map((t) => t.clear()));
    settings.value = { ...DEFAULT_SETTINGS, enabledProviders: ['venice'], replySuggestions: false };
    keyInfos.value = { venice: { present: true } };
    models.value = [{ providerId: 'venice', id: 'm', name: 'm', capabilities: {}, pricing: { inputPerMTok: 1_000_000, currency: 'USD' }, source: 'fetched' }];
  });

  it('asks with what it costs, and goes on once when pressed', async () => {
    await start(1);
    expect(askedToGoOn.value).toBeNull();
    await end(1, 'done');
    expect(askedToGoOn.value?.costUsd).toBeGreaterThan(0);
    expect(answer.asked).toEqual([]);
    await Promise.all([letGoOn('c'), letGoOn('c')]);
    expect(await wakes()).toMatchObject([{ wake: 'pressed', parts: [], parentId: 'a' }]);
    expect(Object.values((await wakes())[0]!.notes ?? {}).join()).toContain('Video task 1 ("film") ended');
    expect(askedToGoOn.value).toBeNull();
    expect(settings.value.goOnAfterTasks).toBe(false);
  });

  it('says nothing more once told later, and tells the model with the next message', async () => {
    await start(1);
    await end(1, 'done');
    await goOnLater(currentConv.value);
    expect(askedToGoOn.value).toBeNull();
    await sendMessage(currentConv.value, { text: 'next', attachments: [] });
    await whenIdle('c');
    expect(Object.keys((await path()).at(-2)?.notes ?? {}).some((k) => k.startsWith('notice:t1@'))).toBe(true);
  });

  it('goes on by itself where the user allowed it always, in a conversation not open, three times, then asks', async () => {
    await start(4);
    settings.value = { ...settings.value, goOnAfterTasks: true };
    await openConversation('other');
    for (const n of [1, 2, 3]) {
      await end(n, 'failed');
      await vi.waitFor(async () => expect(await wakes()).toHaveLength(n));
      await whenIdle('c');
    }
    await end(4, 'failed');
    await new Promise((r) => setTimeout(r, 50));
    expect((await wakes()).map((m) => m.wake)).toEqual(['itself', 'itself', 'itself']);
    await openConversation('c');
    expect(askedToGoOn.value).not.toBeNull();
    await letGoOn('c');
    expect((await wakes()).map((m) => m.wake)).toEqual(['itself', 'itself', 'itself', 'pressed']);
  });

  it('goes on after the answer being written when a task ends during it', async () => {
    await start(1);
    settings.value = { ...settings.value, goOnAfterTasks: true };
    let go = () => {};
    answer.held = new Promise((r) => (go = r));
    await sendMessage(currentConv.value, { text: 'next', attachments: [] });
    await vi.waitFor(() => expect(answer.asked).toHaveLength(1));
    await end(1, 'done');
    expect(await wakes()).toHaveLength(0);
    go();
    await vi.waitFor(async () => expect(await wakes()).toHaveLength(1));
    await whenIdle('c');
    expect(answer.asked).toHaveLength(2);
  });

  it('does not try again by itself after an answer that failed or could not start', async () => {
    await start(2);
    settings.value = { ...settings.value, goOnAfterTasks: true };
    answer.end = { status: 'error' };
    await end(1, 'failed');
    await vi.waitFor(async () => expect(await wakes()).toHaveLength(1));
    await whenIdle('c');
    await end(2, 'done');
    await new Promise((r) => setTimeout(r, 50));
    expect(answer.asked).toHaveLength(1);
  });

  it('starts nothing for a task the user stopped, a connection not in use, or a conversation deleted', async () => {
    await start(2);
    settings.value = { ...settings.value, goOnAfterTasks: true };
    await stopTask('t1');
    keyInfos.value = {};
    await end(2, 'done');
    await new Promise((r) => setTimeout(r, 50));
    keyInfos.value = { venice: { present: true } };
    await deleteConversation('c');
    await new Promise((r) => setTimeout(r, 50));
    expect(answer.asked).toEqual([]);
  });
});
