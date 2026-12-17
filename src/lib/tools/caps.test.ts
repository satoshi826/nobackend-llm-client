import { describe, expect, it } from 'vitest';
import { plainError, resultScale, scaled } from './caps';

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

describe('plainError', () => {
  it('cuts long data: URLs and runs of base64 to their start, and names blob: URLs only as such', () => {
    const data = `data:text/javascript;base64,${'QUFB'.repeat(500)}`;
    expect(plainError(`Failed to fetch dynamically imported module: ${data}`)).toBe('Failed to fetch dynamically imported module: data:text/javascript;base64,QUFBQUFBQUFBQUFBQUFB… (2,028 characters)');
    expect(plainError(`at blob:https://sandbox.example/1f0c-22 line 3; "${'A'.repeat(300)}"`)).toBe(`at blob:… line 3; "${'A'.repeat(48)}… (300 characters)"`);
    expect(plainError('data:,short and https://a.example/x.js')).toBe('data:,short and https://a.example/x.js');
  });
});
