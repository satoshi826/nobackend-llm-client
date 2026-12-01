// Encryption layer for stored data. Active only when there is a passphrase (i.e. a data key is set).
// Only the fields ordering, indexes and joins need (IDs, timestamps, conversation IDs) stay in plain text
// (PLAIN_FIELDS); everything else is bundled into enc and encrypted.
// Crypto cannot be awaited inside an IndexedDB transaction, so conversion happens before writes and after reads.
import { openJSON, sealJSON, type DataKey, type Sealed } from '../crypto/data';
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
  prompts: ['id', 'createdAt', 'updatedAt'],
  // The name stays plain: skills are listed by it and kept unique through its index
  skills: ['id', 'name', 'createdAt', 'updatedAt'],
  // data: the file's bytes, encrypted apart as bytes (lib/db/bytes.ts)
  skillFiles: ['id', 'skillId', 'data'],
  files: ['id', 'conversationId', 'createdAt', 'updatedAt'],
  // A node's folder, name and kind are encrypted with the rest: the tree's shape is not in the clear
  nodes: ['id', 'createdAt', 'updatedAt'],
  // A text goes into enc with the rest; bytes (data) are encrypted apart
  fileData: ['id', 'fileId', 'data'],
  fileVersions: ['id', 'fileId']
} as const;

export type SealedTable = keyof typeof PLAIN_FIELDS;
type WithEnc<T> = T & { enc?: Sealed };

/** Convert to the encrypted storage form (unchanged if there is no data key) */
export async function seal<T extends object>(table: SealedTable, rec: T, key: DataKey | null = dataKey): Promise<WithEnc<T>> {
  if (!key) return rec;
  const keep = new Set<string>(PLAIN_FIELDS[table]);
  const plain: Record<string, unknown> = {};
  const secret: Record<string, unknown> = {};
  for (const [f, v] of Object.entries(rec as Record<string, unknown>)) {
    if (f === 'enc') continue;
    if (keep.has(f)) plain[f] = v;
    else secret[f] = v;
  }
  return { ...(plain as T), enc: await sealJSON(key, secret) };
}

/** A whole value in its stored form: encrypted with a data key, as it is without one (settings that hold the user's text) */
export async function sealValue(value: unknown, key: DataKey | null = dataKey): Promise<{ value: unknown } | { enc: Sealed }> {
  return key ? { enc: await sealJSON(key, value) } : { value };
}

/** A whole value back from its stored form */
export async function openValue<T>(stored: { value?: unknown; enc?: Sealed }, key: DataKey | null = dataKey): Promise<T> {
  if (!stored.enc) return stored.value as T;
  if (!key) throw new DataLockedError();
  return openJSON<T>(key, stored.enc);
}

/** Restore from the stored form (unchanged if not encrypted) */
export async function unseal<T extends object>(rec: WithEnc<T>, key: DataKey | null = dataKey): Promise<T> {
  if (!rec?.enc) return rec;
  if (!key) throw new DataLockedError();
  const { enc, ...rest } = rec;
  const secret = await openJSON<Record<string, unknown>>(key, enc);
  return { ...(rest as unknown as T), ...secret };
}
