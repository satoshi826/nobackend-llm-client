// Stored data beyond the core tables (the Files tab's folders and files, skills' files). Each storage module says how
// its table is backed up, restored, re-encrypted and cleaned up with a conversation; the backup code, the passphrase
// switch and conversation deletion go through this list.
import type { DataKey } from '../crypto/data';
import { filesTable, foldersTable } from './files';
import { skillFilesTable } from './skills';

/** What cleaning a backup's rows may look at: the conversations it brings, and its zip's entries by name */
export interface CleanContext {
  conversationIds: ReadonlySet<string>;
  files: ReadonlyMap<string, Blob>;
}

export interface DataTable<Row> {
  /** Property name in backup files (kept stable: older backups use it too) */
  key: string;
  /** Rows for a backup; includeBinary: files other than text too (large: the user chooses) */
  exportRows(opts: { includeBinary: boolean }): Promise<Row[]>;
  /**
   * Keep only well-formed rows from a backup file. A Blob in an exported row is written apart, as an entry of the
   * backup's zip, and the row holds { file: <entry name> } in its place: files has the entries by name
   */
  clean(raw: unknown, ctx: CleanContext): Row[];
  /** Add rows that do not exist yet; returns how many were added */
  importRows(rows: Row[]): Promise<number>;
  /** Encrypt (to: a key) or decrypt (to: null) every row; safe to re-run after an interruption */
  reseal?(from: DataKey | null, to: DataKey | null, onProgress?: (done: number, total: number) => void): Promise<void>;
  /** How many rows were made in (or brought into) a conversation: the delete confirmation offers to delete them too */
  countMadeIn?(conversationId: string): Promise<number>;
  /**
   * A conversation was deleted. temporary: it only lived in memory (its rows go with it); withItems: the user chose
   * to delete what was made in it too
   */
  onConversationDeleted?(conversationId: string, o: { temporary: boolean; withItems: boolean }): void | Promise<void>;
}

/** A table's rows from a backup, cleaned, with what adds them: only to the table that cleaned them */
export interface CleanedRows {
  key: string;
  rows: readonly unknown[];
  add(): Promise<number>;
}

/** A table as the backup code and the rest use it: its rows' type stays inside */
export interface StoredTable extends Pick<DataTable<unknown>, 'key' | 'exportRows' | 'reseal' | 'countMadeIn' | 'onConversationDeleted'> {
  cleanRows(raw: unknown, ctx: CleanContext): CleanedRows;
}

const stored = <Row>(table: DataTable<Row>): StoredTable => ({
  ...table,
  cleanRows(raw, ctx) {
    const rows = table.clean(raw, ctx);
    return { key: table.key, rows, add: () => table.importRows(rows) };
  }
});

/** In backup order, which is the order they are imported in: folders first, so each keeps its own times */
export const DATA_TABLES: readonly StoredTable[] = [stored(foldersTable), stored(filesTable), stored(skillFilesTable)];
