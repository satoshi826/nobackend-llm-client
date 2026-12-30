// The scene's objects as a three.js object graph: what every way of drawing reads (the preview draws it, the path
// tracer's extractScene reads it), never a renderer itself. Each asset's GLB is parsed once; after that the graph
// follows the SceneState (sync): where each object is, whether it is in the scene, its light, its mesh as its morph
// targets and skeleton pose it, and its materials' values; and what hangs under the file's own camera and sun.
import {
  Box3,
  BufferGeometry,
  Group,
  InstancedMesh,
  Light,
  Line,
  LineBasicMaterial,
  Material,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  Points,
  PointsMaterial,
  Quaternion,
  Scene,
  SkinnedMesh,
  Texture,
  TextureLoader,
  Vector3,
  type Object3D
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { joinerOf } from '../../../../sandbox/joined.js';
import type { SceneState, Vec3 } from '../../../lib/scene/model';
import { assetOf, reachable, sunDirection } from '../../../lib/scene/model';
import { fieldsOf, listOf } from '../../../lib/parse';
import { applyMaterial, applyObject, applyPlain, boundsOf, isShape, mainSceneAlone, MAPS, placeCamera, toPhysical, turnTo, unlit } from '../../../lib/scene/three-values';
import { sameShape, shapeOf, type Shape } from './shape';

/**
 * GLTFLoader, loading the pictures a GLB holds as an image element does: it makes a blob: URL of each and would fetch
 * it for an ImageBitmap, which the app's CSP refuses
 */
const gltfLoader = () =>
  new GLTFLoader().register(mainSceneAlone).register((parser) => {
    parser.textureLoader = new TextureLoader(parser.options.manager);
    return { name: 'the-editor' };
  });

const isGeometry = (x: unknown): x is BufferGeometry => x instanceof BufferGeometry;

/** A mesh's materials as the file has them; the mesh wears each, or its unlit stand-in */
interface Dressed {
  materials: MeshPhysicalMaterial[];
  wear: (materials: Material[]) => void;
}

export class Models {
  /** Every asset's objects; its own transform stays the identity, so its children's world matrices are the scene's */
  readonly root = new Group();
  /**
   * What a view draws: the root, with what draws many alike of its meshes at once. A Scene (inside a drawer's own,
   * where its background and environment are not read) so that a view can draw it alone with one material for all, as
   * the overlay draws its depth.
   */
  readonly drawn = new Scene();
  private readonly joined = joinerOf(this.root);
  private readonly objects = new Map<string, Object3D>();
  private readonly ids = new WeakMap<Object3D, string>();
  private readonly materials = new Map<string, MeshPhysicalMaterial[]>();
  /** What points and lines wear instead of a material (GLTFLoader's), by the material it stands for */
  private readonly plain = new Map<string, Set<PointsMaterial | LineBasicMaterial>>();
  private readonly shapes = new Map<string, Shape | null>();
  private readonly dressed: Dressed[] = [];
  private readonly skinned: Object3D[] = [];
  /** Each file's own camera and sun: what stands or hangs there is in the scene, and is no object */
  private readonly fixed = new Map<string, { camera?: Object3D; sun?: Object3D }>();
  private last: SceneState | null = null;
  /** Bumped whenever what the graph shows changes, for views that redraw on change */
  version = 0;

  constructor() {
    this.root.name = 'Scene objects';
    this.drawn.add(this.root, this.joined.group);
  }

  /** Parses an asset's GLB and adds its objects (hidden until a sync says they are in the scene). fixed: the ids of its camera's and its sun's nodes */
  async add(asset: string, bytes: Uint8Array, fixed: { camera?: string; sun?: string } = {}): Promise<void> {
    // The loader changes none of what it is given: no copy where the bytes are all of their buffer
    const { buffer } = bytes;
    const gltf = await gltfLoader().parseAsync(buffer instanceof ArrayBuffer && buffer.byteLength === bytes.byteLength ? buffer : bytes.slice().buffer, '');
    const { associations } = gltf.parser;
    const json: unknown = gltf.parser.json;
    const { meshes } = fieldsOf(json);
    const physical = new Map<Material, MeshPhysicalMaterial>();
    gltf.scene.traverse((o) => {
      const node = associations.get(o)?.nodes;
      if (node !== undefined && !this.ids.has(o)) {
        const id = `${asset}/n${node}`;
        this.objects.set(id, o);
        this.ids.set(o, id);
        o.visible = false;
      }
      const worn: unknown = o instanceof Points || o instanceof Line ? o.material : null;
      if (worn instanceof PointsMaterial || worn instanceof LineBasicMaterial) {
        const at = associations.get(o);
        const index = fieldsOf(listOf(fieldsOf(listOf(meshes)[at?.meshes ?? -1]).primitives)[at?.primitives ?? 0]).material;
        if (typeof index === 'number') this.plain.set(`${asset}/m${index}`, (this.plain.get(`${asset}/m${index}`) ?? new Set()).add(worn));
      }
      if (!(o instanceof Mesh)) return;
      // Its sphere is of the pose it was made in: a skeleton moves it out of there
      if (o instanceof SkinnedMesh) {
        o.frustumCulled = false;
        this.skinned.push(o);
      }
      const material: unknown = o.material;
      const list = (Array.isArray(material) ? material : [material]).filter((m): m is Material => m instanceof Material);
      const made = list.map((m) => {
        const index = associations.get(m)?.materials;
        const p = physical.get(m) ?? toPhysical(m);
        physical.set(m, p);
        if (index !== undefined) {
          const id = `${asset}/m${index}`;
          const known = this.materials.get(id) ?? [];
          if (!known.includes(p)) this.materials.set(id, [...known, p]);
        }
        return p;
      });
      if (made[0]) {
        o.material = Array.isArray(material) ? made : made[0];
        this.dressed.push({ materials: made, wear: (worn) => (o.material = Array.isArray(material) ? worn : worn[0]) });
      }
    });
    const [camera, sun] = [this.objects.get(fixed.camera ?? ''), this.objects.get(fixed.sun ?? '')];
    this.fixed.set(asset, { ...(camera ? { camera } : {}), ...(sun ? { sun } : {}) });
    this.root.add(gltf.scene);
    this.last = null;
    this.version++;
  }

  /** Makes the graph show the state; cheap when little changed (objects and materials compared by identity) */
  sync(state: SceneState): void {
    const before = this.last;
    if (state === before) return;
    if (!before || before.roots !== state.roots || before.objects !== state.objects) {
      const shown = new Set(reachable(state));
      for (const [id, o] of this.objects) {
        const object = state.objects[id];
        o.visible = shown.has(id) && object?.visible !== false;
        if (!object || object === before?.objects[id]) continue;
        applyObject(o, this.partsOf(o), object);
      }
    }
    if (!before || before.roots !== state.roots || before.objects !== state.objects || before.camera !== state.camera || before.sun !== state.sun) this.syncFixed(state);
    if (!before || before.materials !== state.materials) {
      const anisotropic = new Set<unknown>();
      for (const id of new Set([...this.materials.keys(), ...this.plain.keys()])) {
        const list = this.materials.get(id) ?? [];
        const values = state.materials[id];
        if (!values || values === before?.materials[id]) continue;
        list.forEach((m) => applyMaterial(m, values));
        this.plain.get(id)?.forEach((m) => applyPlain(m, values));
        if (values.anisotropy > 0) list.forEach((m) => anisotropic.add(m));
      }
      for (const { materials, wear } of this.dressed) wear(materials.map((m) => unlit.get(m) ?? m));
      // Without tangents three.js turns a grain by each face's slope, which bands a curved surface; they are made
      // once, for the meshes that need them
      if (anisotropic.size > 0)
        this.root.traverse((o) => {
          const geometry: unknown = o instanceof Mesh ? o.geometry : null;
          const used: unknown = o instanceof Mesh ? o.material : null;
          if (!(geometry instanceof BufferGeometry) || !(Array.isArray(used) ? used : [used]).some((m) => anisotropic.has(m))) return;
          if (geometry.index && geometry.hasAttribute('normal') && geometry.hasAttribute('uv') && !geometry.hasAttribute('tangent')) geometry.computeTangents();
        });
    }
    this.root.updateMatrixWorld(true);
    this.joined.update();
    // A skinned mesh keeps the boxes of the pose they were asked for in
    for (const mesh of this.skinned) {
      Reflect.set(mesh, 'boundingBox', null);
      Reflect.set(mesh, 'boundingSphere', null);
    }
    this.last = state;
    this.version++;
  }

  /** What an object is made of itself: the three.js objects under its node that are no node of their own */
  private partsOf(o: Object3D): Object3D[] {
    return [o, ...o.children.filter((c) => !this.ids.has(c)).flatMap((c) => this.partsOf(c))];
  }

  /** The file's camera and sun where the scene has them, which move what is fixed to them; the sun's own light is the drawer's */
  private syncFixed(state: SceneState): void {
    for (const [asset, { camera, sun }] of this.fixed) {
      // An object may be of another version of the file than the scene is
      const there = asset === state.assets[0] || state.roots.some((id) => state.objects[id]?.fixedTo && assetOf(id) === asset);
      for (const top of [camera, sun]) if (top) this.partsOf(top).forEach((o) => (o.visible = there));
      if (!there) continue;
      if (sun) {
        for (const part of this.partsOf(sun)) if (part instanceof Light) part.intensity = 0;
        turnTo(sun, new Vector3(...sunDirection(state.sun)));
      }
      if (camera) placeCamera(camera, state.camera);
    }
  }

  /** The picture of one of a material's textures, by the file's name for it, where three.js has it */
  picture(material: string, slot: string): CanvasImageSource | undefined {
    const key = MAPS[slot];
    const texture: unknown = key && this.materials.get(material)?.[0]?.[key];
    const image: unknown = texture instanceof Texture ? texture.image : undefined;
    return image instanceof HTMLImageElement ? image : undefined;
  }

  object(id: string): Object3D | undefined {
    return this.objects.get(id);
  }

  /** The id of the object a three.js object belongs to: itself, or the nearest one above it that has an id */
  idOf(o: Object3D | null): string | undefined {
    for (let at = o; at; at = at.parent) {
      const id = this.ids.get(at);
      if (id) return id;
    }
    return undefined;
  }

  /** The box of what is in the scene, in world space; null when nothing with a size is */
  bounds(of: Object3D = this.root): Box3 | null {
    return boundsOf(of);
  }

  /** An object's own surfaces (not those of the objects under it), each with where it is in the object */
  private surfacesOf(id: string): { geometry: BufferGeometry; at: Matrix4 }[] {
    const out: { geometry: BufferGeometry; at: Matrix4 }[] = [];
    const visit = (o: Object3D, at: Matrix4) => {
      const geometry: unknown = isShape(o) ? o.geometry : null;
      if (isGeometry(geometry)) out.push({ geometry, at });
      for (const c of o.children) if (!this.ids.has(c)) visit(c, new Matrix4().multiplyMatrices(at, c.matrix));
    };
    const object = this.objects.get(id);
    if (object) visit(object, new Matrix4());
    return out;
  }

  /** The box in world space of an object, with what is under it, as it is in any state (one not shown now too) */
  boundsIn(state: SceneState, id: string): Box3 | null {
    const local = (at: string) => {
      const o = state.objects[at];
      return o ? new Matrix4().compose(new Vector3(...o.translation), new Quaternion(...o.rotation), new Vector3(...o.scale)) : new Matrix4();
    };
    const above = new Matrix4();
    let top = id;
    for (let up = state.objects[id]?.parent; up; up = state.objects[up]?.parent) {
      above.premultiply(local(up));
      top = up;
    }
    const fixedTo = state.objects[top]?.fixedTo;
    if (fixedTo) above.premultiply(this.fixed.get(assetOf(top))?.[fixedTo]?.matrixWorld ?? new Matrix4());
    const box = new Box3();
    const visit = (at: string, parent: Matrix4) => {
      const world = new Matrix4().multiplyMatrices(parent, local(at));
      for (const { geometry, at: inside } of this.surfacesOf(at)) {
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        if (geometry.boundingBox) box.union(geometry.boundingBox.clone().applyMatrix4(new Matrix4().multiplyMatrices(world, inside)));
      }
      state.objects[at]?.children.forEach((c) => visit(c, world));
    };
    visit(id, above);
    return box.isEmpty() ? null : box;
  }

  /** Whether two objects' own surfaces differ, wherever they stand (shape.ts) */
  reshaped(a: string, b: string): boolean {
    const shape = (id: string) => {
      const known = this.shapes.get(id);
      if (known !== undefined) return known;
      const made = shapeOf(this.surfacesOf(id));
      this.shapes.set(id, made);
      return made;
    };
    return !sameShape(shape(a), shape(b));
  }

  /** What a renderer keeps of the objects on the GPU let go, as the view that drew them closes; another draws them anew */
  release(): void {
    this.drawn.traverse((o) => {
      if (!isShape(o)) return;
      if (o instanceof InstancedMesh) o.dispose();
      const geometry: unknown = o.geometry;
      if (geometry instanceof BufferGeometry) geometry.dispose();
    });
    for (const m of new Set([...this.materials.values()].flat())) {
      for (const v of Object.values(m)) if (v instanceof Texture) v.dispose();
      m.dispose();
      unlit.get(m)?.dispose();
    }
    this.plain.forEach((worn) => worn.forEach((m) => m.dispose()));
  }

  /** The middle and the radius of what is in the scene (a 1 m ball at the origin when it is empty) */
  extent(): { centre: Vec3; radius: number } {
    const box = this.bounds();
    if (!box) return { centre: [0, 0.5, 0], radius: 0.5 };
    const c = box.getCenter(new Vector3());
    return { centre: [c.x, c.y, c.z], radius: Math.max(box.getSize(new Vector3()).length() / 2, 1e-3) };
  }
}
