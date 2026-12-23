// The run of each conversation (a chat reply, an image or video job, a compaction): what shows it busy, and what the stop button aborts
import { batch, computed, effect, signal } from '@preact/signals';
import { currentId } from './conversations';
import type { MessageRecord } from '../lib/db/schema';
import { attend, attentionOf } from './attention';

/** Each conversation's running work, by conversation id */
export const runs = signal<ReadonlyMap<string, AbortController>>(new Map());
/** The open conversation has a run going */
export const isStreaming = computed(() => (currentId.value ? runs.value.has(currentId.value) : false));

/**
 * Start a conversation's run: the stop button aborts it. One runs at a time: null while another does. The caller asks
 * before it waits for anything, so that of two started at once only one goes on, and ends the run whatever happens
 */
export function beginRun(convId: string): AbortController | null {
  if (runs.peek().has(convId)) return null;
  const ctrl = new AbortController();
  runs.value = new Map(runs.value).set(convId, ctrl);
  return ctrl;
}

/** Called as a run ends; cut: the user stopped it, or its answer failed */
let ended: ((convId: string, cut: boolean) => void) | undefined;
/** What may start the conversation's next run as one ends: with no moment between them in which it is not busy */
export const onRunEnd = (f: typeof ended) => void (ended = f);

/** End a conversation's run; answer: the answer it made, which may need the user (state/attention.ts) */
export function endRun(convId: string, answer?: Pick<MessageRecord, 'status' | 'meta'>) {
  const run = runs.peek().get(convId);
  batch(() => {
    const next = new Map(runs.peek());
    next.delete(convId);
    runs.value = next;
    ended?.(convId, !!run?.signal.aborted || answer?.status === 'error');
  });
  const what = answer && attentionOf(answer);
  if (what && !runs.peek().has(convId)) attend(convId, what);
}

/** Resolves once nothing runs in a conversation: its answer has ended, and what waited for that was answered too, or waits for the user */
export async function whenIdle(convId: string): Promise<void> {
  let stop = () => {};
  await new Promise<void>((resolve) => {
    stop = effect(() => {
      if (!runs.value.has(convId)) resolve();
    });
  });
  stop();
}

/** Stop a conversation's run (the open one by default) */
export function stopGeneration(convId = currentId.value) {
  if (convId) runs.peek().get(convId)?.abort();
}

/** Stop every run (the data is deleted, or another tab takes it over) */
export function stopAll() {
  for (const c of runs.peek().values()) c.abort();
}
