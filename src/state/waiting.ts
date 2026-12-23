// Messages the user sent while an answer was being written (Conversation.waiting): they wait beside the input box, and
// go as the user's own messages once the answer pauses or ends (state/generation.ts), never in a tool's result. One whose
// turn does not come (the answer was stopped or failed, the app was reloaded) stays there until the user sends again
import { signal } from '@preact/signals';
import type { Draft } from '../lib/db/schema';
import { conversations, updateConversation } from './conversations';
import { giveBack } from './drafts';

/**
 * next: they go when the answer pauses or ends; now: it is being stopped for them; sending: they are being saved as
 * messages. None: they wait for the user
 */
export type Turn = 'next' | 'now' | 'sending';

/** Whose turn comes by itself, by conversation: in memory only, as the answer they wait for is */
const turns = signal<ReadonlyMap<string, Turn>>(new Map());
export const turnOf = (convId: string): Turn | undefined => turns.value.get(convId);
export function setTurn(convId: string, turn: Turn | undefined) {
  if (turns.peek().get(convId) === turn) return;
  const next = new Map(turns.peek());
  if (turn) next.set(convId, turn);
  else next.delete(convId);
  turns.value = next;
}

/** The messages waiting in a conversation, in the order they were sent */
export const waitingIn = (convId: string): readonly Draft[] => conversations.peek().find((c) => c.id === convId)?.waiting ?? [];

/** What of a conversation changes with its waiting messages */
export const waitingPatch = (list: readonly Draft[]) => ({ waiting: list.length ? [...list] : undefined });

/** The user takes a message back into the input box, to change it or not to send it */
export async function takeBack(convId: string, d: Draft): Promise<void> {
  const rest = waitingIn(convId).filter((x) => x !== d);
  if (rest.length === waitingIn(convId).length) return;
  giveBack(convId, d);
  if (!rest.length) setTurn(convId, undefined);
  await updateConversation(waitingPatch(rest), convId);
}
