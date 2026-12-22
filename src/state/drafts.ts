// What waits in each conversation's input box to be sent: its text, the files attached to it and what it points at in
// a scene, always together.
// Each conversation has its own (a new chat's under the id it keeps once saved); kept in memory only, as the input box
// is: a reload or a lock clears them
import { signal } from '@preact/signals';

/** A file waiting in the input box to go with the next message */
export interface PendingAttachment {
  fileId: string;
  name: string;
  /** Known once it is read */
  mime?: string;
  bytes?: number;
  /** Longer than is sent whole (the rest is read with read_file) */
  long?: boolean;
  reading?: boolean;
}

export interface Draft {
  readonly text: string;
  readonly attachments: readonly PendingAttachment[];
  /** Objects of a scene's file the message is about, by their paths of names */
  readonly pointed?: { readonly fileId: string; readonly objects: string[] };
}

const EMPTY: Draft = { text: '', attachments: [] };

/** Each conversation's draft by its id; one with nothing in it has none */
const drafts = signal<ReadonlyMap<string, Draft>>(new Map());

/** A conversation's draft (an empty one when it has none) */
export const draftOf = (id: string): Draft => drafts.value.get(id) ?? EMPTY;

function put(map: Map<string, Draft>, id: string, d: Draft) {
  if (d.text || d.attachments.length || d.pointed) map.set(id, d);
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
