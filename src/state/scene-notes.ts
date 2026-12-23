// What the user changed in a scene in the editor since the model last knew it: the next message sent takes it, and the
// model is told of it with that message
import { signal } from '@preact/signals';

/** Its file's path, and the note telling the model, given the name the model knows the file by ('' when the scene came back to what the model knows) */
export interface SceneNote {
  path: string;
  note(name: string): string;
}
/** The scenes the user changed since the last message sent, by file id */
const sceneNotes = new Map<string, SceneNote>();
/** The scenes' notes the last message sent took, and its conversation */
let toldScenes: { convId: string; notes: SceneNote[] } = { convId: '', notes: [] };

/** Messages sent, counted: a scene's editor cuts a version of what the user changed at each */
export const sends = signal(0);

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
