import { describe, expect, it } from 'vitest';
import { RUNNABLE } from '../../lib/markdown/render';

describe('sandbox', () => {
  it('offers to run only HTML, SVG, JavaScript and Python code blocks', () => {
    expect(RUNNABLE.html).toBe('html');
    expect(RUNNABLE.js).toBe('js');
    expect(RUNNABLE.python).toBe('py');
    expect(RUNNABLE.ruby).toBeUndefined();
  });
});
