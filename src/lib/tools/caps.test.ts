import { describe, expect, it } from 'vitest';
import { resultScale, scaled } from './caps';

describe('result caps', () => {
  it('gives a large or unknown context the full caps, a smaller one an eighth of its context, never under a tenth', () => {
    expect(resultScale(undefined)).toBe(1);
    expect(resultScale(200_000)).toBe(1);
    expect(resultScale(40_000)).toBe(1);
    expect(resultScale(16_000)).toBe(0.4);
    expect(resultScale(8_000)).toBe(0.2);
    expect(resultScale(2_000)).toBe(0.1);
  });
  it('scales a cap, keeping its least', () => {
    expect(scaled(20_000, 0.2)).toBe(4000);
    expect(scaled(100, 0.1, 10)).toBe(10);
  });
});
