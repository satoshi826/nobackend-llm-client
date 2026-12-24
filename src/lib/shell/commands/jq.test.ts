// jq where scripts/shell-diff cannot compare it with the real one: what it leaves out, how it prints and orders, and what
// its own way of changing values could break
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

  it('says what it leaves out and what to do instead, before reading anything', async () => {
    for (const [filter, what] of [
      ['. as [$a] ?// $a | $a', '?// (patterns to try in turn; look at the type with if instead)'],
      ['$__loc__', '$__loc__'],
      ['now | localtime', 'localtime (use gmtime and strftime, which are in UTC)'],
      ['import "a" as a; .', 'import (modules; write the functions in the filter with def)']
    ]) {
      const r = await sh(`jq '${filter}' nope.json`);
      expect(r.err, filter).toContain(`jq: error: not supported in this shell: ${what}`);
      expect(r.code, filter).toBe(3);
    }
    expect(await sh(`jq --seq . d.json`, DATA)).toMatchObject({ err: 'jq: not supported in this shell: --seq\n', code: 2 });
    expect((await sh(`jq -i . d.json`, DATA)).err).toContain('Unknown option -i (jq changes no file: write to another, then mv it over the first)');
  });

  it('changes the parts of a value a filter leads to', async () => {
    const files = { 's.gltf': '{"nodes":[{"name":"Cube","translation":[1,2,3]},{"name":"Lamp","extras":{}}]}' };
    const r = await sh(`jq -c '.nodes[0].translation = [0,1,0] | (.nodes[] | select(.name == "Lamp")).scale |= [2] | del(..|.extras?)' s.gltf > t && mv t s.gltf && cat s.gltf`, files);
    expect(r).toMatchObject({ out: '{"nodes":[{"name":"Cube","translation":[0,1,0]},{"name":"Lamp","scale":[2]}]}\n', code: 0 });
  });

  it('never changes a value that stands in two places, or that a variable holds', async () => {
    const r = await sh(`jq -c -n '{a: {b: 1}} | (.a as $o | .a.b = 2 | .c = $o | .c.b = 3 | [., $o]), ((.a.b, .a, .a.b) |= (if type == "object" then {b: ., c: .} else 7 end)), ((.a.b, .a) |= [., .] | .a[0].b = 0)'`);
    expect(r.out).toBe('[{"a":{"b":2},"c":{"b":3}},{"b":1}]\n{"a":{"b":{"b":{"b":7},"c":{"b":7}},"c":{"b":7}}}\n{"a":[{"b":0},{"b":[1,1]}]}\n');
  });

  it('gives out what a fold holds as it was then, and changes no value that stands in two places of it', async () => {
    const r = await sh(`jq -c -n '[foreach (1, 2) as $x ({}; .a[$x | tostring] = $x)], reduce (1, 2) as $x ({}; . as $s | .n += $x | .s = $s), reduce (1, 2) as $x ({l: []}; .l += [$x] | .m = .l | .m[0] = 9), [foreach (1, 2) as $x ({}; .n = ($x, 7))], reduce (1, 2) as $x ({l: [3]}; reduce .l[] as $y (.; .l += [$x, $y]))'`);
    expect(r.out).toBe('[{"a":{"1":1}},{"a":{"1":1,"2":2}}]\n{"n":3,"s":{"n":1,"s":{}}}\n{"l":[1,2],"m":[9,2]}\n[{"n":1},{"n":7},{"n":2},{"n":7}]\n{"l":[3,1,3,2,3,2,1,2,3]}\n');
  });

  it('refuses to change what is no part of the input, and says so', async () => {
    const r = await sh(`jq -n '{a: 1} | (.a | tostring) = 2'`);
    expect(r).toMatchObject({ err: 'jq: error (at <unknown>): Invalid path expression with result "1"\n', code: 5 });
  });

  it('changes a hundred thousand parts without a copy of the array for each', async () => {
    expect((await sh(`jq -n '[range(100000)] | .[] |= . + 1 | del(.[] | select(. % 2 == 0)) | length'`)).out).toBe('50000\n');
  });

  it('indexes a hundred thousand items without a copy of the index for each', async () => {
    const r = await sh(`jq -n 'def put($i): .[$i | tostring] = $i; reduce range(100000) as $i ({}; .["k\\($i)"] += 1) | length, (reduce range(100000) as $i ({}; put($i)) | length), (reduce range(100000) as $i ([]; . + [$i]) | length)'`);
    expect(r.out).toBe('100000\n100000\n100000\n');
  });

  it('runs a function that calls itself more often than the stack is deep', async () => {
    expect((await sh(`jq -n 'def f: if . < 50000 then . + 1 | f else . end; 0 | f'`)).out).toBe('50000\n');
  });

  it('reads and writes base32', async () => {
    expect((await sh(`jq -rn '"foobar" | @base32, (@base32 | @base32d), ("MZXW6===" | @base32d)'`)).out).toBe('MZXW6YTBOI======\nfoobar\nfoo\n');
  });

  it('takes the inputs only for a filter that asks for them with -n', async () => {
    expect(await sh(`jq -n 1 nope.json`)).toMatchObject({ out: '1\n', code: 0 });
    expect((await sh(`printf '1 2 3' | jq -n -c '[inputs]'`)).out).toBe('[1,2,3]\n');
    expect((await sh(`printf '1 2 3 4' | jq -c '[., input]'`)).out).toBe('[1,2]\n[3,4]\n');
  });

  it('prints numbers as jq prints those it computed', async () => {
    const r = await sh(`jq -c -n '[1e-5 * 1, 0.0001 * 1, 1e15 * 1, 1e16 * 1, 1.5e300 * 1, 0.1 + 0.2, -0 * 1, 1 / 3, 100 / 2, ([] | length)]'`);
    expect(r.out).toBe('[1e-05,0.0001,1000000000000000,1e+16,1.5e+300,0.30000000000000004,-0,0.3333333333333333,50,0]\n');
  });

  it('keeps the spelling of a number it did not compute', async () => {
    const r = await sh(`jq -c '.n += 1' n.json; jq -c '[.ids[] | select(. != 9007199254740993)], (.ids | unique), (.ids[0] | tostring), .ids[0] + 0' n.json`, { 'n.json': '{"n":1.0,"ids":[9007199254740993,9007199254740992],"f":[1.50,1e2,0.00001,-0.0,1E-7]}' });
    expect(r.out).toBe('{"n":2,"ids":[9007199254740993,9007199254740992],"f":[1.50,1E+2,0.00001,-0.0,1E-7]}\n[9007199254740992]\n[9007199254740992,9007199254740993]\n"9007199254740993"\n9007199254740992\n');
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

  it('hides with ? only the error of the step it stands behind', async () => {
    const r = await sh(`echo '[1,{"a":2}]' | jq -c '[.[].a?], (.[0].a.b)?, (try .[0].a.b? catch .), (try .[0].a[]? catch .), (try (((.[0] | tostring) | .b?) = 1) catch .), (try path(1 | .[]?) catch .)'`);
    expect(r).toMatchObject({ out: '[2]\n"Cannot index number with string \\"a\\""\n"Cannot index number with string \\"a\\""\n"Invalid path expression near attempt to access element \\"b\\" of \\"1\\""\n"Invalid path expression near attempt to iterate through 1"\n', code: 0 });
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
