// The run of each conversation (a chat reply, an image or video job, a compaction): what shows it busy, and what the stop button aborts
import { computed, signal } from '@preact/signals';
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

/** End a conversation's run; answer: the answer it made, which may need the user (state/attention.ts) */
export function endRun(convId: string, answer?: Pick<MessageRecord, 'status' | 'meta'>) {
  const next = new Map(runs.value);
  next.delete(convId);
  runs.value = next;
  const what = answer && attentionOf(answer);
  if (what) attend(convId, what);
}

/** Stop a conversation's run (the open one by default) */
export function stopGeneration(convId = currentId.value) {
  if (convId) runs.peek().get(convId)?.abort();
}

/** Stop every run (the data is deleted, or another tab takes it over) */
export function stopAll() {
  for (const c of runs.peek().values()) c.abort();
}
