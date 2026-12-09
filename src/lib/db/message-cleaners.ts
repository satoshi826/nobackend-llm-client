// Features' fields on a message, as a backup brings them in. Apart from the backup code (export.ts), which loads only
// when a backup is written or read, so that a feature registers its cleaner at startup without loading it
import type { MessageRecord } from './schema';

/**
 * A feature's fields on a message, as a backup brings them in: given the backup's message as it is, the feature's
 * fields kept from it, cleaned (a field that is not well-formed is left out)
 */
export type MessageCleaner = (raw: Readonly<Record<string, unknown>>) => Partial<MessageRecord>;
const cleaners: MessageCleaner[] = [];

export function registerMessageCleaner(c: MessageCleaner) {
  if (!cleaners.includes(c)) cleaners.push(c);
}

/** Every feature's fields kept from a backup's message, the cleaners run in registration order */
export const featureFields = (raw: Readonly<Record<string, unknown>>): Partial<MessageRecord> => Object.assign({}, ...cleaners.map((c) => c(raw)));
