// Going on after a task: once a task of a conversation has ended and nothing is written there, the model may be waiting
// to use what it made. What to do follows from the conversation's path alone (nextAfterTasks): nothing, ask the user, or,
// once they said always, start an answer to a message that holds only the notices (MessageRecord.wake).
import { computed, effect, untracked } from '@preact/signals';
import type { Conversation, MessageRecord } from '../lib/db/schema';
import * as repo from '../lib/db/repo';
import { compactIfDue, contextUsage } from './compaction';
import { conversations, currentConv, currentId, currentPath, pathTo, saveMessage } from './conversations';
import { ensureKey, generateReply, notSaved } from './generation';
import { accountInUse, modelOf } from './models';
import { endsNotTold } from './notices';
import { beginRun, endRun, runs } from './runs';
import { saveSettings, settings } from './settings';
import { activeTasks, goOnFromLater, tasksOn } from './tasks';
import { requestHandlerFor } from './tool-registry';
import { turnOf } from './waiting';

/** The most answers started by the app itself since the user last sent or pressed something */
export const MOST_BY_ITSELF = 3;

/** What to do now that nothing is written in a conversation. always: the user lets the app go on by itself */
export function nextAfterTasks(path: readonly MessageRecord[], { always, running }: { always: boolean; running(taskId: string): boolean }): 'none' | 'ask' | 'start' {
  // Only a chat model's finished answer may wait for a task: not a card, an image, or one stopped, failed, at its limit or closed for the user's message
  const last = path.at(-1);
  if (!last || last.role !== 'assistant' || last.task || last.status !== 'done' || last.meta?.finishReason === 'limit' || last.meta?.finishReason === 'followed' || requestHandlerFor(path.at(-2))) return 'none';
  const ended = endsNotTold(path);
  // The user knows of one they stopped, and a lost one left nothing to go on with
  if (!ended.some((x) => !x.later && (x.ended.how === 'done' || x.ended.how === 'failed'))) return 'none';
  // Once for all that run, but at once when one failed
  if (tasksOn(path).some((x) => running(x.id)) && !ended.some((x) => x.ended.how === 'failed')) return 'none';
  if (!always) return 'ask';
  const byUser = path.findLastIndex((m) => m.role === 'user' && m.wake !== 'itself');
  return path.slice(byUser + 1).filter((m) => m.wake).length < MOST_BY_ITSELF ? 'start' : 'ask';
}

const next = (path: readonly MessageRecord[]) => nextAfterTasks(path, { always: settings.value.goOnAfterTasks, running: (id) => activeTasks.value.some((x) => x.id === id) });

/** The open conversation waits for the user to say whether the model goes on. costUsd: at least what it costs (its input), when the model's price is known */
export const askedToGoOn = computed((): { costUsd?: number } | null => {
  const id = currentId.value;
  if (!id || runs.value.has(id) || next(currentPath.value) !== 'ask') return null;
  const price = modelOf(currentConv.value.providerId, currentConv.value.modelId)?.pricing?.inputPerMTok;
  return { costUsd: price === undefined ? undefined : (contextUsage.value.total * price) / 1e6 };
});

/** The leaf each conversation was last gone on from by itself: one that failed there is not tried again */
const triedFrom = new Map<string, string | null>();

/** Go on in a conversation, open or not: an answer to what the tasks came to. Nothing when it no longer applies */
async function goOn(convId: string, by: NonNullable<MessageRecord['wake']>): Promise<void> {
  const find = (): Conversation | undefined => conversations.peek().find((c) => c.id === convId);
  const applies = async (conv: Conversation) => {
    const what = next(await pathTo(conv.id, conv.currentLeafId));
    return by === 'itself' ? what === 'start' : what !== 'none';
  };
  const conv = find();
  if (!conv?.modelId || runs.peek().has(convId) || !(await applies(conv))) return;
  if (by === 'itself') {
    if (!accountInUse(conv.providerId) || triedFrom.get(convId) === conv.currentLeafId) return;
    triedFrom.set(convId, conv.currentLeafId);
  } else if (!ensureKey(conv.providerId)) return;
  const run = beginRun(convId);
  if (!run) return;
  const user: MessageRecord = { id: repo.newId(), conversationId: convId, parentId: null, role: 'user', parts: [], createdAt: Date.now(), status: 'done', wake: by };
  try {
    await compactIfDue(conv, '', run);
    // As it is now: the user may have stopped it, sent something, chosen another version or deleted it meanwhile
    const now = find();
    if (run.signal.aborted || turnOf(convId) || !now || !(await applies(now))) return endRun(convId);
    await saveMessage({ ...user, parentId: now.currentLeafId });
  } catch (e) {
    endRun(convId);
    return notSaved(e);
  }
  // The notices are taken as it is answered
  await generateReply(convId, user.id, run);
}

/** The user lets the model go on, this time or always */
export async function letGoOn(convId: string, always = false) {
  if (always) await saveSettings({ goOnAfterTasks: true });
  await goOn(convId, 'pressed');
}

/** Not now: what the tasks came to is told with the user's next message */
export async function goOnLater() {
  for (const x of endsNotTold(currentPath.peek())) await goOnFromLater(x);
}

/** What goes on in the conversations: their runs and tasks, with the conversation each is of */
let before = new Map<string, string>();
// As one of them ends, its conversation may go on
effect(() => {
  const now = new Map<string, string>();
  for (const id of runs.value.keys()) now.set(`run ${id}`, id);
  for (const x of activeTasks.value) now.set(`task ${x.id}`, x.conversationId);
  const ended = new Set([...before].flatMap(([key, id]) => (now.has(key) ? [] : [id])));
  before = now;
  untracked(() => {
    // One that cannot is as it was: the user's next message tells the model
    if (settings.value.goOnAfterTasks) for (const id of ended) void goOn(id, 'itself').catch((e: unknown) => console.warn('Could not go on after a task', e));
  });
});
