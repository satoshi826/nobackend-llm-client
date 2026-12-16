// The editor's state: the scene (with its undo history), the assets its objects come from, what is selected, and
// the three.js graph that follows the scene. Every edit goes through update(), from the panels and the view alike.
import { computed, signal } from '@preact/signals';
import { Box3, Vector3 } from 'three';
import { readModel, writeScene, makeShape, type PickedFile, type ReadModel } from '../../lib/scene/gltf';
import { record, redo, settle, startHistory, undo, type History } from '../../lib/scene/history';
import { EMPTY_SCENE, materialsUnder, withoutObject, type CameraState, type SceneState, type Vec3 } from '../../lib/scene/model';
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
  return { position, target: centre, fovY, fStop: 0, focusDistance: distance };
}

const picked = async (files: readonly File[]): Promise<PickedFile[]> => Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));

export class EditorStore {
  readonly history = signal<History<SceneState>>(startHistory(EMPTY_SCENE));
  readonly scene = computed(() => this.history.value.present);
  readonly selected = signal<string | null>(null);
  /** The material shown in the material panel, among the selected object's */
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
  readonly models = new Models();
  private readonly assets = new Map<string, Uint8Array>();
  private nextAsset = 1;

  constructor() {
    // A drag of a slider or a field is one step of undo: it ends when the pointer or the key is let go
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerup', () => this.settle(), true);
      window.addEventListener('keyup', () => this.settle(), true);
    }
  }

  get state(): SceneState {
    return this.history.value.present;
  }

  /** An edit; edits with the same key one after another are one step of undo */
  update(change: (s: SceneState) => SceneState, key: string | null = null): void {
    const next = change(this.state);
    if (next === this.state) return;
    this.models.sync(next);
    this.history.value = record(this.history.value, next, key);
  }

  settle(): void {
    if (this.history.value.key !== null) this.history.value = settle(this.history.value);
  }

  undo(): void {
    this.history.value = undo(this.history.value);
    this.models.sync(this.state);
    this.keepSelection();
  }

  redo(): void {
    this.history.value = redo(this.history.value);
    this.models.sync(this.state);
    this.keepSelection();
  }

  select(id: string | null): void {
    this.selected.value = id;
    this.material.value = id ? (materialsUnder(this.state, id)[0] ?? null) : null;
  }

  /** A new scene from a model file (and what it names), or from a scene this editor saved */
  async open(files: readonly File[]): Promise<void> {
    await this.loading(async () => {
      const asset = `a${this.nextAsset++}`;
      const model = await readModel(await picked(files), asset);
      await this.models.add(asset, model.asset);
      this.assets.set(asset, model.asset);
      const { settings } = model;
      const camera = settings.camera ?? this.frameModel(model);
      this.images.value.forEach((image) => image.texture.dispose());
      this.images.value = new Map();
      const next: SceneState = { ...EMPTY_SCENE, ...settings, camera, assets: [asset], objects: model.objects, roots: model.roots, materials: model.materials };
      this.models.sync(next);
      this.history.value = startHistory(next);
      this.view.value = camera;
      this.fileName.value = (files.find((f) => /\.gl(b|tf)$/i.test(f.name))?.name ?? 'scene.glb').replace(/\.gltf$/i, '.glb');
      this.select(null);
    });
  }

  /** A model added to the scene beside what is there (its file's camera, sun and settings are not taken) */
  async add(files: readonly File[]): Promise<void> {
    await this.loading(async () => {
      const asset = `a${this.nextAsset++}`;
      await this.place(asset, await readModel(await picked(files), asset));
    });
  }

  /** A simple shape added to the scene, sized to it: a floor under it, or a box or ball beside its middle */
  async addShape(kind: Shape): Promise<void> {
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
    await this.models.add(asset, model.asset);
    this.assets.set(asset, model.asset);
    const empty = this.state.roots.length === 0;
    this.update((s) => ({
      ...s,
      assets: [...s.assets, asset],
      objects: { ...s.objects, ...model.objects },
      roots: [...s.roots, ...model.roots],
      materials: { ...s.materials, ...model.materials },
      // The first thing in an empty scene is framed
      camera: empty ? this.frameModel(model) : s.camera
    }));
    if (empty) this.view.value = this.state.camera;
    this.select(model.roots[0] ?? null);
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
    const id = this.selected.value;
    const object = id ? this.models.object(id) : undefined;
    const box = (object && this.models.bounds(object)) ?? this.models.bounds();
    if (!box) return;
    const from = this.eye();
    const centre = box.getCenter(new Vector3());
    const radius = Math.max(box.min.distanceTo(box.max) / 2, 1e-3);
    const distance = (radius / Math.sin((from.fovY * Math.PI) / 360)) * 1.2;
    const back = new Vector3(...from.position).sub(new Vector3(...from.target)).normalize();
    const position = centre.clone().addScaledVector(back, distance);
    this.orbit([position.x, position.y, position.z], [centre.x, centre.y, centre.z]);
    this.settle();
  }

  /** The object set down so that its lowest point is on the floor (y = 0), moved straight down in the world */
  dropToFloor(id: string): void {
    const o = this.models.object(id);
    const box = o && this.models.bounds(o);
    const object = this.state.objects[id];
    if (!o || !box || !object) return;
    // The drop in the world, as a move of the object's own translation (in its parent's terms)
    const at = o.getWorldPosition(new Vector3());
    const from = o.parent ? o.parent.worldToLocal(at.clone()) : at.clone();
    const to = o.parent ? o.parent.worldToLocal(at.clone().setY(at.y - box.min.y)) : at.clone().setY(at.y - box.min.y);
    const [x, y, z] = object.translation;
    const translation: Vec3 = [x + to.x - from.x, y + to.y - from.y, z + to.z - from.z];
    this.update((s) => ({ ...s, objects: { ...s.objects, [id]: { ...object, translation } } }));
  }

  /** A press on the view sets the focus while on; blur is turned on with it, as a focus means nothing without */
  pickFocus(on: boolean): void {
    if (on && this.state.camera.fStop === 0) this.update((s) => ({ ...s, camera: { ...s.camera, fStop: 2.8 } }));
    this.pickingFocus.value = on;
  }

  /** The shot's focus on the point it looks at */
  focusOnTarget(): void {
    const { position, target } = this.state.camera;
    const distance = Math.hypot(...position.map((p, i) => p - (target[i] ?? 0)));
    this.update((s) => ({ ...s, camera: { ...s.camera, focusDistance: Math.max(distance, 1e-3) } }));
  }

  remove(id: string): void {
    this.update((s) => withoutObject(s, id));
    if (this.selected.value === id) this.select(null);
  }

  /** The scene as one GLB file; nothing if it could not be written (the error says why) */
  async save(): Promise<Blob | undefined> {
    return this.loading(async () => {
      const bytes = await writeScene(this.state, this.assets);
      return new Blob([bytes.slice().buffer], { type: 'model/gltf-binary' });
    }, 'save');
  }

  async loadEnvironment(file: File): Promise<void> {
    await this.loading(async () => {
      const image = readHdr(file.name, new Uint8Array(await file.arrayBuffer()));
      const images = new Map(this.images.value);
      images.get(file.name)?.texture.dispose();
      this.images.value = images.set(file.name, image);
      this.update((s) => ({ ...s, environment: { ...s.environment, type: 'image', image: file.name } }));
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

  /** After undo or redo, the selection is kept only while its object is still in the scene */
  private keepSelection(): void {
    const id = this.selected.value;
    if (id && !this.models.object(id)?.visible) this.select(null);
  }
}
