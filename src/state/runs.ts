// The run of each conversation (a chat reply, an image or video job, a compaction): what shows it busy, and what the stop button aborts
import { batch, effect, signal } from '@preact/signals';
import type { MessageRecord } from '../lib/db/schema';
import { attend, attentionOf } from './attention';

/** Each conversation's running work, by conversation id */
export const runs = signal<ReadonlyMap<string, AbortController>>(new Map());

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

/** The files each running answer wrote so far, by conversation id: it may write them again until it ends */
const written = signal<ReadonlyMap<string, ReadonlySet<string>>>(new Map());

/** A conversation's running answer wrote files */
export function wrote(convId: string, fileIds: readonly string[]) {
  if (fileIds.length && runs.peek().has(convId)) written.value = new Map(written.peek()).set(convId, new Set([...(written.peek().get(convId) ?? []), ...fileIds]));
}
/** The conversations whose running answer wrote a file */
export const writersOf = (fileId: string): string[] => [...written.value].flatMap(([id, files]) => (files.has(fileId) ? [id] : []));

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
    written.value = new Map([...written.peek()].filter(([id]) => id !== convId));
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

/** Stop a conversation's run */
export const stopGeneration = (convId: string) => runs.peek().get(convId)?.abort();

/** Stop every run (the data is deleted, or another tab takes it over) */
export function stopAll() {
  for (const c of runs.peek().values()) c.abort();
}
