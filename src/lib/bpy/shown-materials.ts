// The materials of a shown .blend whose nodes glTF cannot hold, as ones it can: one color, or pictures drawn from the
// nodes. A material that reads only images by one UV map is drawn once, over those UVs; any other for each mesh that has
// it, whose faces are laid out in a picture of their own (a UV map of the file may cover itself, or be none), or, where
// there are more vertices than pixels to draw, in the colors of its vertices
import { cover, spread } from './bake';
import { toSrgb } from './colors';
import { UvLayer } from './columns';
import { flat } from './flat';
import type { Corners, Dresser } from './gltf';
import { lost, materialJson, multiplied, type Textures } from './gltf-material';
import { atMost, channelsOf, encodePicture } from './image-file';
import { at, cross, length, normalize, sub, transformPoint, type Vec3 } from './math';
import { MeshData } from './mesh';
import { crc32 } from './png';
import { BpyError, Image, Material, Mesh, MetaBall, NODE_TYPES, Obj, ShaderNode, toByte, type NodeLink } from './scene';
import { Evaluation } from './shader/evaluate';
import { colorOf, lookOf, type Look } from './shader/look';
import { tangentSpace } from './shader/input';
import { columns, filled, Points, Surface, type Column, type Columns } from './shader/points';
import { layOut } from './uv-pack';
import { patches } from './uv-smart';

/**
 * The pixels of all pictures together, and the most and the least of one side; coarse: a dense mesh looks better in the
 * colors of its vertices than with a picture smaller than that
 */
const PIXELS = 2 * 2 ** 20;
const SIDES = { most: 1024, least: 64, coarse: 256 };
/** How much of a picture the faces laid out in it cover, about */
const COVERED = 0.6;
/** The empty pixels around each piece of a layout: views mix pixels with their neighbours, the more the smaller they show it */
const AROUND = 3;
/** Faces that part by more than this do not lie in one piece of a layout */
const BENT = (66 * Math.PI) / 180;
/** A mesh with more faces is not laid out: that takes too long */
const MOST_FACES = 150_000;
/** Vertices for each pixel a mesh would get, from which on they hold its colors as well */
const DENSE = 0.3;
/** The points a material is first looked at in, to know its mean and whether it is one color */
const LOOKS = 256;
/** Points worked out together */
const BATCH = 4096;
const LEAST = 16;
/** How long looking at the materials may take, in ms: those left when it is over are as if they were not looked at */
const LOOK_MS = 4000;
/** How long working out one group should take at most, in ms: whether there is time left is seen between them */
const STEP_MS = 60;
/** What differs by less looks the same */
const SAME = 0.008;
/** The name of the UV map and of the vertex colors that go into the model */
const OURS = 'Shown';

const PARTS = ['color', 'metal', 'rough', 'alpha', 'glow'] as const;
type Part = (typeof PARTS)[number];

/** What a material is on a mesh before it is drawn */
interface Seen {
  /** What it is all over, as means */
  mean: Record<Part, number[]>;
  /** What differs from place to place */
  varies: Set<Part>;
  bent: boolean;
  /** Whether its alpha is all or nothing nearly everywhere */
  cut: boolean;
  /** The brightest light it gives, 1 or more */
  bright: number;
  through: number;
  gloss: number;
}
const UNSEEN: Seen = { mean: { color: [0.8, 0.8, 0.8], metal: [0], rough: [0.5], alpha: [1], glow: [0, 0, 0] }, varies: new Set(), bent: false, cut: false, bright: 1, through: 0, gloss: 0.5 };
/** A material a glTF cannot hold: with every node in one tree, and what it looks like */
interface Needed {
  material: Material;
  tree: Material;
  seen: Seen;
}
/** Where the pictures of a material go: by a UV map, or by what the file's own nodes say; or the colors of the vertices, and no picture */
type By = { uv: string } | { link: NodeLink | undefined; links: NodeLink[] } | 'vertices';
/** The pictures made of one, or of all of a mesh's */
interface Pictures {
  color?: Image;
  surface?: Image;
  glow?: Image;
  normal?: Image;
}

interface Job {
  object: Obj;
  surface: Surface;
  slots: (Material | null)[];
  needed: (Needed | undefined)[];
  /** Square metres of the faces to draw */
  area: number;
  shown: { me: MeshData; slots: (Material | null)[] };
}

export class ShownMaterials implements Dresser {
  /** What of the materials could not be worked out, by their names */
  readonly lost = new Map<string, Set<string>>();
  private readonly jobs = new Map<MeshData | MetaBall, Map<Obj | undefined, Job>>();
  private readonly trees = new Map<Material, { tree: Material; breaks: boolean } | undefined>();
  private readonly tiles = new Map<Material, Tile | undefined>();
  private readonly small = new Map<Image, Image>();
  private readonly shading = new Map<MeshData, Vec3[]>();
  private readonly made = new Map<MeshData, Map<string, Corners>>();
  /** The meshes that those drawn on were copied from */
  private readonly origins = new Map<MeshData, MeshData>();
  /** How long looking at the materials took so far */
  private looked = 0;
  private readonly now: () => number;
  constructor(now: () => number) {
    this.now = now;
  }

  /** The material's tree, when a glTF cannot hold what it shows */
  private tree(m: Material): { tree: Material; breaks: boolean } | undefined {
    if (!this.trees.has(m)) this.trees.set(m, treeOf(m));
    return this.trees.get(m);
  }

  apart(slots: (Material | null)[]): boolean {
    return slots.some((m) => m && this.tree(m)?.tree.nodes.some((n) => ONES_OWN.has(n.idname)));
  }

  dress(object: Obj, me: MeshData, slots: (Material | null)[]): { me: MeshData; slots: (Material | null)[] } {
    if (!me.faceCount || !slots.some((m) => m && this.tree(m))) return { me, slots };
    // Metaballs are made into another mesh each time they are asked for
    const what = object.data instanceof MetaBall ? object.data : me;
    const of = this.jobs.get(what) ?? new Map<Obj | undefined, Job>();
    this.jobs.set(what, of);
    const key = this.apart(slots) ? object : undefined;
    const job = of.get(key) ?? this.look(object, me, slots);
    of.set(key, job);
    return job.shown;
  }

  normals(me: MeshData): Vec3[] {
    const origin = this.origins.get(me) ?? me;
    const all = this.shading.get(origin) ?? origin.cornerNormals();
    this.shading.set(origin, all);
    return all;
  }
  corners(me: MeshData, of: string, make: () => Corners): Corners {
    const all = this.made.get(me) ?? new Map<string, Corners>();
    this.made.set(me, all);
    const have = all.get(of) ?? make();
    all.set(of, have);
    return have;
  }

  /** What the materials of a mesh are all over it */
  private look(object: Obj, me: MeshData, slots: (Material | null)[]): Job {
    const own = me.copy();
    this.origins.set(own, me);
    const surface = new Surface(object, own, () => this.normals(me));
    const faces = facesBySlot(surface, slots.length);
    let area = 0;
    const needed = slots.map((m, i): Needed | undefined => {
      const { tree: whole, breaks = false } = (m && this.tree(m)) ?? {};
      const on = faces[i];
      if (!m || !whole || !on?.tris.length) return undefined;
      const from = this.now();
      const tree = this.looked < LOOK_MS ? this.reduced(whole) : whole;
      // One no model can be made with is plain where it cannot be worked out either
      const seen = this.probe(m, tree, spots(surface, on)) ?? (breaks ? UNSEEN : undefined);
      this.looked += this.now() - from;
      if (seen && (seen.varies.size || seen.bent)) area += on.total;
      return seen && { material: m, tree, seen };
    });
    const stand = slots.map((m, i) => (needed[i] ? standIn(needed[i]) : m));
    return { object, surface, slots, needed, area, shown: { me, slots: stand } };
  }

  /** Tells of a material that is not shown as it is: for a type of node, or for all in the tree that a glTF cannot hold */
  private tell(m: Material, tree: Material, type?: string): void {
    const names = this.lost.get(m.name) ?? new Set<string>();
    this.lost.set(m.name, names);
    for (const name of type ? [NODE_TYPES[type]?.name ?? type] : Object.values(lost(tree)).flat()) names.add(name);
  }

  /** A tree whose images are no larger than what is drawn of them: several of 4096 pixels a side do not fit in a phone's memory */
  private reduced(tree: Material): Material {
    const copies = new Map<ShaderNode, ShaderNode>();
    for (const n of leading(tree)) {
      const image = n.props.get('image');
      if (!(image instanceof Image) || Math.max(image.width, image.height) <= SIDES.most) continue;
      try {
        const small = this.small.get(image) ?? atMost(image, SIDES.most);
        this.small.set(image, small);
        copies.set(n, Object.assign(new ShaderNode(n.name, n.idname), n, { props: new Map(n.props).set('image', small) }));
      } catch (e) {
        // One that cannot be read is told of when its colors are asked for
        if (!beyond(e)) throw e;
      }
    }
    const now = (n: ShaderNode): ShaderNode => copies.get(n) ?? n;
    return copies.size ? like(tree, { nodes: tree.nodes.map(now), links: tree.links.map((l) => ({ ...l, from: now(l.from), to: now(l.to) })) }) : tree;
  }

  /** Looks at a material in some points; nothing when it cannot be worked out */
  private probe(m: Material, tree: Material, points: Points): Seen | undefined {
    const mean = { ...UNSEEN.mean };
    let [cut, bright] = [false, 1];
    const varies = new Set<Part>();
    const told = (e: unknown): void => {
      if (!beyond(e)) throw e;
      this.tell(m, tree, /\((ShaderNode\w+)\)/.exec(e.message)?.[1]);
    };
    let look: Look;
    if (this.looked > LOOK_MS) {
      this.tell(m, tree);
      return undefined;
    }
    try {
      look = lookOf(new Evaluation(tree, points));
    } catch (e) {
      told(e);
      return undefined;
    }
    const tried = <T>(make: () => T, other: T): T => {
      try {
        return make();
      } catch (e) {
        told(e);
        return other;
      }
    };
    for (const part of PARTS) {
      const all = tried((): Column[] => {
        const v = look[part]();
        return Array.isArray(v) ? v : [v];
      }, []);
      if (!all.length) continue;
      mean[part] = all.map(meanOf);
      const seen = part === 'color' || part === 'glow' ? (x: number) => toSrgb(Math.min(1, Math.max(0, x))) : (x: number) => x;
      if (part === 'alpha') cut = all.every((v) => v.reduce((n, x) => n + Number(x > 0.05 && x < 0.95), 0) < v.length / 10);
      if (part === 'glow') bright = Math.max(1, ...all.map((v) => Math.max(...v)));
      if (all.some((v) => seen(Math.max(...v)) - seen(Math.min(...v)) > SAME)) varies.add(part);
    }
    const bent = tried(() => look.normal?.() !== undefined, false);
    return { mean, varies, bent, cut, bright, through: tried(() => meanOf(look.through()), 0), gloss: tried(() => meanOf(look.gloss()), 0.5) };
  }

  /** The meshes with materials that differ from place to place, the largest first */
  private get waiting(): Job[] {
    return [...this.jobs.values()].flatMap((of) => [...of.values()]).filter((j) => j.area > 0).sort((a, b) => b.area - a.area);
  }
  get waits(): boolean {
    return this.waiting.length > 0;
  }

  /** Draws them, until then */
  draw(until: number): void {
    const jobs = this.waiting;
    const drawer = new Drawer(this.now, until);
    // Those read by the file's own UVs first: once for all that have them
    for (const job of jobs) for (const [slot, x] of job.needed.entries()) {
      if (!x || !differs(x) || this.tiles.has(x.material)) continue;
      const tile = tileOf(x.tree);
      this.tiles.set(x.material, tile);
      if (tile) drawer.plan(tile.width * tile.height, (share) => (tile.made = drawTile(x, tile, periodOf(job, slot, tile), share, drawer)), () => this.tell(x.material, x.tree));
    }
    const left = jobs.map((job) => ({ job, slots: job.needed.map((x) => (x && differs(x) && !this.tiles.get(x.material) ? x : undefined)) })).filter((x) => x.slots.some(Boolean));
    const total = left.reduce((sum, { job }) => sum + job.area, 0);
    for (const { job, slots } of left) {
      const side = Math.min(SIDES.most, Math.max(SIDES.least, Math.sqrt((PIXELS * job.area) / total)));
      drawer.plan(side * side * COVERED, (share) => drawMesh(job, slots, Math.max(SIDES.least, Math.round(side * share)), drawer, (x) => this.tell(x.material, uncolored(x.tree))), () => slots.forEach((x) => x && this.tell(x.material, x.tree)));
    }
    drawer.run();
    for (const job of jobs) job.shown.slots = job.shown.slots.map((m, i) => {
      const material = job.needed[i]?.material;
      return (material && this.tiles.get(material)?.made) ?? m;
    });
  }
}

const differs = ({ seen }: Needed): boolean => seen.varies.size > 0 || seen.bent;
/** Whether what differs is more than the color, which is all that vertices have */
const more = ({ seen }: Needed): boolean => seen.bent || [...seen.varies].some((part) => part !== 'color');
/** What a picture has of light from 0 to 1, by its 4096th part */
const BYTES = Uint8Array.from({ length: 4097 }, (_, i) => toByte(toSrgb(i / 4096)));
const byteOf = (light: number): number => BYTES[Math.round(Math.min(1, Math.max(0, light)) * 4096)] ?? 0;
const meanOf = (v: Column): number => v.reduce((a, b) => a + b, 0) / (v.length || 1);

/** Works through drawings within a time, each at the share of its size that the time left allows */
class Drawer {
  private readonly todo: { pixels: number; draw: (share: number) => void; missed: () => void }[] = [];
  private readonly now: () => number;
  private readonly until: number;
  /** Pixels still to be drawn, with those of the one being drawn */
  private left = 0;
  constructor(now: () => number, until: number) {
    this.now = now;
    this.until = until;
  }
  /** missed: is called when there is no time for it */
  plan(pixels: number, draw: (share: number) => void, missed: () => void): void {
    this.todo.push({ pixels, draw, missed });
    this.left += pixels;
  }
  run(): void {
    for (const { pixels, draw, missed } of this.todo) {
      const slower = this.now() < this.until ? shareLeft(() => draw(1)) : 0;
      if (slower !== undefined && (!slower || shareLeft(() => draw(slower)) !== undefined)) missed();
      this.left -= pixels;
    }
  }
  /** Has pixels worked out some thousand at a time; stops where the time does not reach for as many. whole: it is no matter then to begin again with fewer */
  each(groups: { pixels: Int32Array; work: (batch: Int32Array) => void }[], whole: boolean): void {
    const from = this.now();
    const all = groups.reduce((n, g) => n + g.pixels.length, 0);
    const mine = (this.until - from) * Math.min(1, all / Math.max(1, this.left));
    let done = 0;
    let [size, last] = [BATCH / 16, from];
    for (const { pixels, work } of groups) for (let i = 0; i < pixels.length;) {
      const batch = pixels.subarray(i, i + size);
      work(batch);
      i += batch.length;
      done += batch.length;
      const [now, share] = [this.now(), done / all];
      size = Math.round(Math.min(BATCH, Math.max(LEAST, size * Math.min(4, STEP_MS / Math.max(1, now - last)))));
      last = now;
      if (whole && now - from > 100 && (now - from) / share > mine) throw new Slow(Math.sqrt((mine * share) / (now - from)));
      if (now > this.until && share < 1) throw new Slow(0);
    }
  }
}
/** Draws; at which share of its sides there would be time for it, when there is not */
function shareLeft(draw: () => void): number | undefined {
  try {
    draw();
    return undefined;
  } catch (e) {
    if (e instanceof Slow) return e.share;
    throw e;
  }
}
/** Told where a drawing would take longer than there is time: at which share of its sides it would not */
class Slow extends Error {
  readonly share: number;
  constructor(share: number) {
    super('too slow');
    this.share = share;
  }
}

/** What of a scene's object a node tells: a mesh that several objects show does not look alike in each */
const ONES_OWN = new Set(['ShaderNodeObjectInfo', 'ShaderNodeNewGeometry']);
/** Nodes a glTF material has a place for, where only images and values lead to them */
const HELD = new Set(['BsdfPrincipled', 'Emission', 'Background', 'OutputMaterial', 'AddShader', 'MixShader', 'BsdfTransparent', 'LightPath', 'TexImage', 'UVMap', 'Mapping', 'TexCoord', 'CombineXYZ', 'SeparateXYZ', 'SeparateColor', 'NormalMap', 'RGB', 'Value', 'VertexColor', 'Attribute', 'Mix', 'Math'].map((k) => `ShaderNode${k}`));

/** The nodes that lead to a node; past: which inputs are not followed */
function upstream({ links }: Material, to: ShaderNode, past: (n: ShaderNode, socket: string) => boolean = () => false): ShaderNode[] {
  const into = new Map<ShaderNode, NodeLink[]>();
  for (const l of links) {
    const have = into.get(l.to);
    if (have) have.push(l);
    else into.set(l.to, [l]);
  }
  const all = new Set<ShaderNode>();
  // A set gives what is added to it while it is read
  add(to);
  for (const n of all) add(n);
  return [...all];
  function add(n: ShaderNode): void {
    for (const l of into.get(n) ?? []) if (!past(n, l.toSocket)) all.add(l.from);
  }
}
/** The nodes that make a material's surface */
const leading = (m: Material, past: (n: ShaderNode, socket: string) => boolean = () => false): ShaderNode[] => (m.output ? upstream(m, m.output, (n, id) => (n === m.output && id !== 'Surface') || past(n, id)) : []);

/** What a node tells a sum of leads to an image on both sides: a glTF has one there */
const twice = (m: Material, n: ShaderNode): boolean => {
  const pair = multiplied(n);
  const drawn = (id: string): boolean => m.links.some((l) => l.to === n && l.toSocket === id && [l.from, ...upstream(m, l.from)].some((x) => x.idname === 'ShaderNodeTexImage'));
  return !!pair && drawn(pair[0]) && drawn(pair[1]);
};
/** Whether a Math node is of an alpha that is cut off, which a glTF says in its own way */
const cuts = (m: Material, n: ShaderNode): boolean => m.links.every((l) => l.from !== n || l.toSocket === 'Alpha' || (l.to.idname === 'ShaderNodeMath' && l.to !== n && cuts(m, l.to)));

/** The tree of a material a glTF cannot hold, and whether no model can be made with it at all; nothing for one it can */
function treeOf(m: Material): { tree: Material; breaks: boolean } | undefined {
  const tree = flat(m);
  const nodes = leading(tree);
  if (!nodes.length) return undefined;
  const { drawn, shaders } = lost(tree);
  const odd = (n: ShaderNode): boolean =>
    !HELD.has(n.idname) ||
    (n.idname === 'ShaderNodeTexImage' && n.props.get('projection') !== 'FLAT') ||
    (n.idname === 'ShaderNodeMath' && !multiplied(n) && !cuts(tree, n)) ||
    (n.idname === 'ShaderNodeTexCoord' && tree.links.some((l) => l.from === n && l.fromSocket !== 'UV')) ||
    twice(tree, n);
  const breaks = !writes(tree);
  return breaks || drawn.length || shaders.length || nodes.some(odd) ? { tree: stoodIn(tree), breaks } : undefined;
}
/** Whether an error is of what this bpy does not work out, or of a chain of nodes too long to follow */
const beyond = (e: unknown): e is Error => e instanceof BpyError || e instanceof RangeError;
/** Whether the exporter can write a material */
function writes(m: Material): boolean {
  const textures: Pick<Textures, 'add'> = {
    add: (_, sources) => {
      const [first, ...others] = sources.map((s) => s.image);
      if (others.some((i) => i.width !== first?.width || i.height !== first.height)) throw new BpyError('RuntimeError', 'images of different sizes');
      return 0;
    }
  };
  try {
    materialJson(m, new Set(), textures, { names: [], shown: 0 });
    return true;
  } catch (e) {
    if (beyond(e)) return false;
    throw e;
  }
}

/** The tree without the nodes that ask for the light around: a color in no other's shade, an edge as it is, and a surface in full light */
function stoodIn(m: Material): Material {
  const { nodes } = m;
  let { links } = m;
  /** What an output passes on: an input of its node, or a value */
  const passed = ({ from, fromSocket }: NodeLink): { node: ShaderNode; id: string } | number | undefined => {
    if (from.idname === 'ShaderNodeAmbientOcclusion') return fromSocket === 'Color' ? { node: from, id: 'Color' } : 1;
    if (from.idname === 'ShaderNodeBevel') return { node: from, id: 'Normal' };
    if (from.idname !== 'ShaderNodeShaderToRGB') return undefined;
    const shader = links.find((l) => l.to === from)?.from;
    const id = shader && colorOf(shader);
    return fromSocket === 'Color' && shader && id ? { node: shader, id } : 1;
  };
  for (let i = 0; i < 20 && links.some((l) => passed(l) !== undefined); i++) links = links.flatMap((l) => {
    const by = passed(l);
    if (by === undefined) return [l];
    const own = typeof by === 'number' ? undefined : links.find((x) => x.to === by.node && x.toSocket === by.id);
    if (own) return [{ ...l, from: own.from, fromSocket: own.fromSocket }];
    if (typeof by !== 'number' && by.id === 'Normal') return [];
    const value = typeof by === 'number' ? by : by.node.inputs.get(by.id);
    const node = new ShaderNode('Color', 'ShaderNodeRGB');
    node.outputs.set('Color', typeof value === 'number' ? [value, value, value, 1] : (value ?? [0.8, 0.8, 0.8, 1]));
    return [{ ...l, from: node, fromSocket: 'Color' }];
  });
  return links === m.links ? m : like(m, { nodes: [...new Set([...nodes, ...links.map((l) => l.from)])], links });
}
const like = (m: Material, { nodes, links }: Pick<Material, 'nodes' | 'links'>): Material => Object.assign(new Material(), { name: m.name, useBackfaceCulling: m.useBackfaceCulling, surfaceRenderMethod: m.surfaceRenderMethod, props: m.props, nodes, links });

/** The tree without what makes only the colors of its shaders */
function uncolored(m: Material): Material {
  const shades = (n: ShaderNode): boolean => n.kind.outputs.some((o) => o.t === 'SHADER');
  return like(m, { nodes: m.nodes, links: m.links.filter((l) => !shades(l.to) || l.toSocket !== colorOf(l.to)) });
}

/** The triangles of each slot, with how many square metres they and those before them have */
interface Faces {
  tris: number[];
  areas: number[];
  total: number;
}
const slotOf = ({ me, faceOf }: Surface, tri: number, slots: number): number => Math.min(slots - 1, Math.max(0, at(me.materialIndex, at(faceOf, tri))));
function facesBySlot(surface: Surface, slots: number): Faces[] {
  const { me, world, corners } = surface;
  const out = Array.from({ length: slots }, (): Faces => ({ tris: [], areas: [], total: 0 }));
  const place = (corner: number): Vec3 => transformPoint(world, me.vert(at(me.loopVert, corner)));
  surface.faceOf.forEach((_, tri) => {
    const of = out[slotOf(surface, tri, slots)];
    const [a, b, c] = [place(at(corners, tri * 3)), place(at(corners, tri * 3 + 1)), place(at(corners, tri * 3 + 2))];
    if (!of) return;
    of.tris.push(tri);
    of.areas.push((of.total += length(cross(sub(b, a), sub(c, a))) / 2));
  });
  return out;
}
/** Points all over some triangles, as many on a square metre of each: the same ones each time */
function spots(surface: Surface, { tris, areas, total }: Faces): Points {
  const [tri, b, c] = [new Int32Array(LOOKS), new Float32Array(LOOKS), new Float32Array(LOOKS)];
  let k = 0;
  for (let i = 0; i < LOOKS; i++) {
    while (k < tris.length - 1 && at(areas, k) < ((i + 0.5) / LOOKS) * total) k++;
    tri[i] = tris[k] ?? 0;
    // Steps of the golden ratio's kin fill a square evenly; the half past the diagonal is folded back
    let [x, y] = [(i * 0.7548776662466927) % 1, (i * 0.5698402909980532) % 1];
    if (x + y > 1) [x, y] = [1 - x, 1 - y];
    b[i] = x;
    c[i] = y;
  }
  const none = filled(LOOKS, 0);
  return new Points(surface, tri, b, c, { bx: none, by: none, cx: none, cy: none });
}

/** The pictures of what is drawn together: those needed, and what each pixel gets */
class Canvas {
  readonly pictures: Pictures = {};
  private readonly drawn: Uint8Array;
  constructor(width: number, height: number, needed: Needed[]) {
    this.drawn = new Uint8Array(width * height);
    const varies = (...parts: Part[]) => needed.some((x) => parts.some((p) => x.seen.varies.has(p)));
    const [first] = needed;
    const { color = [], rough = [], metal = [] } = first?.seen.mean ?? {};
    /** One that is all over as given, 0 to 1 */
    const image = (name: string, colorspace: Image['colorspace'], fill: number[]): Image => {
      const pixels = new Uint8Array(width * height * 4);
      const bytes = fill.map((x) => toByte(colorspace === 'sRGB' ? toSrgb(x) : x));
      for (let i = 0; i < pixels.length; i++) pixels[i] = bytes[i % 4] ?? 255;
      return Object.assign(new Image(), { width, height, name: `${first?.material.name} ${name}`, colorspace, pixels, dirty: true });
    };
    const { pictures } = this;
    if (varies('color', 'alpha')) pictures.color = Object.assign(image('color', 'sRGB', color), { alpha: varies('alpha') });
    if (varies('metal', 'rough')) pictures.surface = image('surface', 'Non-Color', [0, at(rough, 0), at(metal, 0)]);
    if (varies('glow')) pictures.glow = image('glow', 'sRGB', [0, 0, 0]);
    if (needed.some((x) => x.seen.bent)) pictures.normal = image('normal', 'Non-Color', [0.5, 0.5, 1]);
  }

  /** Works out some pixels of a material. uv: the map the pictures lie by */
  put(pixels: Int32Array, points: Points, { tree, seen: { varies, mean, bent, bright } }: Needed, uv: string): void {
    const { pictures, drawn } = this;
    const look = lookOf(new Evaluation(tree, points));
    const write = (image: Image | undefined, channel: number, byte: (i: number) => number): void => {
      if (image) for (let i = 0; i < pixels.length; i++) image.pixels[(pixels[i] ?? 0) * 4 + channel] = byte(i);
    };
    const colored = (image: Image | undefined, v: Columns, by = 1): void => v.forEach((c, k) => write(image, k, (i) => byteOf((c[i] ?? 0) / by)));
    if (varies.has('color')) colored(pictures.color, look.color());
    else if (varies.has('alpha')) mean.color.forEach((v, k) => write(pictures.color, k, () => byteOf(v)));
    if (varies.has('alpha')) {
      const v = look.alpha();
      write(pictures.color, 3, (i) => toByte(v[i] ?? 1));
    }
    if (varies.has('rough') || varies.has('metal')) for (const [k, v] of [look.rough(), look.metal()].entries()) write(pictures.surface, k + 1, (i) => toByte(v[i] ?? 0));
    if (varies.has('glow')) colored(pictures.glow, look.glow(), bright);
    const space = bent && tangentSpace(points, uv);
    if (look.normal && space) {
      const [x, y, z] = look.normal();
      const n = columns(points.n, (i) => space.into(i, normalize([x[i] ?? 0, y[i] ?? 0, z[i] ?? 0])));
      n.forEach((c, k) => write(pictures.normal, k, (i) => toByte(((c[i] ?? 0) + 1) / 2)));
    }
    for (const p of pixels) drawn[p] = 1;
  }

  /** The pictures as they go into the model, their edges widened: colors nothing shows through as JPEGs, which are a tenth of a PNG with grain in it */
  finish(): Pictures {
    const { color, glow } = this.pictures;
    for (const image of Object.values(this.pictures)) if (image instanceof Image) spread(image, this.drawn, AROUND, true);
    for (const image of [color, glow]) if (image && !image.alpha) {
      const { width, height } = image;
      const { bytes } = encodePicture(width, height, channelsOf(image), { quality: 0.9 });
      Object.assign(image, { file: { format: 'JPEG', bytes, depth: 24, crc: crc32(bytes) }, dirty: false });
    }
    return this.pictures;
  }
}

/** Draws the materials of a mesh by a layout of its own, or on its vertices (plain is told of each that loses more than its color there) */
function drawMesh(job: Job, slots: (Needed | undefined)[], side: number, drawer: Drawer, plain: (x: Needed) => void): void {
  const { surface, needed } = job;
  const { me, corners, faceOf } = surface;
  const mine = (tri: number): Needed | undefined => slots[slotOf(surface, tri, slots.length)];
  const dense = me.vertCount > side * side * COVERED * DENSE;
  const by: By = me.faceCount > MOST_FACES || (dense && (side < SIDES.coarse || !slots.some((x) => x && more(x)))) ? 'vertices' : { uv: OURS };
  let pictures: Pictures = {};
  if (by === 'vertices') {
    const colors = new Float32Array(me.vertCount * 4).fill(1);
    /** A corner each vertex has in a face of the material */
    const cornerOf = new Map<Needed, Map<number, number>>();
    for (let i = 0; i < corners.length; i++) {
      const x = mine(Math.floor(i / 3));
      if (x?.seen.varies.has('color')) cornerOf.set(x, (cornerOf.get(x) ?? new Map<number, number>()).set(at(me.loopVert, at(corners, i)), i));
    }
    drawer.each([...cornerOf].map(([x, of]) => ({
      pixels: Int32Array.from(of.keys()),
      work: (batch) => {
        const at3 = Int32Array.from(batch, (v) => of.get(v) ?? 0);
        const none = filled(batch.length, 0);
        const points = new Points(surface, at3.map((i) => Math.floor(i / 3)), Float32Array.from(at3, (i) => Number(i % 3 === 1)), Float32Array.from(at3, (i) => Number(i % 3 === 2)), { bx: none, by: none, cx: none, cy: none });
        lookOf(new Evaluation(x.tree, points)).color().forEach((c, k) => batch.forEach((v, i) => (colors[v * 4 + k] = Math.min(1, Math.max(0, c[i] ?? 0)))));
      }
    })), false);
    me.colors = [{ name: OURS, type: 'FLOAT_COLOR', domain: 'POINT', v: Array.from(colors) }];
    me.renderColor = 0;
    for (const x of slots) if (x && more(x)) plain(x);
  } else {
    const faces = [...new Set(Array.from(faceOf).filter((_, tri) => mine(tri)))];
    const files = me.uvLayers.filter((l) => l.name !== OURS);
    const layer = new UvLayer(OURS, new Float32Array(me.loopCount * 2));
    me.uvLayers = [...files, layer];
    me.activeUv = files.length;
    layOut(me, patches(me, faces, BENT), AROUND / side, true);
    const on = cover(surface, layer.uv, side, side, (tri) => mine(tri) !== undefined);
    const of = new Map<Needed, number[]>();
    for (const p of on.pixels()) {
      const x = mine(on.triangle(p));
      const have = x && of.get(x);
      if (have) have.push(p);
      else if (x) of.set(x, [p]);
    }
    const canvas = new Canvas(side, side, [...of.keys()]);
    drawer.each([...of].map(([x, pixels]) => ({ pixels: Int32Array.from(pixels), work: (batch) => canvas.put(batch, on.points(batch), x, OURS) })), true);
    pictures = canvas.finish();
    // The file's own maps stay where another of its materials reads one
    if (job.shown.slots.every((m, i) => !m || slots[i] || (needed[i] && !differs(needed[i])))) {
      me.uvLayers = [layer];
      me.activeUv = me.renderUv = 0;
    }
  }
  job.shown = { me, slots: job.shown.slots.map((m, i) => (slots[i] ? standIn(slots[i], pictures, by) : m)) };
}

/** A material that reads images only, all by one UV map placed alike: as large as they are, and drawn over the piece of those UVs they repeat on */
interface Tile {
  width: number;
  height: number;
  tree: Material;
  by: Exclude<By, string | { uv: string }>;
  /** The map's name, '' for the one renders show, and how often the images repeat on it across and up */
  uv: string;
  times: [number, number];
  made?: Material;
}
const nameIn = (n: ShaderNode): string => {
  const name = n.props.get('uv_map');
  return typeof name === 'string' ? name : '';
};
/** Nodes that tell of a place on the surface */
const PLACED = /^ShaderNode(Tex(?!Image)|UVMap|Attribute|VertexColor|NewGeometry|ObjectInfo|Tangent|Wireframe|ParticleInfo|HairInfo)/;
function tileOf(tree: Material): Tile | undefined {
  const nodes = leading(tree, (n, id) => n.idname === 'ShaderNodeTexImage' && id === 'Vector');
  const images = nodes.filter((n) => n.idname === 'ShaderNodeTexImage');
  if (!images.length || nodes.some((n) => PLACED.test(n.idname))) return undefined;
  if (images.some((n) => n.props.get('extension') !== 'REPEAT' || n.props.get('projection') !== 'FLAT')) return undefined;
  const linkTo = (n: ShaderNode, id: string): NodeLink | undefined => tree.links.find((l) => l.to === n && l.toSocket === id);
  /** Where a link leads its image: a map's name, and what a Mapping node does with it */
  const place = (link: NodeLink | undefined): { uv: string; how: string; times: [number, number] } | undefined => {
    if (!link || (link.from.idname === 'ShaderNodeTexCoord' && link.fromSocket === 'UV')) return { uv: '', how: '', times: [1, 1] };
    const { from } = link;
    if (from.idname === 'ShaderNodeUVMap') return { uv: nameIn(from), how: '', times: [1, 1] };
    const vector = linkTo(from, 'Vector');
    if (from.idname !== 'ShaderNodeMapping' || !vector || vector.from.idname === 'ShaderNodeMapping') return undefined;
    const [loc, turn, size] = ['Location', 'Rotation', 'Scale'].map((id) => (linkTo(from, id) ? undefined : from.inputs.get(id)));
    const type = String(from.props.get('vector_type'));
    const below = place(vector);
    if (!below || !Array.isArray(loc) || !Array.isArray(turn) || !Array.isArray(size) || turn[0] || turn[1] || !size[0] || !size[1]) return undefined;
    if (type !== 'POINT' && !(type === 'TEXTURE' && !turn[2])) return undefined;
    return { uv: below.uv, how: JSON.stringify([type, loc, turn, size]), times: type === 'POINT' ? [size[0], size[1]] : [1 / size[0], 1 / size[1]] };
  };
  const [link] = images.map((n) => linkTo(n, 'Vector'));
  const places = images.map((n) => place(linkTo(n, 'Vector')));
  const [first] = places;
  if (!first || places.some((p) => p?.uv !== first.uv || p.how !== first.how)) return undefined;
  if (nodes.some((n) => n.idname === 'ShaderNodeNormalMap' && (n.props.get('space') !== 'TANGENT' || (nameIn(n) || first.uv) !== first.uv))) return undefined;
  const sizes = images.flatMap((n) => {
    const image = n.props.get('image');
    return image instanceof Image ? [image] : [];
  });
  const side = (k: 'width' | 'height') => Math.min(SIDES.most, Math.max(1, ...sizes.map((i) => i[k])));
  const read = new Set(images);
  return {
    width: side('width'),
    height: side('height'),
    tree: like(tree, { nodes: tree.nodes, links: tree.links.filter((l) => !(read.has(l.to) && l.toSocket === 'Vector')) }),
    by: { link, links: link ? tree.links.filter((l) => l.to === link.from || upstream(tree, link.from).includes(l.to)) : [] },
    uv: first.uv,
    times: first.times
  };
}
/** How many metres of a mesh one repeat of a tile is, across and up, on the whole: how deep its bumps look hangs on it */
function periodOf({ surface, slots }: Job, slot: number, { uv, times }: Tile): [number, number] {
  const { me, corners, faceOf } = surface;
  const layer = (uv ? me.uvLayers.find((l) => l.name === uv) : me.uvLayers[me.renderUv])?.uv ?? [];
  const { total = 0 } = facesBySlot(surface, slots.length)[slot] ?? {};
  let flat = 0;
  for (let tri = 0; tri < faceOf.length; tri++) {
    if (slotOf(surface, tri, slots.length) !== slot) continue;
    const [a, b, c] = [0, 1, 2].map((k) => at(corners, tri * 3 + k) * 2);
    if (a === undefined || b === undefined || c === undefined) continue;
    const [x, y] = [layer[a] ?? 0, layer[a + 1] ?? 0];
    flat += Math.abs(((layer[b] ?? 0) - x) * ((layer[c + 1] ?? 0) - y) - ((layer[c] ?? 0) - x) * ((layer[b + 1] ?? 0) - y)) / 2;
  }
  const metres = flat > 0 && total > 0 ? Math.sqrt(total / flat) : 1;
  return [metres / Math.abs(times[0]), metres / Math.abs(times[1])];
}
/** Draws a material on a flat piece of it on which its images are there once */
function drawTile(x: Needed, { width, height, tree, uv, by }: Tile, [wide, high]: [number, number], share: number, drawer: Drawer): Material {
  const [w, h] = [width, height].map((n) => Math.max(1, Math.round(n * share)));
  const me = new MeshData();
  me.co = Float32Array.from([0, 0, 0, wide, 0, 0, wide, high, 0, 0, high, 0]);
  for (const [a, b] of [[0, 1], [1, 2], [2, 3], [0, 3]] as const) me.addEdge(a, b);
  me.addFace([0, 1, 2, 3]);
  const name = uv || OURS;
  me.uvLayers = [new UvLayer(name, [0, 0, 1, 0, 1, 1, 0, 1])];
  const surface = new Surface(Object.assign(new Obj(null), { data: Object.assign(new Mesh(), { data: me }) }), me);
  const on = cover(surface, me.uvLayers[0]?.uv ?? [], w ?? 1, h ?? 1, () => true);
  const canvas = new Canvas(w ?? 1, h ?? 1, [x]);
  drawer.each([{ pixels: Int32Array.from(on.pixels()), work: (batch) => canvas.put(batch, on.points(batch), { ...x, tree }, name) }], true);
  return standIn(x, canvas.finish(), by);
}

/** The inputs of a Principled BSDF that go on as they are, where nothing is linked to them */
const KEPT = ['IOR', 'Specular Tint', 'Coat Weight', 'Coat Roughness', 'Coat IOR', 'Coat Tint', 'Sheen Weight', 'Sheen Roughness', 'Sheen Tint'];

/** A material a glTF holds in place of one it does not: its means, and the pictures of what differs, once they are drawn */
function standIn({ material, tree, seen }: Needed, pictures: Pictures = {}, by?: By): Material {
  const m = like(material, new Material());
  const bsdf = m.surfaceBsdf();
  if (!bsdf) return m;
  const { mean, varies, cut, bright, through, gloss } = seen;
  const own = leading(tree).findLast((n) => n.idname === 'ShaderNodeBsdfPrincipled' || n.idname === 'ShaderNodeBsdfGlass' || n.idname === 'ShaderNodeBsdfRefraction');
  for (const id of KEPT) {
    const v = own?.inputs.get(id);
    if (v !== undefined && bsdf.inputs.has(id) && !tree.links.some((l) => l.to === own && l.toSocket === id)) bsdf.inputs.set(id, v);
  }
  const four = (v: number[]): number[] => [...v.slice(0, 3).map((x) => Math.min(1, Math.max(0, x))), 1];
  const lit = Math.max(...mean.glow);
  const alpha = at(mean.alpha, 0);
  for (const [id, v] of [['Base Color', four(mean.color)], ['Metallic', at(mean.metal, 0)], ['Roughness', at(mean.rough, 0)], ['Alpha', alpha > 0.99 ? 1 : alpha], ['Transmission Weight', through > 0.05 ? through : 0], ['Specular IOR Level', gloss], ['Emission Color', lit > 0 ? four(mean.glow.map((x) => x / Math.max(1, lit))) : [0, 0, 0, 1]], ['Emission Strength', lit > 0 ? Math.max(1, lit) : 0]] as const) bsdf.inputs.set(id, typeof v === 'number' ? v : [...v]);

  const link = (from: ShaderNode, fromSocket: string, to: ShaderNode, toSocket: string): void => void m.links.push({ from, fromSocket, to, toSocket });
  const node = (kind: string, props: Record<string, unknown> = {}): ShaderNode => {
    const made = new ShaderNode(kind, `ShaderNode${kind}`);
    for (const [k, v] of Object.entries(props)) made.props.set(k, v);
    m.nodes.push(made);
    return made;
  };
  if (by === 'vertices') {
    if (varies.has('color')) link(node('VertexColor', { layer_name: OURS }), 'Color', bsdf, 'Base Color');
    return m;
  }
  if (!by) return m;
  const map = 'uv' in by ? node('UVMap', { uv_map: by.uv }) : undefined;
  if ('links' in by) m.links.push(...by.links);
  const picture = (image: Image): ShaderNode => {
    const made = node('TexImage', { image });
    if (map) link(map, 'UV', made, 'Vector');
    else if ('link' in by && by.link) link(by.link.from, by.link.fromSocket, made, 'Vector');
    return made;
  };
  if (pictures.color && (varies.has('color') || varies.has('alpha'))) {
    const made = picture(pictures.color);
    link(made, 'Color', bsdf, 'Base Color');
    if (varies.has('alpha') && cut) {
      const round = node('Math', { operation: 'ROUND' });
      link(made, 'Alpha', round, 'Value');
      link(round, 'Value', bsdf, 'Alpha');
    } else if (varies.has('alpha')) link(made, 'Alpha', bsdf, 'Alpha');
  }
  if (pictures.surface && (varies.has('rough') || varies.has('metal'))) {
    const parts = node('SeparateColor');
    link(picture(pictures.surface), 'Color', parts, 'Color');
    link(parts, 'Green', bsdf, 'Roughness');
    link(parts, 'Blue', bsdf, 'Metallic');
  }
  if (pictures.glow && varies.has('glow')) {
    link(picture(pictures.glow), 'Color', bsdf, 'Emission Color');
    bsdf.inputs.set('Emission Strength', bright);
  }
  if (pictures.normal && seen.bent) {
    const turned = node('NormalMap', { uv_map: map ? OURS : '' });
    link(picture(pictures.normal), 'Color', turned, 'Color');
    link(turned, 'Normal', bsdf, 'Normal');
  }
  return m;
}
