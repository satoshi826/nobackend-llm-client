// The log of fetches that went through the fetch page: the latest MAX_FETCH_LOG, for the user to look back on what left
// the browser, above all what went without a question (Settings → Privacy and data). Kept in this browser only,
// encrypted with a passphrase (an address may hold text of the conversation), never in backups. Temporary chats are not
// logged (lib/db/repo.ts).
import type { FetchMode } from './fetcher/protocol';

/** Entries kept: the oldest go as new ones come */
export const MAX_FETCH_LOG = 300;

/**
 * What came of a fetch. asked: the fetch page asked the user, else it went without a question (a site not asked about).
 * declined: the user said no; stopped: the reply or the code that asked stopped before the fetch page answered
 */
export type FetchOutcome =
  | { kind: 'fetched'; asked: boolean; finalUrl: string; bytes: number }
  | { kind: 'failed'; asked: boolean; reason: string }
  | { kind: 'declined' }
  | { kind: 'stopped' };

export interface FetchLogEntry {
  id: string;
  at: number;
  /** The address asked for */
  url: string;
  kind: FetchMode;
  /** The conversation it was for; none for a page or code outside one */
  conversationId?: string;
  outcome: FetchOutcome;
}
