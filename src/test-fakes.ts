// What tests stand in for: a test builds only the parts of an object the code under test reads
import { expect } from 'vitest';

/** A stand-in for T from the parts a test gives (what the code reads of the rest fails the test as undefined) */
export function fake<T>(parts: Partial<T>): T {
  // The one assertion tests need: a stand-in claims to be the whole object it replaces
  // oxlint-disable-next-line typescript/consistent-type-assertions -- see above
  return parts as T;
}

/** localStorage as a browser has it, empty (Node has none) */
export function fakeStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear()
  };
}

// vitest's asymmetric matchers are typed any; typed unknown, they sit inside an expected value without it
export const containing = (s: string): unknown => expect.stringContaining(s);
export const matching = (re: RegExp): unknown => expect.stringMatching(re);
export const containingObject = (o: object): unknown => expect.objectContaining(o);
export const near = (n: number): unknown => expect.closeTo(n);
