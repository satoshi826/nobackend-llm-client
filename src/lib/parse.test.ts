import { describe, expect, it } from 'vitest';
import { isOneOf, isRecord, messageOf } from './parse';

describe('parse', () => {
  it('isRecord takes plain objects only', () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect([null, [], 'x', 1, undefined].some(isRecord)).toBe(false);
  });

  it('isOneOf narrows to the listed values', () => {
    const KINDS = ['a', 'b'] as const;
    const v: unknown = 'b';
    expect(isOneOf(KINDS, v)).toBe(true);
    expect(isOneOf(KINDS, 'c')).toBe(false);
  });

  it('messageOf reads errors, objects with a message and anything else', () => {
    expect(messageOf(new TypeError('bad'))).toBe('bad');
    expect(messageOf({ message: 'from a worker' })).toBe('from a worker');
    expect(messageOf('plain')).toBe('plain');
    expect(messageOf(42)).toBe('42');
  });
});
