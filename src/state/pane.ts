// The pane beside the chat: a file of the conversation's work, opened from a card in the chat, shown next to it (on a
// phone, in a sheet over the input box) while the user goes on talking. What it shows follows the file, not the
// conversation: another conversation chosen keeps it. It is not a layer: it takes no place in the history
import { signal } from '@preact/signals';
import { nav, swap } from './motion';
import { layoutWidth, pane, sheetStop, type SheetStop } from './ui';

/** Show a file in the pane (on a phone, the sheet opens at half) */
export function openPane(fileId: string) {
  if (pane.peek()?.fileId === fileId) return;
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

/** The input box took the focus: a sheet at half folds to its bar */
export function keyboardUp() {
  if (layoutWidth.peek() !== 'phone' || !pane.peek() || sheetStop.peek() !== 'half') return;
  foldedForKeyboard = true;
  sheetStop.value = 'bar';
}

/** Messages sent from the input box, counted: an editor in the pane cuts a version of what the user changed at each */
export const sends = signal(0);

/** A message was sent: a sheet folded for the keyboard stands at half again */
export function messageSent() {
  sends.value++;
  if (!foldedForKeyboard) return;
  foldedForKeyboard = false;
  if (pane.peek() && sheetStop.peek() === 'bar') sheetStop.value = 'half';
}

/** The user moved the sheet themselves: it stays where they put it */
export function moveSheet(stop: SheetStop) {
  foldedForKeyboard = false;
  sheetStop.value = stop;
}
