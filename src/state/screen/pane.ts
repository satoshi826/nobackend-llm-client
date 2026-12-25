// The pane beside the chat: a file of the conversation's work, opened from a card in the chat, shown next to it (on a
// phone, in a sheet over the input box) while the user goes on talking. What it shows follows the file, not the
// conversation: another conversation chosen keeps it. It is not a layer: it takes no place in the history
import { computed, effect } from '@preact/signals';
import { toast } from '../toast';
import { nav, reflow, swap } from './motion';
import { preview } from './preview';
import { layoutWidth, mainView, pane, sheetStop, type SheetStop } from './ui';

/** Show a file in the pane (on a phone, the sheet opens at half) */
export function openPane(fileId: string) {
  if (pane.peek()?.fileId === fileId) {
    if (sheetStop.peek() === 'bar') moveSheet('half');
    return;
  }
  const opening = !pane.peek();
  const show = () => {
    pane.value = { fileId };
    if (opening) sheetStop.value = 'half';
  };
  if (opening) nav('forward', 'pane', show);
  else swap(null, 'pane', show);
}

export function closePane() {
  if (pane.peek()) nav('back', 'pane', () => (pane.value = null));
}

/** The file in the pane edited, or only shown again; on a phone, editing takes the whole screen's sheet */
export function editInPane(editing: boolean) {
  const p = pane.peek();
  if (!p || !!p.editing === editing) return;
  swap(null, 'pane', () => {
    pane.value = { ...p, editing };
    if (editing && layoutWidth.peek() === 'phone') sheetStop.value = 'full';
  });
}

/** The sheet folded to its bar while the keyboard is up (it takes the screen's lower half), to stand at half again once sent */
let foldedForKeyboard = false;

/** The sheet raised from half for the tools opened in it, to come back to half as they close */
let raisedForTools = false;

/** The input box took the focus: a sheet the user left at half folds to its bar */
export function keyboardUp() {
  if (layoutWidth.peek() !== 'phone' || !pane.peek() || !(sheetStop.peek() === 'half' || raisedForTools)) return;
  foldedForKeyboard = true;
  raisedForTools = false;
  sheetStop.value = 'bar';
}

/** The user pressed Send: a sheet folded for the keyboard stands at half again */
export function sendPressed() {
  if (!foldedForKeyboard) return;
  foldedForKeyboard = false;
  if (pane.peek() && sheetStop.peek() === 'bar') sheetStop.value = 'half';
}

/** The user moved the sheet themselves: it stays where they put it. from: what they pressed */
export function moveSheet(stop: SheetStop, from?: Element | null) {
  foldedForKeyboard = false;
  raisedForTools = false;
  reflow(from, () => (sheetStop.value = stop));
}

/** Tools opened in the file's view, or closed again: a sheet at half has no room for both them and the view */
export function toolsOpen(open: boolean, from: Element | null) {
  if (open && layoutWidth.peek() === 'phone' && sheetStop.peek() === 'half') {
    moveSheet('full', from);
    raisedForTools = true;
  } else if (!open && raisedForTools && sheetStop.peek() === 'full') moveSheet('half', from);
}

/** Whether the sheet covers the chat, all but the input box */
export const sheetCovers = computed(() => layoutWidth.value === 'phone' && !!pane.value && sheetStop.value === 'full');

/** Whether a file's view, with the tasks started from it, is on screen: in the preview, which covers all else, or in the pane */
export function fileShown(fileId: string): boolean {
  const p = preview.value;
  const item = p?.items[p.index];
  if (item) return 'fileId' in item && item.fileId === fileId;
  const folded = layoutWidth.value === 'phone' && sheetStop.value === 'bar';
  return pane.value?.fileId === fileId && mainView.value.kind === 'chat' && !folded;
}

// What a file's view says itself, a toast says only elsewhere
effect(() => {
  const id = toast.value?.shownIn;
  if (id && fileShown(id)) toast.value = null;
});
