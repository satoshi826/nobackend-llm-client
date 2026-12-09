// SQLite's files, which the app ships (the package @sqlite.org/sqlite-wasm, hashed into assets/ by the build), for the
// shell's sqlite3 in the sandbox: loaded when sqlite3 first opens a database, never at startup, and kept for the next.
// As Pyodide's (python.ts), the app fetches them and hands them over as Blobs.
// The linter reads these as the modules themselves; with ?url each is its file's address
/* oxlint-disable import/default */
import mjsUrl from '@sqlite.org/sqlite-wasm?url';
import wasmUrl from '@sqlite.org/sqlite-wasm/sqlite3.wasm?url';
/* oxlint-enable import/default */
import type { SqliteFiles } from '../../../sandbox/shell-protocol';
import { fetchBlob } from './python';

let files: Promise<SqliteFiles> | undefined;
export function sqliteFiles(): Promise<SqliteFiles> {
  files ??= Promise.all([fetchBlob(mjsUrl, 'text/javascript'), fetchBlob(wasmUrl, 'application/wasm')]).then(([mjs, wasm]) => ({ mjs, wasm }));
  // A failed load is tried again next time
  files.catch(() => (files = undefined));
  return files;
}
