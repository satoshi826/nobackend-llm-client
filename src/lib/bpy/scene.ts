// Blender's data: the ID blocks (objects, meshes, materials, cameras, lights, worlds, collections), the scene with its
// view layer (which holds what is selected and the active object) and the mode. Values are stored as Blender stores
// them (32-bit floats), so what a script reads back is what Blender would give it
import type { BMesh, SelectMode } from './bmesh';
import { toSrgb } from './colors';
import { Column } from './columns';
import { startMapping, type CurveMapping } from './curve-mapping';
import type { Bone, PoseBone } from './bones';
import type { Constraint } from './constraints';
import { f32, f32v, identity, invert, mul, type Mat4, type Quat, type Vec3 } from './math';
import { MeshData } from './mesh';
import { placeAt, placeOf, withDelta, withoutDelta, type Placed } from './placed';
import { endOf, holderOf, NODE_MENUS, startItems, withItems, type NodeItems } from './node-items';
import GEOMETRY from './geometry-nodes.json';
import NODES from './shader-nodes.json';
import { parentMatrix, parentPlace, worldOf } from './stands';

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

export type IdKind = 'objects' | 'actions' | 'images' | 'meshes' | 'curves' | 'metaballs' | 'lattices' | 'armatures' | 'fonts' | 'materials' | 'cameras' | 'lights' | 'worlds' | 'textures' | 'node_groups' | 'collections' | 'scenes';

/** Blender's name for each kind */
export const ID_TYPES: Record<IdKind, string> = { objects: 'Object', actions: 'Action', images: 'Image', meshes: 'Mesh', curves: 'Curve', metaballs: 'MetaBall', lattices: 'Lattice', armatures: 'Armature', fonts: 'VectorFont', materials: 'Material', cameras: 'Camera', lights: 'Light', worlds: 'World', textures: 'Texture', node_groups: 'NodeGroup', collections: 'Collection', scenes: 'Scene' };
/** The two letters Blender knows each by */
export const ID_LETTERS: Record<IdKind, string> = { objects: 'OB', actions: 'AC', images: 'IM', meshes: 'ME', curves: 'CU', metaballs: 'MB', lattices: 'LT', armatures: 'AR', fonts: 'VF', materials: 'MA', cameras: 'CA', lights: 'LA', worlds: 'WO', textures: 'TE', node_groups: 'NT', collections: 'GR', scenes: 'SC' };
/** Its names for the kinds that actions move, by these letters: KE is the shape keys of a mesh. And for those a driver may look at too */
export const MOVED_KINDS: Record<string, string> = { OBJECT: 'OB', KEY: 'KE', CURVE: 'CU', META: 'MB', LATTICE: 'LT', ARMATURE: 'AR', MATERIAL: 'MA', CAMERA: 'CA', LIGHT: 'LA', WORLD: 'WO', TEXTURE: 'TE', NODETREE: 'NT', SCENE: 'SC' };
export const ID_KINDS: Record<string, string> = { ...MOVED_KINDS, MESH: 'ME', COLLECTION: 'GR', IMAGE: 'IM', ACTION: 'AC' };
export const kindOfLetters = (letters: string): string | undefined => Object.keys(ID_KINDS).find((k) => ID_KINDS[k] === letters);
export const isIdKind = (k: string): k is IdKind => Object.hasOwn(ID_TYPES, k);

export abstract class ID {
  abstract readonly kind: IdKind;
  name = '';
  /** Custom properties (obj["key"] = value), exported as extras */
  props = new Map<string, unknown>();
  removed = false;
  useFakeUser = false;
}

/** What actions and drivers may move */
export abstract class Movable extends ID {
  animation: Animation | null = null;
}

export class Mesh extends ID {
  readonly kind = 'meshes';
  data = new MeshData();
  materials: (Material | null)[] = [];
  /** The name of its shape keys as a whole (Blender's Key), and what animates them */
  keyName = 'Key';
  animation: Animation | null = null;
  /** What bpy.ops.object.voxel_remesh makes of it: the voxel size, and whether it keeps the volume and the attributes */
  remesh = { size: f32(0.1), volume: true, attributes: true };
  /** What is edited while an object with it is in edit mode; its data is as it was until that is left */
  edit: BMesh | null = null;
}

export type HandleType = 'FREE' | 'AUTO' | 'VECTOR' | 'ALIGNED';
export interface BezierPoint {
  co: Vec3;
  handleLeft: Vec3;
  handleRight: Vec3;
  handleLeftType: HandleType;
  handleRightType: HandleType;
  /** Whether the left handle, the point and the right handle are selected; without it none is */
  selected?: [boolean, boolean, boolean];
  radius: number;
  tilt: number;
}
export interface SplinePoint {
  /** The place, and how much the point weighs in a NURBS spline */
  co: [number, number, number, number];
  radius: number;
  tilt: number;
}
export interface Spline {
  type: 'BEZIER' | 'POLY' | 'NURBS';
  bezierPoints: BezierPoint[];
  points: SplinePoint[];
  resolutionU: number;
  useCyclicU: boolean;
  /** How many points shape each place of a NURBS spline, whether it reaches its ends, and whether its knots are a Bézier curve's */
  orderU: number;
  useEndpointU: boolean;
  useBezierU: boolean;
  useSmooth: boolean;
  materialIndex: number;
}
export const newBezierPoint = (): BezierPoint => ({ co: [0, 0, 0], handleLeft: [0, 0, 0], handleRight: [0, 0, 0], handleLeftType: 'FREE', handleRightType: 'FREE', radius: 1, tilt: 0 });
export const newSplinePoint = (): SplinePoint => ({ co: [0, 0, 0, 0], radius: 1, tilt: 0 });
export const newSpline = (type: Spline['type'], resolutionU: number): Spline => ({
  type,
  bezierPoints: type === 'BEZIER' ? [newBezierPoint()] : [],
  points: type === 'BEZIER' ? [] : [newSplinePoint()],
  resolutionU,
  useCyclicU: false,
  orderU: 4,
  useEndpointU: false,
  useBezierU: false,
  useSmooth: true,
  materialIndex: 0
});

/** Curve data (bpy.data.curves of type 'CURVE'): splines, made into a mesh by a round bevel (curve-mesh.ts) or, in 2D, by filling them (outline.ts) */
export class Curve extends Movable {
  readonly kind = 'curves';
  dimensions: '2D' | '3D' = '2D';
  bevelDepth = 0;
  bevelResolution = 4;
  /** What is drawn along the splines: a circle, or the splines of a curve object */
  bevelMode: 'ROUND' | 'OBJECT' = 'ROUND';
  bevelObject: Obj | null = null;
  /** A curve object whose height over its width says how thick each place is, and what that does to the points' radius */
  taperObject: Obj | null = null;
  taperRadiusMode: 'OVERRIDE' | 'MULTIPLY' | 'ADD' = 'OVERRIDE';
  /** Whether the taper runs over the part between the factors, not the whole spline */
  useMapTaper = false;
  /** The part of each spline that has a bevel, and what the factors count: samples, or lengths */
  bevelFactorStart = 0;
  bevelFactorEnd = 1;
  bevelFactorMappingStart: FactorMapping = 'RESOLUTION';
  bevelFactorMappingEnd: FactorMapping = 'RESOLUTION';
  useFillCaps = false;
  resolutionU = 12;
  extrude = 0;
  offset = 0;
  /** Which sides are filled (2D), or bevelled without the half behind them (3D) */
  fillFront = false;
  fillBack = false;
  /** What fills a flat curve, and what counts as inside where outlines cross or lie in each other: Sweep Line takes no notice of the rule */
  fillSolver: 'SWEEP_LINE' | 'CDT' = 'SWEEP_LINE';
  fillRule: 'EVEN_ODD' | 'NONZERO' = 'EVEN_ODD';
  splines: Spline[] = [];
  materials: (Material | null)[] = [];
  /** How a 3D spline is turned along its length, and how much that is smoothed */
  twistMode: 'Z_UP' | 'MINIMUM' | 'TANGENT' = 'MINIMUM';
  twistSmooth = 0;
  /** Whether what follows it goes along it, and how far: evalTime of pathDuration */
  usePath = false;
  usePathFollow = false;
  pathDuration = 100;
  evalTime = 0;
  /** What a Curve modifier takes from it */
  useRadius = true;
  useStretch = false;
  useDeformBounds = false;

  get fillMode(): FillMode {
    if (this.fillFront && this.fillBack) return this.dimensions === '2D' ? 'BOTH' : 'HALF';
    return this.fillFront ? 'FRONT' : this.fillBack ? 'BACK' : this.dimensions === '2D' ? 'NONE' : 'FULL';
  }
}
export const FACTOR_MAPPINGS = ['RESOLUTION', 'SEGMENTS', 'SPLINE'] as const;
export type FactorMapping = (typeof FACTOR_MAPPINGS)[number];
export type FillMode = 'FULL' | 'BACK' | 'FRONT' | 'HALF' | 'NONE' | 'BOTH';

export const META_TYPES = ['BALL', 'CAPSULE', 'PLANE', 'ELLIPSOID', 'CUBE'] as const;
export interface MetaElement {
  type: (typeof META_TYPES)[number];
  co: Vec3;
  rotation: Quat;
  radius: number;
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  stiffness: number;
  useNegative: boolean;
  useScaleStiffness: boolean;
  select: boolean;
  hide: boolean;
}
export function newMetaElement(type: MetaElement['type'] = 'BALL'): MetaElement {
  const [sizeX, sizeY, sizeZ] = type === 'ELLIPSOID' ? [f32(1.2), f32(0.8), 1] : [1, 1, 1];
  return { type, co: [0, 0, 0], rotation: [1, 0, 0, 0], radius: 2, sizeX, sizeY, sizeZ, stiffness: 2, useNegative: false, useScaleStiffness: true, select: false, hide: false };
}
export const META_UPDATES = ['UPDATE_ALWAYS', 'HALFRES', 'FAST', 'NEVER'] as const;

/** Metaballs (bpy.data.metaballs): elements that melt into one surface with those of the objects of the same name (metaball.ts) */
export class MetaBall extends Movable {
  readonly kind = 'metaballs';
  resolution = f32(0.4);
  /** The resolution of a render; nothing here renders metaballs */
  renderResolution = f32(0.2);
  threshold = f32(0.6);
  updateMethod: (typeof META_UPDATES)[number] = 'UPDATE_ALWAYS';
  elements: MetaElement[] = [];
  materials: (Material | null)[] = [];
}

export const LATTICE_INTERPOLATIONS = ['KEY_LINEAR', 'KEY_CARDINAL', 'KEY_CATMULL_ROM', 'KEY_BSPLINE'] as const;
type LatticeInterpolation = (typeof LATTICE_INTERPOLATIONS)[number];
/** A lattice's point: where it rests, and where it has been moved to, which bends what the lattice deforms */
export interface LatticePoint {
  co: Vec3;
  coDeform: Vec3;
  select: boolean;
}

/** Lattices (bpy.data.lattices): a box of points that deforms what has a Lattice modifier with it (mod-lattice.ts) */
export class Lattice extends Movable {
  readonly kind = 'lattices';
  pointsU = 2;
  pointsV = 2;
  pointsW = 2;
  interpolationU: LatticeInterpolation = 'KEY_BSPLINE';
  interpolationV: LatticeInterpolation = 'KEY_BSPLINE';
  interpolationW: LatticeInterpolation = 'KEY_BSPLINE';
  useOutside = false;
  vertexGroup = '';
  /** Where the first point rests, and how far the next one is, along each axis */
  start: Vec3 = [-0.5, -0.5, -0.5];
  step: Vec3 = [1, 1, 1];
  /** Along u first, then v, then w */
  points: LatticePoint[] = [];
  /** A mesh of a vertex per point, which has the vertex groups of the points */
  data = new MeshData();

  constructor() {
    super();
    this.rest();
  }

  /** Puts every point where it rests */
  rest(): void {
    const { activeGroup, groups } = this.data;
    this.data = new MeshData();
    const counts = [this.pointsU, this.pointsV, this.pointsW];
    this.points = Array.from({ length: this.pointsU * this.pointsV * this.pointsW }, (_, i) => {
      const places = [i % this.pointsU, Math.floor(i / this.pointsU) % this.pointsV, Math.floor(i / (this.pointsU * this.pointsV))];
      const co: Vec3 = [0, 0, 0];
      for (let a = 0; a < 3; a++) co[a] = counts[a] === 1 ? 0 : f32((this.start[a] ?? 0) + (places[a] ?? 0) * (this.step[a] ?? 0));
      this.data.addVert(...co);
      return { co, coDeform: [...co], select: false };
    });
    // A new number of points leaves the groups without any
    Object.assign(this.data, { activeGroup, groups: groups.map((g) => ({ ...g, w: this.points.map(() => -1) })) });
  }
}

export const ALIGN_X = ['LEFT', 'CENTER', 'RIGHT', 'JUSTIFY', 'FLUSH'] as const;
export const ALIGN_Y = ['TOP', 'TOP_BASELINE', 'CENTER', 'BOTTOM_BASELINE', 'BOTTOM'] as const;

/** The path of the font Blender comes with, which no file holds */
export const BUILT_IN = '<builtin>';
/** Fonts (bpy.data.fonts): the file of one, which text.ts reads */
export class VectorFont extends ID {
  readonly kind = 'fonts';
  path = BUILT_IN;
  /** Its file; none for the built-in one, and for one that was not where the path says */
  bytes?: Uint8Array;
  /** Whether its file is in the scene, not beside it */
  held = false;
}
/** How a character of a text differs from the rest */
export interface CharFormat {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  smallCaps: boolean;
  materialIndex: number;
  /** How much further the next one is, in fortieths of this one's width */
  kerning: number;
}
export const newFormat = (): CharFormat => ({ bold: false, italic: false, underline: false, smallCaps: false, materialIndex: 0, kerning: 0 });
/** A box a text runs into, from its upper left; without a width or a height as wide or as high as the text */
export interface TextBox {
  x: number;
  y: number;
  width: number;
  height: number;
}
export const FONTS_OF_TEXT = ['font', 'fontBold', 'fontItalic', 'fontBoldItalic'] as const;
export const OVERFLOWS = ['NONE', 'SCALE', 'TRUNCATE'] as const;

/** Text (bpy.data.curves of type 'FONT'): its letters are outlines from its fonts (text.ts) */
export class TextCurve extends Curve {
  override fillFront = true;
  override fillBack = true;
  override fillSolver: Curve['fillSolver'] = 'CDT';
  override fillRule: Curve['fillRule'] = 'NONZERO';
  body = 'Text';
  /** Of its characters, those that differ, by where they are; a new body has none */
  formats = new Map<number, CharFormat>();
  /** Without one, the built-in font */
  font: VectorFont | null = null;
  fontBold: VectorFont | null = null;
  fontItalic: VectorFont | null = null;
  fontBoldItalic: VectorFont | null = null;
  boxes: TextBox[] = [{ x: 0, y: 0, width: 0, height: 0 }];
  /** From 1 */
  activeBox = 1;
  overflow: (typeof OVERFLOWS)[number] = 'NONE';
  /** The curve its lines run along */
  followCurve: Obj | null = null;
  smallCaps = 0.75;
  underlinePosition = 0;
  underlineHeight = f32(0.05);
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

/** The bones of a skeleton (bpy.data.armatures); how they are posed is on the object */
export class Armature extends Movable {
  readonly kind = 'armatures';
  /** A bone before those that hang on it */
  bones: Bone[] = [];
  /** The bones being edited, while it is in edit mode: in the order they were made */
  editBones: Bone[] | null = null;
  /** The ids of the active bone and of the bone made last */
  active = 0;
  last = 0;
  posePosition: 'POSE' | 'REST' = 'POSE';
  displayType = 'OCTAHEDRAL';
}

/** The file of a picture, whose first bytes say what it is */
export interface ImageFile {
  /** As Blender names it; glTF holds the first three */
  format: 'PNG' | 'JPEG' | 'WEBP' | 'TARGA' | 'BMP' | 'TIFF' | 'HDR' | 'OPEN_EXR';
  bytes: Uint8Array;
  /** Bits a pixel, as Blender counts them: a channel of a PNG with 16 has 32 */
  depth: number;
  /** Tells it from another file a script wrote to the same path */
  crc: number;
}
export const COLORSPACES = ['sRGB', 'Non-Color', 'Linear Rec.709'] as const;
/** A channel from 0 to 1 as a byte */
export const toByte = (x: number): number => Math.round(f32(Math.min(1, Math.max(0, x)) * 255));

/** A picture: the bottom row first, red, green, blue and alpha */
export class Image extends ID {
  readonly kind = 'images';
  width = 0;
  height = 0;
  /** The file it was read from, and the path a script gave for it */
  file?: ImageFile;
  path = '';
  /** What save() writes, when a script says it */
  format?: 'PNG' | 'JPEG';
  /** Whether its alpha is written to the file */
  alpha = false;
  /** Whether it keeps numbers of any size, not 8 bits a channel */
  float = false;
  /** The pixels a script or a bake gave it, 0 to 255 or, with float, 0 to 1 and beyond; of a file that is as it was, its own count */
  pixels: Uint8Array | Float32Array = new Uint8Array();
  colorspace: (typeof COLORSPACES)[number] = 'sRGB';
  /** Whether its alpha says how much of the color shows, or is a channel of its own: glTF has the pixels alike */
  alphaMode: 'STRAIGHT' | 'CHANNEL_PACKED' = 'STRAIGHT';
  /** Whether its file is in the scene, not beside it */
  held = false;
  /** The pixels as pack() keeps them */
  packed?: Uint8Array | Float32Array;
  /** Whether they were written after that */
  dirty = false;

  /** Its file, unless its pixels were changed since */
  get unchanged(): ImageFile | undefined {
    return this.dirty ? undefined : this.file;
  }

  /** Reads its pixels again, as Blender does for a copy or another color space: what is not packed is lost */
  reload(): void {
    this.dirty = false;
    this.pixels = this.file ? new Uint8Array() : this.packed?.slice() ?? this.blank();
  }

  /** Black pixels, which nothing shows through */
  blank(): Uint8Array | Float32Array {
    const n = this.width * this.height * 4;
    return this.float ? new Float32Array(n).map((_, i) => (i % 4 === 3 ? 1 : 0)) : new Uint8Array(n).map((_, i) => (i % 4 === 3 ? 255 : 0));
  }

  /** The pixels as Blender's exporter writes them to a file: without alpha, those not packed are darkened by theirs */
  written(): Uint8Array {
    const { pixels } = this;
    // A file has colors as a screen shows them
    const linear = this.colorspace === 'Linear Rec.709';
    const shown = (x: number, i: number): number => (linear && i % 4 < 3 ? toSrgb(x) : x);
    if (pixels instanceof Float32Array) return Uint8Array.from(pixels, (x, i) => toByte(i % 4 < 3 ? shown(x, i) / (pixels[i | 3] || 1) : x));
    if (this.packed instanceof Uint8Array && !this.dirty) return this.packed;
    const bytes = linear ? pixels.map((x, i) => toByte(shown(x / 255, i))) : pixels;
    return this.alpha ? bytes : bytes.map((x, i) => Math.floor((x * (bytes[i | 3] ?? 255)) / 255));
  }
}

/** An object, material or other ID, or none, where the socket is of one. Of a menu, the number of the choice, whatever that
 * is called now (menus.ts): -1 where a group has none */
export type SocketValue = number | boolean | number[] | string | ID | null;

/** A socket of a node type: its name, identifier, Blender's socket type, its default and whether it is off */
export interface SocketType {
  n: string;
  id: string;
  t: string;
  d?: SocketValue;
  off?: boolean;
  /** Its class, where that is not the plain one of its type: NodeSocketFloatFactor */
  c?: string;
  /** Takes any number of links, in the order of the tree's */
  many?: boolean;
}
export interface Sockets {
  inputs: SocketType[];
  outputs: SocketType[];
}
/** The class of a socket by its type, after NodeSocket */
export const SOCKET_CLASSES: Record<string, string | undefined> = {
  VALUE: 'Float', VECTOR: 'Vector', RGBA: 'Color', SHADER: 'Shader', INT: 'Int', ROTATION: 'Rotation', STRING: 'String', BOOLEAN: 'Bool', MATRIX: 'Matrix', MENU: 'Menu',
  GEOMETRY: 'Geometry', OBJECT: 'Object', COLLECTION: 'Collection', IMAGE: 'Image', MATERIAL: 'Material', FONT: 'Font', SOUND: 'Sound', BUNDLE: 'Bundle', CLOSURE: 'Closure', CUSTOM: 'Virtual'
};
export const socketClass = ({ c, t }: Pick<SocketType, 'c' | 't'>): string => c ?? `NodeSocket${SOCKET_CLASSES[t] ?? 'Virtual'}`;
/** A shader node type as Blender 5.3 makes one (shader-nodes.json, read from Blender) */
export interface ShaderNodeType extends Sockets {
  type: string;
  name: string;
  world: boolean;
  props: Record<string, { t: string; d: unknown; items?: string[]; min?: number; max?: number }>;
  /** Which sockets are on: a 1 or 0 for each input, then each output, by the values of the settings that switch them */
  on?: { by: string[]; when: Record<string, string | undefined> };
  /** The sockets it has instead, by the values of the same settings, or the values that have the same: a Random Value of vectors */
  forms?: Record<string, Sockets | string | undefined>;
}
/** Where a new link makes a group a new socket in Blender's window */
const EXTEND: SocketType = { n: '', id: '__extend__', t: 'CUSTOM' };
const passing = (t: string, d?: SocketValue, c?: string): Sockets => ({ inputs: [{ n: 'Input', id: 'Input', t, d, c }], outputs: [{ n: 'Output', id: 'Output', t, c, ...(t === 'MENU' && { d }) }] });
/** What a reroute starts with by the type of its socket, whatever the socket before it holds. A menu's is chosen elsewhere */
const REROUTED: Record<string, SocketValue | undefined> = { VALUE: 0, INT: 0, BOOLEAN: false, VECTOR: [0, 0, 0], RGBA: [0, 0, 0, 1], ROTATION: [0, 0, 0], STRING: '', MENU: -1 };
/** Those that the trees of every kind have. The sockets of a Group Input and a Group Output are those of the group they are in */
const COMMON_NODES: Record<string, ShaderNodeType> = {
  NodeGroupInput: { type: 'GROUP_INPUT', name: 'Group Input', world: false, inputs: [], outputs: [EXTEND], props: {} },
  NodeGroupOutput: { type: 'GROUP_OUTPUT', name: 'Group Output', world: false, inputs: [EXTEND], outputs: [], props: { is_active_output: { t: 'boolean', d: false } } },
  NodeReroute: { type: 'REROUTE', name: 'Reroute', world: false, ...passing('RGBA', REROUTED.RGBA), props: {} },
  NodeFrame: { type: 'FRAME', name: 'Frame', world: false, inputs: [], outputs: [], props: { shrink: { t: 'boolean', d: true }, label_size: { t: 'int', d: 20, min: 1, max: 32767 } } }
};
/** The table has the names of what menus start with, or none where they lead to no choices yet */
const byNumber = (idname: string, { inputs, outputs }: Sockets): Sockets => {
  const start = (s: SocketType): SocketType => (s.t === 'MENU' ? { ...s, d: NODE_MENUS[idname]?.[s.id]?.[typeof s.d === 'string' ? s.d : ''] ?? 0 } : s);
  return { inputs: inputs.map(start), outputs: outputs.map(start) };
};
/** Those of geometry node trees (geometry-nodes.json, read from Blender) */
const GEOMETRY_NODES: Record<string, ShaderNodeType> = Object.fromEntries(Object.entries<Omit<ShaderNodeType, 'world'>>(GEOMETRY).map(([k, v]) => [k, {
  ...v, ...byNumber(k, v), world: false,
  ...(v.forms && { forms: Object.fromEntries(Object.entries(v.forms).map(([set, form]) => [set, typeof form === 'object' ? byNumber(k, form) : form])) }),
  // Its value is a menu's
  ...(k === 'FunctionNodeInputMenu' && { props: { value: { t: 'menu', d: 0 } } })
}]));
export const NODE_TYPES: Record<string, ShaderNodeType | undefined> = {
  ...GEOMETRY_NODES,
  // Of one that both have, theirs says the classes of its sockets, and the rotations a Mix takes there
  ...Object.fromEntries(Object.entries(NODES).map(([k, v]) => [k, { ...v, ...GEOMETRY_NODES[k], world: v.world }])),
  ...COMMON_NODES
};
/** Whether nodes of a type show a group: what they are given is in `node_tree` */
export const showsGroup = (idname: string): boolean => idname === 'ShaderNodeGroup' || idname === 'GeometryNodeGroup';

/** A stop of a color ramp */
export interface RampStop {
  position: number;
  color: number[];
}

export interface Ramp {
  stops: RampStop[];
  interpolation: string;
  colorMode: string;
}

/** A node of a tree: its inputs' values by identifier, and its settings */
export class ShaderNode {
  inputs = new Map<string, SocketValue>();
  props = new Map<string, unknown>();
  /** The outputs given a value: an RGB or Value node's, and what a group's said when they were made */
  outputs = new Map<string, SocketValue>();
  /** A Color Ramp node's stops, with its interpolation */
  ramp: Ramp | undefined;
  /** The curves of a Float Curve, RGB Curves or Vector Curves node */
  mapping: CurveMapping | undefined;
  location: [number, number] = [0, 0];
  label = '';
  select = true;
  /** Its links go past it: it does nothing */
  mute = false;
  hide = false;
  /** Where it is not the one of its type */
  width?: number;
  /** Shown when it has its own color */
  color?: number[];
  hasColor = false;
  /** The frame it is in, from whose corner its place is told */
  parent?: ShaderNode;
  /** The group whose tree it is in */
  group?: NodeGroup;
  /** What a file calls it, by which modifiers and other files know it; 0 for one that is in none yet */
  uid = 0;
  /** The items it holds of its own, by Blender's names for their lists */
  readonly items: Map<string, NodeItems> | undefined;
  /** The node that ends the zone this one begins: its items give this one sockets too */
  pair?: ShaderNode;
  /** The sockets of this one, where its type does not say them */
  sockets?: Sockets;
  name: string;
  readonly idname: string;
  private readonly made: ShaderNodeType;
  /** unknown: what a file says of a node whose type bpy does not have */
  constructor(name: string, idname: string, unknown?: ShaderNodeType) {
    this.name = name;
    this.idname = idname;
    const kind = NODE_TYPES[idname] ?? unknown;
    if (!kind) throw new BpyError('RuntimeError', `Node type ${idname} undefined`);
    this.made = kind;
    this.items = startItems(idname);
    if (showsGroup(idname)) this.props.set('node_tree', null);
    this.fillInputs();
    for (const [k, p] of Object.entries(kind.props)) this.props.set(k, typeof p.d === 'number' && p.t === 'float' ? f32(p.d) : p.d);
    if (idname === 'ShaderNodeValToRGB') this.ramp = { stops: [{ position: 0, color: [0, 0, 0, 1] }, { position: 1, color: [1, 1, 1, 1] }], interpolation: 'LINEAR', colorMode: 'RGB' };
    this.mapping = startMapping(idname);
  }
  /** Whether bpy has its type */
  get isKnown(): boolean {
    return NODE_TYPES[this.idname] !== undefined;
  }
  /** Its type, with the sockets this one has: a Group node has those of its group */
  get kind(): ShaderNodeType {
    const { form, pair } = this;
    const holder = this.items ? this : pair;
    return holder?.items && !this.sockets ? { ...form, ...withItems(form, holder.idname, holder.items, holder === pair) } : form;
  }
  /** Its type, set as it is, before the items it holds */
  private get form(): ShaderNodeType {
    const { made, group } = this;
    const shown = this.props.get('node_tree');
    if (shown instanceof NodeGroup) return { ...made, inputs: shown.inputs, outputs: shown.outputs };
    if (group && this.idname === 'NodeGroupInput') return { ...made, outputs: [...group.inputs, ...made.outputs] };
    if (group && this.idname === 'NodeGroupOutput') return { ...made, inputs: [...group.outputs, ...made.inputs] };
    const own = this.sockets ?? (this.pair && holderOf(this.pair.idname)?.paired) ?? made.forms?.[this.setTo(made)];
    const form = typeof own === 'string' ? made.forms?.[own] : own;
    return typeof form === 'object' ? { ...made, ...form } : made;
  }
  get isTexture(): boolean {
    return this.idname.startsWith('ShaderNodeTex') && this.idname !== 'ShaderNodeTexCoord';
  }
  /** The values of the settings that say which sockets it has */
  private setTo({ on }: ShaderNodeType): string {
    return on ? on.by.map((k) => String(this.props.get(k))).join('|') : '';
  }
  /** Whether a socket is there in what the node is set to do */
  isOn(socket: SocketType): boolean {
    const { inputs, outputs, on } = this.form;
    const i = [...inputs, ...outputs].indexOf(socket);
    const now = i < 0 ? undefined : on?.when[this.setTo(this.form)];
    return now ? now[i] === '1' : !socket.off;
  }
  /** Gives the sockets that have no value yet the one they start with. What a group gives keeps it, whatever the group says later */
  fillInputs(): void {
    const { inputs, outputs } = this.kind;
    const ofGroup = this.idname === 'NodeGroupInput' || showsGroup(this.idname);
    for (const [sockets, values] of [[inputs, this.inputs], [ofGroup ? outputs.filter((s) => !(s.d instanceof ID)) : [], this.outputs]] as const) {
      for (const s of sockets) if (s.d !== undefined && !values.has(s.id)) values.set(s.id, typeof s.d === 'number' ? f32(s.d) : Array.isArray(s.d) ? f32v(s.d) : s.d);
    }
  }
  /** Lets go of the values of sockets it has no more */
  fit(): void {
    const { inputs, outputs } = this.kind;
    for (const [sockets, values] of [[inputs, this.inputs], [outputs, this.outputs]] as const) {
      for (const id of values.keys()) if (!sockets.some((s) => s.id === id)) values.delete(id);
    }
    this.fillInputs();
  }
  /** The type of the node that ends the zone this one begins */
  get end(): string | undefined {
    return endOf(this.idname);
  }
  /** Makes a reroute one of what comes into it */
  carry({ t, d, c }: SocketType): void {
    this.sockets = passing(t, t === 'VECTOR' && Array.isArray(d) ? d.map(() => 0) : (REROUTED[t] ?? d), c);
    this.inputs.clear();
    this.fillInputs();
  }
  outputValue(id: string): SocketValue | undefined {
    return this.outputs.get(id) ?? this.kind.outputs.find((o) => o.id === id)?.d;
  }
}

/** What a group is given, or gives (out). props: what else is said of it, by Blender's names (min_value, description) */
export interface GroupSocket extends SocketType {
  out: boolean;
  /** The identifier of the panel it is in */
  panel?: number;
  props: Map<string, unknown>;
}
export interface GroupPanel {
  id: number;
  name: string;
  panel?: number;
  description: string;
  closed: boolean;
}
/** A group of nodes, which a Group node or a modifier shows */
export class NodeGroup extends Movable implements NodeTree {
  readonly kind = 'node_groups';
  /** ShaderNodeTree or GeometryNodeTree */
  idname = 'ShaderNodeTree';
  /** In the order of Blender's list, where the panels of a level come after its sockets */
  sockets: GroupSocket[] = [];
  panels: GroupPanel[] = [];
  /** The number of the next socket's or panel's identifier */
  next = 0;
  /** Whether Blender's window offers it as a modifier, and as a tool */
  isModifier = false;
  isTool = false;
  nodes: ShaderNode[] = [];
  links: NodeLink[] = [];
  activeNode: ShaderNode | null = null;
  activeTexture: ShaderNode | null = null;
  get inputs(): GroupSocket[] {
    return this.sockets.filter((s) => !s.out);
  }
  get outputs(): GroupSocket[] {
    return this.sockets.filter((s) => s.out);
  }
  /** What a panel holds, or the group itself, in Blender's order */
  itemsIn(panel?: number): (GroupSocket | GroupPanel)[] {
    return [...this.sockets.filter((s) => s.panel === panel), ...this.panels.filter((p) => p.panel === panel)];
  }
  /** All of them, each panel followed by what it holds */
  items(panel?: number): (GroupSocket | GroupPanel)[] {
    return this.itemsIn(panel).flatMap((x) => ('t' in x ? [x] : [x, ...this.items(x.id)]));
  }
  /** Puts them where Blender has them after a change: in a panel, what turns it on is first, then what goes out, then what comes in */
  arrange(): void {
    const rank = (s: GroupSocket): number => (s.props.get('is_panel_toggle') === true ? 0 : s.out ? 1 : 2);
    this.sockets.sort((a, b) => rank(a) - rank(b));
    const all = this.items();
    this.sockets = all.flatMap((x) => ('t' in x ? [x] : []));
    this.panels = all.flatMap((x) => ('t' in x ? [] : [x]));
  }
}

/** A tree's nodes and links, as materials and worlds have them */
export interface NodeTree {
  nodes: ShaderNode[];
  links: NodeLink[];
  /** The one of its nodes that is active */
  activeNode: ShaderNode | null;
  /** The texture node that was active last: a bake goes into its image */
  activeTexture: ShaderNode | null;
}

/** Whether an input of a node has a link into it */
export function linkedInput(t: NodeTree, n: ShaderNode, socket: string): boolean {
  return t.links.some((l) => l.to === n && l.toSocket === socket);
}

export class Material extends Movable {
  readonly kind = 'materials';
  diffuseColor = f32v([0.8, 0.8, 0.8, 1]);
  metallic = 0;
  roughness = f32(0.4);
  useBackfaceCulling = false;
  surfaceRenderMethod = 'DITHERED';
  nodes: ShaderNode[] = [];
  /** The links of the tree: so far only the default BSDF → Material Output */
  links: NodeLink[] = [];
  activeNode: ShaderNode | null;
  activeTexture: ShaderNode | null = null;
  /** The name of its nodes as a whole, and what moves them */
  nodesName = 'Shader Nodetree';
  nodeAnimation: Animation | null = null;
  constructor() {
    super();
    const bsdf = new ShaderNode('Principled BSDF', 'ShaderNodeBsdfPrincipled');
    bsdf.location = [10, 300];
    const output = new ShaderNode('Material Output', 'ShaderNodeOutputMaterial');
    output.location = [300, 300];
    this.nodes = [bsdf, output];
    this.links = [{ from: bsdf, fromSocket: 'BSDF', to: output, toSocket: 'Surface' }];
    this.activeNode = output;
  }
  /** The Principled BSDF that feeds the output's surface, as the glTF exporter finds it */
  surfaceBsdf(): ShaderNode | undefined {
    return this.surfaceNode('ShaderNodeBsdfPrincipled');
  }
  /** The Material Output in use */
  get output(): ShaderNode | undefined {
    return outputIn(this.nodes, 'ShaderNodeOutputMaterial');
  }
  /** The node of this type that feeds the output's surface */
  surfaceNode(idname: string): ShaderNode | undefined {
    const out = this.output;
    const link = this.links.find((l) => l.to === out && l.toSocket === 'Surface');
    return link && link.from.idname === idname ? link.from : undefined;
  }
}

export class Camera extends Movable {
  readonly kind = 'cameras';
  type: 'PERSP' | 'ORTHO' = 'PERSP';
  lens = 50;
  sensorWidth = 36;
  sensorHeight = 24;
  sensorFit: 'AUTO' | 'HORIZONTAL' | 'VERTICAL' = 'AUTO';
  clipStart = f32(0.1);
  clipEnd = 1000;
  orthoScale = 6;
  shiftX = 0;
  shiftY = 0;
  lensUnit = 'MILLIMETERS';
  /** Depth of field: what is kept sharp, an object or what lies so far away, and how much blurs before and behind it */
  useDof = false;
  focusObject: Obj | null = null;
  focusDistance = 10;
  fStop = f32(2.8);
  /** The field of view the lens gives across the sensor's fitted side (Camera.angle) */
  get angle(): number {
    const sensor = this.sensorFit === 'VERTICAL' ? this.sensorHeight : this.sensorWidth;
    return 2 * Math.atan(sensor / 2 / this.lens);
  }
}

export const LIGHT_SHAPES = ['SQUARE', 'RECTANGLE', 'DISK', 'ELLIPSE'] as const;
export type LightType = 'POINT' | 'SUN' | 'SPOT' | 'AREA';
export class Light extends Movable {
  readonly kind = 'lights';
  color = f32v([1, 1, 1]);
  energy = 10;
  shadowSoftSize = 0;
  spotSize = f32(Math.PI / 4);
  spotBlend = f32(0.15);
  angle = f32((0.526 * Math.PI) / 180);
  /** Area lights */
  shape: (typeof LIGHT_SHAPES)[number] = 'SQUARE';
  size = f32(0.25);
  sizeY = f32(0.25);
  spread = f32(Math.PI);
  useCustomDistance = false;
  cutoffDistance = 40;
  exposure = 0;
  normalize = true;
  type: LightType;
  constructor(type: LightType) {
    super();
    this.type = type;
  }
}

/** A texture, which modifiers go by */
export class Texture extends Movable {
  readonly kind = 'textures';
  type = 'NONE';
  /** The settings of its type, and of those it had before, by Blender's names (texture-rna.json) */
  settings = new Map<string, unknown>();
  /** The colors use_color_ramp gives it */
  ramp: Ramp | undefined;
}

export class World extends Movable {
  readonly kind = 'worlds';
  color = f32v([0.05, 0.05, 0.05]);
  nodes: ShaderNode[] = [];
  links: NodeLink[] = [];
  activeNode: ShaderNode | null;
  activeTexture: ShaderNode | null = null;
  /** The name of its nodes as a whole, and what moves them */
  nodesName = 'World Nodetree';
  nodeAnimation: Animation | null = null;
  constructor() {
    super();
    const bg = new ShaderNode('Background', 'ShaderNodeBackground');
    bg.inputs.set('Color', f32v([0.05, 0.05, 0.05, 1]));
    bg.location = [-200, 100];
    const output = new ShaderNode('World Output', 'ShaderNodeOutputWorld');
    output.location = [200, 100];
    this.nodes = [bg, output];
    this.links = [{ from: bg, fromSocket: 'Background', to: output, toSocket: 'Surface' }];
    this.activeNode = output;
  }
}

export interface NodeLink {
  from: ShaderNode;
  fromSocket: string;
  to: ShaderNode;
  toSocket: string;
  mute?: boolean;
}
/** The output in use among those of a type: the one made active, or the first */
export const outputIn = (nodes: ShaderNode[], idname: string): ShaderNode | undefined => {
  const outs = nodes.filter((n) => n.idname === idname);
  return outs.find((n) => n.props.get('is_active_output') === true) ?? outs[0];
};
/** Whether an ID has a tree of nodes */
export const hasNodes = (id: unknown): id is Material | World | NodeGroup => id instanceof Material || id instanceof World || id instanceof NodeGroup;
/** Whether a group leads to another through the groups in it, or is that one */
export const leadsTo = (from: NodeGroup, to: NodeGroup): boolean => from === to || from.nodes.some((n) => { const g = n.props.get('node_tree'); return g instanceof NodeGroup && leadsTo(g, to); });


export class Collection extends ID {
  readonly kind = 'collections';
  objects: Obj[] = [];
  children: Collection[] = [];
  /** Its objects and those of the collections in it, each once */
  allObjects(): Obj[] {
    return [...new Set([...this.objects, ...this.children.flatMap((c) => c.allObjects())])];
  }
  /** Itself, the collections in it, and those in them */
  withAll(): Collection[] {
    return [this, ...this.children.flatMap((c) => c.withAll())];
  }
  hideViewport = false;
  hideRender = false;
  /** The point of it that stands where an object shows it */
  instanceOffset: Vec3 = [0, 0, 0];
}

/** An object's data as Blender's messages name it */
export const dataType = (d: ID): string => (d instanceof MetaBall ? 'Metaball' : ID_TYPES[d.kind]);

export type ObjectType = 'MESH' | 'CURVE' | 'FONT' | 'META' | 'LATTICE' | 'ARMATURE' | 'CAMERA' | 'LIGHT' | 'EMPTY';
export type ObjectData = Mesh | Curve | MetaBall | Lattice | Armature | Camera | Light | null;
/** What an object with this data is */
export const typeWith = (d: ObjectData): ObjectType =>
  d instanceof Mesh ? 'MESH' : d instanceof TextCurve ? 'FONT' : d instanceof Curve ? 'CURVE' : d instanceof MetaBall ? 'META' : d instanceof Lattice ? 'LATTICE' : d instanceof Armature ? 'ARMATURE' : d instanceof Camera ? 'CAMERA' : d instanceof Light ? 'LIGHT' : 'EMPTY';
/** Whether an ID is data that an object can have */
export const isObjectData = (d: unknown): d is NonNullable<ObjectData> => d instanceof Mesh || d instanceof Curve || d instanceof MetaBall || d instanceof Lattice || d instanceof Armature || d instanceof Camera || d instanceof Light;
/** The data that has a surface, and so materials */
export type Surfaced = Mesh | Curve | MetaBall;
export const isSurfaced = (d: unknown): d is Surfaced => d instanceof Mesh || d instanceof Curve || d instanceof MetaBall;

/** A modifier on an object's stack: evaluated in order when the object's mesh is asked for with modifiers */
export interface Modifier {
  name: string;
  type: string;
  showViewport: boolean;
  showRender: boolean;
  /** On a curve: it moves the curve's points, not its surface */
  onSpline: boolean;
  /** Its settings, by Blender's property names */
  settings: Map<string, unknown>;
  /** Read from a .blend file: it may be set to what bpy cannot work out */
  fromFile?: boolean;
}

/** How an empty is drawn in Blender's window */
export const EMPTY_TYPES = ['PLAIN_AXES', 'ARROWS', 'SINGLE_ARROW', 'CIRCLE', 'CUBE', 'SPHERE', 'CONE', 'IMAGE'] as const;

export const INTERPOLATIONS = ['CONSTANT', 'LINEAR', 'BEZIER', 'SINE', 'QUAD', 'CUBIC', 'QUART', 'QUINT', 'EXPO', 'CIRC', 'BACK', 'BOUNCE', 'ELASTIC'] as const;
export type Interpolation = (typeof INTERPOLATIONS)[number];
export const EASINGS = ['AUTO', 'EASE_IN', 'EASE_OUT', 'EASE_IN_OUT'] as const;
export type Easing = (typeof EASINGS)[number];
export const KEY_HANDLES = ['FREE', 'ALIGNED', 'VECTOR', 'AUTO', 'AUTO_CLAMPED'] as const;
export type KeyHandle = (typeof KEY_HANDLES)[number];
export type Side = 'left' | 'right';
/** A key of an F-curve: its value, and how the curve runs on to the next */
export interface Key {
  frame: number;
  value: number;
  interpolation: Interpolation;
  easing?: Easing;
  back?: number;
  amplitude?: number;
  period?: number;
  /** The kinds of its handles: AUTO_CLAMPED where there is none */
  left?: KeyHandle;
  right?: KeyHandle;
  /** Where its handles are, from the key: those that were put there, or that a file has */
  at?: Partial<Record<Side, [number, number]>>;
}
/** What works on an F-curve's values, one after the other */
export interface FModifier {
  type: string;
  name: string;
  mute: boolean;
  /** Whether it works only from a frame to another, over how many of them it comes in and goes out */
  ranged: boolean;
  start: number;
  end: number;
  blendIn: number;
  blendOut: number;
  /** Whether it works only in part, and in which */
  partly: boolean;
  influence: number;
  /** Its settings, by Blender's property names */
  settings: Map<string, unknown>;
  /** The points of an Envelope, in the order of their frames */
  points?: EnvelopePoint[];
}
export interface EnvelopePoint {
  frame: number;
  min: number;
  max: number;
}
/** One number of a property over time */
export interface FCurve {
  path: string;
  index: number;
  keys: Key[];
  /** Its values are whole numbers, or only step from key to key, as a switch's do */
  whole?: 'INT' | 'STEP';
  /** Keys were moved since their handles were last worked out: Blender leaves those where they were until update() */
  loose?: boolean;
  /** LINEAR: outside its keys it goes straight on */
  extrapolation?: 'LINEAR';
  mute?: boolean;
  /** NONE: its automatic handles do not make the bend go on over the keys */
  smoothing?: 'NONE';
  modifiers?: FModifier[];
  /** Its values are over what this works out, not over the frames */
  driver?: Driver;
}
export const DRIVERS = ['AVERAGE', 'SUM', 'SCRIPTED', 'MIN', 'MAX'] as const;
/** What gives a property its value from others: the variables brought together, or an expression over them */
export interface Driver {
  type: (typeof DRIVERS)[number];
  expression: string;
  /** Its expression may name what it is on */
  self: boolean;
  variables: DriverVariable[];
}
export const DRIVER_VARIABLES = ['SINGLE_PROP', 'TRANSFORMS', 'ROTATION_DIFF', 'LOC_DIFF', 'CONTEXT_PROP'] as const;
export interface DriverVariable {
  name: string;
  type: (typeof DRIVER_VARIABLES)[number];
  targets: DriverTarget[];
}
/** What a variable looks at, its settings by Blender's names for them; the kind of its ID tells the keys of a mesh and the nodes of a material from those */
export interface DriverTarget {
  id: ID | null;
  kind: string;
  path: string;
  bone: string;
  transform: string;
  space: string;
  rotation: string;
  context: string;
  /** What is taken where there is nothing at the path, and whether it is */
  fallback: number;
  falls: boolean;
}
/** What one object, or the shape keys of one mesh, run of an action */
export interface ActionSlot {
  handle: number;
  name: string;
  /** What it is for, by Blender's two letters: OB for an object with the bones it poses, KE for shape keys */
  kind: string;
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

/** Everything the drivers of something look at */
const targetsOf = (a: Animation | null): DriverTarget[] => a?.drivers?.flatMap((c) => c.driver?.variables.flatMap((v) => v.targets) ?? []) ?? [];
/** The action something runs, the handle of its slot (0: none), and the name of the slot it had last */
export interface Animation {
  action: Action | null;
  slot: number;
  last?: string;
  /** Its NLA tracks, from the lowest up: they play under the action */
  tracks?: NlaTrack[];
  /** How the action goes over them, how much of it, and what it gives outside its keys: it replaces them where nothing is said */
  over?: Partial<Pick<NlaStrip, 'blend' | 'extrapolation'>> & { influence?: number };
  /** The tracks do not play */
  aside?: boolean;
  /** What gives its properties values from others, over what the actions give them */
  drivers?: FCurve[];
}
/** A number of a strip with keys of its own, which count only where they are used */
export interface Keyed {
  value: number;
  used: boolean;
  curve?: FCurve;
}
export const NLA_BLENDS = ['REPLACE', 'COMBINE', 'ADD', 'SUBTRACT', 'MULTIPLY'] as const;
export interface NlaTrack {
  name: string;
  mute: boolean;
  /** Only this one plays */
  solo: boolean;
  lock: boolean;
  /** In the order of their frames */
  strips: NlaStrip[];
}
/** An action run from a frame of the scene on */
export interface NlaStrip {
  name: string;
  action: Action | null;
  slot: number;
  start: number;
  /** Which of the action's frames it runs, how many times, and how many frames of the scene each takes */
  from: number;
  to: number;
  repeat: number;
  scale: number;
  /** What it gives outside its frames: nothing, its first and last values, or its last ones after it */
  extrapolation: 'NOTHING' | 'HOLD' | 'HOLD_FORWARD';
  mute: boolean;
  /** How it goes over what is under it: it replaces that where nothing is said */
  blend?: (typeof NLA_BLENDS)[number];
  /** Over how many frames it comes in and goes out, which Blender may work out from its neighbors */
  blendIn?: number;
  blendOut?: number;
  autoBlend?: boolean;
  reverse?: boolean;
  /** How much of it there is, and the frame of the action it shows, where these are keyed over the scene's frames */
  influence?: Keyed;
  time?: Keyed;
}
const stripsOf = ({ tracks = [] }: Animation): NlaStrip[] => tracks.flatMap((t) => t.strips);
/** The nodes of a material or a world, which have an action and drivers of their own */
export class OwnNodes {
  readonly owner: Material | World;
  constructor(owner: Material | World) {
    this.owner = owner;
  }
  get name(): string {
    return this.owner.nodesName;
  }
  get animation(): Animation | null {
    return this.owner.nodeAnimation;
  }
  set animation(a: Animation | null) {
    this.owner.nodeAnimation = a;
  }
}
const ownNodes = new WeakMap<Material | World, OwnNodes>();
export function nodesOf(owner: Material | World): OwnNodes {
  const nodes = ownNodes.get(owner) ?? new OwnNodes(owner);
  ownNodes.set(owner, nodes);
  return nodes;
}
/** What an action moves. Of a mesh it is the shape keys */
export type Animated = Movable | Mesh | OwnNodes;

export const INSTANCE_TYPES = ['NONE', 'VERTS', 'FACES', 'COLLECTION'] as const;

export class Obj extends Movable implements Placed {
  readonly kind = 'objects';
  location: Vec3 = [0, 0, 0];
  rotationMode = 'XYZ';
  rotationEuler: Vec3 = [0, 0, 0];
  rotationQuaternion: Quat = [1, 0, 0, 0];
  rotationAxisAngle: [number, number, number, number] = [0, 0, 1, 0];
  scale: Vec3 = [1, 1, 1];
  /** What comes on top of its place: animation and scripts may use one and leave the other */
  deltaLocation: Vec3 = [0, 0, 0];
  deltaRotationEuler: Vec3 = [0, 0, 0];
  deltaRotationQuaternion: Quat = [1, 0, 0, 0];
  deltaScale: Vec3 = [1, 1, 1];
  parent: Obj | null = null;
  /** What of its parent it hangs on: a bone, by its name, or one or three vertices of its mesh */
  parentType: 'OBJECT' | 'BONE' | 'VERTEX' | 'VERTEX_3' = 'OBJECT';
  parentBone = '';
  parentVertices: Vec3 = [0, 0, 0];
  /** What it shows beside itself: a collection, or its children at each of its vertices or faces */
  instanceType: (typeof INSTANCE_TYPES)[number] = 'NONE';
  instanceCollection: Collection | null = null;
  /** Children at vertices turn with the normals; those at faces take their size, times this */
  useInstanceVerticesRotation = false;
  useInstanceFacesScale = false;
  instanceFacesScale = 1;
  /** Whether it shows itself too */
  showInstancerForViewport = true;
  showInstancerForRender = true;
  mode: 'OBJECT' | 'EDIT' | 'POSE' = 'OBJECT';
  /** How its armature's bones are posed; a bone not here is at rest */
  pose: PoseBone[] = [];
  matrixParentInverse: Mat4 = identity();
  modifiers: Modifier[] = [];
  /** Its own, and those of the bones it poses */
  constraints: Constraint[] = [];
  hideViewport = false;
  hideRender = false;
  /** Hidden in the view layer (hide_set) */
  hidden = false;
  /** Per material slot: the object's own material when the slot links to the object, not the data */
  slotLink: ('DATA' | 'OBJECT')[] = [];
  slotMaterial: (Material | null)[] = [];
  activeMaterialIndex = 0;
  /** What the viewport shows it in when asked to; an export has no place for it */
  color = [1, 1, 1, 1];
  passIndex = 0;
  displayType = 'TEXTURED';
  emptyDisplayType: (typeof EMPTY_TYPES)[number] = 'PLAIN_AXES';
  emptyDisplaySize = 1;
  /** The place of the shape key an edit works on */
  activeShape = 0;
  data: ObjectData;
  constructor(data: ObjectData) {
    super();
    this.data = data;
  }
  /** What the object is, by its data; a curve object converted to a mesh becomes a mesh object */
  get type(): ObjectType {
    return typeWith(this.data);
  }

  /** location, rotation and scale as a matrix (matrix_basis) */
  get matrixBasis(): Mat4 {
    return placeOf(withDelta(this));
  }
  set matrixBasis(m: Mat4) {
    placeAt(this, m);
    withoutDelta(this);
  }
  setParent(parent: Obj | null): void {
    this.parent = parent;
    const { parentType: on } = this;
    if (parent?.data instanceof Armature ? on === 'OBJECT' || on === 'BONE' : parent?.data instanceof Mesh && on !== 'BONE') return;
    this.parentType = 'OBJECT';
    this.parentBone = '';
  }
  /** Its parent's inverse becomes the one of now, so that its place counts from where the parent stands */
  settleParent(): void {
    this.matrixParentInverse = invert(parentPlace(this)).map(f32);
  }
  get matrixWorld(): Mat4 {
    return worldOf(this);
  }
  /** Its place before its constraints becomes the one that stands there */
  set matrixWorld(m: Mat4) {
    this.matrixBasis = this.parent ? mul(invert(parentMatrix(this)), m) : m;
  }
  /** The material of a slot, from the data or the object as the slot links */
  slotMaterialAt(i: number): Material | null {
    if (this.slotLink[i] === 'OBJECT') return this.slotMaterial[i] ?? null;
    return isSurfaced(this.data) ? (this.data.materials[i] ?? null) : null;
  }
  get slotCount(): number {
    return isSurfaced(this.data) ? this.data.materials.length : 0;
  }
}

export class Scene extends Movable {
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
  /** How its picture is finished: the view its colours are shown through, and its exposure in stops */
  viewTransform = 'AgX';
  viewExposure = 0;
  /** What transforms turn about in Blender's window; without one it is always the middle of the box around what moves */
  pivotPoint = 'MEDIAN_POINT';
  /** What a vertex weighs in a group it is put in by the operator for it */
  vertexGroupWeight = 1;
  /** The settings of Cycles and of baking a script changed (render-rna.json has them all) */
  cycles = new Map<string, unknown>();
  bake = new Map<string, unknown>();
  bakeCage: Obj | null = null;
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

/** What a copy of an ID does not take from it: its name, its fake user, whether it is hidden in the view layer, that it is being edited, and its active node */
const OWN = new Set(['name', 'useFakeUser', 'hidden', 'mode', 'edit', 'editBones', 'activeNode', 'activeTexture']);

/** A name without its .001 suffix */
const baseOf = (name: string): string => /^(.*)\.\d{3,}$/.exec(name)?.[1] ?? name;
/** A name that is not taken: the name itself, or its base with the lowest free .001 suffix; those below `from` are taken */
export function numbered(name: string, taken: (n: string) => boolean, from = 1): string {
  if (!taken(name)) return name;
  const base = baseOf(name);
  for (let i = from; ; i++) {
    const n = `${base}.${String(i).padStart(3, '0')}`;
    if (!taken(n)) return n;
  }
}
/** A name cut to the bytes Blender keeps of it */
export function cut(name: string, bytes: number): string {
  let n = name;
  while (new TextEncoder().encode(n).length > bytes) n = n.slice(0, -1);
  return n;
}

/** Gives an ID all another has, but what is its own. IDs it refers to are shared, everything else is copied */
export function copyInto<T extends ID>(from: T, to: T): T {
  // Values that never change. Made here, since a set made on loading would keep the node types in the shell's worker
  const shared = new Set<unknown>(Object.values(NODE_TYPES));
  const copies = new Map<unknown, unknown>();
  const copy = (v: unknown): unknown => {
    // What it says of itself, as a constraint may, its copy says of the copy
    if (v === from) return to;
    if (typeof v !== 'object' || v === null || v instanceof ID || shared.has(v)) return v;
    if (copies.has(v)) return copies.get(v);
    if (v instanceof Uint8Array || v instanceof Float32Array) return v.slice();
    if (v instanceof Column) return v.copy();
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

/** A name as the order of IDs sees it */
const orderKey = (name: string): string => name.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** The view layer: which objects are selected and which one is active */
export class ViewLayer {
  name = 'ViewLayer';
  selected = new Set<Obj>();
  active: Obj | null = null;
  /** The collections it leaves out, and those it hides, each with those in it */
  excluded = new Set<Collection>();
  hidden = new Set<Collection>();
}

/** The nodes whose object or collection has no user in them, as Blender has it */
const UNCOUNTED = new Set(['GeometryNodeInputObject', 'GeometryNodeInputCollection']);

/** The whole of a session's data, as bpy.data and bpy.context see it */
export class Blend {
  objects: Obj[] = [];
  meshes: Mesh[] = [];
  curves: Curve[] = [];
  metaballs: MetaBall[] = [];
  lattices: Lattice[] = [];
  armatures: Armature[] = [];
  fonts: VectorFont[] = [];
  images: Image[] = [];
  actions: Action[] = [];
  materials: Material[] = [];
  cameras: Camera[] = [];
  lights: Light[] = [];
  worlds: World[] = [];
  textures: Texture[] = [];
  node_groups: NodeGroup[] = [];
  collections: Collection[] = [];
  scenes: Scene[] = [];
  /** A font for each time a script loaded it: Blender counts that as a user until the file is opened again */
  loadedFonts: VectorFont[] = [];
  /** What edit mode selects on its own: vertices, edges or faces */
  selectMode: SelectMode[] = ['VERT'];
  scene: Scene;
  viewLayer = new ViewLayer();
  /** The frame was set, or a curve changed, since the objects were last put where their curves have them */
  stale = false;
  /** What a script first lost by setting it on a mesh while that was edited, as a line for its output */
  lost: string | undefined;
  /** The 3D cursor, where new objects go */
  cursor: Vec3 = [0, 0, 0];
  /** The collection new objects go in: the active one */
  activeCollection: Collection;

  constructor() {
    this.scene = this.newScene('Scene');
    this.activeCollection = this.scene.collection;
  }

  /** The mode of the active object */
  get mode(): Obj['mode'] {
    return this.viewLayer.active?.mode ?? 'OBJECT';
  }

  list(kind: IdKind): ID[] {
    return this[kind];
  }

  /** A name free among the IDs of a kind */
  uniqueName(kind: IdKind, name: string, self?: ID): string {
    const list = this.list(kind);
    const taken = (n: string) => {
      for (let i = this.position(kind, n) - 1; ; i--) {
        const x = list[i];
        if (!x || orderKey(x.name) !== orderKey(n)) return false;
        if (x.name === n && x !== self) return true;
      }
    };
    const own = cut(name, 255);
    const counted = `${kind} ${baseOf(own)}`;
    const free = numbered(own, taken, this.nextNumber.get(counted));
    if (free !== own) this.nextNumber.set(counted, Number(free.slice(baseOf(own).length + 1)) + 1);
    return free;
  }
  /** By the kind of ID and the base of a name, the first number that may be free, until one of them goes */
  private nextNumber = new Map<string, number>();

  add<T extends ID>(id: T, name: string): T {
    id.name = this.uniqueName(id.kind, name);
    this.place(id);
    return id;
  }

  rename(id: ID, name: string): void {
    this.nextNumber.delete(`${id.kind} ${baseOf(id.name)}`);
    const free = this.uniqueName(id.kind, name, id);
    // A name that comes out as it was still puts it after those that are the same
    if (name === id.name) return;
    const list = this.list(id.kind);
    list.splice(list.indexOf(id), 1);
    id.name = free;
    this.place(id);
  }

  /** The IDs of a kind are in the order of their names, whatever their case */
  place(id: ID): void {
    this.list(id.kind).splice(this.position(id.kind, id.name), 0, id);
  }
  /** Where a name comes in that order, after those that are the same */
  private position(kind: IdKind, name: string): number {
    const own = orderKey(name);
    const list = this.list(kind);
    let [from, to] = [0, list.length];
    while (from < to) {
      const mid = (from + to) >> 1;
      const other = list[mid];
      if (other && orderKey(other.name) > own) to = mid;
      else from = mid + 1;
    }
    return from;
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
    return this.add(type === 'FONT' ? this.plainText() : new Curve(), name);
  }
  /** The built-in font, which is there from the first text or node with a font on */
  plainFont(): VectorFont {
    return this.fonts.find((f) => f.path === BUILT_IN) ?? this.newFont('Bfont Regular');
  }
  plainText(): TextCurve {
    const own = this.plainFont();
    return Object.assign(new TextCurve(), Object.fromEntries(FONTS_OF_TEXT.map((k) => [k, own])));
  }
  newFont(name: string): VectorFont {
    return this.add(new VectorFont(), name);
  }
  newLattice(name: string): Lattice {
    return this.add(new Lattice(), name);
  }
  newMetaBall(name: string): MetaBall {
    return this.add(new MetaBall(), name);
  }
  newArmature(name: string): Armature {
    return this.add(new Armature(), name);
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
  newTexture(name: string): Texture {
    return this.add(new Texture(), name);
  }
  newNodeGroup(name: string): NodeGroup {
    return this.add(new NodeGroup(), name);
  }
  newCollection(name: string): Collection {
    return this.add(new Collection(), name);
  }
  newObject(name: string, data: ObjectData): Obj {
    return this.add(new Obj(data), name);
  }

  /** The scene's own collection and those of bpy.data, in the scene or not */
  private everyCollection(): Collection[] {
    return [this.scene.collection, ...this.collections];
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

  /** Those that show: not hidden, and in a collection that is not */
  visibleObjects(): Obj[] {
    const shown = new Set<Obj>();
    const walk = (c: Collection): void => {
      if (c.hideViewport || this.viewLayer.excluded.has(c) || this.viewLayer.hidden.has(c)) return;
      for (const o of c.objects) if (!o.hidden && !o.hideViewport) shown.add(o);
      c.children.forEach(walk);
    };
    walk(this.scene.collection);
    return this.sceneObjects().filter((o) => shown.has(o));
  }

  /** Those of the scene that are in the view layer: in a collection it does not leave out */
  layerObjects(): Obj[] {
    const { excluded } = this.viewLayer;
    if (!excluded.size) return this.sceneObjects();
    const there = new Set(this.sceneCollections().flatMap((c) => (excluded.has(c) ? [] : c.objects)));
    return this.sceneObjects().filter((o) => there.has(o));
  }
  inViewLayer(o: Obj): boolean {
    return this.sceneCollections().some((c) => c.objects.includes(o) && !this.viewLayer.excluded.has(c));
  }

  /** The collections an object is in: those of bpy.data by their names, then the scene's own */
  usersCollection(o: Obj): Collection[] {
    return [...this.collections, this.scene.collection].filter((c) => c.objects.includes(o));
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
    if (state && !this.inViewLayer(o)) throw new BpyError('RuntimeError', `Object '${o.name}' can't be selected because it is not in View Layer '${this.viewLayer.name}'!`);
    if (!state) this.viewLayer.selected.delete(o);
    else if (this.visibleObjects().includes(o)) this.viewLayer.selected.add(o);
  }
  /** What is hidden is not selected any more, also when it shows again */
  dropHidden(): void {
    const shown = new Set(this.visibleObjects());
    for (const o of this.viewLayer.selected) if (!shown.has(o)) this.viewLayer.selected.delete(o);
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
    this.nextNumber.delete(`${id.kind} ${baseOf(id.name)}`);
    id.removed = true;
    this.remap(id, null);
    if (id instanceof Obj) {
      for (const c of this.everyCollection()) {
        const k = c.objects.indexOf(id);
        if (k >= 0) c.objects.splice(k, 1);
      }
      this.viewLayer.selected.delete(id);
      if (this.viewLayer.active === id) this.viewLayer.active = null;
      for (const o of this.objects) if (o.parent === id) o.setParent(null);
    } else if (isObjectData(id)) {
      for (const o of this.objects.filter((x) => x.data === id)) this.remove(o);
    } else if (id instanceof Action) {
      for (const { animation } of this.animated) {
        for (const x of animation ? [animation, ...stripsOf(animation)] : []) if (x.action === id) Object.assign(x, { action: null, slot: 0 });
      }
    } else if (id instanceof Collection) {
      for (const c of this.everyCollection()) c.children = c.children.filter((x) => x !== id);
      for (const of of [this.viewLayer.excluded, this.viewLayer.hidden]) of.delete(id);
      if (this.activeCollection === id) this.activeCollection = this.scene.collection;
    }
  }

  /** Has all that points at an ID (sockets, modifiers, constraints, drivers, slots, objects, the scene) point at another of its kind, or at nothing */
  remap(id: ID, to: ID | null): void {
    const swap = <X extends ID>(kind: new (...a: never[]) => X, x: X | null): X | null => (x !== id ? x : to instanceof kind ? to : null);
    const inMap = (m: Map<unknown, unknown>) => {
      for (const [k, v] of m) if (v instanceof Map) inMap(v);
      else if (v === id) m.set(k, to);
    };
    for (const n of this.shaderNodes()) for (const m of [n.inputs, n.props]) inMap(m);
    for (const t of this.textures) inMap(t.settings);
    for (const g of this.node_groups) for (const x of g.sockets) if (x.d === id) x.d = to;
    for (const o of this.objects) {
      for (const m of [...o.modifiers, ...o.constraints]) inMap(m.settings);
      for (const t of o.constraints.flatMap((c) => c.targets ?? [])) t.target = swap(Obj, t.target);
      o.slotMaterial = o.slotMaterial.map((m) => swap(Material, m));
      o.instanceCollection = swap(Collection, o.instanceCollection);
      if (o.data === id && isObjectData(to)) o.data = to;
    }
    for (const m of this.surfaced) m.materials = m.materials.map((x) => swap(Material, x));
    // The shape keys of a mesh, and the nodes of a material, are no part of another's
    for (const { animation } of this.animated) for (const t of targetsOf(animation)) if (t.id === id && (!to || (t.kind !== 'KEY' && t.kind !== 'NODETREE'))) t.id = to;
    for (const c of this.curves) {
      [c.bevelObject, c.taperObject] = [swap(Obj, c.bevelObject), swap(Obj, c.taperObject)];
      if (!(c instanceof TextCurve)) continue;
      c.followCurve = swap(Obj, c.followCurve);
      for (const k of FONTS_OF_TEXT) c[k] = swap(VectorFont, c[k]);
    }
    for (const c of this.cameras) c.focusObject = swap(Obj, c.focusObject);
    [this.scene.camera, this.scene.bakeCage, this.scene.world] = [swap(Obj, this.scene.camera), swap(Obj, this.scene.bakeCage), swap(World, this.scene.world)];
  }

  /** What actions may move */
  get animated(): Animated[] {
    const others = [this.curves, this.metaballs, this.lattices, this.armatures, this.materials, this.cameras, this.lights, this.worlds, this.textures, this.node_groups, this.scenes, [...this.materials, ...this.worlds].map(nodesOf)].flatMap((l): Animated[] => l);
    return [...this.objects, ...this.meshes.filter((m) => m.animation && m.data.shapes.length), ...others.filter((o) => o.animation)];
  }
  /** Gives the shape keys of a mesh a name that no other mesh's have */
  nameKeys(me: Mesh, name = 'Key'): void {
    me.keyName = numbered(name, (n) => this.meshes.some((m) => m !== me && m.data.shapes.length > 0 && m.keyName === n));
  }

  private get surfaced(): Surfaced[] {
    return [...this.meshes, ...this.curves, ...this.metaballs];
  }
  trees(): (Material | World | NodeGroup)[] {
    return [...this.materials, ...this.worlds, ...this.node_groups];
  }
  /** Gives the nodes that show a group, or its sockets, those it has now */
  fit(group: NodeGroup): void {
    for (const t of this.trees()) {
      const nodes = new Set(t.nodes.filter((n) => n.props.get('node_tree') === group || (n.group === group && (n.idname === 'NodeGroupInput' || n.idname === 'NodeGroupOutput'))));
      if (!nodes.size) continue;
      for (const n of nodes) n.fit();
      t.links = t.links.filter((l) => !(nodes.has(l.from) && !l.from.kind.outputs.some((s) => s.id === l.fromSocket)) && !(nodes.has(l.to) && !l.to.kind.inputs.some((s) => s.id === l.toSocket)));
    }
  }
  private shaderNodes(): ShaderNode[] {
    return this.trees().flatMap((t) => t.nodes);
  }

  /**
   * Shows every use that Blender counts as a user of an ID, and what else is in the same place. An object is not used by
   * what only follows it: its children, constraints, modifiers, drivers, curves, the scene whose camera it is
   */
  private eachUse(see: (v: unknown) => void): void {
    for (const s of this.scenes) [s, s.world].forEach(see);
    for (const { objects, children } of [...this.scenes.map((s) => s.collection), ...this.collections]) [objects, children].forEach((all) => all.forEach(see));
    for (const o of this.objects) {
      [o.data, o.instanceCollection, ...o.slotMaterial].forEach(see);
      // Those of geometry nodes have the values of their inputs in a map
      for (const { settings } of [...o.modifiers, ...o.constraints]) for (const v of settings.values()) if (v instanceof Map) v.forEach(see); else if (!(v instanceof Obj)) see(v);
    }
    for (const { materials } of this.surfaced) materials.forEach(see);
    for (const { idname, inputs, props } of this.shaderNodes()) {
      inputs.forEach(see);
      if (!UNCOUNTED.has(idname)) props.forEach(see);
    }
    for (const g of this.node_groups) for (const s of g.sockets) see(s.d);
    for (const t of this.textures) t.settings.forEach(see);
    for (const c of this.curves) if (c instanceof TextCurve) for (const k of FONTS_OF_TEXT) see(c[k]);
    this.loadedFonts.forEach(see);
    for (const { animation } of this.animated) if (animation) for (const x of [animation, ...stripsOf(animation)]) see(x.action);
    // A scene has its one user in any case
    for (const kind of Object.keys(ID_TYPES).filter(isIdKind)) if (kind !== 'scenes') for (const id of this.list(kind)) if (id.useFakeUser) see(id);
  }
  /** How many users an ID has, as Blender counts them */
  users(id: ID): number {
    let n = 0;
    this.eachUse((v) => v === id && n++);
    return n;
  }
  /** The IDs that have any */
  used(): Set<ID> {
    const all = new Set<ID>();
    this.eachUse((v) => v instanceof ID && all.add(v));
    return all;
  }
}
