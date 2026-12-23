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

/** Messages sent, counted: an editor in the pane cuts a version of what the user changed at each */
export const sends = signal(0);

/**
 * What the user changed in a scene in the editor since the model last knew it: its file's path, and the note telling
 * the model, given the name the model knows the file by ('' when the scene came back to what the model knows)
 */
export interface SceneNote {
  path: string;
  note(name: string): string;
}
/** The scenes the user changed since the last message sent, by file id */
const sceneNotes = new Map<string, SceneNote>();
/** The scenes' notes the last message sent took, and its conversation */
let toldScenes: { convId: string; notes: SceneNote[] } = { convId: '', notes: [] };

/** What the user changed in a scene's file so far (none: nothing since the model last knew it) */
export function setSceneNote(fileId: string, note: SceneNote | null) {
  if (note) sceneNotes.set(fileId, note);
  else sceneNotes.delete(fileId);
}

/** The scenes' notes for a reply in a conversation: those the last message sent in it took */
export const sceneNotesFor = (convId: string): readonly SceneNote[] => (toldScenes.convId === convId ? toldScenes.notes : []);

/** A message is sent in a conversation: it takes what the user changed in scenes so far, which the model is then told of */
export function messageSent(convId: string) {
  toldScenes = { convId, notes: [...sceneNotes.values()] };
  sceneNotes.clear();
  sends.value++;
}

/** The user pressed Send: a sheet folded for the keyboard stands at half again */
export function sendPressed() {
  if (!foldedForKeyboard) return;
  foldedForKeyboard = false;
  if (pane.peek() && sheetStop.peek() === 'bar') sheetStop.value = 'half';
}

/** The user moved the sheet themselves: it stays where they put it */
export function moveSheet(stop: SheetStop) {
  foldedForKeyboard = false;
  sheetStop.value = stop;
}
