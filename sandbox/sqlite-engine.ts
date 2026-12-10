// The shell's sqlite3 runs on SQLite's own WebAssembly build (@sqlite.org/sqlite-wasm): this gives it as the shell's
// SqlEngine port. Each database is in memory, made from a file's bytes and read back as bytes; its SQL reaches no file
// (ATTACH and VACUUM INTO take only ':memory:') and runs no code but SQLite's (the build loads no extension). The module
// comes from the host: loadSqlite takes the files the app hands the sandbox's shell worker; tests give the package's.
import type { Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { SqlError, type SqlDatabase, type SqlEngine, type SqlStatement, type SqlValue } from '../src/lib/shell/types';
import type { SqliteFiles } from './shell-protocol';

/** The engine from the files the app hands over: its module imported from its Blob, its WebAssembly given as bytes */
export async function loadSqlite({ mjs, wasm }: SqliteFiles): Promise<SqlEngine> {
  // Before it starts: no storage of the browser's (OPFS, localStorage) as a place for databases, and no console output
  const quiet = () => {};
  Reflect.set(globalThis, 'sqlite3ApiConfig', {
    disable: { vfs: { opfs: true, 'opfs-vfs': true, 'opfs-sahpool': true, 'opfs-wl': true, kvvfs: true } },
    warn: quiet,
    error: quiet,
    log: quiet,
    debug: quiet
  });
  const url = URL.createObjectURL(mjs);
  try {
    const init = await importInit(url);
    // Given its bytes it fetches nothing, but still names its file, which it cannot do from a Blob's address
    return sqlEngine(await init({ wasmBinary: new Uint8Array(await wasm.arrayBuffer()), locateFile: (name: string) => name, print: quiet, printErr: quiet }));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * The module's init, imported from its file's address. It takes Emscripten's module options, which its declaration
 * leaves out: the one place the module is taken on trust
 */
async function importInit(url: string): Promise<(o: object) => Promise<Sqlite3Static>> {
  // oxlint-disable-next-line typescript/no-unsafe-return, typescript/no-unsafe-member-access -- a module imported by address is any
  return (await import(/* @vite-ignore */ url)).default;
}

/** A byte of ASCII whitespace; none past the heap's end */
const isSpace = (b: number | undefined) => b !== undefined && (b === 32 || (b >= 9 && b <= 13));

export function sqlEngine(sqlite3: Sqlite3Static): SqlEngine {
  const { capi, wasm } = sqlite3;
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  /** Text of `n` bytes at `p` of the module's memory (read again each time: the memory may have grown) */
  const textAt = (p: number, n: number) => dec.decode(wasm.heap8u().subarray(p, p + n));
  /** ATTACH and VACUUM INTO, of anything but a database in memory, are refused */
  const authorize = (_arg: number, action: number, file: string | 0) => (action === capi.SQLITE_ATTACH && file !== 0 && file !== '' && file !== ':memory:' ? capi.SQLITE_DENY : capi.SQLITE_OK);

  /** wal: its file was in WAL mode */
  function database(db: number, wal: boolean): SqlDatabase {
    const failure = (rc: number, at = 0, offset = -1) => new SqlError(capi.sqlite3_errmsg(db), rc, at, offset);

    function statement(st: number): SqlStatement {
      const n = capi.sqlite3_column_count(st);
      return {
        columns: Array.from({ length: n }, (_, i) => capi.sqlite3_column_name(st, i)),
        explain: capi.sqlite3_stmt_isexplain(st),
        step() {
          const rc = capi.sqlite3_step(st);
          if (rc === capi.SQLITE_DONE) return null;
          if (rc !== capi.SQLITE_ROW) throw failure(rc);
          const row: SqlValue[] = [];
          for (let i = 0; i < n; i++) {
            const type = capi.sqlite3_column_type(st, i);
            if (type === capi.SQLITE_NULL) row.push({ type: 'null' });
            else if (type === capi.SQLITE_BLOB) {
              const p = capi.sqlite3_column_blob(st, i);
              row.push({ type: 'blob', bytes: p ? wasm.heap8u().slice(p, p + capi.sqlite3_column_bytes(st, i)) : new Uint8Array() });
            } else row.push({ type: type === capi.SQLITE_INTEGER ? 'integer' : type === capi.SQLITE_FLOAT ? 'real' : 'text', text: capi.sqlite3_column_text(st, i) ?? '' });
          }
          return row;
        },
        bind(values) {
          capi.sqlite3_reset(st);
          for (const [i, v] of values.entries()) {
            if (v === null) {
              capi.sqlite3_bind_null(st, i + 1);
              continue;
            }
            // Copied into the module's memory here, which SQLite frees: the wrapper fails on a string or bytes (3.54.1)
            const [p, n] = wasm.allocCString(v, true);
            capi.sqlite3_bind_text(st, i + 1, p, n, capi.SQLITE_WASM_DEALLOC);
          }
        }
      };
    }

    return {
      *statements(sql) {
        const [p, n] = wasm.allocCString(sql, true);
        // Two chunks, each freed on its own (pointers allocated together share one chunk, freed through the first only)
        const pStmt = wasm.allocPtr(1);
        const pTail = wasm.allocPtr(1);
        let pos = 0;
        let chars = 0;
        try {
          while (pos < n) {
            const rc = capi.sqlite3_prepare_v2(db, p + pos, n - pos, pStmt, pTail);
            if (rc) {
              const offset = capi.sqlite3_error_offset(db);
              throw failure(rc, chars, offset < 0 ? -1 : textAt(p + pos, offset).length);
            }
            const st: number = wasm.peekPtr(pStmt);
            const tail = wasm.peekPtr(pTail) - p;
            const at = chars;
            chars += textAt(p + pos, tail - pos).length;
            pos = tail;
            const heap = wasm.heap8u();
            while (pos < n && isSpace(heap[p + pos])) {
              pos++;
              chars++;
            }
            if (!st) continue;
            try {
              yield { statement: statement(st), at };
            } finally {
              capi.sqlite3_finalize(st);
            }
          }
        } finally {
          wasm.dealloc(pStmt);
          wasm.dealloc(pTail);
          wasm.dealloc(p);
        }
      },
      bytes() {
        // A database nothing was written to has no pages, as a new file holds none
        let pages = 0;
        for (const { statement: st } of this.statements('PRAGMA page_count')) {
          const v = st.step()?.[0];
          pages = v && 'text' in v ? Number(v.text) : 0;
        }
        if (!pages) return new Uint8Array();
        const bytes = capi.sqlite3_js_db_export(db);
        // In WAL mode as the file was, unless its journal mode was changed
        if (wal && bytes[18] === 1 && bytes[19] === 1) bytes[18] = bytes[19] = 2;
        return bytes;
      },
      close() {
        capi.sqlite3_close_v2(db);
      }
    };
  }

  return {
    version: `${capi.sqlite3_libversion()} ${capi.sqlite3_sourceid()} (32-bit)`,
    keyword: (word) => capi.sqlite3_keyword_check(word, enc.encode(word).length) !== 0,
    complete: (sql) => capi.sqlite3_complete(sql) === 1,
    open(data, readonly) {
      const stack = wasm.pstack.pointer;
      let db: number;
      try {
        const pDb = wasm.pstack.allocPtr();
        const rc = capi.sqlite3_open_v2(':memory:', pDb, capi.SQLITE_OPEN_READWRITE | capi.SQLITE_OPEN_CREATE, 0);
        db = wasm.peekPtr(pDb);
        if (rc) {
          capi.sqlite3_close_v2(db);
          throw new SqlError('unable to open database file', rc);
        }
      } finally {
        wasm.pstack.restore(stack);
      }
      // A file in WAL mode says so in bytes 18 and 19; a database in memory has no WAL, so it reads it as a rollback journal's
      const wal = !!data && data.length > 19 && data[18] === 2 && data[19] === 2;
      if (data?.length) {
        const bytes = data.slice();
        if (wal) bytes[18] = bytes[19] = 1;
        const p = wasm.allocFromTypedArray(bytes);
        const rc = capi.sqlite3_deserialize(db, 'main', p, bytes.length, bytes.length, capi.SQLITE_DESERIALIZE_FREEONCLOSE | (readonly ? capi.SQLITE_DESERIALIZE_READONLY : capi.SQLITE_DESERIALIZE_RESIZEABLE));
        if (rc) {
          const e = new SqlError(capi.sqlite3_errmsg(db), rc);
          capi.sqlite3_close_v2(db);
          throw e;
        }
      }
      if (readonly && !data?.length) capi.sqlite3_exec(db, 'PRAGMA query_only = 1', 0, 0, 0);
      // Strings in double quotes, as the sqlite3 CLI takes them (this build turns them off)
      capi.sqlite3_db_config(db, capi.SQLITE_DBCONFIG_DQS_DML, 1, 0);
      capi.sqlite3_db_config(db, capi.SQLITE_DBCONFIG_DQS_DDL, 1, 0);
      // After the bytes are in: sqlite3_deserialize attaches them itself
      capi.sqlite3_set_authorizer(db, authorize, 0);
      return database(db, wal);
    }
  };
}
