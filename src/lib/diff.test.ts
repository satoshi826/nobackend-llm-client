import { describe, expect, it } from 'vitest';
import { lineDiff } from './diff';

describe('lineDiff', () => {
  it('marks added and removed lines', () => {
    expect(lineDiff('a\nb\nc', 'a\nB\nc\nd')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'del', text: 'b' },
      { type: 'add', text: 'B' },
      { type: 'same', text: 'c' },
      { type: 'add', text: 'd' }
    ]);
  });
  it('gives a new text as all added, an emptied one as all removed', () => {
    expect(lineDiff('', 'a\n\nb')).toEqual([
      { type: 'add', text: 'a' },
      { type: 'add', text: '' },
      { type: 'add', text: 'b' }
    ]);
    expect(lineDiff('a', '')).toEqual([{ type: 'del', text: 'a' }]);
    expect(lineDiff('', '')).toEqual([]);
  });
});
