// @vitest-environment jsdom
import { render } from 'preact';
import { afterEach, expect, it } from 'vitest';
import { setLang } from '../../../lib/i18n';
import { FileChange } from './PlannedChange';

const root = document.createElement('div');
afterEach(() => render(null, root));

it('shows a picture written over with one as large as changed, with its size', () => {
  setLang('en');
  render(<FileChange c={{ kind: 'text', path: '/user/a/b.png', before: '[2048 bytes]', after: '[2048 bytes]', bytes: 2048 }} />, root);
  expect(root.textContent).toMatch(/Changed/);
  expect(root.textContent).toMatch(/2(\.0)? KB/);
  expect(root.textContent).not.toMatch(/does not change/);
});
