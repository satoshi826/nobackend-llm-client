// What waits in each conversation's input box to be sent: its text, the files attached to it, the skills picked for it
// and what it points at in a scene, always together.
// Each conversation has its own (a new chat's under the id it keeps once saved); kept in memory only, as the input box
// is: a reload or a lock clears them
import { signal } from '@preact/signals';
import type { Conversation, Draft, MessageRecord } from '../lib/db/schema';

export type { Draft, PendingAttachment } from '../lib/db/schema';

const EMPTY: Draft = { text: '', attachments: [] };

/** Each conversation's draft by its id; one with nothing in it has none */
const drafts = signal<ReadonlyMap<string, Draft>>(new Map());

/** A conversation's draft (an empty one when it has none) */
export const draftOf = (id: string): Draft => drafts.value.get(id) ?? EMPTY;

function put(map: Map<string, Draft>, id: string, d: Draft) {
  if (d.text || d.attachments.length || d.pointed || d.skills?.length) map.set(id, d);
  else map.delete(id);
}

/** Change a conversation's draft; `change` returns the draft it is given when it changes nothing */
export function changeDraft(id: string, change: (d: Draft) => Draft) {
  const before = drafts.peek().get(id) ?? EMPTY;
  const after = change(before);
  if (after === before) return;
  const map = new Map(drafts.peek());
  put(map, id, after);
  drafts.value = map;
}

/** Change every conversation's draft (a file deleted leaves them all) */
export function changeDrafts(change: (d: Draft) => Draft) {
  const map = new Map(drafts.peek());
  let changed = false;
  for (const [id, d] of map) {
    const after = change(d);
    if (after === d) continue;
    put(map, id, after);
    changed = true;
  }
  if (changed) drafts.value = map;
}

export const setDraftText = (id: string, text: string) => changeDraft(id, (d) => (d.text === text ? d : { ...d, text }));

/** A conversation's draft goes to another (a new chat that takes the place of one not yet saved) */
export function moveDraft(from: string, to: string) {
  const d = drafts.peek().get(from);
  if (!d || from === to) return;
  const map = new Map(drafts.peek());
  map.delete(from);
  map.set(to, d);
  drafts.value = map;
}

/** A conversation's draft goes with it */
export function dropDraft(id: string) {
  if (!drafts.peek().has(id)) return;
  const map = new Map(drafts.peek());
  map.delete(id);
  drafts.value = map;
}

/** Whether there is a message in it: a text, a file, or a skill. What is pointed at alone says nothing */
export const sendable = (d: Draft): boolean => !!d.text.trim() || !!d.skills?.length || d.attachments.some((a) => !a.reading);

/** What goes with its text, by name: its skills and files */
export const namesIn = (d: Draft): string => [...(d.skills ?? []), ...d.attachments].map((x) => x.name).join(', ');

/** Take the message out of a conversation's input box; a file still being read stays there */
export function takeDraft(id: string): Draft {
  const d = draftOf(id);
  changeDraft(id, () => ({ ...EMPTY, attachments: d.attachments.filter((a) => a.reading) }));
  return { ...d, attachments: d.attachments.filter((a) => !a.reading) };
}

/** Two lists as one, each item once */
const both = <T>(a: readonly T[], b: readonly T[], id: (x: T) => string): T[] => [...a, ...b.filter((y) => !a.some((x) => id(x) === id(y)))];

/** Put a message back in a conversation's input box, before what was written there since */
export const giveBack = (id: string, d: Draft) =>
  changeDraft(id, (now) => {
    const pointed = now.pointed ?? d.pointed;
    const skills = both(d.skills ?? [], now.skills ?? [], (s) => s.id);
    return {
      text: [d.text, now.text].filter(Boolean).join('\n\n'),
      attachments: both(d.attachments, now.attachments, (a) => a.fileId),
      ...(pointed ? { pointed } : {}),
      ...(skills.length ? { skills } : {})
    };
  });

/** What a message is sent with beside its text */
export type SendExtras = Partial<Pick<MessageRecord, 'attachments' | 'skills' | 'pointed'>>;
/** Makes what a message is sent with from its draft, as the message is sent: a feature's own part of it */
type DraftPart = (d: Draft, conv: Conversation) => SendExtras | Promise<SendExtras>;
const parts: DraftPart[] = [];
export const registerDraftPart = (p: DraftPart) => void parts.push(p);

export async function extrasOf(d: Draft, conv: Conversation): Promise<SendExtras> {
  const out: SendExtras = {};
  for (const p of parts) Object.assign(out, await p(d, conv));
  return out;
}
