// A second copy of the conversations and their messages, in localStorage: one compressed entry per conversation,
// written again only when its rows change. Browsers clear a site's IndexedDB without telling it, together with Cache
// Storage, its private files and its Service Worker (Chrome keeps those as one and removes them as one), and
// localStorage has been seen to survive it. The rows as the database stores them, but the pictures they hold
// themselves (a tried page's screenshot); not the files they show or attach (images, videos, attached files: the
// Files tab's), nor the usage or fetch logs.
// localStorage holds about 5 million characters for the whole origin: the copy takes what it may (roomFor), the newest
// conversations first, and the ones that do not fit are not covered.
import { db, databaseName } from './schema';
import { MIRROR_LIMIT, mirrorSize, storage } from './mirror';
import { fromBase64, toBase64 } from '../base64';
import { fieldsOf, isRecord, listOf, stringOf } from '../parse';

/** What the copy may take (characters) */
export const COPY_LIMIT = 3_000_000;
/** What one conversation may take: a larger one is left out, so it does not push the others out */
const LARGEST = COPY_LIMIT / 2;
/**
 * What the copy may bring the origin's localStorage to, with room kept for the skills' and settings' copy to grow to
 * its limit: browsers hold 5.2 million characters, and what else is written there (settings, logs, the vault's copy
 * of its keys) must never find it full
 */
const ORIGIN_LIMIT = 4_500_000;

const prefix = () => `${databaseName()}:conversation:`;
const keyOf = (id: string) => prefix() + id;

/** The conversation a row of a table belongs to, or null when the table is not copied here */
export function conversationOf(table: string, row: object): string | null {
  const f = fieldsOf(row);
  if (table === 'conversations') return stringOf(f.id) ?? null;
  if (table === 'messages') return stringOf(f.conversationId) ?? null;
  return null;
}

/** An entry of a conversation too large to copy: known not to fit, so it is not compressed again at each start */
const TOO_LARGE = '';

/** The copy's entries by conversation (their size, or 0: too large), and what else the origin's localStorage holds */
function entries(s: Storage): { held: Map<string, number>; others: number } {
  const held = new Map<string, number>();
  let others = 0;
  const at = prefix();
  for (let i = 0; i < s.length; i++) {
    const key = s.key(i);
    if (key === null) continue;
    const size = s.getItem(key)?.length ?? 0;
    if (key.startsWith(at)) held.set(key.slice(at.length), size);
    else others += key.length + size;
  }
  return { held, others };
}

/** The conversations the copy holds, by id, and the characters they take */
export function copiedConversations(): { ids: string[]; size: number } {
  const s = storage();
  if (!s) return { ids: [], size: 0 };
  const held = [...entries(s).held].filter(([, size]) => size > 0);
  return { ids: held.map(([id]) => id), size: held.reduce((n, [, size]) => n + size, 0) };
}

/** A row without what is not text: bytes, and the pictures a tool's result holds itself */
function textOf(v: unknown): unknown {
  if (v instanceof Blob || v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return undefined;
  if (Array.isArray(v)) return v.map(textOf);
  if (!isRecord(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (!(k === 'data' && v.type === 'media')) out[k] = textOf(x);
  return out;
}

const through = (bytes: BlobPart, by: GenericTransformStream) => new Response(new Blob([bytes]).stream().pipeThrough(by));

/** A conversation as its entry holds it, or null when the database has none (or it is a temporary one) */
async function entryText(id: string): Promise<string | null> {
  const conversation = await db().conversations.get(id);
  if (!conversation || conversation.temporary) return null;
  const messages = await db().messages.where('conversationId').equals(id).toArray();
  // Compressed off the page's thread by the browser
  const bytes = await through(JSON.stringify(textOf({ conversation, messages })), new CompressionStream('deflate-raw')).arrayBuffer();
  return (bytes.byteLength * 4) / 3 > LARGEST ? TOO_LARGE : toBase64(bytes);
}

/**
 * Brings the copy in line with the database: these conversations are written again, one not copied yet is added while
 * there is room, newest first, and the ones that no longer fit, or are no longer there, leave it
 */
export async function writeConversationCopy(changed: ReadonlySet<string>): Promise<void> {
  const s = storage();
  if (!s) throw new Error('localStorage is not available');
  const { held, others } = entries(s);
  const room = Math.min(COPY_LIMIT, ORIGIN_LIMIT - others - (MIRROR_LIMIT - mirrorSize()));
  const next = new Map<string, string>();
  const kept = new Set<string>();
  let used = 0;
  for (const key of await db().conversations.orderBy('updatedAt').reverse().primaryKeys()) {
    const id = String(key);
    let size = held.get(id);
    if (size === undefined || changed.has(id)) {
      const text = await entryText(id);
      if (text === null) continue;
      next.set(id, text);
      size = text.length;
    }
    size += keyOf(id).length;
    // Full: this one and every older one stay out
    if (used + size > room) {
      next.delete(id);
      break;
    }
    used += size;
    kept.add(id);
  }
  // What leaves first, so what comes finds its room
  for (const id of held.keys()) if (!kept.has(id)) s.removeItem(keyOf(id));
  for (const [id, text] of next) {
    if (s.getItem(keyOf(id)) === text) continue;
    try {
      s.setItem(keyOf(id), text);
    } catch (e) {
      // An entry of before the change is no copy of what is there now
      s.removeItem(keyOf(id));
      throw e;
    }
  }
}

/** Removes the copy (all data is being deleted) */
export function clearConversationCopy() {
  const s = storage();
  if (s) for (const id of entries(s).held.keys()) s.removeItem(keyOf(id));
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
  const s = storage();
  if (!s) return out;
  const d = db();
  for (const id of copiedConversations().ids) {
    let entry;
    try {
      entry = entryOf(await through(fromBase64(s.getItem(keyOf(id)) ?? ''), new DecompressionStream('deflate-raw')).json());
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
