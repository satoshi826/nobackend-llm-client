// Tasks: work that goes on for minutes apart from any answer (a video a provider makes). A task belongs to its
// conversation, not to the answer it was started beside: stopping one leaves the other running; one the user started
// from a file (startFromFile) belongs to none, and no model is told of it. It is stored at each
// step it can go on from (TaskRecord), so that after a reload it goes on or is told as lost; how far along it is is
// kept in memory only. A feature runs its kind (registerTaskRunner); what a task shows in the chat is its card, which
// says how it ended once it has: a message, or its row, drawn under the tool call or with the file it was started from.
import { batch, computed, effect, signal, untracked } from '@preact/signals';
import type { MessageError, MessageRecord, TaskEnd, TaskRecord } from '../lib/db/schema';
import type { Part } from '../lib/providers/types';
import { getFile } from '../lib/db/files';
import * as repo from '../lib/db/repo';
import { messageOf } from '../lib/parse';
import { attend } from './attention';
import { conversations, saveMessage, showMessage, touchConversation } from './conversations';
import { registerDataLoader, registerHeldData } from './lifecycle';
import { readCurrent } from './read-current';
import { showToast } from './toast';

export interface TaskContext {
  /** Aborted when the task is stopped, and when it goes with its conversation or with this tab's hold of the data */
  signal: AbortSignal;
  /** How far along it is (0–1) */
  progress(share: number): void;
  /** The task from here on, stored once this resolves: what it goes on from after a reload */
  save(t: TaskRecord): Promise<void>;
}

/** What a run came to: the file it made (stored under the task's fileId), or why it made none */
export type TaskResult = { task: TaskRecord } & ({ file: Extract<Part, { type: 'file' }> } | { error: MessageError });

export interface TaskRunner {
  /** Whether it can run now (its key is set); reads signals, so a task waits until it can */
  ready(t: TaskRecord): boolean;
  /** After a reload: whether it can go on without asking again for what may be paid for already */
  resumable(t: TaskRecord): boolean;
  run(t: TaskRecord, c: TaskContext): Promise<TaskResult>;
  /** How many of its kind run at once (AT_ONCE without it) */
  atOnce?: number;
  /** What of an ended task the message that is its card keeps */
  card?(t: TaskRecord): Partial<MessageRecord>;
  /** How the model is told of one (notices.ts), from its card or its row: its kind ('': none said) and what it makes, for a card in its conversation the file it wrote, and what may start one that made none again */
  named(x: MessageRecord | TaskRecord): { kind: string; title: string };
  wrote(card: MessageRecord | TaskRecord, history: readonly MessageRecord[]): { path: string; about: string } | undefined;
  again(how: Exclude<TaskEnd['how'], 'done'>): string;
}

const runners = new Map<string, TaskRunner>();
export const registerTaskRunner = (kind: string, r: TaskRunner) => runners.set(kind, r);
export const taskRunnerOf = (kind: string) => runners.get(kind);

/** Tasks of a kind run at once, where they run elsewhere (at a provider): what they share is its limits, not this device */
const AT_ONCE = 4;
/** The tasks of a conversation that calls started and that have not ended, at most */
export const CALL_TASKS = 4;

/**
 * Resolves once the page is seen to stay. Safari breaks what a page loads as it goes (its requests, code it imports, a
 * Blob's own bytes) and lets it run on until the server answers, however long that takes: what failed there says
 * nothing of the work, and is not to be written. A request that broke waits a second in any case, for a browser that
 * breaks a page's requests as it goes but not its Blobs
 */
async function pageStays(error: MessageError) {
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const reads = () => new Blob(['x']).arrayBuffer().then(() => true, () => false);
  if (error.kind === 'network-or-cors') await wait(1000);
  while (!(await reads())) await wait(200);
}

/** The tasks that have not ended, and those that calls or the user, from a file, started */
const rows = signal<ReadonlyMap<string, TaskRecord>>(new Map());
/** The tasks that have not ended, the first started first */
export const activeTasks = computed(() => [...rows.value.values()].filter((t) => !t.call?.ended && !t.from?.ended).sort((a, b) => a.createdAt - b.createdAt));
const isActive = (id: string) => activeTasks.peek().some((t) => t.id === id);
/** The tasks a tool call started, the first started first */
export const tasksOfCall = (callId: string) => [...rows.value.values()].filter((t) => t.call?.id === callId).sort((a, b) => a.createdAt - b.createdAt);
/** The tasks the user started from a file, the first started first */
export const tasksFrom = (fileId: string) => [...rows.value.values()].filter((t) => t.from?.fileId === fileId).sort((a, b) => a.createdAt - b.createdAt);

/** A task as its card tells it, with that card: a message, or its row */
export interface CardedTask extends NonNullable<MessageRecord['task']> {
  card: MessageRecord | TaskRecord;
}
/** The tasks whose cards are on a path, a message's own and those its calls started */
export function tasksOn(path: readonly MessageRecord[]): CardedTask[] {
  const started = [...rows.value.values()];
  return path.flatMap((m) => [...(m.task ? [{ ...m.task, card: m }] : []), ...started.flatMap((t) => (t.call && t.messageId === m.id ? [{ kind: t.kind, ...t.call, id: t.id, card: t }] : []))]);
}

/** The stored tasks are read: a card that has not ended and whose task is not active has lost it */
export const tasksLoaded = signal(false);
/** How far along each task is (0–1), by its id, for those that say so */
export const taskProgress = signal<ReadonlyMap<string, number>>(new Map());

/** The runs going now, by task */
const going = new Map<string, AbortController>();

const put = (t: TaskRecord) => (rows.value = new Map(rows.value).set(t.id, t));
const without = <V>(m: ReadonlyMap<string, V>, ids: ReadonlySet<string>) => new Map([...m].filter(([id]) => !ids.has(id)));

/** Start a task, with the message that is its card (one that ended before goes on under its number) */
export async function startTask(t: TaskRecord, card: MessageRecord): Promise<void> {
  const m = await repo.addTask(t, card, [...rows.peek().values()].filter((x) => x.conversationId === t.conversationId));
  batch(() => {
    showMessage(m);
    put(t);
  });
}

/** Start a task for a tool call: its number in the conversation. Throws where as many run there as may */
export async function startForCall(t: TaskRecord & { conversationId: string }, callId: string): Promise<number> {
  const here = [...rows.peek().values()].filter((x) => x.conversationId === t.conversationId && x.call);
  if (here.filter((x) => !x.call?.ended).length >= CALL_TASKS) throw new Error(`${CALL_TASKS} tasks of this conversation have not ended, which is the most`);
  const n = await repo.nextTaskNumber(t.conversationId, here);
  const row = { ...t, call: { id: callId, n } };
  await repo.saveTask(row);
  put(row);
  return n;
}

/** Start a task the user asked for from a file (its `from`): those that ended before it there give way */
export async function startFromFile(t: TaskRecord & Required<Pick<TaskRecord, 'from'>>): Promise<void> {
  for (const x of tasksFrom(t.from.fileId)) if (x.from?.ended) await putAway(x.id);
  await repo.saveTask(t);
  put(t);
}

/** The user has seen how a task started from a file ended */
export async function putAway(id: string): Promise<void> {
  await repo.removeTask(id);
  drop(new Set([id]));
}

/** The user, asked whether the model goes on from an ended task, said not now */
export async function goOnFromLater({ card }: CardedTask) {
  if ('role' in card) {
    if (card.task) await saveMessage({ ...card, task: { ...card.task, later: true } });
  } else if (card.call) {
    const row: TaskRecord = { ...card, call: { ...card.call, later: true } };
    await repo.saveTask(row);
    put(row);
  }
}

// The first started run first, as many at once as may, each once it can
effect(() => {
  const waiting = activeTasks.value.filter((t) => !going.has(t.id) && runners.get(t.kind)?.ready(t));
  untracked(() => {
    for (const t of waiting) {
      const beside = [...going.keys()].filter((id) => rows.peek().get(id)?.kind === t.kind).length;
      if (beside < (runners.get(t.kind)?.atOnce ?? AT_ONCE)) void run(t);
    }
  });
});

async function run(first: TaskRecord) {
  const runner = runners.get(first.kind);
  if (!runner) return;
  const ctrl = new AbortController();
  going.set(first.id, ctrl);
  let t = first;
  const save = async (next: TaskRecord) => {
    ctrl.signal.throwIfAborted();
    t = next;
    put(t);
    await repo.saveTask(t);
  };
  let result: TaskResult | undefined;
  let error: MessageError | undefined;
  try {
    if (t.startedAt === undefined) await save({ ...t, startedAt: Date.now() });
    result = await runner.run(t, { signal: ctrl.signal, progress: (share) => (taskProgress.value = new Map(taskProgress.value).set(t.id, share)), save });
    t = result.task;
    if ('error' in result) error = result.error;
  } catch (e) {
    error = { kind: 'server', message: messageOf(e) };
  }
  // Not failed by the page going: it is gone on with, or told as lost, at the next start
  if (error && !ctrl.signal.aborted) await pageStays(error);
  if (result && 'file' in result) await end(t, { how: 'done' }, result.file);
  else await end(t, ctrl.signal.aborted ? { how: 'stopped', ...(ctrl.signal.reason === BY_MODEL ? { byModel: true } : {}) } : { how: 'failed', error });
}

type How = Pick<TaskEnd, 'how' | 'error' | 'byModel'>;

/** Its card says how it ended, and the row of one whose card is a message goes, in one write. The row that stays, as its card */
async function settle(t: TaskRecord, how: How, file?: Part): Promise<TaskRecord | undefined> {
  const ended: TaskEnd = { ...how, startedAt: t.startedAt, at: Date.now() };
  if (t.call) {
    const row: TaskRecord = { ...t, call: { ...t.call, ended } };
    await repo.saveTask(row);
    return row;
  }
  if (t.from) {
    // The user who stopped it knows
    if (how.how === 'stopped') return void (await repo.removeTask(t.id));
    const row: TaskRecord = { ...t, from: { ...t.from, ended } };
    await repo.saveTask(row);
    return row;
  }
  const card = await repo.endTask(t, (m) => ({ ...m, ...runners.get(t.kind)?.card?.(t), parts: file ? [file] : [], task: { id: t.id, kind: t.kind, n: m.task?.n ?? 1, ended } }));
  // Not when it was dropped meanwhile
  if (card && conversations.peek().some((c) => c.id === t.conversationId)) showMessage(card);
  return undefined;
}

async function end(t: TaskRecord, how: How, file?: Part) {
  // Dropped: its conversation is gone, or another tab has the data
  if (!isActive(t.id)) return;
  let row: TaskRecord | undefined;
  try {
    row = await settle(t, how, file);
  } catch (e) {
    if (rows.peek().has(t.id)) showToast(messageOf(e), 'error');
  }
  if (!rows.peek().has(t.id)) return;
  drop(new Set([t.id]), row);
  if (t.conversationId) touchConversation(t.conversationId);
  if (how.how !== 'stopped') attend(t.conversationId, 'task');
}

/** row: what stays of one of them, as its card */
function drop(ids: ReadonlySet<string>, row?: TaskRecord) {
  for (const id of ids) going.delete(id);
  batch(() => {
    rows.value = without(rows.value, ids);
    if (row) put(row);
    taskProgress.value = without(taskProgress.value, ids);
  });
}

const BY_MODEL = new Error('Stopped by the model');
/** The user, or the model, stops a task. What a provider was asked for goes on there, and is paid for */
export async function stopTask(id: string, byModel = false) {
  const ctrl = going.get(id);
  if (ctrl) return ctrl.abort(byModel ? BY_MODEL : undefined);
  const t = activeTasks.peek().find((x) => x.id === id);
  if (t) await end(t, { how: 'stopped', ...(byModel ? { byModel } : {}) });
}

/** Stop a conversation's tasks, or every one, and write nothing more of them: they go with the conversation, the data, or this tab's hold of it */
export function dropTasks(convId?: string) {
  const ids = new Set([...rows.peek().values()].flatMap((t) => (convId === undefined || t.conversationId === convId ? [t.id] : [])));
  if (!ids.size) return;
  for (const id of ids) going.get(id)?.abort();
  drop(ids);
}

/** The tasks the app was closed or reloaded on go on where they can; the others are lost */
async function loadTasks() {
  // Again after an import, which brings none
  if (tasksLoaded.peek()) return;
  const kept = await readCurrent(() => conversations.peek(), readTasks);
  batch(() => {
    rows.value = new Map([...rows.value, ...kept.map((t) => [t.id, t] as const)]);
    tasksLoaded.value = true;
  });
}

/** The stored tasks of the conversations there are that go on or show how they ended; the others are settled as lost */
async function readTasks(): Promise<TaskRecord[]> {
  const known = new Set(conversations.peek().map((c) => c.id));
  const stored = (await repo.listTasks()).filter((t) => !rows.peek().has(t.id) && (!t.conversationId || known.has(t.conversationId)));
  const kept: TaskRecord[] = [];
  for (const t of stored) {
    // Its file, which showed it, was deleted
    if (t.from && !(await getFile(t.from.fileId))) await repo.removeTask(t.id);
    else if (t.call?.ended || t.from?.ended || runners.get(t.kind)?.resumable(t) || (await getFile(t.fileId))) kept.push(t);
    else {
      const row = await settle(t, { how: 'lost' });
      if (row) kept.push(row);
    }
  }
  return kept;
}
registerDataLoader(loadTasks, { later: true });
registerHeldData(async () => {
  for (const t of rows.peek().values()) await repo.saveTask(t);
});
