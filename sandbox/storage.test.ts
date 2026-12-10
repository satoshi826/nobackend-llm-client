// @vitest-environment jsdom
import { assert, describe, expect, it } from 'vitest';
import { isRecord } from '../src/lib/parse';
// The file as the build puts it into the sandbox page's script: a plain script that declares makeStorage
import source from './storage.js?raw';

type Items = Record<string, string>;
interface Script {
  /** Of `initial`, only the string items are kept */
  makeStorage(initial?: Record<string, unknown> | null, onChange?: ((items: Items) => void) | null): Storage & Record<string, unknown>;
  installStorage(local: Storage, session: Storage): void;
}
/** The script's declarations: functions, what they take and give the script's own (it has no types) */
const isScript = (v: unknown): v is Script => isRecord(v) && typeof v.makeStorage === 'function' && typeof v.installStorage === 'function';
const script: unknown = Reflect.apply(new Function(`${source}\nreturn { makeStorage, installStorage };`), undefined, []);
assert(isScript(script));
const { makeStorage, installStorage } = script;

describe('sandbox storage', () => {
  it('works like Storage, through its methods and as properties, and tells each change', () => {
    const seen: Items[] = [];
    const s = makeStorage({ a: '1', bad: 2 }, (items) => seen.push(items));
    expect(s.getItem('a')).toBe('1');
    expect(s.getItem('bad')).toBeNull();
    // As a page's script may: a value that is not a string
    Reflect.apply(s.setItem, s, ['n', 5]);
    expect(s.getItem('n')).toBe('5');
    s.theme = 'dark';
    expect(s.getItem('theme')).toBe('dark');
    expect(s.theme).toBe('dark');
    expect(s.length).toBe(3);
    expect(Object.keys(s).sort()).toEqual(['a', 'n', 'theme']);
    expect(JSON.parse(JSON.stringify(s))).toEqual({ a: '1', n: '5', theme: 'dark' });
    delete s.a;
    expect('a' in s).toBe(false);
    // Setting the same value again changes nothing, and is not told
    const before = seen.length;
    s.setItem('n', '5');
    expect(seen.length).toBe(before);
    s.clear();
    expect(s.length).toBe(0);
    expect(seen.at(-1)).toEqual({});
    // As in browsers, an item may have a method's name; the method stays a method
    Reflect.set(s, 'getItem', 'x');
    expect(typeof s.getItem).toBe('function');
    expect(s.getItem('getItem')).toBe('x');
  });

  it('stands in for the window’s storage', () => {
    const local = makeStorage({ k: 'v' });
    installStorage(local, makeStorage());
    expect(window.localStorage.getItem('k')).toBe('v');
    expect(window.sessionStorage.length).toBe(0);
  });
});
