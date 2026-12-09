// sqlite3 on SQLite's WebAssembly build (as the sandbox runs it), against what Ubuntu 24.04's sqlite3 3.45 prints for
// the same lines (scripts/shell-diff compares more of them there)
import init from '@sqlite.org/sqlite-wasm';
import { describe, expect, it } from 'vitest';
import { sqlEngine } from '../../../../sandbox/sqlite-engine';
import { COMMANDS, makeShell, MemoryFs, sqliteCommand } from '..';

const engine = sqlEngine(await init());
const shell = makeShell({ commands: [...COMMANDS, sqliteCommand(async () => engine)], missing: () => undefined, limits: { stdout: 1 << 20, stderr: 1 << 20, buffer: 1 << 24 } });
const PEOPLE = 'name,age,city\nAnn,31,Oslo\nBob,25,"Rome, IT"\nCy,,Oslo\n';

async function sh(line: string, files: Record<string, string | Uint8Array> = {}, fs = new MemoryFs(Object.fromEntries(Object.entries(files).map(([k, v]) => [`/w/${k}`, v])))) {
  if (!(await fs.stat('/w'))) await fs.mkdir('/w');
  const r = await shell.run(line, { fs, cwd: '/w', env: { HOME: '/w' }, signal: new AbortController().signal });
  const dec = new TextDecoder();
  return { out: dec.decode(r.stdout), err: dec.decode(r.stderr), code: r.code, fs };
}

describe('sqlite3', () => {
  it('loads a CSV into a table and queries it, from a here-document, keeping the database in its file', async () => {
    const r = await sh("sqlite3 data.db <<'EOF'\n.import --csv people.csv people\n.headers on\n.mode column\nSELECT city, count(*) AS n FROM people GROUP BY city ORDER BY n DESC;\nEOF\nsqlite3 data.db 'select count(*) from people'", { 'people.csv': PEOPLE });
    expect(r).toMatchObject({ out: 'city      n\n--------  -\nOslo      2\nRome, IT  1\n3\n', err: '', code: 0 });
    const db = await r.fs.read('/w/data.db');
    expect(new TextDecoder().decode(db.subarray(0, 15))).toBe('SQLite format 3');
    // A query changes nothing: the file is not written again
    const before = await r.fs.stat('/w/data.db');
    await sh("sqlite3 data.db 'select 1'", {}, r.fs);
    expect((await r.fs.stat('/w/data.db'))!.mtime).toBe(before!.mtime);
  });

  it('prints each mode as sqlite3 does', async () => {
    const q = "select 1 as a, 'xx' as bbb union all select 22, 'yyyyy'";
    const out = async (flags: string, sql = q) => (await sh(`sqlite3 ${flags} :memory: "${sql}"`)).out;
    expect(await out('')).toBe('1|xx\n22|yyyyy\n');
    expect(await out('-header')).toBe('a|bbb\n1|xx\n22|yyyyy\n');
    expect(await out('-column')).toBe('1   xx   \n22  yyyyy\n');
    expect(await out('-column -header')).toBe('a   bbb  \n--  -----\n1   xx   \n22  yyyyy\n');
    expect(await out('-box', "select 1 as a, 'xx' as bbb union all select 22, null")).toBe('┌────┬─────┐\n│ a  │ bbb │\n├────┼─────┤\n│ 1  │ xx  │\n│ 22 │     │\n└────┴─────┘\n');
    expect(await out('-markdown')).toBe('| a  |  bbb  |\n|----|-------|\n| 1  | xx    |\n| 22 | yyyyy |\n');
    expect(await out('-table')).toBe('+----+-------+\n| a  |  bbb  |\n+----+-------+\n| 1  | xx    |\n| 22 | yyyyy |\n+----+-------+\n');
    expect(await out('-line', "select 1 as a, 'xx' as bbb union all select 2, 'y'")).toBe('    a = 1\n  bbb = xx\n\n    a = 2\n  bbb = y\n');
    expect(await out('-csv -header', `select 'a,b' as x, 'q\\"q' as y, 3 as z, null as n, '' as e, 'é' as u`)).toBe('x,y,z,n,e,u\n"a,b","q""q",3,,"","é"\n');
    expect(await out('-json', `select 1 as a, 'x' as b, null as c, 2.5 as d union all select 2, 'y\\"', 3, 4.0`)).toBe('[{"a":1,"b":"x","c":null,"d":2.5},\n{"a":2,"b":"y\\"","c":3,"d":4.0}]\n');
    expect(await out('-tabs -header', 'select 1 as a, 2 as b')).toBe('a\tb\n1\t2\n');
    expect(await out('-json', 'select 1 where 0')).toBe('');
    expect((await sh("sqlite3 :memory: '.mode csv' 'select 1, 2'")).out).toBe('1,2\r\n');
    expect((await sh("sqlite3 :memory: '.mode column' 'select 1 as a'")).out).toBe('a\n-\n1\n');
    expect((await sh("sqlite3 :memory: '.headers off' '.mode column' 'select 1 as a'")).out).toBe('1\n');
    expect((await sh("sqlite3 -box :memory: \"select 'a\nb' as x\"")).out).toBe('┌───┐\n│ x │\n├───┤\n│ a │\n│ b │\n└───┘\n');
    expect((await sh("sqlite3 -separator ';' -nullvalue NULL :memory: 'select null, 1'")).out).toBe('NULL;1\n');
    expect((await sh(`sqlite3 :memory: "create table p(city default \\"x\\"); insert into p values ('Oslo'); select * from p where city = \\"Oslo\\""`)).out).toBe('Oslo\n');
  });

  it('imports as sqlite3 does: --skip, ragged rows, duplicate names, into an existing table with its types', async () => {
    const files = { 'p.csv': PEOPLE, 'rag.csv': 'name,age,city\nAnn,31,Oslo\nBob,25\nCy,40,Oslo,extra\n', 'dup.csv': '﻿a,a,,b\r\n1,2,3,4\r\n' };
    const skip = await sh("sqlite3 -header :memory: '.import --csv --skip 1 p.csv t' 'select * from t' .schema", files);
    expect(skip.out).toBe('Ann|31|Oslo\nBob|25|Rome, IT\nCy||Oslo\nCREATE TABLE IF NOT EXISTS "t"(\n"Ann" TEXT, "31" TEXT, "Oslo" TEXT);\n');
    const rag = await sh("sqlite3 :memory: '.import --csv rag.csv t' 'select * from t'", files);
    expect(rag.out).toBe('Ann|31|Oslo\nBob|25|\nCy|40|Oslo\n');
    expect(rag.err).toBe('rag.csv:3: expected 3 columns but found 2 - filling the rest with NULL\nrag.csv:4: expected 3 columns but found 4 - extras ignored\n');
    const dup = await sh("sqlite3 :memory: '.import --csv dup.csv t' .schema", files);
    expect(dup.err).toBe('Columns renamed during .import dup.csv due to duplicates:\n"a" to "a_1",\n"a" to "a_2"\n');
    expect(dup.out).toBe('CREATE TABLE IF NOT EXISTS "t"(\n"a_1" TEXT, "a_2" TEXT, "?" TEXT, "b" TEXT);\n');
    const typed = await sh("printf 'create table t(name text, age int, city text);\\n.import --csv --skip 1 p.csv t\\nselect typeof(age), city from t;\\n' | sqlite3", files);
    expect(typed.out).toBe('integer|Oslo\ninteger|Rome, IT\ntext|Oslo\n');
    expect((await sh("sqlite3 :memory: '.import --csv none.csv t'")).err).toBe('Error: cannot open "none.csv"\n');
  });

  it('says what failed as sqlite3 does, with its exit code', async () => {
    expect(await sh("sqlite3 :memory: 'select * from nope' 'select 2'")).toMatchObject({ out: '', err: 'Error: in prepare, no such table: nope\n', code: 1 });
    expect(await sh("sqlite3 :memory: 'selec 1'")).toMatchObject({ err: 'Error: in prepare, near "selec": syntax error\n  selec 1\n  ^--- error here\n', code: 1 });
    expect(await sh("sqlite3 :memory: 'create table t(a unique); insert into t values(1),(1)' 'select 2'")).toMatchObject({ err: 'Error: stepping, UNIQUE constraint failed: t.a (19)\n', code: 19 });
    expect(await sh("printf 'select 1;\\nselect * from nope;\\nselect (1;\\nselect 4;\\n' | sqlite3")).toMatchObject({
      out: '1\n4\n',
      err: 'Parse error near line 2: no such table: nope\nParse error near line 3: near ";": syntax error\n  select (1;\n           ^--- error here\n',
      code: 1
    });
    expect(await sh("printf 'select 1;\\nselect * from nope;\\nselect 3;\\n' | sqlite3 -bail")).toMatchObject({ out: '1\n', code: 1 });
    expect(await sh("printf 'create table t(a unique);\\ninsert into t values(1);\\ninsert into t values(1);\\nselect 9;\\n' | sqlite3")).toMatchObject({ out: '9\n', err: 'Runtime error near line 3: UNIQUE constraint failed: t.a (19)\n', code: 1 });
    expect(await sh("printf 'select (1\\n' | sqlite3")).toMatchObject({ err: 'Parse error near line 1: incomplete input\n', code: 1 });
    expect(await sh("sqlite3 :memory: 'select aaaaaaaaaa, bbbbbbbbbbbbbb, cccccccccccccccccccc, ddddddd, eeeee from (select 1 as aaaaaaaaaa)'")).toMatchObject({
      err: 'Error: in prepare, no such column: bbbbbbbbbbbbbb\n  select aaaaaaaaaa, bbbbbbbbbbbbbb, cccccccccccccccccccc, ddddddd, eeeee from (\n                     ^--- error here\n'
    });
    expect(await sh('sqlite3 :memory: .foo')).toMatchObject({ err: 'Error: unknown command or invalid arguments:  "foo". Enter ".help" for help\n', code: 1 });
    expect(await sh('sqlite3 -nope')).toMatchObject({ err: 'sqlite3: Error: unknown option: -nope\nUse -help for a list of options.\n', code: 1 });
    expect(await sh("mkdir d; sqlite3 d 'select 1'")).toMatchObject({ err: 'Error: unable to open database "d": unable to open database file\n', code: 1 });
    expect(await sh("sqlite3 :memory: '.exit 3'")).toMatchObject({ code: 3 });
    expect(await sh("printf 'select 1;\\n.quit\\nselect 2;\\n' | sqlite3")).toMatchObject({ out: '1\n', code: 0 });
  });

  it('lists tables, shows the schema, reads SQL from a file and opens another database', async () => {
    const r = await sh("sqlite3 :memory: 'create table bb(x); create table a(y); create view v as select a.y, 1 from a; create table c(z)' .tables '.tables b%' .schema", {});
    expect(r.out).toBe('a   bb  c   v \nbb\nCREATE TABLE bb(x);\nCREATE TABLE a(y);\nCREATE VIEW v as select a.y, 1 from a\n/* v(y,"1") */;\nCREATE TABLE c(z);\n');
    expect((await sh("sqlite3 :memory: '.read q.sql'", { 'q.sql': 'select 41;\nselect 42;\n' })).out).toBe('41\n42\n');
    const o = await sh("sqlite3 :memory: '.open o2.db' 'create table t(a)'; ls; sqlite3 o2.db .tables");
    expect(o.out).toBe('o2.db\nt\n');
    expect((await sh("sqlite3 :memory: 'create table t(a); create table u(b); explain query plan select * from t, u where a in (select b from u) order by a'")).out).toBe(
      'QUERY PLAN\n|--SCAN t\n|--LIST SUBQUERY 1\n|  |--SCAN u\n|  `--CREATE BLOOM FILTER\n|--SCAN u\n`--USE TEMP B-TREE FOR ORDER BY\n'
    );
  });

  it('makes a new database file only once it is opened, and reaches no other file from SQL', async () => {
    const r = await sh("sqlite3 new.db 'select 1'; sqlite3 none.db '.headers on'; ls; wc -c < new.db");
    expect(r.out).toBe('1\nnew.db\n0\n');
    expect((await sh("sqlite3 :memory: \"attach 'o.db' as o\"")).err).toBe('Error: in prepare, not authorized (23)\n');
    expect((await sh("sqlite3 :memory: 'create table t(a)' \"vacuum into 'x.db'\"")).err).toBe('Error: stepping, authorization denied (23)\n');
    expect((await sh("sqlite3 :memory: \"select load_extension('x')\"")).err).toBe("Error: in prepare, no such function: load_extension\n  select load_extension('x')\n         ^--- error here\n");
  });
});
