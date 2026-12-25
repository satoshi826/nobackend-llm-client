import { afterEach, expect, it } from 'vitest';
import { setLang } from '../i18n';
import { namedPaths, tooLargeForTrash } from './file-store';

afterEach(() => setLang('ja'));

it('names every file up to three, and past that says how many there are', () => {
  expect(tooLargeForTrash(['a.mp4', 'b.mov']).message).toContain('（a.mp4, b.mov）');
  const four = ['a', 'b', 'c', 'd'];
  for (const [lang, all, more] of [
    ['ja', 'a, b, c', 'a, b, c など 4 件'],
    ['en', 'a, b, c', 'a, b, c; 4 in all'],
    ['zh', 'a, b, c', 'a, b, c 等，共 4 个']
  ] as const) {
    setLang(lang);
    expect(namedPaths(four.slice(0, 3))).toBe(all);
    expect(namedPaths(four)).toBe(more);
  }
});
