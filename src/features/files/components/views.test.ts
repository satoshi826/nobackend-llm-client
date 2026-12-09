import { describe, expect, it } from 'vitest';
import { firstShown, viewOf } from './views';

describe('the views of a text file', () => {
  it('shows Markdown, pages, SVG and tables besides their code, and the rest only as code', () => {
    expect(viewOf('md', '# a')).toBe('markdown');
    expect(viewOf('markdown', '')).toBe('markdown');
    expect(viewOf('html', '<p>')).toBe('page');
    expect(viewOf('htm', '')).toBe('page');
    expect(viewOf('svg', '<svg/>')).toBe('svg');
    expect(viewOf('csv', 'a,b\n1,2')).toBe('table');
    expect(viewOf('tsv', 'a\tb')).toBe('table');
    for (const ext of ['js', 'py', 'txt', 'json', 'css', '']) expect(viewOf(ext, 'x')).toBeNull();
  });

  it('has no table for a CSV with no rows', () => {
    expect(viewOf('csv', '')).toBeNull();
  });

  it('opens in its view, but a page as code when pages are not run as they open', () => {
    expect(firstShown('markdown', false)).toBe('view');
    expect(firstShown('table', false)).toBe('view');
    expect(firstShown('page', true)).toBe('view');
    expect(firstShown('page', false)).toBe('code');
    expect(firstShown('svg', false)).toBe('code');
    expect(firstShown(null, true)).toBe('code');
  });
});
