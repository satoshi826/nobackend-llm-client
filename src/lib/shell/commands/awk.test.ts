// awk where scripts/shell-diff cannot compare it with a real one: what it leaves out, and its choices where gawk and mawk differ
import { describe, expect, it } from 'vitest';
import { COMMANDS, makeShell, MemoryFs } from '..';

const shell = makeShell({ commands: COMMANDS, missing: () => undefined, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 } });

async function sh(line: string, files: Record<string, string> = {}) {
  const fs = new MemoryFs(Object.fromEntries(Object.entries(files).map(([k, v]) => [`/w/${k}`, v])));
  if (!(await fs.stat('/w'))) await fs.mkdir('/w');
  const r = await shell.run(line, { fs, cwd: '/w', env: { HOME: '/w', USER: 'user', PATH: '/bin', LANG: 'C.UTF-8' }, signal: new AbortController().signal });
  const dec = new TextDecoder();
  return { out: dec.decode(r.stdout), err: dec.decode(r.stderr), code: r.code, fs };
}

const CSV = 'name,qty\npen,3\ncup,10\npen,2\n';

describe('awk', () => {
  it('sums, groups and formats a CSV', async () => {
    const r = await sh(`awk -F, 'NR > 1 {s[$1] += $2; n++} END {for (k in s) printf "%s=%d\\n", k, s[k]; print n, NR}' t.csv`, { 't.csv': CSV });
    expect(r.out).toBe('pen=5\ncup=10\n3 4\n');
    expect(r.code).toBe(0);
  });

  it('says what it leaves out, before running anything', async () => {
    for (const [prog, what] of [
      ['BEGIN {print "x"; getline line < "a"}', 'getline'],
      ['BEGIN {print "x"; system("ls")}', 'system()'],
      ['BEGIN {print "x"; close("a")}', 'close()'],
      ['BEGIN {print "x"; print gensub(/a/, "b", "g", "a")}', 'gensub()'],
      ['{print > "out.txt"}', 'output to a file or command'],
      ['{print | "sort"}', 'output to a file or command'],
      ['{printf "%s", $0 >> "log"}', 'output to a file or command']
    ]) {
      const r = await sh(`awk '${prog}' a.txt`, { 'a.txt': 'a\n' });
      expect(r.err, prog).toContain(`awk: not supported in this shell: ${what}`);
      expect(r.out, prog).toBe('');
      expect(r.code, prog).toBe(2);
    }
  });

  it('writes to /dev/stderr and /dev/stdout, the files it takes', async () => {
    const r = await sh(`awk 'BEGIN {print "e" > "/dev/stderr"; print "o" > "/dev/stdout"}'`);
    expect(r).toMatchObject({ out: 'o\n', err: 'e\n', code: 0 });
  });

  it('keeps what it printed before a run-time error', async () => {
    const r = await sh(`awk 'BEGIN {print "before"; x = 1 / 0; print "after"}'`);
    expect(r).toMatchObject({ out: 'before\n', err: 'awk: division by zero\n', code: 2 });
  });

  it('goes through an array in the order its keys were made', async () => {
    expect((await sh(`awk 'BEGIN {a["z"]; a["a"]; a[10]; a[2]; for (k in a) printf "%s ", k}'`)).out).toBe('z a 10 2 ');
  });

  it('counts characters, not bytes', async () => {
    expect((await sh(`awk 'BEGIN {s = "naïve 日本"; print length(s), substr(s, 3, 3), toupper(s), index(s, "日")}'`)).out).toBe('8 ïve NAÏVE 日本 7\n');
  });

  it('reads a program file and takes -F t as a tab', async () => {
    const r = await sh(`awk -f prog.awk -F t data.tsv`, { 'prog.awk': '# second field\n{\n  print $2\n}\n', 'data.tsv': 'a\tb\n' });
    expect(r.out).toBe('b\n');
  });

  it('takes escapes inside a regex bracket', async () => {
    expect((await sh(`printf 'a\\tb c\\n' | awk '{gsub(/[\\t ]/, "_"); print}'`)).out).toBe('a_b_c\n');
    expect((await sh(`echo 'x/y]z' | awk '{gsub(/[\\/\\]]/, "-"); print}'`)).out).toBe('x-y-z\n');
  });

  it('passes arrays to functions by reference and other values by value', async () => {
    const r = await sh(`awk 'function add(arr, k, v) {arr[k] = v; v = 0} BEGIN {x = 5; add(m, "a", x); add(m, "b", 2); print length(m), m["a"], x}'`);
    expect(r.out).toBe('2 5 5\n');
  });

  it('runs next and exit from inside a function', async () => {
    const r = await sh(`awk 'function skip() {next} function stop() {exit 4} /b/ {skip()} /d/ {stop()} {print} END {print "end"}' a.txt`, { 'a.txt': 'a\nb\nc\nd\ne\n' });
    expect(r).toMatchObject({ out: 'a\nc\nend\n', code: 4 });
  });

  it('stops at a missing file with status 2 and no END', async () => {
    const r = await sh(`awk '{print} END {print "end"}' a.txt nope.txt`, { 'a.txt': 'a\n' });
    expect(r).toMatchObject({ out: 'a\n', err: 'awk: cannot open "nope.txt" (No such file or directory)\n', code: 2 });
  });

  it('says where a program does not parse', async () => {
    const r = await sh(`awk 'BEGIN {\n  x = (1 + \n}'`);
    expect(r.err).toBe('awk: line 2: syntax error at or near end of line\n');
    expect(r.code).toBe(2);
    expect((await sh(`awk 'BEGIN {foo(1)}'`)).err).toBe('awk: function foo never defined\n');
    expect((await sh(`awk 'BEGIN {print substr("a")}'`)).err).toBe('awk: line 1: wrong number of arguments to substr\n');
  });

  it('prints numbers as awk does', async () => {
    const r = await sh(`awk 'BEGIN {print 1e6, 0.1 * 3, 1e300 * 1e10, -1e300 * 1e10, 2 ^ 53, 17 / 4; printf "%5.1e|%#o|%#x|%.3d|%-+4d|%c\\n", 12345, 8, 255, 7, 3, 256}'`);
    expect(r.out).toBe('1000000 0.3 inf -inf 9007199254740992 4.25\n1.2e+04|010|0xff|007|+3  |Ā\n');
  });

  it('stops a program that prints more than the shell holds', async () => {
    const r = await sh(`awk 'BEGIN {while (1) print "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}' | head -1`);
    expect(r.out).toBe('xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n');
  });
});
