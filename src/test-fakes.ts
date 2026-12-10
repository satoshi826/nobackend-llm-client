// What tests stand in for: a test builds only the parts of an object the code under test reads
import { expect } from 'vitest';

/** A stand-in for T from the parts a test gives (what the code reads of the rest fails the test as undefined) */
export function fake<T>(parts: Partial<T>): T {
  // The one assertion tests need: a stand-in claims to be the whole object it replaces
  // oxlint-disable-next-line typescript/consistent-type-assertions -- see above
  return parts as T;
}

// vitest's asymmetric matchers are typed any; typed unknown, they sit inside an expected value without it
export const containing = (s: string): unknown => expect.stringContaining(s);
export const matching = (re: RegExp): unknown => expect.stringMatching(re);
export const containingObject = (o: object): unknown => expect.objectContaining(o);
export const near = (n: number): unknown => expect.closeTo(n);
export const anyOf = (type: unknown): unknown => expect.any(type);
