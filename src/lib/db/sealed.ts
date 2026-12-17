// Encryption layer for stored data. Active only when there is a passphrase (i.e. a data key is set).
// Only the fields ordering, indexes and joins need (IDs, timestamps, conversation IDs) stay in plain text
// (PLAIN_FIELDS); everything else is bundled into enc and encrypted.
// Crypto cannot be awaited inside an IndexedDB transaction, so conversion happens before writes and after reads.
import { openJSON, sealJSON, type DataKey, type Sealed } from '../crypto/data';
import { fieldsOf } from '../parse';
import { t } from './messages';

let dataKey: DataKey | null = null;

/** The setting that holds the data key wrapped with the passphrase (state/lock.ts); never in backups (it starts with secret) */
export const DATA_KEY_SETTING = 'secret:dataKey';

export function setDataKey(k: DataKey | null) {
  dataKey = k;
}

export function currentDataKey(): DataKey | null {
  return dataKey;
}

export class DataLockedError extends Error {
  constructor() {
    super(t('sealed.locked'));
  }
}

/**
 * Fields left in plain text (per table): only what ordering, indexes and joins need. Everything else is encrypted,
 * so a field added later is encrypted without anyone having to list it
 */
export const PLAIN_FIELDS = {
  conversations: ['id', 'createdAt', 'updatedAt', 'pinned'],
  messages: ['id', 'conversationId', 'parentId', 'createdAt'],
  // The name stays plain: skills are listed by it and kept unique through its index
  skills: ['id', 'name', 'createdAt', 'updatedAt'],
  // data: the file's bytes, encrypted apart as bytes (lib/db/bytes.ts)
  skillFiles: ['id', 'skillId', 'data'],
  // A node's folder, name and kind are encrypted with the rest: the tree's shape is not in the clear
  nodes: ['id', 'createdAt', 'updatedAt'],
  // A text goes into enc with the rest; bytes (data) are encrypted apart
  fileData: ['id', 'fileId', 'data'],
  // Which file a version is of, when, and its content's key (a keyed hash: no one without the data key can tell what
  // it is of); who saved it, its type and size are encrypted
  versions: ['id', 'fileId', 'at', 'key', 'thumb'],
  versionData: ['id', 'data'],
  // When it was put there, to purge it after TRASH_DAYS (trash.ts); its node and path are encrypted
  trash: ['id', 'at'],
  // The time only: the log is ordered and cut to its latest by it
  fetchLog: ['id', 'at']
} as const;

export type SealedTable = keyof typeof PLAIN_FIELDS;
/** The fields a sealed table keeps plain */
export type PlainField<Tb extends SealedTable> = (typeof PLAIN_FIELDS)[Tb][number];

/** The record a stored row holds: a name used in types only, never a value */
declare const wholeRecord: unique symbol;

/** A stored row of a T record: what unseal takes, and gives the T of */
export interface RowOf<T> {
  enc?: Sealed;
  readonly [wholeRecord]?: T;
}

/**
 * A T record as a sealed table stores it. Its type shows the plain fields (K) only: without a passphrase the row holds
 * the others too, with one they are in enc; either way only unseal gives the whole record
 */
export type Stored<T, K extends PropertyKey> = Pick<T, K & keyof T> & RowOf<T>;

/** A row of a sealed table; each kind of record a union holds is stored apart, so it keeps the plain fields only it has */
export type SealedRow<Tb extends SealedTable, T> = (T extends unknown ? Pick<T, PlainField<Tb> & keyof T> : never) & RowOf<T>;

/** Convert to the encrypted storage form (unchanged if there is no data key) */
export async function seal<T extends object, Tb extends SealedTable>(table: Tb, rec: T, key: DataKey | null = dataKey): Promise<Stored<T, PlainField<Tb>>> {
  if (!key) return rec;
  const keep = new Set<string>(PLAIN_FIELDS[table]);
  const secret: Record<string, unknown> = {};
  for (const [f, v] of Object.entries(rec)) if (f !== 'enc' && !keep.has(f)) secret[f] = v;
  const row: Stored<T, PlainField<Tb>> = { ...rec, enc: await sealJSON(key, secret) };
  for (const f of Object.keys(secret)) Reflect.deleteProperty(row, f);
  return row;
}

/** A whole value in its stored form: encrypted with a data key, as it is without one (settings that hold the user's text) */
export async function sealValue(value: unknown, key: DataKey | null = dataKey): Promise<{ value: unknown } | { enc: Sealed }> {
  return key ? { enc: await sealJSON(key, value) } : { value };
}

/** A whole value back from its stored form */
export async function openValue(stored: { value?: unknown; enc?: Sealed }, key: DataKey | null = dataKey): Promise<unknown> {
  if (!stored.enc) return stored.value;
  if (!key) throw new DataLockedError();
  return openJSON(key, stored.enc);
}

/** Restore from the stored form (unchanged if not encrypted) */
export async function unseal<T extends object>(row: RowOf<T>, key: DataKey | null = dataKey): Promise<T> {
  let fields: object = row;
  if (row.enc) {
    if (!key) throw new DataLockedError();
    const { enc, ...rest } = row;
    fields = { ...rest, ...fieldsOf(await openJSON(key, enc)) };
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- a row the app wrote itself: its plain fields and its opened secret together are the record (§5), not parsed again row by row
  return fields as T;
}
