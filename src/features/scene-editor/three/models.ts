// The scene's objects as a three.js object graph: what every way of drawing reads (the preview draws it, the path
// tracer's extractScene reads it), never a renderer itself. Each asset's GLB is parsed once; after that the graph
// follows the SceneState (sync): where each object is, whether it is in the scene, its light, its mesh as its morph
// targets and skeleton pose it, and its materials' values; and what hangs under the file's own camera and sun.
import {
  Box3,
  BufferGeometry,
  Color,
  DoubleSide,
  FrontSide,
  Light,
  Line,
  Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PointLight,
  Points,
  Quaternion,
  Scene,
  ShaderChunk,
  SkinnedMesh,
  SpotLight,
  Texture,
  TextureLoader,
  Vector3,
  type Object3D
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { LightValues, MaterialValues, SceneObject, SceneState, Vec3 } from '../../../lib/scene/model';
import { reachable, sunDirection } from '../../../lib/scene/model';
import { fieldsOf, isRecord, listOf } from '../../../lib/parse';
import { sameShape, shapeOf, type Shape } from './shape';

/**
 * GLTFLoader, loading the pictures a GLB holds as an image element does: it makes a blob: URL of each and would fetch
 * it for an ImageBitmap, which the app's CSP refuses. Only the file's main scene is loaded: with several, the loader
 * keeps which node is which for the last one alone.
 */
const gltfLoader = () =>
  new GLTFLoader().register((parser) => {
    parser.textureLoader = new TextureLoader(parser.options.manager);
    return {
      name: 'the-editor',
      beforeRoot: () => {
        const json: unknown = parser.json;
        const { scenes, scene } = fieldsOf(json);
        const main = listOf(scenes)[typeof scene === 'number' ? scene : 0];
        if (isRecord(json) && main !== undefined) Object.assign(json, { scenes: [main], scene: 0 });
        return null;
      }
    };
  });

const isGeometry = (x: unknown): x is BufferGeometry => x instanceof BufferGeometry;
/** What has a shape: a mesh, or one of points or lines */
const isShape = (o: Object3D): o is Mesh | Points | Line => o instanceof Mesh || o instanceof Points || o instanceof Line;

/** A mesh's materials as the file has them; the mesh wears each, or its unlit stand-in */
interface Dressed {
  materials: MeshPhysicalMaterial[];
  wear: (materials: Material[]) => void;
}

/** MeshPhysicalMaterial's texture for each of a material's textures as the file names them */
const MAPS: Partial<Record<string, keyof MeshPhysicalMaterial>> = {
  baseColorTexture: 'map',
  metallicRoughnessTexture: 'metalnessMap',
  normalTexture: 'normalMap',
  occlusionTexture: 'aoMap',
  emissiveTexture: 'emissiveMap',
  transmissionTexture: 'transmissionMap',
  thicknessTexture: 'thicknessMap',
  clearcoatTexture: 'clearcoatMap',
  clearcoatRoughnessTexture: 'clearcoatRoughnessMap',
  clearcoatNormalTexture: 'clearcoatNormalMap',
  sheenColorTexture: 'sheenColorMap',
  sheenRoughnessTexture: 'sheenRoughnessMap',
  specularTexture: 'specularIntensityMap',
  specularColorTexture: 'specularColorMap',
  anisotropyTexture: 'anisotropyMap',
  iridescenceTexture: 'iridescenceMap',
  iridescenceThicknessTexture: 'iridescenceThicknessMap'
};

export class Models {
  /**
   * Every asset's objects; its own transform stays the identity, so its children's world matrices are the scene's. A
   * Scene (inside a drawer's own, where its background and environment are not read) so that a view can draw it
   * alone with one material for all, as the overlay draws its depth.
   */
  readonly root = new Scene();
  private readonly objects = new Map<string, Object3D>();
  private readonly ids = new WeakMap<Object3D, string>();
  private readonly materials = new Map<string, MeshPhysicalMaterial[]>();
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
  }

  /** Parses an asset's GLB and adds its objects (hidden until a sync says they are in the scene). fixed: the ids of its camera's and its sun's nodes */
  async add(asset: string, bytes: Uint8Array, fixed: { camera?: string; sun?: string } = {}): Promise<void> {
    const gltf = await gltfLoader().parseAsync(bytes.slice().buffer, '');
    const { associations } = gltf.parser;
    const physical = new Map<Material, MeshPhysicalMaterial>();
    gltf.scene.traverse((o) => {
      const node = associations.get(o)?.nodes;
      if (node !== undefined && !this.ids.has(o)) {
        const id = `${asset}/n${node}`;
        this.objects.set(id, o);
        this.ids.set(o, id);
        o.visible = false;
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
        o.position.set(...object.translation);
        o.quaternion.set(...object.rotation);
        o.scale.set(...object.scale);
        applyParts(this.partsOf(o), object);
      }
    }
    if (!before || before.roots !== state.roots || before.objects !== state.objects || before.camera !== state.camera || before.sun !== state.sun) this.syncFixed(state);
    if (!before || before.materials !== state.materials) {
      const anisotropic = new Set<unknown>();
      for (const [id, list] of this.materials) {
        const values = state.materials[id];
        if (!values || values === before?.materials[id]) continue;
        list.forEach((m) => applyMaterial(m, values));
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

  /** The file's camera and sun where the scene has them, with what hangs under them; the sun's own light is the drawer's */
  private syncFixed(state: SceneState): void {
    for (const [asset, { camera, sun }] of this.fixed) {
      const there = asset === state.assets[0];
      for (const top of [camera, sun]) top?.traverse((o) => (o.visible = there));
      if (!there) continue;
      if (sun) {
        for (const part of this.partsOf(sun)) if (part instanceof Light) part.intensity = 0;
        turnTo(sun, new Vector3(...sunDirection(state.sun)));
      }
      if (camera) {
        const position = new Vector3(...state.camera.position);
        turnTo(camera, position.clone().sub(new Vector3(...state.camera.target)));
        camera.parent?.updateWorldMatrix(true, false);
        camera.position.copy(camera.parent ? camera.parent.worldToLocal(position) : position);
      }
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
    const box = new Box3();
    of.traverseVisible((o) => {
      if (isShape(o)) box.union(new Box3().setFromObject(o, false));
    });
    return box.isEmpty() ? null : box;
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
    for (let up = state.objects[id]?.parent; up; up = state.objects[up]?.parent) above.premultiply(local(up));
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
    this.root.traverse((o) => {
      if (!isShape(o)) return;
      const geometry: unknown = o.geometry;
      if (geometry instanceof BufferGeometry) geometry.dispose();
    });
    for (const m of new Set([...this.materials.values()].flat())) {
      for (const v of Object.values(m)) if (v instanceof Texture) v.dispose();
      m.dispose();
      unlit.get(m)?.dispose();
    }
  }

  /** The middle and the radius of what is in the scene (a 1 m ball at the origin when it is empty) */
  extent(): { centre: Vec3; radius: number } {
    const box = this.bounds();
    if (!box) return { centre: [0, 0.5, 0], radius: 0.5 };
    const c = box.getCenter(new Vector3());
    return { centre: [c.x, c.y, c.z], radius: Math.max(box.getSize(new Vector3()).length() / 2, 1e-3) };
  }
}

/** A material as MeshPhysicalMaterial, which has every value the editor sets (GLTFLoader makes a standard one where the file uses no extension) */
function toPhysical(m: Material): MeshPhysicalMaterial {
  if (m instanceof MeshPhysicalMaterial) return m;
  const p = new MeshPhysicalMaterial();
  if (m instanceof MeshStandardMaterial) {
    // The standard part as it is; the physical part keeps its defaults (a physical material's copy would read them from m)
    MeshStandardMaterial.prototype.copy.call(p, m);
    p.defines = { STANDARD: '', PHYSICAL: '' };
  } else if (m instanceof MeshBasicMaterial) {
    // An unlit one: what it has beside its values (applyMaterial makes it unlit)
    Material.prototype.copy.call(p, m);
    p.map = m.map;
    p.aoMap = m.aoMap;
  }
  return p;
}

/** The stand-in of each material that is unlit now: its colour as it is */
const unlit = new WeakMap<MeshPhysicalMaterial, MeshBasicMaterial>();

/** An object turned so that its +Z points a way in the world, +Y staying up */
function turnTo(o: Object3D, z: Vector3): void {
  if (z.lengthSq() === 0) return;
  const turn = new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(z, new Vector3(), new Vector3(0, 1, 0)));
  const above = o.parent ? o.parent.getWorldQuaternion(new Quaternion()) : new Quaternion();
  o.quaternion.copy(above.invert().multiply(turn));
}

/** An object's light as its values say, and its mesh as its morph targets shape it */
function applyParts(parts: readonly Object3D[], { light, weights }: SceneObject): void {
  for (const part of parts) {
    if (light && part instanceof Light) applyLight(part, light);
    if (part instanceof Mesh && part.morphTargetInfluences) part.morphTargetInfluences = part.morphTargetInfluences.map((_, i) => weights[i] ?? 0);
  }
}

function applyLight(light: Light, v: LightValues): void {
  light.color.setRGB(...v.color);
  light.intensity = v.intensity;
  if (light instanceof PointLight || light instanceof SpotLight) light.distance = v.range;
  if (light instanceof SpotLight) {
    light.angle = (v.outerCone * Math.PI) / 180;
    light.penumbra = v.outerCone > 0 ? 1 - v.innerCone / v.outerCone : 0;
  }
}

/**
 * What the preview draws for light that travels inside a material, which three.js cannot (the path tracer does, from
 * the values alone): shading that wraps past where the light stops reaching (lit softly from behind), and through
 * glass that scatters, a blurred view in the colour the scattering gives it. Each material's amount, 0 for none, and
 * colour; the program is the same for every one.
 */
interface Translucency {
  translucency: { value: number };
  translucencyColor: { value: Color };
}
const translucencies = new WeakMap<MeshPhysicalMaterial, Translucency>();
const DOT_NL = 'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );';
const TRANSMITTED = 'totalDiffuse = mix( totalDiffuse, transmitted.rgb, material.transmission );';
function translucent(m: MeshPhysicalMaterial): Translucency {
  const uniforms = { translucency: { value: 0 }, translucencyColor: { value: new Color(1, 1, 1) } };
  translucencies.set(m, uniforms);
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = `uniform float translucency;\nuniform vec3 translucencyColor;\n${shader.fragmentShader}`
      .replace('#include <lights_physical_pars_fragment>', ShaderChunk.lights_physical_pars_fragment.replace(DOT_NL, 'float dotNL = saturate( ( dot( geometryNormal, directLight.direction ) + translucency ) / ( 1.0 + translucency ) );'))
      .replace(
        '#include <transmission_fragment>',
        ShaderChunk.transmission_fragment.replace('n, v, material.roughness,', 'n, v, max( material.roughness, translucency ),').replace(TRANSMITTED, 'totalDiffuse = mix( totalDiffuse, transmitted.rgb * translucencyColor, material.transmission );')
      );
  };
  m.needsUpdate = true;
  return uniforms;
}

/** What a material's opacity does, and whether its back is seen, as GLTFLoader gives them */
function applyAlpha(m: Material, v: MaterialValues): void {
  const [transparent, alphaTest, side] = [v.alphaMode === 'blend', v.alphaMode === 'mask' ? v.alphaCutoff : 0, v.doubleSided ? DoubleSide : FrontSide];
  // Its program is another one then
  if (m.transparent !== transparent || m.side !== side || m.alphaTest > 0 !== alphaTest > 0) m.needsUpdate = true;
  m.opacity = v.alphaMode === 'opaque' ? 1 : v.opacity;
  m.transparent = transparent;
  m.depthWrite = !transparent;
  m.alphaTest = alphaTest;
  m.side = side;
}

function applyMaterial(m: MeshPhysicalMaterial, v: MaterialValues): void {
  m.color.setRGB(...v.baseColor);
  applyAlpha(m, v);
  if (v.unlit) {
    const plain = unlit.get(m) ?? new MeshBasicMaterial();
    unlit.set(m, plain);
    plain.color.copy(m.color);
    plain.map = m.map;
    plain.vertexColors = m.vertexColors;
    applyAlpha(plain, v);
  } else {
    unlit.get(m)?.dispose();
    unlit.delete(m);
  }
  m.metalness = v.metallic;
  m.roughness = v.roughness;
  m.transmission = v.transmission;
  m.ior = v.ior;
  m.thickness = v.thickness;
  m.attenuationColor.setRGB(...v.attenuationColor);
  m.attenuationDistance = v.attenuationDistance > 0 ? v.attenuationDistance : Infinity;
  m.dispersion = v.dispersion;
  m.clearcoat = v.clearcoat;
  m.clearcoatRoughness = v.clearcoatRoughness;
  m.sheen = v.sheenColor.some((c) => c > 0) ? 1 : 0;
  m.sheenColor.setRGB(...v.sheenColor);
  m.sheenRoughness = v.sheenRoughness;
  m.specularIntensity = v.specular;
  m.specularColor.setRGB(...v.specularColor);
  m.anisotropy = v.anisotropy;
  m.anisotropyRotation = v.anisotropyRotation;
  m.iridescence = v.iridescence;
  m.iridescenceIOR = v.iridescenceIor;
  m.iridescenceThicknessMaximum = v.iridescenceThickness;
  m.emissive.setRGB(...v.emissive);
  m.emissiveIntensity = v.emissiveStrength;
  // What three.js has no field for, where the path tracer's extractScene reads it (no scatter colour: no scattering)
  m.userData = {
    ...m.userData,
    diffuseTransmission: v.diffuseTransmission,
    diffuseTransmissionColor: [...v.diffuseTransmissionColor],
    scatterColor: v.scatter > 0 ? [...v.scatterColor] : undefined,
    scatterStrength: v.scatter,
    scatterAnisotropy: v.scatterAnisotropy
  };
  const scatters = v.transmission > 0 ? v.scatter : 0;
  const stand = translucencies.get(m) ?? translucent(m);
  stand.translucency.value = 0.5 * Math.max(v.diffuseTransmission, scatters);
  const [r, g, b] = v.scatterColor;
  const k = Math.min(scatters, 1);
  stand.translucencyColor.value.setRGB(1 + (r - 1) * k, 1 + (g - 1) * k, 1 + (b - 1) * k);
}
