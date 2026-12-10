// sqlite3: SQLite's command-line shell, the part models use, as Ubuntu 24.04's sqlite3 3.45 prints it: a database file
// (or :memory:), SQL from the arguments or from stdin (a here-document), dot-commands (.import, .mode, .headers,
// .tables, .schema, .read, .open …), its output modes and its errors with their exit codes. SQLite itself is the
// engine the host gives (SqlEngine): a database is read from its file whole, kept in memory, and written back whole
// when it changed. Not here: .dump, .output, .once, .width, .load, .shell, .system, and the modes ascii, html,
// insert, quote, qbox and tcl.
import { isOneOf, resolvePath, strerror } from '../args';
import { readAll, TooBig } from '../io';
import { SqlError, type Command, type CommandContext, type SqlDatabase, type SqlEngine, type SqlStatement, type SqlValue } from '../types';

const MODES = ['box', 'column', 'csv', 'json', 'line', 'list', 'markdown', 'table', 'tabs'] as const;
type Mode = (typeof MODES)[number];
const COLUMNAR = new Set<Mode>(['column', 'table', 'box', 'markdown']);

const USAGE = 'sqlite3 [OPTIONS] [FILENAME [SQL]...]';
const HELP = `Usage: ${USAGE}
FILENAME is the name of an SQLite database. A new database is created
if the file does not previously exist. Defaults to :memory:.
OPTIONS include:
   --                   treat no subsequent arguments as options
   -bail                stop after hitting an error
   -batch               force batch I/O
   -box                 set output mode to 'box'
   -column              set output mode to 'column'
   -cmd COMMAND         run "COMMAND" before reading stdin
   -csv                 set output mode to 'csv'
   -[no]header          turn headers on or off
   -help                show this message
   -json                set output mode to 'json'
   -line                set output mode to 'line'
   -list                set output mode to 'list'
   -markdown            set output mode to 'markdown'
   -newline SEP         set output row separator. Default: '\\n'
   -nullvalue TEXT      set text string for NULL values. Default ''
   -readonly            open the database read-only
   -separator SEP       set output column separator. Default: '|'
   -table               set output mode to 'table'
   -tabs                set output mode to 'tabs'
   -version             show SQLite version
`;
const IMPORT_USAGE = `.import FILE TABLE       Import data from FILE into TABLE
   Options:
     --ascii               Use \\037 and \\036 as column and row separators
     --csv                 Use , and \\n as column and row separators
     --skip N              Skip the first N rows of input
     --schema S            Target table to be S.TABLE
     -v                    "Verbose" - increase auxiliary output
   Notes:
     *  If TABLE does not exist, it is created.  The first row of input
        determines the column names.
     *  If neither --csv or --ascii are used, the input mode is derived
        from the ".mode" output mode
`;
const DOT_HELP = `.bail on|off             Stop after hitting an error.  Default OFF
.exit ?CODE?             Exit this program with return-code CODE
.headers on|off          Turn display of headers on or off
.help                    Show this message
.import FILE TABLE       Import data from FILE into TABLE
.mode MODE               Set output mode: box column csv json line list markdown table tabs
.nullvalue STRING        Use STRING in place of NULL values
.open ?--new? ?--readonly? FILE   Close existing database and reopen FILE
.print STRING...         Print literal STRING
.quit                    Stop interpreting input stream, exit if primary.
.read FILE               Read input from FILE
.schema ?PATTERN?        Show the CREATE statements matching PATTERN
.separator COL ?ROW?     Change the column and row separators
.tables ?PATTERN?        List names of tables matching LIKE pattern PATTERN
`;

/** .quit and .exit: the input stops (code: the status the program exits with, at once) */
class Stop extends Error {
  readonly code: number | null;
  constructor(code: number | null) {
    super('stop');
    this.code = code;
  }
}

/** A statement that failed: in prepare (it did not compile) or stepping (it failed as it ran), as the CLI words it */
interface Failure {
  phase: 'in prepare' | 'stepping';
  message: string;
  code: number;
}

const dec = new TextDecoder();
const quoteId = (s: string) => `"${s.replace(/"/g, '""')}"`;
/** A value as text, as sqlite3_column_text gives it (a blob's bytes up to a NUL, as C reads them) */
function textOf(v: SqlValue, nullValue: string): string {
  if (v.type === 'null') return nullValue;
  if (v.type === 'blob') {
    const nul = v.bytes.indexOf(0);
    return dec.decode(nul < 0 ? v.bytes : v.bytes.subarray(0, nul));
  }
  return v.text;
}
/** A field of csv mode: quoted when empty, or holding a space, a quote, a control or non-ASCII character, or the separator */
function csvField(s: string, sep: string): string {
  // eslint-disable-next-line no-control-regex
  return s === '' || /[\x00-\x20"'\x7f-￿]/.test(s) || s.includes(sep) ? `"${s.replace(/"/g, '""')}"` : s;
}
const jsonString = (s: string) =>
  // eslint-disable-next-line no-control-regex
  `"${s.replace(/[\\"\x00-\x1f]/g, (c) => ({ '\\': '\\\\', '"': '\\"', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' })[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}"`;
function jsonValue(v: SqlValue): string {
  if (v.type === 'null') return 'null';
  if (v.type === 'text') return jsonString(v.text);
  if (v.type === 'blob') return jsonString(dec.decode(v.bytes));
  if (v.type === 'real' && /^-?inf/i.test(v.text)) return v.text.startsWith('-') ? '-9.0e+999' : '9.0e+999';
  return v.text;
}
/** Each column's name with the row's value for it (a row has one for each column) */
function fields(cols: readonly string[], row: readonly SqlValue[]): [string, SqlValue][] {
  return cols.map((c, i) => {
    const v = row[i];
    if (!v) throw new Error(`no value for column ${c}`);
    return [c, v];
  });
}
const width = (s: string) => [...s].length;
/** A value's lines in a columnar mode: tabs expanded to every 8th column; other control characters end a line */
function displayLines(s: string): string[] {
  // eslint-disable-next-line no-control-regex
  return s.split(/\r\n|[\x00-\x08\x0a-\x1f]/).map((l) => {
    let out = '';
    for (const ch of l) out += ch === '\t' ? ' '.repeat(8 - (width(out) % 8)) : ch;
    return out;
  });
}
const ESCAPES: Record<string, string | undefined> = { a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
/** Backslash escapes as the CLI resolves them in a separator or a double-quoted argument */
function unescape(s: string): string {
  return s.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_, e: string) => {
    if (e[0] === 'x' && e.length > 1) return String.fromCharCode(parseInt(e.slice(1), 16));
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8));
    return ESCAPES[e] ?? e;
  });
}
/** A dot-command's words: quoted with ' (as written) or " (escapes resolved), else up to a space */
function words(line: string): string[] {
  const out: string[] = [];
  let i = 1;
  while (i < line.length) {
    while (/\s/.test(line[i] ?? '')) i++;
    if (i >= line.length) break;
    const q = line[i];
    if (q === "'" || q === '"') {
      let j = ++i;
      while (j < line.length && line[j] !== q) j += line[j] === '\\' && q === '"' && j + 1 < line.length ? 2 : 1;
      out.push(q === '"' ? unescape(line.slice(i, j)) : line.slice(i, j));
      i = j + 1;
    } else {
      let j = i;
      while (j < line.length && !/\s/.test(line[j] ?? '')) j++;
      out.push(line.slice(i, j));
      i = j;
    }
  }
  return out;
}
/** .headers and .bail's on and off: undefined for what is neither */
function bool(s: string): boolean | undefined {
  if (/^-?\d+$/.test(s)) return Number(s) !== 0;
  const l = s.toLowerCase();
  return ['on', 'yes', 'true'].includes(l) ? true : ['off', 'no', 'false'].includes(l) ? false : undefined;
}
/** Where SQL that did not compile went wrong: up to 78 characters of it, and a pointer to the place */
function errorContext(sql: string, offset: number): string {
  if (offset < 0 || offset >= sql.length) return '';
  const skip = Math.max(0, offset - 50);
  const i = offset - skip;
  const code = sql.slice(skip, skip + 78).replace(/\s/g, ' ');
  return i < 25 ? `\n  ${code}\n  ${' '.repeat(i)}^--- error here` : `\n  ${code}\n  ${' '.repeat(i - 14)}error here ---^`;
}

/** Rows of a delimited text as .import reads them, each with the line it starts on */
function readRows(src: string, csv: boolean, col: string, row: string): { fields: string[]; line: number }[] {
  const rows: { fields: string[]; line: number }[] = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  while (i < n) {
    const start = line;
    const fields: string[] = [];
    for (;;) {
      let f = '';
      if (csv && src[i] === '"') {
        i++;
        for (;;) {
          if (i >= n) break;
          if (src[i] === '"') {
            if (src[i + 1] === '"') {
              f += '"';
              i += 2;
              continue;
            }
            i++;
            break;
          }
          if (src[i] === '\n') line++;
          f += src[i++];
        }
        while (i < n && !src.startsWith(col, i) && src[i] !== '\n' && !(src[i] === '\r' && src[i + 1] === '\n')) f += src[i++];
      } else {
        while (i < n && !src.startsWith(col, i) && !src.startsWith(row, i)) f += src[i++];
        if (csv && f.endsWith('\r') && src[i] === '\n') f = f.slice(0, -1);
      }
      fields.push(f);
      if (i < n && src.startsWith(col, i)) {
        i += col.length;
        continue;
      }
      if (src[i] === '\r' && src[i + 1] === '\n') i++;
      if (i < n) {
        if (src.startsWith(row, i) && row.includes('\n')) line++;
        i += row.length;
      }
      break;
    }
    rows.push({ fields, line: start });
  }
  return rows;
}

class Cli {
  mode: Mode = 'list';
  headers = false;
  /** .headers or -[no]header was given: .mode column leaves the headers as they are */
  headerSet = false;
  colSep = '|';
  rowSep = '\n';
  nullValue = '';
  bail = false;
  /** The database's file (null: memory), whether it is read-only, and its bytes when it was opened (null: none) */
  private file: { path: string | null; name: string; readonly: boolean; was: Uint8Array | null };
  private db: SqlDatabase | undefined;
  private out: string[] = [];
  private outSize = 0;
  private engine: SqlEngine | undefined;
  private ctx: CommandContext;
  private load: () => Promise<SqlEngine>;

  constructor(ctx: CommandContext, load: () => Promise<SqlEngine>, name: string, readonly: boolean) {
    this.ctx = ctx;
    this.load = load;
    this.file = { path: name === ':memory:' || name === '' ? null : resolvePath(ctx.cwd, name), name, readonly, was: null };
  }

  async sql(): Promise<SqlEngine> {
    this.engine ??= await this.load();
    return this.engine;
  }

  async print(s: string) {
    this.out.push(s);
    this.outSize += s.length;
    if (this.outSize > 65536) await this.flush();
  }
  async flush() {
    if (!this.out.length) return;
    const s = this.out.join('');
    this.out = [];
    this.outSize = 0;
    await this.ctx.stdout.write(s);
  }
  /** A line on stderr, after what was printed so far */
  async error(s: string) {
    await this.flush();
    await this.ctx.stderr.write(`${s}\n`);
  }

  setMode(m: Mode) {
    this.mode = m;
    if (m === 'list') [this.colSep, this.rowSep] = ['|', '\n'];
    else if (m === 'tabs') [this.colSep, this.rowSep] = ['\t', '\n'];
    else if (m === 'csv') [this.colSep, this.rowSep] = [',', '\r\n'];
    else if (m === 'line') this.rowSep = '\n';
    if (m === 'column' && !this.headerSet) this.headers = true;
  }

  /** The database, opened from its file when first needed; a string when it cannot be */
  async database(): Promise<SqlDatabase | string> {
    if (this.db) return this.db;
    const { path } = this.file;
    let data: Uint8Array | null = null;
    if (path !== null) {
      const cannot = `unable to open database "${this.file.name}": unable to open database file`;
      const st = await this.ctx.fs.stat(path).catch(() => undefined);
      if (st === undefined || st?.kind === 'dir') return cannot;
      if (st) data = await this.ctx.fs.read(path);
      else if ((await this.ctx.fs.stat(path.slice(0, path.lastIndexOf('/')) || '/').catch(() => null))?.kind !== 'dir') return cannot;
    }
    try {
      this.db = (await this.sql()).open(data, this.file.readonly);
    } catch (e) {
      if (e instanceof SqlError) return `unable to open database "${this.file.name}": ${e.message}`;
      throw e;
    }
    this.file.was = data;
    return this.db;
  }
  /** Writes the database back to its file when it changed (a new file is made even empty, as sqlite3 makes it) */
  async close(): Promise<number> {
    const db = this.db;
    if (!db) return 0;
    this.db = undefined;
    try {
      const { path, readonly, was } = this.file;
      if (path === null || readonly) return 0;
      let now: Uint8Array;
      try {
        now = db.bytes();
      } catch (e) {
        // Bytes that are not a database stay as they were
        if (e instanceof SqlError) return 0;
        throw e;
      }
      if (was && now.length === was.length && now.every((b, i) => b === was[i])) return 0;
      try {
        await this.ctx.fs.write(path, now);
      } catch (e) {
        await this.error(`Error: cannot write "${this.file.name}": ${strerror(e)}`);
        return 1;
      }
      return 0;
    } finally {
      db.close();
    }
  }

  /** Runs SQL, printing what its statements give, as the CLI's shell_exec: the first failure, or none */
  async exec(sql: string): Promise<Failure | string | undefined> {
    const db = await this.database();
    if (typeof db === 'string') return db;
    try {
      for (const { statement } of db.statements(sql)) {
        try {
          await this.show(statement);
        } catch (e) {
          if (!(e instanceof SqlError)) throw e;
          return { phase: 'stepping', message: `${e.message}${e.code > 1 ? ` (${e.code})` : ''}`, code: e.code };
        }
      }
    } catch (e) {
      if (!(e instanceof SqlError)) throw e;
      return { phase: 'in prepare', message: `${e.message}${e.code > 1 ? ` (${e.code})` : ''}${errorContext(sql.slice(e.at), e.offset)}`, code: e.code };
    }
    return undefined;
  }

  private async show(st: SqlStatement) {
    if (st.explain === 2) return this.queryPlan(st);
    if (!st.columns.length) {
      while (st.step());
      return;
    }
    if (COLUMNAR.has(this.mode)) return this.columnar(st);
    const cols = st.columns;
    let n = 0;
    for (let row = st.step(); row; row = st.step(), n++) {
      const m = this.mode;
      if (m === 'json') {
        await this.print(`${n ? ',\n{' : '[{'}${fields(cols, row).map(([c, v]) => `${jsonString(c)}:${jsonValue(v)}`).join(',')}}`);
      } else if (m === 'line') {
        const w = Math.max(5, ...cols.map((c) => new TextEncoder().encode(c).length));
        await this.print(`${n ? this.rowSep : ''}${fields(cols, row).map(([c, v]) => `${' '.repeat(w - new TextEncoder().encode(c).length)}${c} = ${textOf(v, this.nullValue)}${this.rowSep}`).join('')}`);
      } else {
        const csv = m === 'csv';
        const field = (v: SqlValue) => (csv && v.type !== 'null' ? csvField(textOf(v, ''), this.colSep) : textOf(v, this.nullValue));
        if (!n && this.headers) await this.print(cols.map((c) => (csv ? csvField(c, this.colSep) : c)).join(this.colSep) + this.rowSep);
        await this.print(row.map(field).join(this.colSep) + this.rowSep);
      }
    }
    if (this.mode === 'json' && n) await this.print(']\n');
  }

  /** column, table, box and markdown: every row read first, then each column as wide as its widest value */
  private async columnar(st: SqlStatement) {
    const rows: string[][][] = [];
    for (let row = st.step(); row; row = st.step()) rows.push(row.map((v) => displayLines(textOf(v, this.nullValue))));
    if (!rows.length) return;
    // A column's name shows its first line; a row's cells are read by column (a missing one is empty)
    const cols = st.columns.map((c, i) => {
      const name = displayLines(c)[0] ?? '';
      return { name, w: Math.max(this.mode === 'column' && !this.headers ? 0 : width(name), ...rows.flatMap((r) => (r[i] ?? []).map(width))) };
    });
    const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - width(s)));
    const centre = (s: string, n: number) => ' '.repeat(Math.floor((n - width(s)) / 2)) + s + ' '.repeat(Math.ceil((n - width(s)) / 2));
    const rule = (l: string, m: string, r: string, h = '-') => `${l}${cols.map(({ w }) => h.repeat(w + 2)).join(m)}${r}\n`;
    const m = this.mode;
    const [left, sep, right] = m === 'column' ? ['', '  ', ''] : m === 'box' ? ['│ ', ' │ ', ' │'] : ['| ', ' | ', ' |'];
    let s = '';
    if (m === 'column') {
      if (this.headers) s += `${cols.map(({ name, w }) => pad(name, w)).join(sep)}\n${cols.map(({ w }) => '-'.repeat(w)).join(sep)}\n`;
    } else {
      if (m === 'table') s += rule('+', '+', '+');
      if (m === 'box') s += rule('┌', '┬', '┐', '─');
      s += `${left}${cols.map(({ name, w }) => centre(name, w)).join(sep)}${right}\n`;
      s += m === 'table' ? rule('+', '+', '+') : m === 'box' ? rule('├', '┼', '┤', '─') : rule('|', '|', '|');
    }
    const multi = rows.some((r) => r.some((c) => c.length > 1));
    rows.forEach((r, k) => {
      const height = Math.max(...r.map((c) => c.length));
      for (let j = 0; j < height; j++) s += `${left}${cols.map(({ w }, i) => pad(r[i]?.[j] ?? '', w)).join(sep)}${right}\n`;
      if (multi && k < rows.length - 1) s += m === 'table' ? rule('+', '+', '+') : m === 'box' ? rule('├', '┼', '┤', '─') : m === 'column' ? '\n' : '';
    });
    if (m === 'table') s += rule('+', '+', '+');
    if (m === 'box') s += rule('└', '┴', '┘', '─');
    await this.print(s);
  }

  /** EXPLAIN QUERY PLAN, drawn as a tree */
  private async queryPlan(st: SqlStatement) {
    const nodes: { id: string; parent: string; detail: string }[] = [];
    // Its rows are id, parent, notused, detail
    const text = (v: SqlValue | undefined) => (v ? textOf(v, '') : '');
    for (let r = st.step(); r; r = st.step()) nodes.push({ id: text(r[0]), parent: text(r[1]), detail: text(r[3]) });
    if (!nodes.length) return;
    let s = 'QUERY PLAN\n';
    const walk = (parent: string, prefix: string) => {
      const kids = nodes.filter((n) => n.parent === parent);
      kids.forEach((k, i) => {
        const last = i === kids.length - 1;
        s += `${prefix}${last ? '`--' : '|--'}${k.detail}\n`;
        walk(k.id, prefix + (last ? '   ' : '|  '));
      });
    };
    walk('0', '');
    await this.print(s);
  }

  /** Rows of a query of the database's own tables, as text (NULL as ''); or what to say when it fails */
  private async query(sql: string, values: (string | null)[] = []): Promise<string[][] | { error: string }> {
    const db = await this.database();
    if (typeof db === 'string') return { error: `Error: ${db}` };
    const out: string[][] = [];
    try {
      for (const { statement } of db.statements(sql)) {
        if (values.length) statement.bind(values);
        for (let r = statement.step(); r; r = statement.step()) out.push(r.map((v) => textOf(v, '')));
      }
    } catch (e) {
      if (!(e instanceof SqlError)) throw e;
      return { error: `Error: ${e.message}` };
    }
    return out;
  }

  /** Runs a dot-command: 0, or 1 when it failed (said on stderr) */
  async meta(line: string): Promise<number> {
    const [cmd = '', ...args] = words(line);
    const [arg, arg2] = args;
    const single = args.length === 1 ? arg : undefined;
    const fail = async (message: string) => (await this.error(message), 1);
    const unknown = () => fail(`Error: unknown command or invalid arguments:  "${cmd}". Enter ".help" for help`);
    switch (cmd) {
      case 'bail':
      case 'headers':
      case 'header': {
        if (single === undefined) return unknown();
        const on = bool(single);
        if (on === undefined) await this.error(`ERROR: Not a boolean value: "${single}". Assuming "no".`);
        if (cmd === 'bail') this.bail = !!on;
        else {
          this.headers = !!on;
          this.headerSet = true;
        }
        return 0;
      }
      case 'exit':
        throw new Stop(arg === undefined ? 0 : Number.parseInt(arg, 10) || 0);
      case 'quit':
        throw new Stop(null);
      case 'help':
        await this.print(arg === 'import' ? IMPORT_USAGE : DOT_HELP);
        return 0;
      case 'mode': {
        if (arg === undefined) return this.print(`current output mode: ${this.mode}\n`).then(() => 0);
        if (!isOneOf(MODES, arg)) return fail(`Error: mode should be one of: ${MODES.join(' ')}`);
        this.setMode(arg);
        return 0;
      }
      case 'nullvalue':
        if (single === undefined) return unknown();
        this.nullValue = unescape(single);
        return 0;
      case 'separator':
        if (arg === undefined || args.length > 2) return unknown();
        this.colSep = unescape(arg);
        if (arg2 !== undefined) this.rowSep = unescape(arg2);
        return 0;
      case 'print':
        await this.print(`${args.join(' ')}\n`);
        return 0;
      case 'read': {
        if (single === undefined) return unknown();
        const path = resolvePath(this.ctx.cwd, single);
        const data = await this.ctx.fs.read(path).catch(() => null);
        if (!data) return fail(`Error: cannot open "${single}"`);
        return (await this.input(dec.decode(data))) ? 1 : 0;
      }
      case 'open': {
        let fresh = false;
        let readonly = false;
        let name: string | undefined;
        for (const a of args) {
          if (a === '--new' || a === '-new') fresh = true;
          else if (a === '--readonly' || a === '-readonly') readonly = true;
          else if (a.startsWith('-') || name !== undefined) return unknown();
          else name = a;
        }
        if (await this.close()) return 1;
        this.file = { path: name === undefined || name === ':memory:' || name === '' ? null : resolvePath(this.ctx.cwd, name), name: name ?? '', readonly, was: null };
        // --new: empty, whatever the file held
        if (fresh) this.db = (await this.sql()).open(null, readonly);
        const db = await this.database();
        return typeof db === 'string' ? fail(`Error: ${db}`) : 0;
      }
      case 'tables': {
        if (args.length > 1) return unknown();
        const rows = await this.query("SELECT name FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' AND name LIKE ?1 ORDER BY 1", [arg ?? '%']);
        if (!Array.isArray(rows)) return fail(rows.error);
        const names = rows.map(([n = '']) => n);
        if (!names.length) return 0;
        const max = Math.max(...names.map((n) => n.length));
        const cols = Math.max(1, Math.floor(80 / (max + 2)));
        const height = Math.ceil(names.length / cols);
        // Down the columns first: line i holds every height-th name from the i-th
        const lines = Array.from({ length: height }, (_, i) => names.filter((_, j) => j % height === i));
        await this.print(lines.map((l) => `${l.map((n) => n.padEnd(max)).join('  ')}\n`).join(''));
        return 0;
      }
      case 'schema':
        return this.schema(args);
      case 'import':
        return this.import(args);
      default:
        return unknown();
    }
  }

  private async schema(args: string[]): Promise<number> {
    if (args.length > 1) return this.error(`Usage: .schema ?--indent? ?--nosys? ?LIKE-PATTERN?`).then(() => 1);
    const where = args.length ? ' AND tbl_name LIKE ?1' : '';
    const rows = await this.query(`SELECT sql, type, name FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'${where} ORDER BY rowid`, args);
    if (!Array.isArray(rows)) return this.error(rows.error).then(() => 1);
    const engine = await this.sql();
    const quoted = (n: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(n) && !engine.keyword(n) ? n : quoteId(n));
    for (const [sql = '', type, name = ''] of rows) {
      let z = sql;
      if (type === 'view') {
        const cols = await this.query('SELECT name FROM pragma_table_info(?1)', [name]);
        if (Array.isArray(cols)) z += `\n/* ${quoted(name)}(${cols.map(([c = '']) => quoted(c)).join(',')}) */`;
      } else if (z.includes('/*') || z.includes('--')) z = ['', '*/', '\n'].map((t) => z + t).find((t) => engine.complete(`${t};`)) ?? z;
      await this.print(/^CREATE TABLE ['"]/.test(z) ? `CREATE TABLE IF NOT EXISTS ${z.slice(13)};\n` : `${z};\n`);
    }
    return 0;
  }

  private async import(args: string[]): Promise<number> {
    let file: string | undefined;
    let table: string | undefined;
    let skip = 0;
    let schema: string | undefined;
    let verbose = false;
    let kind: 'csv' | 'ascii' | undefined;
    const usage = async (why: string) => (await this.print(`ERROR: ${why} Usage:\n${IMPORT_USAGE}`), 1);
    const rest = args.values();
    for (const arg of rest) {
      const a = arg.replace(/^--/, '-');
      if (!a.startsWith('-')) {
        if (file === undefined) file = arg;
        else if (table === undefined) table = arg;
        else return usage(`extra argument: "${arg}".`);
      } else if (a === '-csv') kind = 'csv';
      else if (a === '-ascii') kind = 'ascii';
      else if (a === '-v') verbose = true;
      else {
        const value = a === '-skip' || a === '-schema' ? rest.next() : undefined;
        if (!value || value.done) return usage(`unknown option: "${arg}".`);
        if (a === '-skip') skip = Number.parseInt(value.value, 10) || 0;
        else schema = value.value;
      }
    }
    if (file === undefined) return usage('missing FILE argument.');
    if (table === undefined) return usage('missing TABLE argument.');
    const csv = kind ? kind === 'csv' : this.mode === 'csv';
    const [col, row] = kind === 'csv' ? [',', '\n'] : kind === 'ascii' ? ['\x1f', '\x1e'] : [this.colSep, csv && this.rowSep === '\r\n' ? '\n' : this.rowSep];
    if (col.length !== 1) return this.error('Error: multi-character column separators not allowed for import').then(() => 1);
    if (row.length !== 1) return this.error('Error: multi-character row separators not allowed for import').then(() => 1);
    const bytes = await this.ctx.fs.read(resolvePath(this.ctx.cwd, file)).catch(() => null);
    if (!bytes) return this.error(`Error: cannot open "${file}"`).then(() => 1);
    const db = await this.database();
    if (typeof db === 'string') return this.error(`Error: ${db}`).then(() => 1);
    const src = dec.decode(bytes).replace(/^﻿/, '');
    const rows = readRows(src, csv, col, row).slice(skip);
    const target = `${schema ? `${quoteId(schema)}.` : ''}${quoteId(table)}`;
    let columns: number | undefined;
    try {
      for (const { statement } of db.statements(`SELECT * FROM ${target}`)) columns = statement.columns.length;
    } catch (e) {
      if (!(e instanceof SqlError)) throw e;
    }
    let first = 0;
    if (columns === undefined) {
      const [head] = rows;
      if (!head) return this.error(`${file}: empty file`).then(() => 1);
      const names = head.fields.map((f) => f || '?');
      const seen = new Map<string, number>();
      for (const n of names) seen.set(n.toLowerCase(), (seen.get(n.toLowerCase()) ?? 0) + 1);
      const counts = new Map<string, number>();
      const renamed: string[] = [];
      const final = names.map((n) => {
        const total = seen.get(n.toLowerCase()) ?? 0;
        if (total < 2) return n;
        const k = (counts.get(n.toLowerCase()) ?? 0) + 1;
        counts.set(n.toLowerCase(), k);
        const to = `${n}_${String(k).padStart(String(total).length, '0')}`;
        renamed.push(`"${n}" to "${to}"`);
        return to;
      });
      if (renamed.length) await this.error(`Columns renamed during .import ${file} due to duplicates:\n${renamed.join(',\n')}`);
      const create = `CREATE TABLE ${target}(\n${final.map((n) => `${quoteId(n)} TEXT`).join(', ')})`;
      if (verbose) await this.print(`${create}\n\n`);
      const failed = await this.exec(create);
      if (failed) return this.error(`Error: ${typeof failed === 'string' ? failed : failed.message}`).then(() => 1);
      columns = final.length;
      first = 1;
    }
    let added = 0;
    let errors = 0;
    const run = (sql: string) => {
      for (const { statement } of db.statements(sql)) while (statement.step());
    };
    run('BEGIN');
    try {
      for (const { statement } of db.statements(`INSERT INTO ${target} VALUES(${Array.from({ length: columns }, () => '?').join(',')})`)) {
        for (const r of rows.slice(first)) {
          const values: (string | null)[] = r.fields.slice(0, columns);
          if (r.fields.length < columns) {
            await this.error(`${file}:${r.line}: expected ${columns} columns but found ${r.fields.length} - filling the rest with NULL`);
            while (values.length < columns) values.push(null);
          } else if (r.fields.length > columns) await this.error(`${file}:${r.line}: expected ${columns} columns but found ${r.fields.length} - extras ignored`);
          statement.bind(values);
          try {
            while (statement.step());
            added++;
          } catch (e) {
            if (!(e instanceof SqlError)) throw e;
            errors++;
            await this.error(`${file}:${r.line}: INSERT failed: ${e.message}`);
          }
        }
      }
    } finally {
      run('COMMIT');
    }
    if (verbose) await this.print(`Added ${added} rows with ${errors} errors using ${src.split('\n').length - (src.endsWith('\n') ? 1 : 0)} lines of input\n`);
    return 0;
  }

  /** Runs an input (stdin, a file .read reads) as the CLI's process_input: the number of errors */
  async input(src: string): Promise<number> {
    const lines = src.split('\n');
    if (lines.at(-1) === '') lines.pop();
    let sql = '';
    let start = 0;
    let errors = 0;
    const run = async () => {
      const failed = await this.exec(sql);
      sql = '';
      if (!failed) return true;
      errors++;
      await this.error(typeof failed === 'string' ? `Error: ${failed}` : `${failed.phase === 'in prepare' ? 'Parse error' : 'Runtime error'} near line ${start}: ${failed.message}`);
      return !this.bail;
    };
    for (const [i, line] of lines.entries()) {
      if (!sql) {
        if (!line.trim()) continue;
        if (line.startsWith('.')) {
          if (await this.meta(line)) {
            errors++;
            if (this.bail) break;
          }
          continue;
        }
        sql = line.trimStart();
        start = i + 1;
      } else sql += `\n${line}`;
      if (line.includes(';') && (await this.sql()).complete(sql) && !(await run())) return errors;
    }
    if (sql.trim()) await run();
    return errors;
  }
}

async function sqlite3(ctx: CommandContext, load: () => Promise<SqlEngine>): Promise<number> {
  const args = ctx.argv.slice(1);
  let name: string | undefined;
  const sql: string[] = [];
  const cmds: string[] = [];
  const set: ((c: Cli) => void)[] = [];
  let readonly = false;
  let options = true;
  const rest = args.values();
  for (const a of rest) {
    if (!options || !a.startsWith('-')) {
      if (name === undefined) name = a;
      else sql.push(a);
      continue;
    }
    if (a === '--') {
      options = false;
      continue;
    }
    const o = a.replace(/^--/, '-');
    const value = async () => {
      const next = rest.next();
      if (!next.done) return next.value;
      await ctx.stderr.write(`${ctx.argv[0]}: Error: missing argument to ${a}\n`);
      return undefined;
    };
    const modes: Partial<Record<string, Mode>> = { '-box': 'box', '-column': 'column', '-json': 'json', '-line': 'line', '-list': 'list', '-markdown': 'markdown', '-table': 'table' };
    const mode = modes[o];
    if (mode) set.push((c) => (c.mode = mode));
    else if (o === '-csv') set.push((c) => ((c.mode = 'csv'), (c.colSep = ',')));
    else if (o === '-tabs') set.push((c) => ((c.mode = 'tabs'), (c.colSep = '\t'), (c.rowSep = '\n')));
    else if (o === '-header' || o === '-noheader') set.push((c) => ((c.headers = o === '-header'), (c.headerSet = true)));
    else if (o === '-bail') set.push((c) => (c.bail = true));
    else if (o === '-readonly') readonly = true;
    else if (o === '-batch') continue;
    else if (o === '-separator' || o === '-newline' || o === '-nullvalue' || o === '-cmd') {
      const v = await value();
      if (v === undefined) return 1;
      if (o === '-cmd') cmds.push(v);
      else set.push((c) => (o === '-separator' ? (c.colSep = v) : o === '-newline' ? (c.rowSep = v) : (c.nullValue = v)));
    } else if (o === '-version') {
      await ctx.stdout.write(`${(await load()).version}\n`);
      return 0;
    } else if (o === '-help') {
      await ctx.stderr.write(HELP);
      return 1;
    } else {
      await ctx.stderr.write(`${ctx.argv[0]}: Error: unknown option: ${a}\nUse -help for a list of options.\n`);
      return 1;
    }
  }
  const cli = new Cli(ctx, load, name ?? ':memory:', readonly);
  for (const f of set) f(cli);
  let code: number;
  try {
    code = await main(ctx, cli, cmds, sql);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    code = e.code ?? 0;
  }
  await cli.flush();
  return (await cli.close()) || code;
}

/** What follows the options: -cmd's commands, then the SQL and dot-commands of the arguments, or else stdin */
async function main(ctx: CommandContext, cli: Cli, cmds: string[], sql: string[]): Promise<number> {
  const said = (failed: Failure | string) => cli.error(`Error: ${typeof failed === 'string' ? failed : `${failed.phase}, ${failed.message}`}`);
  for (const c of cmds) {
    if (c.startsWith('.')) {
      if ((await cli.meta(c)) && cli.bail) return 1;
      continue;
    }
    const failed = await cli.exec(c);
    if (failed) {
      await said(failed);
      if (cli.bail) return typeof failed === 'string' ? 1 : failed.code || 1;
    }
  }
  if (sql.length) {
    for (const s of sql) {
      if (s.startsWith('.')) {
        if (await cli.meta(s)) return 1;
        continue;
      }
      const failed = await cli.exec(s);
      if (failed) {
        await said(failed);
        return typeof failed === 'string' ? 1 : failed.code || 1;
      }
    }
    return 0;
  }
  let input: Uint8Array;
  try {
    input = await readAll(ctx.stdin, ctx.maxBuffer);
  } catch (e) {
    if (!(e instanceof TooBig)) throw e;
    await cli.error(`${ctx.argv[0]}: its input is larger than the ${ctx.maxBuffer} bytes a command may read whole`);
    return 1;
  }
  return (await cli.input(dec.decode(input))) ? 1 : 0;
}

/** sqlite3, on the SQLite engine `load` gives (loaded when a command first needs it) */
export function sqliteCommand(load: () => Promise<SqlEngine>): Command {
  return {
    name: 'sqlite3',
    summary: 'query and change SQLite databases (a file, or :memory:): SQL from arguments or stdin, .import of CSV, .mode, .headers, .tables, .schema, .read',
    usage: USAGE,
    run: (ctx) => sqlite3(ctx, load)
  };
}
