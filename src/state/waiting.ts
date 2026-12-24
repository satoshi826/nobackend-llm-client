// Messages the user sent while an answer was being written (Conversation.waiting): they show at the end of the
// conversation at once, and go to the model as the user's own once the answer pauses or ends (state/generation.ts), never
// in a tool's result. One whose turn does not come (the answer was stopped or failed, the app was reloaded) stays there
// until the user sends again
import { signal } from '@preact/signals';
import type { Draft, MessageRecord } from '../lib/db/schema';
import * as repo from '../lib/db/repo';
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

/**
 * What a waiting message will be as one of the conversation's: its id, so that it stays the same one on screen as it is
 * taken in, and when it was sent (0: before the app was opened)
 */
const sent = new WeakMap<Draft, Pick<MessageRecord, 'id' | 'createdAt'>>();
export function sentAs(d: Draft, createdAt = 0) {
  const known = sent.get(d) ?? { id: repo.newId(), createdAt };
  sent.set(d, known);
  return known;
}

/** A waiting message as the conversation shows it; what the model gets with it is read as it is taken in */
export const shownAs = (conversationId: string, d: Draft): MessageRecord => ({
  ...sentAs(d),
  conversationId,
  parentId: null,
  role: 'user',
  parts: [{ type: 'text', text: d.text }],
  status: 'done',
  attachments: d.attachments.map(({ fileId, name, mime = '', bytes = 0 }) => ({ fileId, name, mime, bytes })),
  skills: d.skills?.map(({ name }) => ({ name, body: '' })),
  pointed: d.pointed && { ...d.pointed, name: '' }
});

/** What of a conversation changes with its waiting messages */
export const waitingPatch = (list: readonly Draft[]) => ({ waiting: list.length ? [...list] : undefined });

/** The user takes a message (by the id it is shown with) back into the input box, to change it or not to send it */
export async function takeBack(convId: string, id: string): Promise<void> {
  const d = waitingIn(convId).find((x) => sentAs(x).id === id);
  if (!d) return;
  const rest = waitingIn(convId).filter((x) => x !== d);
  giveBack(convId, d);
  if (!rest.length) setTurn(convId, undefined);
  await updateConversation(waitingPatch(rest), convId);
}
