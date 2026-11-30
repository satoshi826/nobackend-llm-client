import { describe, expect, it } from 'vitest';
import { RUNNABLE } from '../../lib/markdown/render';
import { runText } from '../../lib/sandbox/client';

describe('sandbox', () => {
  it('offers to run only HTML, SVG and JavaScript code blocks', () => {
    expect(RUNNABLE.html).toBe('html');
    expect(RUNNABLE.js).toBe('js');
    expect(RUNNABLE.python).toBeUndefined();
  });
  it('puts console output first, then the value or the error', () => {
    expect(runText({ logs: ['a', 'b'], result: '3' })).toBe('a\nb\n→ 3');
    expect(runText({ logs: [], error: 'boom' })).toBe('Error: boom');
  });
});
