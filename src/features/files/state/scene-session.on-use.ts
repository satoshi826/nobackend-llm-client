// A 3D model's file being edited in the scene editor (components/SceneEdit.on-use.tsx): its scene with its undo, kept
// apart from the editor on screen, so an editor closed and opened again goes on where it was, and shows what a model
// changed meanwhile. It writes the file as the user changes the scene, in the same form (a .glb whole, a .gltf and
// the files it names): the first change after the file was read, or after a message was sent, makes a version, the
// next ones amend it. A version written by someone else (a model) is merged with the user's changes as one step of
// undo.
import { computed } from '@preact/signals';
import { catalogFile, type FileEntry } from '../../../lib/db/catalog';
import * as fdb from '../../../lib/db/files';
import { messageOf } from '../../../lib/parse';
import { baseName } from '../../../lib/paths';
import { changesNote } from '../../../lib/scene/merge';
import type { SceneState } from '../../../lib/scene/model';
import { stopGeneration, writersOf } from '../../../state/runs';
import { sends, setSceneNote } from '../../../state/scene-notes';
import { EditorStore } from '../../scene-editor';
import { keepPicture, modelFilesOf, saveGltf } from './models.on-use';

/** How long the writes rest before the version written gets its picture, in ms */
const PICTURE_AFTER = 3000;

/** The model and the files it names, as the editor opens them */
async function filesOf(f: FileEntry): Promise<File[]> {
  const { files } = await modelFilesOf(f);
  return Object.entries(files).map(([name, data]) => new File([data], name));
}

export class SceneSession {
  readonly store: EditorStore;
  private readonly id: string;
  /** The version last read or written here (0: none yet), the scene as it then was, and whether the next write amends it */
  private at = 0;
  private clean: SceneState | null = null;
  private amend = false;
  /** The scene the model last knew: as read, as it wrote it, or as it was when the user last sent a message */
  private since: SceneState | null = null;
  /** Reads and writes, one at a time */
  private queue: Promise<unknown> = Promise.resolve();
  private resting: ReturnType<typeof setTimeout> | undefined;

  constructor(id: string) {
    this.id = id;
    this.store = new EditorStore({ writing: computed(() => writersOf(id).length > 0), stop: () => writersOf(id).forEach(stopGeneration) });
  }

  /** Whether the file was read */
  get ready(): boolean {
    return this.at !== 0;
  }

  private queued<T>(work: () => Promise<T>): Promise<T> {
    const done = this.queue.then(work);
    this.queue = done.catch(() => {});
    return done;
  }

  /** Reads the file's version if it is not the one last read or written here; throws when it cannot be read at first */
  read(): Promise<void> {
    return this.queued(() => this.catchUp());
  }

  private async catchUp(): Promise<void> {
    const f = catalogFile(this.id);
    if (!f || f.current.at === this.at) return;
    const { at, by } = f.current;
    const { store } = this;
    const files = await filesOf(f);
    if (!this.ready) {
      await store.open(files);
      const error = store.error.peek();
      if (error) throw new Error(error.message);
      this.since = this.clean = store.base.peek();
    } else {
      // What the user changed since the model last knew the scene stays where both changed one value
      const theirs = await store.merge(files, this.since ?? store.base.peek(), by === 'model');
      if (theirs) this.since = theirs;
      // Merged with nothing of the user's, the scene is the file's
      this.clean = store.base.peek() === theirs ? theirs : null;
    }
    this.at = at;
    this.amend = false;
    this.tell();
    this.picture();
  }

  /** Writes what the user changed, on the file as it is now (a version written meanwhile is merged first) */
  write(): Promise<void> {
    return this.queued(async () => {
      if (!this.ready) return;
      const f = catalogFile(this.id);
      // A merge waits for the end of an edit under way (the editor reads the file then, and what comes of it is written)
      if (f?.current.at !== this.at && this.store.editing.peek()) return;
      await this.catchUp();
      const scene = this.store.base.peek();
      if (!f || scene === this.clean) return;
      const { amend, at } = this;
      let e: FileEntry;
      try {
        if (/\.gltf$/i.test(f.path)) {
          const out = await this.store.saveFiles(baseName(f.path));
          if (!out) return;
          e = await saveGltf(f, out.json, out.resources, amend, at);
        } else {
          const blob = await this.store.save();
          if (!blob) return;
          e = await fdb.setContent(f.id, blob, 'model/gltf-binary', 'user', amend);
        }
      } catch (err) {
        // The editor says why, as when the scene itself cannot be made a file
        this.store.error.value = { when: 'save', message: messageOf(err) };
        return;
      }
      this.at = e.current.at;
      this.clean = scene;
      this.amend = true;
      this.picture();
    });
  }

  /**
   * Keeps for the next message what the user changed since the scene the model last knew, and what is selected
   * (worked out then): none once a version the editor did not write came since (a model's, written with the editor closed)
   */
  tell(): void {
    const { since, store } = this;
    const now = store.base.peek();
    const f = catalogFile(this.id);
    if (!f || !since || since === now) return setSceneNote(this.id, null);
    const selected = store.selection.peek().ids;
    const tookBack = !!store.turn.peek()?.takenBack;
    setSceneNote(this.id, { path: f.path, note: (name) => (catalogFile(this.id)?.current.at === this.at ? changesNote(name, since, now, selected, tookBack) : '') });
  }

  /** A message was sent: what the user changed so far is a version of its own, and the scene the model knows from then */
  sent(): void {
    this.store.endTurn();
    const { since } = this;
    const scene = this.store.base.peek();
    void this.write().then(() => {
      this.amend = false;
      // What the user changed while it was written goes with the next message (a version merged meanwhile is the base anew)
      this.since = this.since === since ? scene : this.store.base.peek();
      this.tell();
    });
  }

  /** The editor closes: what is not yet written is, with a picture of it */
  close(): void {
    clearTimeout(this.resting);
    this.store.commit();
    this.store.select(null);
    this.tell();
    void this.write().then(() => {
      clearTimeout(this.resting);
      return keepPicture(this.id).catch(() => {});
    });
  }

  /** Each version read or written keeps a picture of it, so a card showing it has one: made once the writes rest, not for each */
  private picture(): void {
    clearTimeout(this.resting);
    this.resting = setTimeout(() => void keepPicture(this.id).catch(() => {}), PICTURE_AFTER);
  }
}

/** The files edited since the last message sent, and the one edited last, which stays */
const sessions = new Map<string, SceneSession>();

export function sceneSession(id: string): SceneSession {
  const s = sessions.get(id) ?? new SceneSession(id);
  // The last in the map is the one edited last
  sessions.delete(id);
  sessions.set(id, s);
  return s;
}

/** A file that could not be read: opened again, it is read anew */
export const dropSession = (id: string) => sessions.delete(id);

sends.subscribe(() => {
  const last = [...sessions.keys()].at(-1);
  for (const [id, s] of sessions) {
    s.sent();
    if (id !== last || !catalogFile(id)) sessions.delete(id);
  }
});
