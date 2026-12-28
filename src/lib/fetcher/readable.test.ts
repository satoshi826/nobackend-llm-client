import { describe, expect, it } from 'vitest';
import { readable } from './readable';

describe('an address as shown', () => {
  it('decodes escapes for reading', () => {
    expect(readable(new URL('https://trusted.example/collect?d=' + encodeURIComponent('モックで作ったレポートです。')).href)).toBe('https://trusted.example/collect?d=モックで作ったレポートです。');
    expect(readable('caf%C3%A9')).toBe('café');
  });
  it('keeps escaped what would hide or blur what is sent', () => {
    expect(readable('a%20b%2Fc%3Fd%26e%3Df%2Bg%25h')).toBe('a b%2Fc%3Fd%26e%3Df%2Bg%25h');
    // Controls, line ends, tabs, zero-width and direction-changing characters
    expect(readable('x%00%0A%09%E2%80%8B%E2%80%AEy')).toBe('x%00%0A%09%E2%80%8B%E2%80%AEy');
    // Characters drawn as nothing: variation selectors, fillers, the joiner, the blank Braille pattern
    for (const c of ['\u{e0100}', '\ufe0f', '\u3164', '\u115f', '\u034f', '\u2800']) expect(readable(`x${encodeURIComponent(c)}y`)).toBe(`x${encodeURIComponent(c)}y`);
    // Spaces a page draws as one, or not at all
    expect(readable('a%20%20b%20')).toBe('a%20%20b%20');
    // Not UTF-8: as it is
    expect(readable('%E3%81%ZZ%FF')).toBe('%E3%81%ZZ%FF');
  });
});
