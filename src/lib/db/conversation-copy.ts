// A second copy of the conversations and their messages, in Cache Storage: one entry per conversation, written again
// only when its rows change. Browsers clear a site's IndexedDB without telling it, and Cache Storage, which has the
// site's quota (localStorage has about 5 MB), has been seen to survive it. The rows as the database stores them;
// not the files they show or attach (images, videos, attached files: the Files tab's, too large to copy twice), nor
// the usage or fetch logs. The Service Worker keeps this cache across updates (sw/sw.js).
import { db, databaseName } from './schema';
import { pack, unpack } from './row-json';
import { fieldsOf, isRecord, listOf, stringOf } from '../parse';

/** The cache it is kept in (sw/sw.js keeps it when it removes the caches of older builds) */
export const COPY_CACHE = 'data-copy-v1';

const prefix = () => new URL(`data-copy/${encodeURIComponent(databaseName())}/`, new URL(import.meta.env.BASE_URL, location.href)).href;
const urlOf = (id: string) => `${prefix()}${encodeURIComponent(id)}`;

/** The cache, or null where the browser has none (no secure context) */
async function cache(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(COPY_CACHE);
  } catch {
    return null;
  }
}

/** The conversation a row of a table belongs to, or null when the table is not copied here */
export function conversationOf(table: string, row: object): string | null {
  const f = fieldsOf(row);
  if (table === 'conversations') return stringOf(f.id) ?? null;
  if (table === 'messages') return stringOf(f.conversationId) ?? null;
  return null;
}

/** The conversations the copy holds, by id */
export async function copiedConversations(): Promise<string[]> {
  const c = await cache();
  if (!c) return [];
  const at = prefix();
  return (await c.keys()).flatMap((r) => (r.url.startsWith(at) ? [decodeURIComponent(r.url.slice(at.length))] : []));
}

/** The conversations the copy and the database do not agree on having: written again to set the copy right */
export async function unmatchedConversations(): Promise<string[]> {
  const copied = new Set(await copiedConversations());
  const stored = new Set((await db().conversations.toCollection().primaryKeys()).map(String));
  return [...[...stored].filter((id) => !copied.has(id)), ...[...copied].filter((id) => !stored.has(id))];
}

/** Writes these conversations again from the database, one at a time; one no longer there leaves the copy */
export async function writeConversationCopy(ids: Iterable<string>): Promise<void> {
  const list = [...ids];
  if (!list.length) return;
  const c = await cache();
  if (!c) throw new Error('Cache Storage is not available');
  for (const id of list) {
    const conversation = await db().conversations.get(id);
    if (!conversation || conversation.temporary) {
      await c.delete(urlOf(id));
      continue;
    }
    const messages = await db().messages.where('conversationId').equals(id).toArray();
    const body = JSON.stringify(await pack({ conversation, messages }));
    await c.put(urlOf(id), new Response(body, { headers: { 'Content-Type': 'application/json' } }));
  }
}

/** Removes the copy (all data is being deleted) */
export async function clearConversationCopy(): Promise<void> {
  const c = await cache();
  if (!c) return;
  for (const id of await copiedConversations()) await c.delete(urlOf(id));
}

// The copy is read back from outside the database: a row without its keys is left out; the rest go back as the
// database stored them (written by this origin's app only, as the database is)
type StoredRow = Record<string, unknown>;
function entryOf(v: unknown): { conversation: StoredRow; messages: StoredRow[] } | null {
  const f = fieldsOf(v);
  const conversation = f.conversation;
  if (!isRecord(conversation) || typeof conversation.id !== 'string') return null;
  const id = conversation.id;
  const messages = listOf(f.messages).filter((m): m is StoredRow => isRecord(m) && typeof m.id === 'string' && m.conversationId === id);
  return { conversation: { ...conversation, temporary: undefined }, messages };
}

export interface ConversationRestore {
  conversations: number;
  messages: number;
}

/** Puts the copy's conversations back into the database; one already there is left as it is */
export async function restoreConversationCopy(): Promise<ConversationRestore> {
  const out: ConversationRestore = { conversations: 0, messages: 0 };
  const c = await cache();
  if (!c) return out;
  const d = db();
  for (const id of await copiedConversations()) {
    let entry;
    try {
      entry = entryOf(unpack(await (await c.match(urlOf(id)))?.json()));
    } catch {
      continue;
    }
    if (!entry || entry.conversation.id !== id || (await d.conversations.get(id))) continue;
    const { conversation, messages } = entry;
    await d.transaction('rw', [d.conversations, d.messages], async () => {
      await d.table('conversations').put(conversation);
      await d.table('messages').bulkPut(messages);
    });
    out.conversations++;
    out.messages += messages.length;
  }
  return out;
}
