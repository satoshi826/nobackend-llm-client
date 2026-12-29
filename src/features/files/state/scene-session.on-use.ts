// A 3D model's file being edited in the scene editor (components/SceneEdit.on-use.tsx): its scene with its undo, kept
// apart from the editor on screen, so an editor closed and opened again goes on where it was, and shows what a model
// changed meanwhile. The file is written when the user saves, in the same form (a .glb whole, a .gltf and the files it
// names, a .blend with what was changed put into the version the scene was read from), and only that is told to the
// model. A version written by someone else (a model) is merged with what the user changed as one step of undo, and what
// of it is not in the file stays unsaved.
import { computed, signal } from '@preact/signals';
import { catalogFile, type FileEntry } from '../../../lib/db/catalog';
import * as fdb from '../../../lib/db/files';
import type { Untaken } from '../../../lib/sandbox/blend-view.on-use';
import { isBlend } from '../../../lib/sandbox/view-3d-options';
import { messageOf } from '../../../lib/parse';
import { baseName } from '../../../lib/paths';
import { changesNote, sameScene } from '../../../lib/scene/merge';
import type { SceneState } from '../../../lib/scene/model';
import { stopGeneration, writersOf } from '../../../state/runs';
import { sends, setSceneNote } from '../../../state/scene-notes';
import { EditorStore } from '../../scene-editor';
import { editBlend } from './blend.on-use';
import { keepPicture, modelFilesOf, saveGltf } from './models.on-use';

/** How long after a version is read or written it gets its picture, in ms */
const PICTURE_AFTER = 3000;

/** The model and the files it names, as the editor opens them */
async function filesOf(f: FileEntry): Promise<File[]> {
  const { files } = await modelFilesOf(f);
  // The model of a .blend has the .blend's name, as what is made of the scene (a picture) takes it
  return Object.entries(files).map(([name, data]) => new File([data], isBlend(f.path) ? baseName(f.path).replace(/\.[^.]*$/, '.glb') : name));
}

export class SceneSession {
  readonly store: EditorStore;
  private readonly id: string;
  /** The version last read or written here (0: none yet), and the scene it holds */
  private at = 0;
  private readonly saved = signal<SceneState | null>(null);
  /** Of a .blend, the bytes of each version read, by the asset the scene has of it: what is changed goes into those */
  private readonly versions = new Map<string, Blob>();
  /** A .blend as last saved here, read again: it may say what was saved otherwise */
  private written: { scene: SceneState; version: Blob; files: Promise<File[] | undefined> } | undefined;
  /** What of the last save the .blend did not take */
  readonly untaken = signal<readonly Untaken[]>([]);
  /** Whether the AI's changes were taken back in it */
  private tookBack = false;
  /** The scene the model last knew: as read, as it wrote it, or as it was saved when the user last sent a message */
  private since: SceneState | null = null;
  /** Whether the scene has what the file has not (worked out between edits: a drag under way is none yet) */
  readonly unsaved = computed(() => !!this.saved.value && !sameScene(this.saved.value, this.store.settled.value));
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
    const version = isBlend(f.path) ? await fdb.readBytes(f.id) : null;
    if (!this.ready) {
      await store.open(files);
      const error = store.error.peek();
      if (error) throw new Error(error.message);
      this.since = this.saved.value = store.base.peek();
    } else {
      // What the user changed since a model that wrote it last knew the scene stays where both changed one value; the
      // user's own version (an earlier one put back) replaces what was saved
      const base = by === 'model' ? this.since : this.saved.peek();
      const { written } = this;
      const again = await written?.files;
      const merged = await store.merge(files, base ?? store.base.peek(), by === 'model', written && again && { scene: written.scene, files: again });
      if (merged) this.since = this.saved.value = merged.theirs;
      if (merged?.written && written) this.keep(merged.written, written.version);
      this.written = undefined;
      this.untaken.value = [];
    }
    const now = this.saved.peek();
    if (version && now) this.keep(now, version);
    this.at = at;
    this.tookBack = false;
    this.tell();
    this.picture();
  }

  private keep(read: SceneState, version: Blob): void {
    for (const asset of read.assets) this.versions.set(asset, version);
  }

  /** Writes what the user changed, on the file as it is now (a version written meanwhile is merged first); whether it did */
  save(): Promise<boolean> {
    return this.queued(async () => {
      if (!this.ready) return false;
      let e: FileEntry;
      let scene: SceneState;
      let tookBack: boolean;
      try {
        this.store.commit();
        await this.catchUp();
        const f = catalogFile(this.id);
        if (!f || !this.unsaved.peek()) return false;
        scene = this.store.base.peek();
        tookBack = !!this.store.turn.peek()?.takenBack;
        if (isBlend(f.path)) {
          const out = await this.store.saveChanges();
          const version = out && this.versions.get(out.asset);
          if (!version) return false;
          const { file, untaken } = await editBlend(f, version, out.was, out.now);
          e = await fdb.setContent(f.id, file, f.mime, 'user');
          this.untaken.value = untaken;
          this.written = { scene, version: file, files: filesOf(e).catch(() => undefined) };
        } else if (/\.gltf$/i.test(f.path)) {
          const out = await this.store.saveFiles(baseName(f.path));
          if (!out) return false;
          e = await saveGltf(f, out.json, out.resources);
        } else {
          const blob = await this.store.save();
          if (!blob) return false;
          e = await fdb.setContent(f.id, blob, 'model/gltf-binary', 'user');
        }
      } catch (err) {
        // The editor says why, as when the scene itself cannot be made a file
        this.store.error.value = { when: 'save', message: messageOf(err) };
        return false;
      }
      this.at = e.current.at;
      this.saved.value = scene;
      this.tookBack = tookBack;
      this.tell();
      this.picture();
      return true;
    });
  }

  /** What is not saved goes: the scene is as the file has it (one step of undo, which brings it back) */
  discard(): void {
    const saved = this.saved.peek();
    if (saved && this.unsaved.peek()) this.store.goBackTo(saved);
  }

  /**
   * Keeps for the next message what the user changed and saved since the scene the model last knew, and what is selected
   * (worked out then): none once a version the editor did not write came since (a model's, written with the editor closed)
   */
  tell(): void {
    const { since, store, tookBack } = this;
    const now = this.saved.peek();
    const f = catalogFile(this.id);
    if (!f || !since || !now || since === now) return setSceneNote(this.id, null);
    const selected = store.selection.peek().ids;
    setSceneNote(this.id, { path: f.path, note: (name) => (catalogFile(this.id)?.current.at === this.at ? changesNote(name, since, now, selected, tookBack) : '') });
  }

  /** A message was sent: the scene the model knows from then is the saved one */
  sent(): void {
    this.store.endTurn();
    this.since = this.saved.peek();
    this.tell();
  }

  /** The editor closes; what is not saved stays here for as long as the page does */
  close(): void {
    this.store.commit();
    this.store.select(null);
    this.tell();
  }

  /** Each version read or written keeps a picture of it, so a card showing it has one */
  private picture(): void {
    clearTimeout(this.resting);
    this.resting = setTimeout(() => void keepPicture(this.id).catch(() => {}), PICTURE_AFTER);
  }
}

/** The files edited since the last message sent, the one edited last, and those with something unsaved */
const sessions = new Map<string, SceneSession>();

export function sceneSession(id: string): SceneSession {
  const s = sessions.get(id) ?? new SceneSession(id);
  // The last in the map is the one edited last
  sessions.delete(id);
  sessions.set(id, s);
  return s;
}

/** Whether a file still there has changes not saved, on screen or not */
export const anyUnsaved = (): boolean => [...sessions].some(([id, s]) => s.unsaved.peek() && !!catalogFile(id));

/** A file that could not be read: opened again, it is read anew */
export const dropSession = (id: string) => sessions.delete(id);

sends.subscribe(() => {
  const last = [...sessions.keys()].at(-1);
  for (const [id, s] of sessions) {
    s.sent();
    if ((id !== last && !s.unsaved.peek()) || !catalogFile(id)) sessions.delete(id);
  }
});
