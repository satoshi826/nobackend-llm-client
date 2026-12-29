// The editor's state: the scene and what is selected (with their undo history), the assets its objects come from,
// and the three.js graph that follows the scene. Every edit goes through update(), from the panels and the view alike;
// a change of selection is no step of its own, but undo brings back the selection each step was made with.
//
// What is stored (`base`, which undo and saving take) and what is shown differ once the scene is animated: everything
// that draws or shows values reads the scene posed at the current time (`scene`, `state`), and an edit made to that
// is put back into the stored scene as keys where the values are animated (lib/scene/animation.ts, loaded with the
// first scene that has animation, or when the animation mode opens).
import { computed, signal, type ReadonlySignal } from '@preact/signals';
import { Box3, Vector3 } from 'three';
import { withMore } from '../../lib/scene/clips';
import { readModel, writeChanges, writeScene, writeSceneFiles, makeShape, type PickedFile, type ReadModel } from '../../lib/scene/gltf';
import { focusedOn } from '../../lib/scene/three-values';
import { cancel, commit, record, redo, replace, startHistory, undo, type History } from '../../lib/scene/history';
import { EMPTY_SCENE, materialsUnder, reachable, withoutObject, type CameraState, type SceneState, type Vec3 } from '../../lib/scene/model';
import { mergeScenes, sameObjects, withDeclined, type Declined } from '../../lib/scene/merge';
import { NOTHING, only, within, type Selection } from '../../lib/scene/selection';
import { changedThings, changesLeft, marksOf, nextTurn, takeBack, type Turn } from '../../lib/scene/turn';
import { readHdr, type EnvironmentImage } from './three/environment';
import { Models } from './three/models';

export type Shape = 'plane' | 'box' | 'sphere';

/** Where the view looks from: the user's own, apart from the shot's camera */
export type ViewCamera = Pick<CameraState, 'position' | 'target' | 'fovY'>;

/** A camera that shows a ball whole, from the front right and a little above */
function framing(centre: Vec3, radius: number, fovY: number): CameraState {
  const distance = (radius / Math.sin((fovY * Math.PI) / 360)) * 1.2;
  const a = (35 * Math.PI) / 180;
  const e = (20 * Math.PI) / 180;
  const position: Vec3 = [centre[0] + distance * Math.cos(e) * Math.sin(a), centre[1] + distance * Math.sin(e), centre[2] + distance * Math.cos(e) * Math.cos(a)];
  return { position, target: centre, fovY, fStop: 0, focusDistance: distance, focusOn: null };
}

/** Whether two cameras stand at one place and look one way, however far */
function sameView(a: CameraState, b: CameraState): boolean {
  const way = ({ position, target }: CameraState) => {
    const d = target.map((x, i) => x - (position[i] ?? 0));
    return [...position, ...d.map((x) => x / Math.hypot(...d))];
  };
  const of = way(b);
  return way(a).every((x, i) => Math.abs(x - (of[i] ?? 0)) < 1e-4);
}

const glbOf = (bytes: Uint8Array): Blob => new Blob([bytes.slice().buffer], { type: 'model/gltf-binary' });

/** What a step of undo holds */
interface Present {
  scene: SceneState;
  selection: Selection;
  /** What the model changed in its last turn, so undo and redo bring it with the scene */
  turn: Turn | null;
}

/** The model that writes the scene's file too */
export interface Writer {
  /** Whether an answer under way wrote it, and so may again */
  writing: ReadonlySignal<boolean>;
  /** Ends that answer; what it wrote stays */
  stop(): void;
}

type Animator = typeof import('../../lib/scene/animation');

const picked = async (files: readonly File[]): Promise<PickedFile[]> => Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));

export class EditorStore {
  readonly writer: Writer | undefined;
  readonly history = signal<History<Present>>(startHistory({ scene: EMPTY_SCENE, selection: NOTHING, turn: null }));
  /** A number is being typed in a field (the workspace says so) */
  readonly typing = signal(false);
  /** Whether an edit is under way (a drag, a number typed), which a change from elsewhere waits for */
  readonly editing = computed(() => this.typing.value || this.history.value.step !== null);
  /** Whether the scene takes no edits: the model works on it. An edit already under way is let end first */
  readonly locked = computed(() => !!this.writer?.writing.value && !this.editing.value);
  /** An edit was tried while locked, and the user is told so (the workspace, where they tried) */
  readonly tried = signal(false);
  /** The scene as stored: what undo steps through and what is saved */
  readonly base = computed(() => this.history.value.present.scene);
  /** Where the animation is, in seconds (not part of the scene, nor of undo) */
  readonly time = signal(0);
  /** A change to a value with no track makes one, keyed at the time */
  readonly autoKey = signal(false);
  private readonly animator = signal<Animator | null>(null);
  /** The scene at the time: what is drawn, shown and edited */
  readonly scene = computed(() => {
    const animator = this.animator.value;
    return animator ? animator.pose(this.base.value, this.time.value) : this.base.value;
  });
  readonly selection = computed(() => this.history.value.present.selection);
  /** The active object: what the panels show */
  readonly selected = computed(() => this.selection.value.active);
  /** The material shown in the material panel, among the active object's */
  readonly material = signal<string | null>(null);
  /** The tool of the view (core/editor.ts Tool) */
  readonly tool = signal('move');
  /**
   * The view's camera, turned freely and kept out of the scene and its undo. The shot's camera (the scene's, which
   * Render uses) moves only while the view looks through it (`through`), or by a command that sets it to the view.
   */
  readonly view = signal<ViewCamera>(EMPTY_SCENE.camera);
  readonly through = signal(false);
  /** A press on the view sets the camera's focus instead of selecting */
  readonly pickingFocus = signal(false);
  /** The file the scene was opened from or saved as, for the next save's name */
  readonly fileName = signal('scene.glb');
  readonly busy = signal(false);
  /** What failed (reading a file, or writing the scene) and the message it gave */
  readonly error = signal<{ when: 'load' | 'save'; message: string } | null>(null);
  /** The HDR pictures loaded, by file name: kept while the scene lasts, as undo may name one again */
  private readonly images = signal<ReadonlyMap<string, EnvironmentImage>>(new Map());
  /** The picture the environment names (kept while another environment is chosen), if it is loaded */
  readonly environmentImage = computed(() => {
    const { image } = this.scene.value.environment;
    return (image !== undefined && this.images.value.get(image)) || null;
  });
  /** What the model changed in its last turn, while it can be taken back */
  readonly turn = computed(() => this.history.value.present.turn);
  /** The scene between edits: during a drag, as it was before it (what is worked out from the whole scene waits for its end) */
  readonly settled = computed(() => (this.history.value.step?.before ?? this.history.value).present.scene);
  /** What of the model's last turn is still as it left it */
  readonly changed = computed(() => (this.turn.value ? changedThings(changesLeft(this.turn.value, this.settled.value)) : []));
  /** The model's changes not made because the user changed the same values */
  readonly declined = signal<readonly Declined[]>([]);
  /** Whether what the model changed is shown: in the bar and marked in the view, in the bar alone, or not (put away) */
  readonly showing = signal<'marked' | 'bar' | 'none'>('marked');
  readonly marks = computed(() => (this.turn.value && this.showing.value === 'marked' ? marksOf(this.turn.value, this.changed.value, this.settled.value) : []));
  /** The user went on (sent a message): what the model writes next is another turn */
  private turnOver = false;
  readonly models = new Models();
  private readonly assets = new Map<string, Uint8Array>();
  /** Each version of the file as it was read, by its asset: what of it the user did not change is saved as it was */
  private readonly asRead = new Map<string, SceneState>();
  private nextAsset = 1;

  constructor(writer?: Writer) {
    this.writer = writer;
    // A drag of a slider or a field is one step of undo: it ends when the pointer or the key is let go
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerup', () => this.commit(), true);
      window.addEventListener('keyup', () => this.commit(), true);
    }
  }

  /** The scene at the time */
  get state(): SceneState {
    return this.scene.value;
  }

  /** The animation code: loaded once, then the scene is shown at the time */
  async loadAnimator(): Promise<Animator> {
    const animator = this.animator.value ?? (await import('../../lib/scene/animation'));
    if (!this.animator.value) {
      this.animator.value = animator;
      this.models.sync(this.state);
    }
    return animator;
  }

  /** Whether an edit can be made now; if not, the user is told why. What every edit of the user's asks first */
  may(): boolean {
    if (this.locked.peek()) this.tried.value = true;
    return !this.locked.peek();
  }

  /**
   * An edit of the scene as it is at the time; false: not made, as the scene is locked. One with a key begins an edit
   * under way (a drag), which further edits with that key join, until commit ends it or cancel takes it back. The
   * selection keeps only the objects still in the scene.
   */
  update(change: (s: SceneState) => SceneState, key: string | null = null): boolean {
    if (!this.may()) return false;
    this.edit(change, key);
    return true;
  }

  private edit(change: (s: SceneState) => SceneState, key: string | null = null): void {
    const base = this.base.value;
    const animator = this.animator.value;
    const next = animator ? animator.edited(base, this.time.value, change, this.autoKey.value) : change(base);
    if (next === base) return;
    this.models.sync(animator ? animator.pose(next, this.time.value) : next);
    const there = new Set(reachable(next));
    this.history.value = record(this.history.value, { ...this.history.value.present, scene: next, selection: within(this.selection.value, (id) => there.has(id)) }, key);
  }

  /** The scene shown at another time (seconds, 0 or later) */
  seek(time: number): void {
    const at = Math.max(0, time);
    if (at === this.time.value) return;
    const animator = this.animator.value;
    if (animator) this.models.sync(animator.pose(this.base.value, at));
    this.time.value = at;
  }

  /** The shot's camera at the time, its focus worked out where it follows an object (through the middle of its box) */
  shot(): CameraState {
    const camera = this.state.camera;
    return focusedOn(camera, camera.focusOn === null ? undefined : this.models.object(camera.focusOn));
  }

  /** The edit under way ends, one step of undo */
  commit(): void {
    if (this.history.value.step) this.history.value = commit(this.history.value);
  }

  /** The edit under way is taken back */
  cancel(): void {
    if (!this.history.value.step) return;
    this.history.value = cancel(this.history.value);
    this.models.sync(this.state);
  }

  undo(): void {
    if (!this.may()) return;
    this.history.value = undo(this.history.value);
    this.models.sync(this.state);
  }

  redo(): void {
    if (!this.may()) return;
    this.history.value = redo(this.history.value);
    this.models.sync(this.state);
  }

  /** What is selected (objects not in the scene left out); the material panel turns to the active object's first */
  setSelection(selection: Selection): void {
    const there = new Set(reachable(this.state));
    const next = within(selection, (id) => there.has(id));
    const was = this.selected.value;
    this.history.value = replace(this.history.value, { ...this.history.value.present, selection: next });
    if (next.active !== was) this.material.value = next.active ? (materialsUnder(this.state, next.active)[0] ?? null) : null;
  }

  /** The object alone selected (null: nothing) */
  select(id: string | null): void {
    this.setSelection(only(id));
  }

  /** A new scene from a model file (and what it names), or from a scene this editor saved */
  async open(files: readonly File[]): Promise<void> {
    if (!this.may()) return;
    await this.loading(async () => {
      const asset = `a${this.nextAsset++}`;
      const model = await readModel(await picked(files), asset);
      await this.models.add(asset, model.asset, model.fixed);
      this.assets.set(asset, model.asset);
      const { settings } = model;
      if (model.animation) await this.loadAnimator();
      const camera = settings.camera ?? this.frameModel(model);
      this.images.value.forEach((image) => image.texture.dispose());
      this.images.value = new Map();
      const next: SceneState = { ...EMPTY_SCENE, ...settings, camera, assets: [asset], objects: model.objects, roots: model.roots, materials: model.materials, animation: model.animation ?? EMPTY_SCENE.animation, file: model.file };
      this.asRead.set(asset, next);
      this.time.value = 0;
      this.history.value = startHistory({ scene: next, selection: NOTHING, turn: null });
      this.models.sync(this.state);
      this.view.value = camera;
      this.fileName.value = (files.find((f) => /\.gl(b|tf)$/i.test(f.name))?.name ?? 'scene.glb').replace(/\.gltf$/i, '.glb');
      this.select(null);
    });
  }

  /** A file's scene, as a new asset beside those there (for reading a file again); camera: the one it has where the file has none */
  private async readScene(files: readonly File[], camera: CameraState): Promise<SceneState> {
    const asset = `a${this.nextAsset++}`;
    const model = await readModel(await picked(files), asset);
    await this.models.add(asset, model.asset, model.fixed);
    this.assets.set(asset, model.asset);
    if (model.animation) await this.loadAnimator();
    const { settings } = model;
    const scene: SceneState = {
      ...EMPTY_SCENE,
      ...settings,
      // What it follows is an object of the scene it comes from
      camera: settings.camera ? { ...settings.camera, ...(!model.aimed && sameView(settings.camera, camera) && { target: camera.target, focusDistance: camera.focusDistance }) } : { ...camera, focusOn: null },
      assets: [asset],
      objects: model.objects,
      roots: model.roots,
      materials: model.materials,
      animation: model.animation ?? EMPTY_SCENE.animation,
      file: model.file
    };
    this.asRead.set(asset, scene);
    return scene;
  }

  /** The file's version the scene comes from, as it was read (EMPTY_SCENE: it comes from none) */
  private get read(): SceneState {
    return this.base.value.assets.flatMap((a) => this.asRead.get(a) ?? [])[0] ?? EMPTY_SCENE;
  }

  /** A new scene as one step of undo, the selection kept on the same objects (by their names) */
  private take(next: SceneState, turn: Turn | null): void {
    const from = this.base.value;
    const { ids, active } = this.selection.value;
    const kept = sameObjects(from, next, ids);
    const keptActive = active === null ? [] : sameObjects(from, next, [active]);
    this.history.value = record(this.history.value, { scene: next, selection: { ids: kept, active: keptActive[0] ?? kept[0] ?? null }, turn }, null);
    this.models.sync(this.state);
  }

  /**
   * The scene written to its file elsewhere, with what the user changed since `since` (the scene the model last knew)
   * put back in (lib/scene/merge.ts), as one step of undo; the changes declined because the user changed the same
   * values are kept in `declined`. byModel: a model wrote it, so it is told as what the model changed in this turn.
   * Gives the scene as read; nothing if the file could not be read. written: a scene of the user's saved before, and the
   * file it was saved to where that says it otherwise (a .blend: a color becomes a part of a picture), so that this is
   * not taken for a change; that file's scene is given too
   */
  async merge(files: readonly File[], since: SceneState, byModel: boolean, written?: { scene: SceneState; files: readonly File[] }): Promise<{ theirs: SceneState; written?: SceneState } | undefined> {
    return this.loading(async () => {
      const theirs = await this.readScene(files, since.camera);
      const same = written && { from: written.scene, to: await this.readScene(written.files, since.camera) };
      const said = (scene: SceneState) => (same ? mergeScenes(same.from, scene, same.to).scene : scene);
      const ours = said(this.base.value);
      const { scene, declined } = mergeScenes(said(since), ours, theirs);
      this.take(scene, byModel ? nextTurn(this.turnOver ? null : this.turn.value, ours, scene, (a, b) => this.models.reshaped(a, b)) : null);
      this.turnOver = false;
      this.declined.value = declined;
      this.showing.value = 'marked';
      return { theirs, ...(same && { written: same.to }) };
    });
  }

  /** The model's declined changes made after all, one step of undo */
  takeDeclined(): void {
    if (!this.may()) return;
    const declined = this.declined.value;
    this.declined.value = [];
    this.update((s) => withDeclined(s, declined));
  }

  /** What the model changed in its last turn taken back as one step of undo; what the user changed since stays */
  takeBack(): void {
    const turn = this.turn.value;
    if (!turn || turn.takenBack || !this.may()) return;
    const back = takeBack(turn, this.base.value);
    this.declined.value = [];
    this.take(back.takenBack.scene, back);
  }

  /** A scene from before put back, one step of undo */
  goBackTo(scene: SceneState): void {
    this.declined.value = [];
    const turn = this.turn.value;
    this.take(scene, turn && { without: turn.without, after: turn.after, changes: turn.changes });
  }

  /** The user sent a message: the marks go (the bar stays until the next change), and one taken back is told and over */
  endTurn(): void {
    this.turnOver = true;
    if (this.showing.value === 'marked') this.showing.value = 'bar';
    if (this.turn.value?.takenBack) this.history.value = replace(this.history.value, { ...this.history.value.present, turn: null });
  }

  /** A model added to the scene beside what is there (its file's camera, sun and settings are not taken) */
  async add(files: readonly File[]): Promise<void> {
    if (!this.may()) return;
    await this.loading(async () => {
      const asset = `a${this.nextAsset++}`;
      await this.place(asset, await readModel(await picked(files), asset));
    });
  }

  /** A simple shape added to the scene, sized to it: a floor under it, or a box or ball beside its middle */
  async addShape(kind: Shape): Promise<void> {
    if (!this.may()) return;
    await this.loading(async () => {
      const asset = `a${this.nextAsset++}`;
      const model = await readModel([{ name: `${kind}.glb`, bytes: await makeShape(kind) }], asset);
      // Sized to the scene (a shape is 1 m across, about its middle), standing on the floor (y = 0)
      const { radius } = this.models.extent();
      const empty = this.state.roots.length === 0;
      const size = empty ? 1 : kind === 'plane' ? radius * 6 : radius * 0.5;
      const at: Vec3 = empty ? [0, kind === 'plane' ? 0 : 0.5, 0] : kind === 'plane' ? [this.eye().target[0], 0, this.eye().target[2]] : this.spot(size);
      const sized = Object.fromEntries(Object.entries(model.objects).map(([id, o]) => [id, model.roots.includes(id) ? { ...o, translation: at, scale: [size, size, size] as const } : o]));
      await this.place(asset, { ...model, objects: sized });
    });
  }

  /** The camera the view shows now */
  private eye(): ViewCamera {
    return this.through.value ? this.state.camera : this.view.value;
  }

  /** Where a new object of this size goes: where the view looks, moved to its right until it meets nothing there (floors aside) */
  private spot(size: number): Vec3 {
    const { position, target } = this.eye();
    const right = new Vector3(position[2] - target[2], 0, target[0] - position[0]).normalize();
    const others = this.state.roots.flatMap((id) => {
      const o = this.models.object(id);
      const box = o && this.models.bounds(o);
      return box && box.max.y - box.min.y > size * 0.05 ? [box] : [];
    });
    const at = new Vector3(target[0], size / 2, target[2]);
    const half = new Vector3(size / 2, size / 2, size / 2);
    for (let i = 0; i < 20 && others.some((b) => b.intersectsBox(new Box3(at.clone().sub(half), at.clone().add(half)))); i++) at.addScaledVector(right, size * 1.25);
    return [at.x, at.y, at.z];
  }

  private async place(asset: string, model: ReadModel): Promise<void> {
    if (model.animation) await this.loadAnimator();
    // Its camera and sun are not taken, nor what is fixed to them
    const roots = model.roots.filter((id) => model.objects[id]?.fixedTo === null);
    // Its clips join the scene's, with what they do to its objects and materials
    const clips = (model.animation?.clips ?? []).flatMap((c) => {
      const tracks = c.tracks.filter((t) => 'object' in t.target || 'material' in t.target);
      return tracks.length > 0 || c.others.length > 0 ? [{ ...c, tracks }] : [];
    });
    await this.models.add(asset, model.asset);
    this.assets.set(asset, model.asset);
    const empty = this.state.roots.length === 0;
    // Asked for before it was read: it is made, also if the scene was locked meanwhile
    this.edit((s) => ({
      ...s,
      assets: [...s.assets, asset],
      objects: { ...s.objects, ...model.objects },
      roots: [...s.roots, ...roots],
      materials: { ...s.materials, ...model.materials },
      animation: clips.length > 0 ? withMore(s.animation, clips) : s.animation,
      // The first thing in an empty scene is framed
      camera: empty ? this.frameModel(model) : s.camera
    }));
    if (empty) this.view.value = this.state.camera;
    this.select(roots[0] ?? null);
  }

  private frameModel(model: ReadModel): CameraState {
    const b = model.bounds;
    if (!b) return EMPTY_SCENE.camera;
    const centre: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
    const radius = Math.max(Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2, 1e-3);
    return framing(centre, radius, EMPTY_SCENE.camera.fovY);
  }

  /** The view turned or moved: the shot's camera while the view looks through it, else the view's own */
  orbit(position: Vec3, target: Vec3): void {
    if (this.through.value) this.update((s) => ({ ...s, camera: { ...s.camera, position, target } }), 'camera:orbit');
    else this.view.value = { ...this.view.value, position, target };
  }

  /** Looks through the shot's camera, or leaves it where the view was (so the view does not jump) */
  lookThrough(on: boolean): void {
    if (!on && this.through.value) this.view.value = this.state.camera;
    this.through.value = on;
  }

  /** The shot's camera set where the view is, focused on what the view looks at */
  shotToView(): void {
    const { position, target, fovY } = this.view.value;
    const distance = Math.hypot(...position.map((p, i) => p - (target[i] ?? 0)));
    this.update((s) => ({ ...s, camera: { ...s.camera, position, target, fovY, focusDistance: Math.max(distance, 1e-3) } }));
  }

  /** The view (the shot's camera while looking through it) turned to show the selection, or everything, whole */
  frameSelection(): void {
    const boxes = this.selection.value.ids.flatMap((id) => {
      const o = this.models.object(id);
      const b = o && this.models.bounds(o);
      return b ? [b] : [];
    });
    const box = boxes.reduce<Box3 | null>((all, b) => (all ? all.union(b) : b.clone()), null) ?? this.models.bounds();
    if (!box) return;
    const from = this.eye();
    const centre = box.getCenter(new Vector3());
    const radius = Math.max(box.min.distanceTo(box.max) / 2, 1e-3);
    const distance = (radius / Math.sin((from.fovY * Math.PI) / 360)) * 1.2;
    const back = new Vector3(...from.position).sub(new Vector3(...from.target)).normalize();
    const position = centre.clone().addScaledVector(back, distance);
    this.orbit([position.x, position.y, position.z], [centre.x, centre.y, centre.z]);
    this.commit();
  }

  /** The objects set down so that each one's lowest point is on the floor (y = 0), moved straight down in the world; one step */
  dropToFloor(ids: readonly string[]): void {
    const moved = ids.flatMap((id) => {
      const o = this.models.object(id);
      const box = o && this.models.bounds(o);
      const object = this.state.objects[id];
      if (!o || !box || !object) return [];
      // The drop in the world, as a move of the object's own translation (in its parent's terms)
      const at = o.getWorldPosition(new Vector3());
      const from = o.parent ? o.parent.worldToLocal(at.clone()) : at.clone();
      const to = o.parent ? o.parent.worldToLocal(at.clone().setY(at.y - box.min.y)) : at.clone().setY(at.y - box.min.y);
      const [x, y, z] = object.translation;
      const translation: Vec3 = [x + to.x - from.x, y + to.y - from.y, z + to.z - from.z];
      return [[id, { ...object, translation }] as const];
    });
    if (moved.length > 0) this.update((s) => ({ ...s, objects: { ...s.objects, ...Object.fromEntries(moved) } }));
  }

  /** A press on the view sets the focus while on; blur is turned on with it, as a focus means nothing without */
  pickFocus(on: boolean): void {
    if (on && !this.may()) return;
    if (on && this.state.camera.fStop === 0) this.update((s) => ({ ...s, camera: { ...s.camera, fStop: 2.8 } }));
    this.pickingFocus.value = on;
  }

  /** The shot's focus on the point it looks at, there to stay */
  focusOnTarget(): void {
    const { position, target } = this.state.camera;
    const distance = Math.hypot(...position.map((p, i) => p - (target[i] ?? 0)));
    this.update((s) => ({ ...s, camera: { ...s.camera, focusDistance: Math.max(distance, 1e-3), focusOn: null } }));
  }

  /**
   * The shot's focus following an object (null: staying where it is now). Its distance stays what it is now, so that
   * letting go of the object does not move the focus.
   */
  focusOn(id: string | null): void {
    const { focusDistance } = this.shot();
    this.update((s) => ({ ...s, camera: { ...s.camera, focusOn: id, focusDistance } }));
  }

  /** The objects deleted, one step (they leave the selection with it) */
  remove(ids: readonly string[]): void {
    this.update((s) => ids.reduce(withoutObject, s));
  }

  /** The scene as one GLB file; nothing if it could not be written (the error says why) */
  async save(): Promise<Blob | undefined> {
    return this.loading(async () => {
      const bytes = await writeScene(this.base.value, this.assets, this.read);
      return new Blob([bytes.slice().buffer], { type: 'model/gltf-binary' });
    }, 'save');
  }

  /**
   * What was changed since the scene's file was read, for a file written elsewhere (writeChanges); asset: the version
   * of the file it was read from, by its asset, which after an undo may be one before the last
   */
  async saveChanges(): Promise<{ asset: string; was: Blob; now: Blob } | undefined> {
    return this.loading(async () => {
      const { read } = this;
      const { was, now } = await writeChanges(this.base.value, this.assets, read);
      return { asset: read.assets[0] ?? '', was: glbOf(was), now: glbOf(now) };
    }, 'save');
  }

  /**
   * The scene as save() gives it, for a video of the clip shown: that clip alone (or all, shown as one), as a clip
   * without a name cannot be asked for, and always with the shot's camera, which a file that says none is not given
   * while it is as the editor read it (no lens has the angle it is compared with here)
   */
  async saveClip(): Promise<Blob | undefined> {
    const scene = this.base.value;
    const { animation } = scene;
    return this.loading(async () => {
      const bytes = await writeScene({ ...scene, animation: { ...animation, clips: animation.active === 'all' ? animation.clips : animation.clips.slice(animation.active, animation.active + 1) } }, this.assets, { ...this.read, camera: { ...this.read.camera, fovY: 0 } });
      return new Blob([bytes.slice().buffer], { type: 'model/gltf-binary' });
    }, 'save');
  }

  /** The scene as a .gltf named `name` and the files it names beside it (writeSceneFiles); nothing if it could not be written */
  async saveFiles(name: string): Promise<{ json: string; resources: Record<string, Uint8Array> } | undefined> {
    return this.loading(() => writeSceneFiles(this.base.value, this.assets, this.read, name), 'save');
  }

  async loadEnvironment(file: File): Promise<void> {
    if (!this.may()) return;
    await this.loading(async () => {
      const image = readHdr(file.name, new Uint8Array(await file.arrayBuffer()));
      const images = new Map(this.images.value);
      images.get(file.name)?.texture.dispose();
      this.images.value = images.set(file.name, image);
      this.edit((s) => ({ ...s, environment: { ...s.environment, type: 'image', image: file.name } }));
    });
  }

  private async loading<T>(work: () => Promise<T>, when: 'load' | 'save' = 'load'): Promise<T | undefined> {
    this.busy.value = true;
    this.error.value = null;
    try {
      return await work();
    } catch (e) {
      this.error.value = { when, message: e instanceof Error ? e.message : String(e) };
      return undefined;
    } finally {
      this.busy.value = false;
    }
  }

}
