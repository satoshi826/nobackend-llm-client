import { afterEach, expect, it } from 'vitest';
import { showToast, toast } from '../toast';
import { fileShown, keyboardUp, moveSheet, openPane, sheetCovers, toolsOpen } from './pane';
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

it('on a phone, tools opened in the half sheet raise it over the chat, and closed lower it, unless the user moved it since', () => {
  toolsOpen(true, null);
  expect(sheetStop.value).toBe('half');
  layoutWidth.value = 'phone';
  pane.value = { fileId: 'a' };
  toolsOpen(true, null);
  expect(sheetStop.value).toBe('full');
  expect(sheetCovers.value).toBe(true);
  toolsOpen(false, null);
  expect(sheetStop.value).toBe('half');
  expect(sheetCovers.value).toBe(false);
  toolsOpen(true, null);
  keyboardUp();
  expect(sheetStop.value).toBe('bar');
  moveSheet('half');
  toolsOpen(true, null);
  moveSheet('half');
  moveSheet('full');
  toolsOpen(false, null);
  keyboardUp();
  expect(sheetStop.value).toBe('full');
});
