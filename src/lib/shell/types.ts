// The shell's ports: the filesystem it runs on (ShellFs), the commands it runs (Command) and the shell itself (Shell).
// src/lib/shell imports nothing outside itself: it knows files only through ShellFs and nothing of models or the app.

/** What the shell knows of a file or folder */
export interface ShellStat {
  kind: 'file' | 'dir';
  /** Bytes (0 for a folder) */
  size: number;
  /** When it last changed (ms since the epoch) */
  mtime: number;
  /** Its permission bits (0o644, 0o755, 0o444 …), as the client gives them */
  mode: number;
  /** A word for whose it is: ls -l's owner column */
  owner: string;
  /** What it allows, where that differs from its folder: stat prints it, and ls a footnote on a terminal */
  note?: string;
}

/** The POSIX error names a ShellFs throws, as `code` on the error */
export type Errno = 'ENOENT' | 'EEXIST' | 'EISDIR' | 'ENOTDIR' | 'ENOTEMPTY' | 'EROFS' | 'EACCES' | 'ENOSPC' | 'EFBIG' | 'EINVAL' | 'E2BIG';

/** An error a ShellFs throws: any error with a `code` does; commands print it as coreutils do */
export class FsError extends Error {
  readonly code: Errno;
  constructor(code: Errno, message?: string) {
    super(message ?? code);
    this.code = code;
  }
}

/**
 * The filesystem a shell runs on. Paths are absolute and normal ('/user/notes/a.md'; '/' is the root): the shell
 * resolves '.', '..' and the working folder itself. Each method throws an error with a `code` (Errno) when it fails.
 */
export interface ShellFs {
  /** null when nothing is there; ENOTDIR when a folder on the way is a file */
  stat(path: string): Promise<ShellStat | null>;
  /** A folder's entries (not '.' or '..'), in any order */
  readdir(path: string): Promise<{ name: string; stat: ShellStat }[]>;
  read(path: string): Promise<Uint8Array>;
  /** Makes the file or replaces its content (append: adds to it); its folder must be there */
  write(path: string, data: Uint8Array, o?: { append?: boolean }): Promise<void>;
  /** Why files of these sizes do not go at these paths, all together, in place of what is there; undefined when they do */
  problemOf(sizes: ReadonlyMap<string, number>): Promise<string | undefined>;
  /** Makes one folder; its parent must be there (EEXIST when something is at the path) */
  mkdir(path: string): Promise<void>;
  /** Renames or moves a file or folder; a file at `to` is replaced, a folder at `to` is EISDIR */
  rename(from: string, to: string): Promise<void>;
  /** Copies a file; a file at `to` is replaced */
  copy(from: string, to: string): Promise<void>;
  /** Removes a file, or an empty folder (ENOTEMPTY) */
  remove(path: string): Promise<void>;
}

/** Where a command writes */
export interface Sink {
  write(data: Uint8Array | string): Promise<void>;
}

/** Where a command reads: chunks, then null at the end */
export interface Source {
  read(): Promise<Uint8Array | null>;
  /** Gives back the part of a chunk a command did not use, for the next reader (read, head) */
  unread(chunk: Uint8Array): void;
}

export interface CommandContext {
  /** Its name, then its arguments */
  argv: string[];
  cwd: string;
  /** The exported variables */
  env: ReadonlyMap<string, string>;
  fs: ShellFs;
  stdin: Source;
  stdout: Sink;
  stderr: Sink;
  /** Whether stdout goes straight to the caller's terminal, not into a pipe or a file */
  tty: boolean;
  signal: AbortSignal;
  /** Runs another command line's command (xargs, find -exec) with this one's streams unless given */
  exec(argv: string[], io?: { stdin?: Source; stdout?: Sink }): Promise<number>;
  /** The most bytes a command keeps of a stream it reads whole (sort, tac …) */
  maxBuffer: number;
}

export interface Command {
  name: string;
  /** One line for help */
  summary: string;
  /** Its synopsis with the options it takes, for --help ('sort [-fhnru] [-k KEY] [-t SEP] [-o FILE] [FILE]...') */
  usage: string;
  /** It answers --help itself, with more than its synopsis and summary */
  ownHelp?: true;
  /** Its exit status */
  run(ctx: CommandContext): Promise<number>;
  /** What an & after it does: starts work that goes on after the line, for a command that has any (& follows no other) */
  background?(ctx: CommandContext): Promise<number>;
}

export interface ShellLimits {
  /** Bytes of stdout kept: its start (two thirds) and its end (a third), the middle left out past them */
  stdout: number;
  /** Bytes of stderr kept: its start (a third) and its end (two thirds) */
  stderr: number;
  /** Bytes a command substitution, a here-document, a redirection to a file or a command reading its input whole holds */
  buffer: number;
}

/**
 * Where the middle of an output was left out: after the first `at` bytes kept, `bytes` bytes, in lines `from` to `to`
 * (counted from 1; a line the gap cuts counts)
 */
export interface Gap {
  at: number;
  bytes: number;
  from: number;
  to: number;
}

export interface ShellResult {
  /** The exit status of the line */
  code: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
  /** Where stdout or stderr, longer than its limit, was cut */
  cut: { stdout?: Gap; stderr?: Gap };
}

export interface RunOptions {
  fs: ShellFs;
  /** Where it starts (absolute) */
  cwd: string;
  /** The environment (HOME, USER, PATH …); PWD and OLDPWD are set from cwd */
  env?: Record<string, string>;
  /** stdout goes to a terminal (ls lays names out in columns and adds its footnote) */
  tty?: boolean;
  signal: AbortSignal;
  /** Told of each script file (bash FILE) before it runs: the command, its path and its text */
  onScript?(argv: string[], path: string, text: string): void;
  /** Told what the line prints, on stdout or stderr, as it is written */
  onPrint?(data: Uint8Array | string): void;
}

export interface Shell {
  /**
   * Runs a command line in a new shell: nothing is kept from one run to the next. Aborted (o.signal), it ends with exit
   * status 143 and what it printed until then
   */
  run(line: string, o: RunOptions): Promise<ShellResult>;
}

// ---- SQLite, which sqlite3 runs on: its host gives the shell an engine ----

/** A value of a result row: its type, and its text as SQLite gives it; a blob's bytes */
export type SqlValue = { type: 'null' } | { type: 'integer' | 'real' | 'text'; text: string } | { type: 'blob'; bytes: Uint8Array };

/**
 * What SQLite said went wrong: its message and result code; for a statement that did not compile, where it starts
 * (`at`, characters into the SQL given) and where in it SQLite found the error (`offset`, characters; -1 when not said)
 */
export class SqlError extends Error {
  readonly code: number;
  readonly at: number;
  readonly offset: number;
  constructor(message: string, code: number, at = 0, offset = -1) {
    super(message);
    this.code = code;
    this.at = at;
    this.offset = offset;
  }
}

/** A compiled statement */
export interface SqlStatement {
  /** Its result columns' names */
  readonly columns: string[];
  /** 1 for EXPLAIN, 2 for EXPLAIN QUERY PLAN, else 0 */
  readonly explain: 0 | 1 | 2;
  /** Runs it to its next row: the row, or null once it is done; throws SqlError */
  step(): SqlValue[] | null;
  /** Binds these to its parameters in order, as text or NULL, ready to run again */
  bind(values: (string | null)[]): void;
}

/** A database in memory */
export interface SqlDatabase {
  /**
   * The statements of `sql`, each compiled once the one before it is taken (so it may use what that one made) and let
   * go when the next one is, with where it starts (characters into `sql`; the spaces after a statement are skipped).
   * Throws SqlError for one that does not compile
   */
  statements(sql: string): Generator<{ statement: SqlStatement; at: number }, void, undefined>;
  /** Its bytes, as a database file holds them; none for a new one nothing was written to */
  bytes(): Uint8Array;
  close(): void;
}

export interface SqlEngine {
  /** SQLite's version and source id, as sqlite3 -version prints them */
  version: string;
  /** Whether a word is one of SQLite's keywords (a name that is one is quoted) */
  keyword(word: string): boolean;
  /** Whether `sql` ends with a whole statement (sqlite3_complete) */
  complete(sql: string): boolean;
  /**
   * A database in memory holding a file's bytes (null: a new one), read-only when asked. Its SQL reaches no file:
   * ATTACH and VACUUM INTO take only ':memory:'. Throws SqlError
   */
  open(data: Uint8Array | null, readonly: boolean): SqlDatabase;
}
