// jq where scripts/shell-diff cannot compare it with the real one: what it leaves out, and how it prints and orders
import { describe, expect, it } from 'vitest';
import { COMMANDS, makeShell, MemoryFs } from '..';

const shell = makeShell({ commands: COMMANDS, missing: () => undefined, limits: { stdout: 8000, stderr: 2000, buffer: 1 << 20 } });

async function sh(line: string, files: Record<string, string> = {}) {
  const fs = new MemoryFs(Object.fromEntries(Object.entries(files).map(([k, v]) => [`/w/${k}`, v])));
  if (!(await fs.stat('/w'))) await fs.mkdir('/w');
  const r = await shell.run(line, { fs, cwd: '/w', env: { HOME: '/w', USER: 'user', PATH: '/bin' }, signal: new AbortController().signal });
  const dec = new TextDecoder();
  return { out: dec.decode(r.stdout), err: dec.decode(r.stderr), code: r.code };
}

const DATA = { 'd.json': '{"items":[{"id":2,"name":"b"},{"id":1,"name":"a"}],"10":"ten","2":"two"}\n' };

describe('jq', () => {
  it('reshapes JSON with the filters models use', async () => {
    const r = await sh(`jq -r '.items | sort_by(.id) | map("\\(.id):\\(.name)") | join(",")' d.json`, DATA);
    expect(r).toMatchObject({ out: '1:a,2:b\n', code: 0 });
    expect((await sh(`jq -c '{n: (.items | length), names: [.items[].name]}' d.json`, DATA)).out).toBe('{"n":2,"names":["b","a"]}\n');
  });

  it('keeps an object’s keys in their order, numbers among them, and sorts them with -S', async () => {
    expect((await sh(`jq -c 'keys_unsorted, keys' d.json`, DATA)).out).toBe('["items","10","2"]\n["10","2","items"]\n');
    expect((await sh(`jq -S -c . d.json`, DATA)).out).toBe('{"10":"ten","2":"two","items":[{"id":2,"name":"b"},{"id":1,"name":"a"}]}\n');
  });

  it('says what it leaves out, before reading anything', async () => {
    for (const [filter, what] of [
      ['.a = 1', 'assignment (=)'],
      ['.a |= 1', 'assignment (|=)'],
      ['.n += 1', 'assignment (+=)'],
      ['del(.a)', 'del'],
      ['[paths]', 'paths'],
      ['path(.a)', 'path'],
      ['input', 'input'],
      ['[inputs]', 'inputs'],
      ['def f: .; f', 'def (defining functions)'],
      ['foreach .[] as $x (0; . + $x)', 'foreach'],
      ['. as [$a, $b] | $a', 'destructuring'],
      ['$__loc__', '$__loc__'],
      ['import "a" as a; .', 'import']
    ]) {
      const r = await sh(`jq '${filter}' nope.json`);
      expect(r.err, filter).toContain(`jq: error: not supported in this shell: ${what}`);
      expect(r.code, filter).toBe(3);
    }
    expect((await sh(`jq --stream . d.json`, DATA)).err).toBe('jq: not supported in this shell: --stream\n');
  });

  it('prints numbers as jq prints those it computed', async () => {
    const r = await sh(`jq -c -n '[1e-5 * 1, 0.0001 * 1, 1e15 * 1, 1e16 * 1, 1.5e300 * 1, 0.1 + 0.2, -0 * 1, 1 / 3, 100 / 2, ([] | length)]'`);
    expect(r.out).toBe('[1e-05,0.0001,1000000000000000,1e+16,1.5e+300,0.30000000000000004,-0,0.3333333333333333,50,0]\n');
  });

  it('yields products in jq’s order', async () => {
    expect((await sh(`jq -c -n '"\\(1, 2)-\\(3, 4)", ((1, 2) + (10, 20)), {a: (1, 2), b: (3, 4)}'`)).out).toBe('"1-3"\n"2-3"\n"1-4"\n"2-4"\n11\n12\n21\n22\n{"a":1,"b":3}\n{"a":1,"b":4}\n{"a":2,"b":3}\n{"a":2,"b":4}\n');
  });

  it('goes on to the next input after an error, ending with the last input’s status', async () => {
    const r = await sh(`printf '1 "a" 2' | jq '. + 1'`);
    expect(r).toMatchObject({ out: '2\n3\n', err: 'jq: error (at <stdin>): string ("a") and number (1) cannot be added\n', code: 0 });
    expect((await sh(`printf '1 "a"' | jq '. + 1'`)).code).toBe(5);
  });

  it('processes the inputs before one that does not parse', async () => {
    const r = await sh(`printf '[1] {' | jq -c .`);
    expect(r).toMatchObject({ out: '[1]\n', code: 5 });
    expect(r.err).toMatch(/^jq: parse error: Unfinished JSON term at EOF/);
  });

  it('takes --arg, --argjson, $ENV and -e', async () => {
    const r = await sh(`X=1 jq -n -c --arg a 'x y' --argjson b '{"k":[1]}' '[$a, $b.k[0], $ENV.X, env.HOME]'`);
    expect(r.out).toBe('["x y",1,"1","/w"]\n');
    expect((await sh(`jq -n --argjson b '{' .`)).code).toBe(2);
    expect((await sh(`jq -e -n 'false'`)).code).toBe(1);
    expect((await sh(`jq -e -n 'empty'`)).code).toBe(4);
  });

  it('catches errors with try, ? and //', async () => {
    const r = await sh(`jq -c -n '[1, "a", null] | map(try (. + 1) catch "bad"), [.[] | .x?], (.[1] | tonumber? // "nan"), (try error({"code": 1}) catch .code)'`);
    expect(r.out).toBe('[2,"bad",1]\n[null]\n"nan"\n1\n');
  });

  it('reduces, binds and limits', async () => {
    const r = await sh(`jq -c -n '[range(5)] | (reduce .[] as $x (0; . + $x)), (. as $all | map(. * ($all | length))), [limit(2; .[])], first(.[] | select(. > 2)), ([..] | length)'`);
    expect(r.out).toBe('10\n[0,5,10,15,20]\n[0,1]\n3\n6\n');
  });

  it('formats rows as CSV and TSV, refusing what a row cannot hold', async () => {
    expect((await sh(`jq -r -n '["a\\"b", 1, null, true] | @csv, @tsv'`)).out).toBe('"a""b",1,,true\na"b\t1\t\ttrue\n');
    const r = await sh(`jq -r -n '[[1]] | @csv'`);
    expect(r).toMatchObject({ err: 'jq: error (at <unknown>): array ([1]) is not valid in a csv row\n', code: 5 });
  });

  it('reads lines with -R and a whole text with -R -s', async () => {
    expect((await sh(`printf 'a\\nb' | jq -R -c '[., length]'`)).out).toBe('["a",1]\n["b",1]\n');
    expect((await sh(`printf 'a\\nb\\n' | jq -R -s .`)).out).toBe('"a\\nb\\n"\n');
  });

  it('says where a filter does not parse, and names an unknown function', async () => {
    expect(await sh(`jq '.a |' d.json`, DATA)).toMatchObject({ err: 'jq: error: syntax error, unexpected end of file\njq: 1 compile error\n', code: 3 });
    expect((await sh(`jq 'frobnicate(1)' d.json`, DATA)).err).toBe('jq: error: frobnicate/1 is not defined\njq: 1 compile error\n');
    expect((await sh(`jq '$nope' d.json`, DATA)).err).toBe('jq: error: $nope is not defined\njq: 1 compile error\n');
  });
});
