// Tasks: work that goes on for minutes apart from any answer (a video a provider makes). A task belongs to its
// conversation, not to the answer it was started beside: stopping one leaves the other running. It is stored at each
// step it can go on from (TaskRecord), so that after a reload it goes on or is told as lost; how far along it is is
// kept in memory only. A feature runs its kind (registerTaskRunner); what a task shows in the chat is its card, a
// message that says how it ended once it has.
import { batch, computed, effect, signal, untracked } from '@preact/signals';
import type { MessageError, MessageRecord, TaskEnd, TaskRecord } from '../lib/db/schema';
import type { Part } from '../lib/providers/types';
import { getFile } from '../lib/db/files';
import * as repo from '../lib/db/repo';
import { messageOf } from '../lib/parse';
import { attend } from './attention';
import { conversations, showMessage, touchConversation } from './conversations';
import { registerDataLoader, registerHeldData } from './lifecycle';
import { showToast } from './ui';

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
  /** What of an ended task its card keeps */
  card(t: TaskRecord): Partial<MessageRecord>;
  /** How the model is told of one (notices.ts), from its card or its row: its kind and what it makes, and for a card in its conversation the file it wrote */
  named(x: MessageRecord | TaskRecord): { kind: string; title: string };
  wrote(card: MessageRecord, history: readonly MessageRecord[]): { path: string; about: string } | undefined;
}

const runners = new Map<string, TaskRunner>();
export const registerTaskRunner = (kind: string, r: TaskRunner) => runners.set(kind, r);
export const taskRunnerOf = (kind: string) => runners.get(kind);

/** Tasks run at once. They all run elsewhere (at a provider): what they share is its limits, not this device */
const AT_ONCE = 4;

/** The longest a page still runs once its requests broke because it goes */
const LEAVING_MS = 1000;

const active = signal<ReadonlyMap<string, TaskRecord>>(new Map());
/** The tasks that have not ended, the first started first */
export const activeTasks = computed(() => [...active.value.values()].sort((a, b) => a.createdAt - b.createdAt));
/** The stored tasks are read: a card that has not ended and whose task is not active has lost it */
export const tasksLoaded = signal(false);
/** How far along each task is (0–1), by its id, for those that say so */
export const taskProgress = signal<ReadonlyMap<string, number>>(new Map());

/** The runs going now, by task */
const going = new Map<string, AbortController>();

const put = (t: TaskRecord) => (active.value = new Map(active.value).set(t.id, t));
const without = <V>(m: ReadonlyMap<string, V>, ids: ReadonlySet<string>) => new Map([...m].filter(([id]) => !ids.has(id)));

/** Start a task, with the message that is its card (one that ended before goes on under its number) */
export async function startTask(t: TaskRecord, card: MessageRecord): Promise<void> {
  const m = await repo.addTask(t, card);
  batch(() => {
    showMessage(m);
    put(t);
  });
}

// The first started run first, as many at once as may, each once it can
effect(() => {
  const waiting = activeTasks.value.filter((t) => !going.has(t.id) && runners.get(t.kind)?.ready(t));
  untracked(() => {
    for (const t of waiting.slice(0, Math.max(0, AT_ONCE - going.size))) void run(t);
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
    // Safari breaks a page's requests as the page goes, and lets it run on for a moment: the task was not failed by
    // the network then, and is gone on with or told as lost at the next start
    if (error?.kind === 'network-or-cors') await new Promise((done) => setTimeout(done, LEAVING_MS));
  } catch (e) {
    error = { kind: 'server', message: messageOf(e) };
  }
  if (result && 'file' in result) await end(t, { how: 'done' }, result.file);
  else await end(t, ctrl.signal.aborted ? { how: 'stopped' } : { how: 'failed', error });
}

/** Its row goes and its card says how it ended, in one write */
async function settle(t: TaskRecord, how: Pick<TaskEnd, 'how' | 'error'>, file?: Part) {
  const ended: TaskEnd = { ...how, startedAt: t.startedAt, at: Date.now() };
  const card = await repo.endTask(t, (m) => ({ ...m, ...runners.get(t.kind)?.card(t), parts: file ? [file] : [], task: { id: t.id, kind: t.kind, n: m.task?.n ?? 1, ended } }));
  // Not when it was dropped meanwhile
  if (card && conversations.peek().some((c) => c.id === t.conversationId)) showMessage(card);
}

async function end(t: TaskRecord, how: Pick<TaskEnd, 'how' | 'error'>, file?: Part) {
  // Dropped: its conversation is gone, or another tab has the data
  if (!active.peek().has(t.id)) return;
  try {
    await settle(t, how, file);
  } catch (e) {
    if (active.peek().has(t.id)) showToast(messageOf(e), 'error');
  }
  if (!active.peek().has(t.id)) return;
  drop(new Set([t.id]));
  touchConversation(t.conversationId);
  if (how.how !== 'stopped') attend(t.conversationId, 'task');
}

function drop(ids: ReadonlySet<string>) {
  for (const id of ids) going.delete(id);
  batch(() => {
    active.value = without(active.value, ids);
    taskProgress.value = without(taskProgress.value, ids);
  });
}

/** The user stops a task. What a provider was asked for goes on there, and is paid for */
export async function stopTask(id: string) {
  const ctrl = going.get(id);
  if (ctrl) return ctrl.abort();
  const t = active.peek().get(id);
  if (t) await end(t, { how: 'stopped' });
}

/** Stop a conversation's tasks, or every one, and write nothing more of them: they go with the conversation, the data, or this tab's hold of it */
export function dropTasks(convId?: string) {
  const ids = new Set(activeTasks.peek().flatMap((t) => (convId === undefined || t.conversationId === convId ? [t.id] : [])));
  if (!ids.size) return;
  for (const id of ids) going.get(id)?.abort();
  drop(ids);
}

/** The tasks the app was closed or reloaded on go on where they can; the others are lost */
async function loadTasks() {
  // Again after an import, which brings none
  if (tasksLoaded.peek()) return;
  const known = new Set(conversations.peek().map((c) => c.id));
  const stored = (await repo.listTasks()).filter((t) => !active.peek().has(t.id) && known.has(t.conversationId));
  const goOn: TaskRecord[] = [];
  for (const t of stored) {
    if (runners.get(t.kind)?.resumable(t) || (await getFile(t.fileId))) goOn.push(t);
    else await settle(t, { how: 'lost' });
  }
  batch(() => {
    active.value = new Map([...active.value, ...goOn.map((t) => [t.id, t] as const)]);
    tasksLoaded.value = true;
  });
}
registerDataLoader(loadTasks, { later: true });
registerHeldData(async () => {
  for (const t of activeTasks.peek()) await repo.saveTask(t);
});
