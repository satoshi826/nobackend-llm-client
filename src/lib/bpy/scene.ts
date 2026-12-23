// Blender's data: the ID blocks (objects, meshes, materials, cameras, lights, worlds, collections), the scene with its
// view layer (which holds what is selected and the active object) and the mode. Values are stored as Blender stores
// them (32-bit floats), so what a script reads back is what Blender would give it
import { at, decompose, eulerToMat, f32, f32v, identity, invert, matToEuler, mul, quatToMat, scaling, translation, type Mat4, type Quat, type Vec3 } from './math';
import { MeshData } from './mesh';
import NODES from './shader-nodes.json';

export type PyError = 'TypeError' | 'ValueError' | 'RuntimeError' | 'AttributeError' | 'KeyError' | 'ReferenceError' | 'IndexError' | 'NotImplementedError';

/** An error a script sees as the Python exception Blender raises for the same thing */
export class BpyError extends Error {
  readonly pyType: PyError;
  constructor(pyType: PyError, message: string) {
    super(message);
    this.pyType = pyType;
  }
}

/** What is not supported: it fails at once, naming what and what to use instead */
export const unsupported = (what: string, instead: string): BpyError => new BpyError('NotImplementedError', `${what} is not supported by this bpy (Blender 5.3 compatible). ${instead}`);

export type IdKind = 'objects' | 'actions' | 'images' | 'meshes' | 'curves' | 'materials' | 'cameras' | 'lights' | 'worlds' | 'collections' | 'scenes';

/** Blender's name for each kind */
export const ID_TYPES: Record<IdKind, string> = { objects: 'Object', actions: 'Action', images: 'Image', meshes: 'Mesh', curves: 'Curve', materials: 'Material', cameras: 'Camera', lights: 'Light', worlds: 'World', collections: 'Collection', scenes: 'Scene' };
export const isIdKind = (k: string): k is IdKind => Object.hasOwn(ID_TYPES, k);

export abstract class ID {
  abstract readonly kind: IdKind;
  name = '';
  /** Custom properties (obj["key"] = value), exported as extras */
  props = new Map<string, unknown>();
  removed = false;
  useFakeUser = false;
}

export class Mesh extends ID {
  readonly kind = 'meshes';
  data = new MeshData();
  materials: (Material | null)[] = [];
}

export type HandleType = 'FREE' | 'AUTO' | 'VECTOR' | 'ALIGNED';
export interface BezierPoint {
  co: Vec3;
  handleLeft: Vec3;
  handleRight: Vec3;
  handleLeftType: HandleType;
  handleRightType: HandleType;
  radius: number;
  tilt: number;
}
export interface SplinePoint {
  co: [number, number, number, number];
  radius: number;
  tilt: number;
  weight: number;
}
export interface Spline {
  type: 'BEZIER' | 'POLY' | 'NURBS';
  bezierPoints: BezierPoint[];
  points: SplinePoint[];
  resolutionU: number;
  useCyclicU: boolean;
  useSmooth: boolean;
  materialIndex: number;
}
export const newBezierPoint = (): BezierPoint => ({ co: [0, 0, 0], handleLeft: [0, 0, 0], handleRight: [0, 0, 0], handleLeftType: 'FREE', handleRightType: 'FREE', radius: 1, tilt: 0 });
export const newSplinePoint = (): SplinePoint => ({ co: [0, 0, 0, 0], radius: 1, tilt: 0, weight: 0 });

/** Curve data (bpy.data.curves of type 'CURVE'): splines, made into a mesh by a round bevel (curve-mesh.ts) or, in 2D, by filling them (outline.ts) */
export class Curve extends ID {
  readonly kind = 'curves';
  dimensions: '2D' | '3D' = '2D';
  bevelDepth = 0;
  bevelResolution = 4;
  useFillCaps = false;
  resolutionU = 12;
  extrude = 0;
  offset = 0;
  /** Which sides are filled (2D), or bevelled without the half behind them (3D) */
  fillFront = false;
  fillBack = false;
  splines: Spline[] = [];
  materials: (Material | null)[] = [];

  get fillMode(): FillMode {
    if (this.fillFront && this.fillBack) return this.dimensions === '2D' ? 'BOTH' : 'HALF';
    return this.fillFront ? 'FRONT' : this.fillBack ? 'BACK' : this.dimensions === '2D' ? 'NONE' : 'FULL';
  }
}
export type FillMode = 'FULL' | 'BACK' | 'FRONT' | 'HALF' | 'NONE' | 'BOTH';

export const ALIGN_X = ['LEFT', 'CENTER', 'RIGHT', 'JUSTIFY', 'FLUSH'] as const;
export const ALIGN_Y = ['TOP', 'TOP_BASELINE', 'CENTER', 'BOTTOM_BASELINE', 'BOTTOM'] as const;

/** Text (bpy.data.curves of type 'FONT'): its letters are outlines from the font (text.ts) */
export class TextCurve extends Curve {
  override fillFront = true;
  override fillBack = true;
  body = 'Text';
  size = 1;
  alignX: (typeof ALIGN_X)[number] = 'LEFT';
  alignY: (typeof ALIGN_Y)[number] = 'TOP_BASELINE';
  spaceCharacter = 1;
  spaceWord = 1;
  spaceLine = 1;
  offsetX = 0;
  offsetY = 0;
  shear = 0;
}

/** A picture made by the script: 8 bits a channel, the bottom row first, red, green, blue and alpha */
export class Image extends ID {
  readonly kind = 'images';
  width = 0;
  height = 0;
  /** Whether its alpha is written to the file */
  alpha = false;
  pixels = new Uint8Array();
  colorspace: 'sRGB' | 'Non-Color' = 'sRGB';
  /** The pixels as pack() keeps them */
  packed?: Uint8Array;
  /** Whether they were written after that */
  dirty = false;

  /** Reads its pixels again, as Blender does for a copy or another color space: what is not packed is lost */
  reload(): void {
    this.dirty = false;
    this.pixels = this.packed?.slice() ?? new Uint8Array(this.width * this.height * 4).map((_, i) => (i % 4 === 3 ? 255 : 0));
  }

  /** The pixels as Blender's exporter writes them to a file: without alpha, those not packed are darkened by theirs */
  written(): Uint8Array {
    if (this.packed && !this.dirty) return this.packed;
    return this.alpha ? this.pixels : this.pixels.map((x, i) => Math.floor((x * (this.pixels[i | 3] ?? 255)) / 255));
  }
}

export type SocketValue = number | boolean | number[] | string;

/** A socket of a node type: its name, identifier, Blender's socket type, its default and whether it is off */
export interface SocketType {
  n: string;
  id: string;
  t: string;
  d?: SocketValue;
  off?: boolean;
}
/** A shader node type as Blender 5.3 makes one (shader-nodes.json, read from Blender) */
export interface ShaderNodeType {
  type: string;
  name: string;
  world: boolean;
  inputs: SocketType[];
  outputs: SocketType[];
  props: Record<string, { t: string; d: unknown; items?: string[] }>;
}
export const NODE_TYPES: Record<string, ShaderNodeType | undefined> = NODES;

/** A stop of a color ramp */
export interface RampStop {
  position: number;
  color: number[];
}

/** A shader node of a material's or world's tree: its inputs' values by identifier, and its settings */
export class ShaderNode {
  inputs = new Map<string, SocketValue>();
  props = new Map<string, unknown>();
  /** The outputs given a value: an RGB or Value node's */
  outputs = new Map<string, SocketValue>();
  /** A Color Ramp node's stops, with its interpolation */
  ramp: { stops: RampStop[]; interpolation: string; colorMode: string } | undefined;
  location: [number, number] = [0, 0];
  label = '';
  name: string;
  readonly idname: string;
  readonly kind: ShaderNodeType;
  constructor(name: string, idname: string) {
    this.name = name;
    this.idname = idname;
    const kind = NODE_TYPES[idname];
    if (!kind) throw new BpyError('RuntimeError', `Node type ${idname} undefined`);
    this.kind = kind;
    for (const s of kind.inputs) if (s.d !== undefined) this.inputs.set(s.id, typeof s.d === 'number' ? f32(s.d) : Array.isArray(s.d) ? f32v(s.d) : s.d);
    for (const [k, p] of Object.entries(kind.props)) this.props.set(k, typeof p.d === 'number' && p.t === 'float' ? f32(p.d) : p.d);
    if (idname === 'ShaderNodeValToRGB') this.ramp = { stops: [{ position: 0, color: [0, 0, 0, 1] }, { position: 1, color: [1, 1, 1, 1] }], interpolation: 'LINEAR', colorMode: 'RGB' };
  }
  outputValue(id: string): SocketValue | undefined {
    return this.outputs.get(id) ?? this.kind.outputs.find((o) => o.id === id)?.d;
  }
}

/** A tree's nodes and links, as materials and worlds have them */
export interface NodeTree {
  nodes: ShaderNode[];
  links: NodeLink[];
}

/** Whether an input of a node has a link into it */
export function linkedInput(t: NodeTree, n: ShaderNode, socket: string): boolean {
  return t.links.some((l) => l.to === n && l.toSocket === socket);
}

export class Material extends ID {
  readonly kind = 'materials';
  diffuseColor = f32v([0.8, 0.8, 0.8, 1]);
  metallic = 0;
  roughness = f32(0.4);
  useBackfaceCulling = false;
  surfaceRenderMethod = 'DITHERED';
  nodes: ShaderNode[] = [];
  /** The links of the tree: so far only the default BSDF → Material Output */
  links: NodeLink[] = [];
  constructor() {
    super();
    const bsdf = new ShaderNode('Principled BSDF', 'ShaderNodeBsdfPrincipled');
    bsdf.location = [10, 300];
    const output = new ShaderNode('Material Output', 'ShaderNodeOutputMaterial');
    output.location = [300, 300];
    this.nodes = [bsdf, output];
    this.links = [{ from: bsdf, fromSocket: 'BSDF', to: output, toSocket: 'Surface' }];
  }
  /** The Principled BSDF that feeds the output's surface, as the glTF exporter finds it */
  surfaceBsdf(): ShaderNode | undefined {
    return this.surfaceNode('ShaderNodeBsdfPrincipled');
  }
  /** The node of this type that feeds the output's surface */
  surfaceNode(idname: string): ShaderNode | undefined {
    const out = this.nodes.find((n) => n.idname === 'ShaderNodeOutputMaterial');
    const link = this.links.find((l) => l.to === out && l.toSocket === 'Surface');
    return link && link.from.idname === idname ? link.from : undefined;
  }
}

export class Camera extends ID {
  readonly kind = 'cameras';
  type: 'PERSP' | 'ORTHO' = 'PERSP';
  lens = 50;
  sensorWidth = 36;
  sensorHeight = 24;
  sensorFit: 'AUTO' | 'HORIZONTAL' | 'VERTICAL' = 'AUTO';
  clipStart = f32(0.1);
  clipEnd = 1000;
  orthoScale = f32(7.314285755157471);
  shiftX = 0;
  shiftY = 0;
  lensUnit = 'MILLIMETERS';
  /** The field of view the lens gives across the sensor's fitted side (Camera.angle) */
  get angle(): number {
    const sensor = this.sensorFit === 'VERTICAL' ? this.sensorHeight : this.sensorWidth;
    return 2 * Math.atan(sensor / 2 / this.lens);
  }
}

export type LightType = 'POINT' | 'SUN' | 'SPOT' | 'AREA';
export class Light extends ID {
  readonly kind = 'lights';
  color = f32v([1, 1, 1]);
  energy = 10;
  shadowSoftSize = f32(0.25);
  spotSize = f32(Math.PI / 4);
  spotBlend = f32(0.15);
  angle = f32((0.526 * Math.PI) / 180);
  /** Area lights */
  shape: 'SQUARE' | 'RECTANGLE' | 'DISK' | 'ELLIPSE' = 'SQUARE';
  size = f32(0.25);
  sizeY = f32(0.25);
  useCustomDistance = false;
  cutoffDistance = 40;
  exposure = 0;
  normalize = true;
  type: LightType;
  constructor(type: LightType) {
    super();
    this.type = type;
    // Blender's new lights: a sun of 1 W/m², the others 10 W
    if (type === 'SUN') this.energy = 1;
  }
}

export class World extends ID {
  readonly kind = 'worlds';
  color = f32v([0.05, 0.05, 0.05]);
  nodes: ShaderNode[] = [];
  links: NodeLink[] = [];
  constructor() {
    super();
    const bg = new ShaderNode('Background', 'ShaderNodeBackground');
    bg.inputs.set('Color', f32v([0.05, 0.05, 0.05, 1]));
    bg.location = [-200, 100];
    const output = new ShaderNode('World Output', 'ShaderNodeOutputWorld');
    output.location = [200, 100];
    this.nodes = [bg, output];
    this.links = [{ from: bg, fromSocket: 'Background', to: output, toSocket: 'Surface' }];
  }
}

export interface NodeLink {
  from: ShaderNode;
  fromSocket: string;
  to: ShaderNode;
  toSocket: string;
}


export class Collection extends ID {
  readonly kind = 'collections';
  objects: Obj[] = [];
  children: Collection[] = [];
  hideViewport = false;
  hideRender = false;
}

export type ObjectType = 'MESH' | 'CURVE' | 'FONT' | 'CAMERA' | 'LIGHT' | 'EMPTY';
export type ObjectData = Mesh | Curve | Camera | Light | null;

/** A modifier on an object's stack: evaluated in order when the object's mesh is asked for with modifiers */
export interface Modifier {
  name: string;
  type: string;
  showViewport: boolean;
  showRender: boolean;
  /** Its settings, by Blender's property names */
  settings: Map<string, unknown>;
}

/** How an empty is drawn in Blender's window */
export const EMPTY_TYPES = ['PLAIN_AXES', 'ARROWS', 'SINGLE_ARROW', 'CIRCLE', 'CUBE', 'SPHERE', 'CONE', 'IMAGE'] as const;

export type Interpolation = 'CONSTANT' | 'LINEAR' | 'BEZIER';
/** A key of an F-curve: its value, and how the curve runs on to the next */
export interface Key {
  frame: number;
  value: number;
  interpolation: Interpolation;
}
export const CYCLE_MODES = ['NONE', 'REPEAT', 'REPEAT_OFFSET', 'MIRROR'] as const;
export interface Cycles {
  before: (typeof CYCLE_MODES)[number];
  after: (typeof CYCLE_MODES)[number];
  timesBefore: number;
  timesAfter: number;
}
/** One number of a property over time */
export interface FCurve {
  path: string;
  index: number;
  keys: Key[];
  /** Keys were moved since their handles were last worked out: Blender leaves those where they were until update() */
  loose?: boolean;
  /** Its Cycles modifier: how it goes on outside its keys, and how many times (0: for ever) */
  cycles?: Cycles;
}
/** What one object runs of an action */
export interface ActionSlot {
  handle: number;
  name: string;
  /** Its curves in the action's strip (a channelbag); null until there is one */
  curves: FCurve[] | null;
}
export class Action extends ID {
  readonly kind = 'actions';
  slots: ActionSlot[] = [];
  /** The name of its one layer, and whether that has its strip */
  layer: string | null = null;
  strip = false;
}

export class Obj extends ID {
  readonly kind = 'objects';
  location: Vec3 = [0, 0, 0];
  rotationMode = 'XYZ';
  rotationEuler: Vec3 = [0, 0, 0];
  rotationQuaternion: Quat = [1, 0, 0, 0];
  rotationAxisAngle: [number, number, number, number] = [0, 0, 1, 0];
  scale: Vec3 = [1, 1, 1];
  deltaLocation: Vec3 = [0, 0, 0];
  parent: Obj | null = null;
  matrixParentInverse: Mat4 = identity();
  modifiers: Modifier[] = [];
  hideViewport = false;
  hideRender = false;
  /** Hidden in the view layer (hide_set) */
  hidden = false;
  /** Per material slot: the object's own material when the slot links to the object, not the data */
  slotLink: ('DATA' | 'OBJECT')[] = [];
  slotMaterial: (Material | null)[] = [];
  activeMaterialIndex = 0;
  displayType = 'TEXTURED';
  emptyDisplayType: (typeof EMPTY_TYPES)[number] = 'PLAIN_AXES';
  emptyDisplaySize = 1;
  /** The action it runs, the handle of its slot (0: none), and the name of the slot it had last */
  animation: { action: Action | null; slot: number; last?: string } | null = null;
  data: ObjectData;
  constructor(data: ObjectData) {
    super();
    this.data = data;
  }
  /** What the object is, by its data; a curve object converted to a mesh becomes a mesh object */
  get type(): ObjectType {
    const d = this.data;
    return d instanceof Mesh ? 'MESH' : d instanceof TextCurve ? 'FONT' : d instanceof Curve ? 'CURVE' : d instanceof Camera ? 'CAMERA' : d instanceof Light ? 'LIGHT' : 'EMPTY';
  }

  /** location, rotation and scale as a matrix (matrix_basis) */
  get matrixBasis(): Mat4 {
    const t = translation([this.location[0] + this.deltaLocation[0], this.location[1] + this.deltaLocation[1], this.location[2] + this.deltaLocation[2]]);
    return mul(mul(t, this.rotationMatrix()), scaling(this.scale));
  }
  set matrixBasis(m: Mat4) {
    const { t, r, s } = decompose(m);
    this.location = f32v([t[0] - this.deltaLocation[0], t[1] - this.deltaLocation[1], t[2] - this.deltaLocation[2]]);
    this.scale = f32v(s);
    const rm = quatToMat(r);
    if (this.rotationMode === 'QUATERNION') this.rotationQuaternion = f32v(r);
    else if (this.rotationMode === 'AXIS_ANGLE') {
      const a = 2 * Math.acos(Math.max(-1, Math.min(1, r[0])));
      const sn = Math.sqrt(1 - r[0] * r[0]);
      this.rotationAxisAngle = f32v(sn < 1e-6 ? [a, 0, 1, 0] : [a, r[1] / sn, r[2] / sn, r[3] / sn]);
    } else this.rotationEuler = f32v(compatibleEuler(matToEuler(rm, this.rotationMode), this.rotationEuler));
  }
  rotationMatrix(): Mat4 {
    if (this.rotationMode === 'QUATERNION') return quatToMat(this.rotationQuaternion);
    if (this.rotationMode === 'AXIS_ANGLE') {
      const [a, x, y, z] = this.rotationAxisAngle;
      const l = Math.hypot(x, y, z) || 1;
      const s = Math.sin(a / 2);
      return quatToMat([Math.cos(a / 2), (x / l) * s, (y / l) * s, (z / l) * s]);
    }
    return eulerToMat(this.rotationEuler, this.rotationMode);
  }
  /** parent's world @ parent inverse @ basis */
  get matrixWorld(): Mat4 {
    return this.parent ? mul(mul(this.parent.matrixWorld, this.matrixParentInverse), this.matrixBasis) : this.matrixBasis;
  }
  set matrixWorld(m: Mat4) {
    this.matrixBasis = this.parent ? mul(invert(mul(this.parent.matrixWorld, this.matrixParentInverse)), m) : m;
  }
  /** The material of a slot, from the data or the object as the slot links */
  slotMaterialAt(i: number): Material | null {
    if (this.slotLink[i] === 'OBJECT') return this.slotMaterial[i] ?? null;
    return this.data instanceof Mesh || this.data instanceof Curve ? (this.data.materials[i] ?? null) : null;
  }
  get slotCount(): number {
    return this.data instanceof Mesh || this.data instanceof Curve ? this.data.materials.length : 0;
  }
}

/** An Euler of a matrix, turned by whole turns to lie next to the old one, as Blender keeps rotations continuous */
function compatibleEuler(e: Vec3, old: Vec3): Vec3 {
  // Blender's mat3_normalized_to_compatible_eul picks, of the two solutions, the one closer to the old angles
  const out: Vec3 = [...e];
  for (let i = 0; i < 3; i++) {
    const d = at(out, i) - at(old, i);
    if (Math.abs(d) > Math.PI) out[i] = at(out, i) - Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
  }
  return out;
}

export class Scene extends ID {
  readonly kind = 'scenes';
  collection = new Collection();
  camera: Obj | null = null;
  world: World | null = null;
  resolutionX = 1920;
  resolutionY = 1080;
  resolutionPercentage = 100;
  pixelAspectX = 1;
  pixelAspectY = 1;
  frameCurrent = 1;
  frameStart = 1;
  frameEnd = 250;
  frameStep = 1;
  /** What the frame has beyond its whole number */
  subframe = 0;
  fps = 24;
  fpsBase = 1;
  engine = 'BLENDER_EEVEE';
  unitScale = 1;
  unitSystem = 'METRIC';
  unitRotation = 'DEGREES';
  lengthUnit = 'METERS';
  massUnit = 'KILOGRAMS';
  unitSeparate = false;
  constructor() {
    super();
    this.collection.name = 'Scene Collection';
  }
}

/** What a copy of an ID does not take from it: its name, its fake user, and whether it is hidden in the view layer */
const OWN = new Set(['name', 'useFakeUser', 'hidden']);

/** Gives an ID all another has, but what is its own. IDs it refers to are shared, everything else is copied */
export function copyInto<T extends ID>(from: T, to: T): T {
  // Values that never change. Made here, since a set made on loading would keep the node types in the shell's worker
  const shared = new Set<unknown>(Object.values(NODE_TYPES));
  const copies = new Map<unknown, unknown>();
  const copy = (v: unknown): unknown => {
    if (typeof v !== 'object' || v === null || v instanceof ID || shared.has(v)) return v;
    if (copies.has(v)) return copies.get(v);
    if (v instanceof Uint8Array) return v.slice();
    if (Array.isArray(v)) return v.map(copy);
    if (v instanceof Map) return new Map([...v].map(([k, x]) => [k, copy(x)]));
    const c = {};
    Reflect.setPrototypeOf(c, Reflect.getPrototypeOf(v));
    copies.set(v, c);
    return Object.assign(c, fields(v));
  };
  const fields = (o: object): object => Object.fromEntries(Object.entries(o).flatMap(([k, x]) => (o === from && OWN.has(k) ? [] : [[k, copy(x)]])));
  return Object.assign(to, fields(from));
}

/** The view layer: which objects are selected and which one is active */
export class ViewLayer {
  name = 'ViewLayer';
  selected = new Set<Obj>();
  active: Obj | null = null;
}

/** The whole of a session's data, as bpy.data and bpy.context see it */
export class Blend {
  objects: Obj[] = [];
  meshes: Mesh[] = [];
  curves: Curve[] = [];
  images: Image[] = [];
  actions: Action[] = [];
  materials: Material[] = [];
  cameras: Camera[] = [];
  lights: Light[] = [];
  worlds: World[] = [];
  collections: Collection[] = [];
  scenes: Scene[] = [];
  scene: Scene;
  viewLayer = new ViewLayer();
  mode: 'OBJECT' | 'EDIT' = 'OBJECT';
  /** The frame was set, or a curve changed, since the objects were last put where their curves have them */
  stale = false;
  /** The 3D cursor, where new objects go */
  cursor: Vec3 = [0, 0, 0];
  /** The collection new objects go in: the active one */
  activeCollection: Collection;

  constructor() {
    this.scene = this.newScene('Scene');
    this.activeCollection = this.scene.collection;
  }

  list(kind: IdKind): ID[] {
    return this[kind];
  }

  /** A name free among the IDs of a kind: the name itself, or its base with the lowest free .001 suffix */
  uniqueName(kind: IdKind, name: string, self?: ID): string {
    const taken = new Set(this.list(kind).filter((i) => i !== self).map((i) => i.name));
    let n = name;
    // Blender cuts names to 255 bytes
    while (new TextEncoder().encode(n).length > 255) n = n.slice(0, -1);
    if (!taken.has(n)) return n;
    const m = /^(.*)\.(\d{3,})$/.exec(n);
    const base = m?.[1] ?? n;
    for (let i = 1; ; i++) {
      const cand = `${base}.${String(i).padStart(3, '0')}`;
      if (!taken.has(cand)) return cand;
    }
  }

  add<T extends ID>(id: T, name: string): T {
    id.name = this.uniqueName(id.kind, name);
    this.list(id.kind).push(id);
    return id;
  }

  rename(id: ID, name: string): void {
    id.name = this.uniqueName(id.kind, name, id);
  }

  newScene(name: string): Scene {
    const s = new Scene();
    s.name = name;
    this.scenes.push(s);
    return s;
  }

  newMesh(name: string): Mesh {
    return this.add(new Mesh(), name);
  }
  newCurve(name: string, type: 'CURVE' | 'FONT' = 'CURVE'): Curve {
    return this.add(type === 'FONT' ? new TextCurve() : new Curve(), name);
  }
  newImage(name: string): Image {
    return this.add(new Image(), name);
  }
  newAction(name: string): Action {
    return this.add(new Action(), name);
  }
  newMaterial(name: string): Material {
    return this.add(new Material(), name);
  }
  newCamera(name: string): Camera {
    return this.add(new Camera(), name);
  }
  newLight(name: string, type: LightType): Light {
    return this.add(new Light(type), name);
  }
  newWorld(name: string): World {
    return this.add(new World(), name);
  }
  newCollection(name: string): Collection {
    return this.add(new Collection(), name);
  }
  newObject(name: string, data: ObjectData): Obj {
    return this.add(new Obj(data), name);
  }

  /** Every collection the scene reaches, its own first */
  sceneCollections(): Collection[] {
    const out: Collection[] = [];
    const walk = (c: Collection) => {
      out.push(c);
      c.children.forEach(walk);
    };
    walk(this.scene.collection);
    return out;
  }

  /** The objects of the view layer, each once, in the order Blender lists them (scene.objects) */
  sceneObjects(): Obj[] {
    const seen = new Set<Obj>();
    for (const c of this.sceneCollections()) for (const o of c.objects) seen.add(o);
    return [...seen];
  }

  inViewLayer(o: Obj): boolean {
    return this.sceneCollections().some((c) => c.objects.includes(o));
  }

  usersCollection(o: Obj): Collection[] {
    return [this.scene.collection, ...this.collections].filter((c) => c.objects.includes(o));
  }

  link(c: Collection, o: Obj): void {
    if (c.objects.includes(o)) throw new BpyError('RuntimeError', `Object '${o.name}' already in collection '${c.name}'`);
    c.objects.push(o);
  }
  unlink(c: Collection, o: Obj): void {
    const i = c.objects.indexOf(o);
    if (i < 0) throw new BpyError('RuntimeError', `Object '${o.name}' not in collection '${c.name}'`);
    c.objects.splice(i, 1);
    if (!this.inViewLayer(o)) {
      this.viewLayer.selected.delete(o);
      if (this.viewLayer.active === o) this.viewLayer.active = null;
    }
  }

  select(o: Obj, state: boolean): void {
    if (!this.inViewLayer(o)) throw new BpyError('RuntimeError', `Object '${o.name}' can't be selected because it is not in View Layer '${this.viewLayer.name}'!`);
    if (state) this.viewLayer.selected.add(o);
    else this.viewLayer.selected.delete(o);
  }
  selectedObjects(): Obj[] {
    return this.sceneObjects().filter((o) => this.viewLayer.selected.has(o));
  }

  /** Removes an ID; objects that used it lose it, as bpy.data.*.remove does with do_unlink */
  remove(id: ID): void {
    const list = this.list(id.kind);
    const i = list.indexOf(id);
    if (i < 0) throw new BpyError('ReferenceError', `${id.name} has been removed`);
    list.splice(i, 1);
    id.removed = true;
    // Modifiers that pointed at it point at nothing
    for (const o of this.objects) for (const m of o.modifiers) for (const [k, v] of m.settings) if (v === id) m.settings.set(k, null);
    if (id instanceof Obj) {
      for (const c of [this.scene.collection, ...this.collections]) {
        const k = c.objects.indexOf(id);
        if (k >= 0) c.objects.splice(k, 1);
      }
      this.viewLayer.selected.delete(id);
      if (this.viewLayer.active === id) this.viewLayer.active = null;
      if (this.scene.camera === id) this.scene.camera = null;
      for (const o of this.objects) if (o.parent === id) o.parent = null;
    } else if (id instanceof Mesh || id instanceof Curve || id instanceof Camera || id instanceof Light) {
      for (const o of this.objects.filter((x) => x.data === id)) this.remove(o);
    } else if (id instanceof Material) {
      for (const m of [...this.meshes, ...this.curves]) m.materials = m.materials.map((x) => (x === id ? null : x));
      for (const o of this.objects) o.slotMaterial = o.slotMaterial.map((x) => (x === id ? null : x));
    } else if (id instanceof Image) {
      for (const n of this.shaderNodes()) if (n.props.get('image') === id) n.props.set('image', null);
    } else if (id instanceof Action) {
      for (const o of this.objects) if (o.animation?.action === id) o.animation = { ...o.animation, action: null, slot: 0 };
    } else if (id instanceof World) {
      if (this.scene.world === id) this.scene.world = null;
    } else if (id instanceof Collection) {
      for (const c of [this.scene.collection, ...this.collections]) c.children = c.children.filter((x) => x !== id);
      if (this.activeCollection === id) this.activeCollection = this.scene.collection;
    }
  }

  private shaderNodes(): ShaderNode[] {
    return [...this.materials, ...this.worlds].flatMap((t) => t.nodes);
  }

  /** How many users an ID has, as Blender counts them for the cases scripts read */
  users(id: ID): number {
    if (id instanceof Mesh || id instanceof Curve || id instanceof Camera || id instanceof Light) return this.objects.filter((o) => o.data === id).length + (id.useFakeUser ? 1 : 0);
    if (id instanceof Material) return [...this.meshes, ...this.curves].reduce((n, m) => n + m.materials.filter((x) => x === id).length, 0) + this.objects.reduce((n, o) => n + o.slotMaterial.filter((x) => x === id).length, 0) + (id.useFakeUser ? 1 : 0);
    if (id instanceof Obj) return [this.scene.collection, ...this.collections].filter((c) => c.objects.includes(id)).length;
    if (id instanceof Image) return this.shaderNodes().filter((n) => n.props.get('image') === id).length + (id.useFakeUser ? 1 : 0);
    if (id instanceof Action) return this.objects.filter((o) => o.animation?.action === id).length + (id.useFakeUser ? 1 : 0);
    if (id instanceof World) return this.scene.world === id ? 1 : 0;
    if (id instanceof Collection) return [this.scene.collection, ...this.collections].filter((c) => c.children.includes(id)).length;
    return 1;
  }
}
