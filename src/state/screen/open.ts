// The conversation on screen: which one is open, its messages as they are read and written, and its address
// (#/c/<id>). The data is state/conversations.ts's; this follows it.
import { batch, computed, effect, signal, type Signal } from '@preact/signals';
import type { MessageRecord } from '../../lib/db/schema';
import * as repo from '../../lib/db/repo';
import { formatNumber } from '../../lib/i18n';
import { pathToLeaf, resolveLeaf } from '../../lib/chat/tree';
import { isRecord } from '../../lib/parse';
import { conversations, liveMessages, newChat, onMessage, removeConversation, resetNewChat, settledOf, updateConversation } from '../conversations';
import { draftOf, dropDraft } from '../drafts';
import { registerHeldData } from '../lifecycle';
import { t } from '../messages';
import { registerRoute, setHash } from './router';
import { runs, stopGeneration } from '../runs';
import { dropTasks } from '../tasks';
import { shownAs } from '../waiting';
import { mainView, sidebarOpen, sidebarTab } from './ui';
import { showToast, toast } from '../toast';

/**
 * ID of the open conversation, or of the new chat (`isDraft`). It changes as soon as one is chosen: what needs no
 * message (the list's selection, the header, the input box) follows it at once, while its messages are read
 */
export const currentId = signal(newChat.peek().id);
/** ID of the conversation whose messages `messages` holds: the open one, or until its first messages are read, the one before */
export const shownId = signal(currentId.peek());
/** Messages of the shown conversation: its whole tree, or while the rest is read, the latest of its path (`messagesLoaded`) */
export const messages = signal<MessageRecord[]>([]);
/** `messages` holds every message of the shown conversation */
const complete = signal(true);
/** Every message of the open conversation is read: what needs its whole history waits for this (`whenMessagesLoaded`) */
export const messagesLoaded = computed(() => shownId.value === currentId.value && complete.value);

/** The open conversation is the new chat, not saved yet */
export const isDraft = computed(() => currentId.value === newChat.value.id);
/** The open conversation, or the new chat */
export const currentConv = computed(() => conversations.value.find((c) => c.id === currentId.value) ?? newChat.value);
/** The open conversation has a run going */
export const isStreaming = computed(() => runs.value.has(currentId.value));

/** What waits in the open conversation's input box */
export const currentDraft = computed(() => draftOf(currentConv.value.id));

/** The open conversation's messages by id */
export const messagesById = computed(() => new Map(messages.value.map((m) => [m.id, m])));

/** The leaf of the shown conversation: the path and what is made from it follow it, not every change to the list */
const shownLeaf = computed(() => conversations.value.find((c) => c.id === shownId.value)?.currentLeafId ?? null);

/** The path on screen: the shown conversation's (the latest part of it while the rest is read) */
export const shownPath = computed<MessageRecord[]>(() => pathToLeaf(messagesById.value, shownLeaf.value));

const shownDrafts = computed(() => conversations.value.find((c) => c.id === shownId.value)?.waiting);
/** The messages that wait in the shown conversation (state/waiting.ts), as they show after its path */
export const shownWaiting = computed<MessageRecord[]>(() => (shownDrafts.value ?? []).map((d) => shownAs(shownId.value, d)));

/** The open conversation's path, once all its messages are read (empty until then) */
export const currentPath = computed<MessageRecord[]>(() => (messagesLoaded.value ? shownPath.value : []));

/** Show the chat again (the conversation that was open, or the new chat) */
export function showChat() {
  batch(() => {
    mainView.value = { kind: 'chat' };
    sidebarTab.value = 'chats';
  });
}

/** Show a new chat: the one not saved yet, started over with what was typed and attached there */
export function startNewChat(temporary = false) {
  opening = null;
  batch(() => {
    resetNewChat(temporary);
    currentId.value = newChat.value.id;
    shownId.value = currentId.value;
    messages.value = [];
    complete.value = true;
    sidebarOpen.value = false;
    showChat();
  });
}

/**
 * Each message being written, as it grows: only that message's view reads it, so `messages` (and the lists, the path
 * and the context meter made from it) change when a message starts or ends, not with every piece of text
 */
const writing = new Map<string, Signal<MessageRecord>>();
export const writingOf = (id: string): Signal<MessageRecord> | undefined => writing.get(id);

/**
 * Take updates of messages: the ones still being written go to their own signal; the others (one that started or
 * ended, or any other change) are returned, for `messages`
 */
export function takeWriting(updates: Map<string, MessageRecord>): Map<string, MessageRecord> {
  const settled = new Map<string, MessageRecord>();
  for (const [id, m] of updates) {
    const live = writing.get(id);
    if (live && m.status === 'streaming') {
      live.value = m;
      continue;
    }
    settled.set(id, m);
    if (m.status === 'streaming') writing.set(id, signal(m));
    else writing.delete(id);
  }
  return settled;
}

/**
 * A copy of a message as it is now, to show or keep while its writer goes on changing it: a part that did not change
 * since it was last shown stays the same object, so what shows it is not drawn again
 */
function copyOf(m: MessageRecord): MessageRecord {
  const before = (writing.get(m.id)?.peek() ?? messagesById.peek().get(m.id))?.parts;
  return { ...m, parts: m.parts.map((p, i) => (before?.[i] && sameFields(before[i], p) ? before[i] : { ...p })) };
}

/** Messages being written whose changes wait for the next frame: copied and shown then, once however often they changed */
const pending = new Map<string, MessageRecord>();
let pendingFrame = 0;
function flushPending() {
  pendingFrame = 0;
  if (!pending.size) return;
  const ups = new Map([...pending].map(([id, m]) => [id, copyOf(m)]));
  pending.clear();
  batch(() => {
    const settled = takeWriting(ups);
    if (settled.size) messages.value = messages.value.map((m) => settled.get(m.id) ?? m);
  });
}

/**
 * A message changed: it is added to the open conversation, or takes the place of its older copy there. The changes of
 * one being written are shown once per frame; any other change at once
 */
function follow(m: MessageRecord) {
  if (m.conversationId === opening?.id) opening.changed.set(m.id, copyOf(m));
  if (m.conversationId === shownId.value) {
    const shown = messagesById.value.has(m.id);
    if (shown && m.status === 'streaming') {
      pending.set(m.id, m);
      if (!pendingFrame) pendingFrame = requestAnimationFrame(flushPending);
      return;
    }
    pending.delete(m.id);
    const copy = copyOf(m);
    messages.value = shown ? messages.value.map((x) => (x.id === copy.id ? copy : x)) : [...messages.value, copy];
    // Its summary shows where it is
    if (m.compaction && !shown) showToast(t(m.compaction.auto ? 'compact.autoDone' : 'compact.done', { n: formatNumber(m.compaction.count) }));
  }
  if (m.status !== 'streaming') writing.delete(m.id);
}
onMessage(follow);

// An answer that failed shows its error where it is: only elsewhere a toast says so
effect(() => {
  if (toast.value?.shownIn === currentId.peek()) toast.value = null;
});

function sameFields(a: unknown, b: unknown): boolean {
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}

/** Messages read first when a conversation opens: the latest of its path, a page or two of the list */
const HEAD = 16;

/** A conversation whose messages are being read, with its messages shown meanwhile (newer than what the read finds) */
interface Opening {
  id: string;
  changed: Map<string, MessageRecord>;
  /** Its messages are all shown, or it was dropped */
  done: Promise<void>;
  finish(): void;
}
/** The conversation last chosen, while its messages are read: choosing another drops it */
let opening: Opening | null = null;

function beginOpening(id: string): Opening {
  let finish = () => {};
  const done = new Promise<void>((r) => (finish = r));
  return { id, changed: new Map(), done, finish };
}

/**
 * Open a conversation. What needs no message follows at once; what was shown stays until the latest of its messages
 * are read, which then show, and the rest is read after them
 */
export async function openConversation(id: string) {
  const pending = opening?.id === id ? opening : null;
  const load = pending || (shownId.value === id && complete.value) ? null : beginOpening(id);
  if (!pending) opening = load;
  batch(() => {
    currentId.value = id;
    sidebarOpen.value = false;
    showChat();
  });
  if (pending) return pending.done;
  if (!load) return;
  try {
    const leaf = conversations.value.find((c) => c.id === id)?.currentLeafId;
    const head = leaf ? await repo.listHead(id, leaf, HEAD) : { messages: [], all: false };
    if (opening !== load) return;
    if (head.messages.length) show(load, head.messages, head.all);
    if (!head.all) {
      const all = await repo.listMessages(id);
      if (opening !== load) return;
      show(load, all, true);
    }
  } finally {
    load.finish();
    if (opening === load) opening = null;
  }
  // Repair a leaf that points at a message that was never written (closed right as a reply started)
  const conv = conversations.value.find((c) => c.id === id);
  if (conv) {
    const leaf = resolveLeaf(messages.value, conv.currentLeafId);
    if (leaf !== conv.currentLeafId) await updateConversation({ currentLeafId: leaf }, id);
  }
}

/**
 * Show what was read of the conversation being opened. A copy in memory is newer than the one read: one shown since
 * its first messages showed, one changed while they were read, one being written
 */
function show(load: Opening, read: MessageRecord[], all: boolean) {
  const first = shownId.value !== load.id;
  const kept = first ? load.changed : messagesById.value;
  const newer = new Map(kept);
  for (const m of liveMessages.values()) if (m.conversationId === load.id && !newer.has(m.id)) newer.set(m.id, copyOf(m));
  const list = read.map((m) => newer.get(m.id) ?? settledOf(m));
  const ids = new Set(list.map((m) => m.id));
  for (const m of newer.values()) {
    if (m.conversationId !== load.id || ids.has(m.id)) continue;
    ids.add(m.id);
    list.push(m);
  }
  // `messages` holds each message's latest copy from here; one still written gets its own signal again with its next piece
  if (first) writing.clear();
  batch(() => {
    shownId.value = load.id;
    messages.value = list;
    complete.value = all;
  });
}

/** Wait until every message of the open conversation is read (at once when they are) */
export async function whenMessagesLoaded(): Promise<void> {
  while (!messagesLoaded.value && opening) await opening.done;
}

/**
 * Delete a conversation, with what runs in it (withItems: also the images and files made in it): gone from the screen
 * at once. The open one gives way to a new chat
 */
export async function deleteConversation(id: string, withItems = false) {
  stopGeneration(id);
  dropTasks(id);
  if (currentId.value === id) startNewChat();
  // A file or image of it may be open: back to the chat rather than show what is gone
  else if (withItems && mainView.value.kind !== 'chat') showChat();
  if (await removeConversation(id, withItems)) dropDraft(id);
}

// ---- URL (#/c/<id>) ----
/** What the address says while the chat shows: nothing of a new or a temporary one. Null while another screen, with an address of its own, shows */
const address = computed(() => {
  if (mainView.value.kind !== 'chat') return null;
  const c = conversations.value.find((x) => x.id === currentId.value);
  return c && !c.temporary ? `#/c/${c.id}` : '';
});

/** From here on the address follows what the chat shows (the start reads it first: state/screen/app.ts) */
export const followInAddress = () =>
  effect(() => {
    if (address.value !== null) setHash(address.value);
  });

// A new chat (the installed app's shortcut)
registerRoute({ pattern: /^#\/new$/, open: () => startNewChat() });
// No address: the new chat, as it was left when it is still the one open (Back to it from the Files tab)
registerRoute({ pattern: /^$/, open: () => (isDraft.peek() ? showChat() : startNewChat()) });
registerRoute({
  pattern: /^#\/c\/([\w-]+)$/,
  open: async ([, id = '']) => {
    if (conversations.value.some((c) => c.id === id)) await openConversation(id);
  }
});

// The others' messages are read when they are opened
registerHeldData(async () => {
  if (conversations.value.some((c) => c.id === shownId.value)) for (const m of messages.value) await repo.putMessage(m);
});
