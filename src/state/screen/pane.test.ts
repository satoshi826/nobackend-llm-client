import { afterEach, expect, it } from 'vitest';
import { showToast, toast } from '../toast';
import { fileShown, openPane } from './pane';
import { preview } from './preview';
import { layoutWidth, mainView, pane, sheetStop } from './ui';

afterEach(() => {
  pane.value = preview.value = toast.value = null;
  mainView.value = { kind: 'chat' };
  layoutWidth.value = 'wide';
  sheetStop.value = 'half';
});

it("a file's view is on screen in the pane, unless its sheet is folded or another screen or file covers it", () => {
  expect(fileShown('a')).toBe(false);
  pane.value = { fileId: 'a' };
  expect(fileShown('a')).toBe(true);
  expect(fileShown('b')).toBe(false);
  mainView.value = { kind: 'files' };
  expect(fileShown('a')).toBe(false);
  mainView.value = { kind: 'chat' };
  preview.value = { items: [{ fileId: 'b' }], index: 0 };
  expect(fileShown('a')).toBe(false);
  expect(fileShown('b')).toBe(true);
  preview.value = null;
  layoutWidth.value = 'phone';
  sheetStop.value = 'bar';
  expect(fileShown('a')).toBe(false);
  // Asked for again, the folded sheet opens
  openPane('a');
  expect(fileShown('a')).toBe(true);
});

it("a toast says what a file's view says only where that is not on screen", () => {
  showToast('made', 'info', { shownIn: 'a' });
  expect(toast.value?.text).toBe('made');
  pane.value = { fileId: 'a' };
  expect(toast.value).toBeNull();
  showToast('made', 'info', { shownIn: 'a' });
  expect(toast.value).toBeNull();
});
