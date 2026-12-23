// What needs the user: an answer or a task that ended, a tool call waiting for approval, a question of the model's
// (ask_user). Whoever shows it says so (onAttention): the app does while it is not in front (screen/attention.ts)
import type { MessageRecord } from '../lib/db/schema';

export type Attention = 'done' | 'error' | 'limit' | 'approval' | 'question' | 'task';

/** What an answer that ended asks of the user: nothing when the user stopped it */
export function attentionOf(answer: Pick<MessageRecord, 'status' | 'meta'>): Attention | null {
  if (answer.status === 'error') return 'error';
  if (answer.status !== 'done') return null;
  return answer.meta?.finishReason === 'limit' ? 'limit' : 'done';
}

let told: ((convId: string | undefined, what: Attention) => void) | undefined;
export const onAttention = (f: typeof told) => void (told = f);

/** Something in a conversation (none: a task started from a file) needs the user */
export const attend = (convId: string | undefined, what: Attention) => told?.(convId, what);
