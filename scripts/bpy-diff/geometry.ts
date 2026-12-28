// The geometry nodes' evaluator against Blender 5.3: Blender runs a case and writes down the node groups, the objects
// and the geometry it works out (geometry-dump.py); the evaluator here is given the same groups and objects, and what
// it works out is compared part by part
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { UvLayer } from '../../src/lib/bpy/columns';
import { readMapping } from '../../src/lib/bpy/mainfile';
import { objectGeo } from '../../src/lib/bpy/geometry/scene';
import { Geo, isAnonymous, WIDTH, type Attrs, type Kind } from '../../src/lib/bpy/geometry/set';
import type { Env } from '../../src/lib/bpy/geometry/tree';
import { MeshData } from '../../src/lib/bpy/mesh';
import { groupOn } from '../../src/lib/bpy/mod-nodes';
import { materialSlots, NODES } from '../../src/lib/bpy/modifiers';
import { Blend, BUILT_IN, Collection, COLORSPACES, Curve, ID, Mesh, newBezierPoint, newSpline, newSplinePoint, NodeGroup, Obj, ShaderNode, SOCKET_CLASSES, type HandleType, type Material, type Modifier, type SocketType, type SocketValue } from '../../src/lib/bpy/scene';
import { fieldsOf, listOf, numberOf, stringOf } from '../../src/lib/parse';
import { BLENDER, startBlender } from './run';

const CACHE = 'tmp/bpy-diff/geometry';
const DUMP = resolve('scripts/bpy-diff/geometry-dump.py');

/** What Blender makes of a case: kept, as Blender's side does not change between runs (BPY_DIFF_FRESH=1 runs it again) */
export function blenderDump(file: string): unknown {
  const key = createHash('sha256').update(JSON.stringify([BLENDER, readFileSync(file, 'utf8'), readFileSync(DUMP, 'utf8')])).digest('hex').slice(0, 24);
  mkdirSync(CACHE, { recursive: true });
  const kept = resolve(join(CACHE, `${key}.json`));
  if (process.env.BPY_DIFF_FRESH || !existsSync(kept)) {
    // Blender may write only to the temporary folders (run.ts)
    const written = join(mkdtempSync(join(realpathSync(tmpdir()), 'geometry-')), 'dump.json');
    const r = startBlender(DUMP, [resolve(file), written]);
    if (r.status === 0) copyFileSync(written, kept);
    else throw new Error(`Blender failed on ${file}: ${(r.stderr + r.stdout).split('\n').filter((l) => /Error|error/.test(l)).slice(-3).join(' | ')}`);
  }
  const parsed: unknown = JSON.parse(readFileSync(kept, 'utf8'));
  return parsed;
}

/** The type of a group's socket by its class, after NodeSocket */
const BY_CLASS = new Map(Object.entries(SOCKET_CLASSES).flatMap(([t, c]) => (c ? [[c, t] as const] : [])));

const numbers = (v: unknown): number[] => listOf(v).map((x) => numberOf(x) ?? 0);

function meshOf(v: unknown, materials: (name: string) => Material): { me: MeshData; slots: (Material | null)[] } {
  const f = fieldsOf(v);
  const me = new MeshData();
  me.co = numbers(f.co);
  me.edges = numbers(f.edges);
  const totals = numbers(f.loopTotal);
  let l = 0;
  me.loopStart = totals.map((n) => {
    const s = l;
    l += n;
    return s;
  });
  me.loopTotal = totals;
  me.loopVert = numbers(f.loopVert);
  me.materialIndex = numbers(f.materialIndex);
  me.sharpFace = numbers(f.sharpFace);
  me.sharpEdge = new Uint8Array(me.edges.length / 2);
  for (const a of listOf(f.attributes)) {
    const { name, type, domain, v: values } = fieldsOf(a);
    if (type === 'FLOAT2' && domain === 'CORNER' && typeof name === 'string') {
      me.uvLayers.push(new UvLayer(name, numbers(values)));
    } else if (typeof name === 'string' && (type === 'FLOAT' || type === 'INT' || type === 'BOOLEAN' || type === 'FLOAT_VECTOR') && (domain === 'POINT' || domain === 'EDGE' || domain === 'FACE' || domain === 'CORNER')) {
      if (name === 'sharp_edge') me.sharpEdge = numbers(values);
      else me.attributes.push({ name, type, domain, v: numbers(values) });
    }
  }
  return { me, slots: listOf(f.materials).map((m) => (typeof m === 'string' ? materials(m) : null)) };
}

/** The scene of a dump: its objects, collections and materials */
export function sceneOf(dump: unknown): { blend: Blend; objects: Map<string, Obj>; collections: Map<string, Collection> } {
  const blend = new Blend();
  const made = new Map<string, Material>();
  const material = (name: string): Material => {
    const m = made.get(name) ?? blend.newMaterial(name);
    made.set(name, m);
    return m;
  };
  const d = fieldsOf(dump);
  const collections = new Map<string, Collection>();
  for (const name of Object.keys(fieldsOf(d.collections))) collections.set(name, blend.newCollection(name));
  for (const [name, c] of Object.entries(fieldsOf(d.collections))) for (const child of listOf(fieldsOf(c).children)) {
    const kid = collections.get(String(child));
    if (kid) collections.get(name)?.children.push(kid);
  }
  for (const [name, v] of Object.entries(fieldsOf(d.images))) {
    const f = fieldsOf(v);
    const image = blend.newImage(name);
    const pixels = numbers(f.pixels);
    [image.width = 0, image.height = 0] = numbers(f.size);
    image.float = f.float === true;
    image.alpha = f.alpha === true;
    image.alphaMode = f.mode === 'CHANNEL_PACKED' ? f.mode : 'STRAIGHT';
    image.colorspace = COLORSPACES.find((x) => x === f.space) ?? 'sRGB';
    image.pixels = image.float ? Float32Array.from(pixels) : Uint8Array.from(pixels, (x) => Math.round(x * 255));
  }
  for (const [name, path] of Object.entries(fieldsOf(d.fonts))) {
    const font = blend.newFont(name);
    font.path = String(path);
    if (font.path !== BUILT_IN) font.bytes = readFileSync(font.path);
  }
  const objects = new Map<string, Obj>();
  for (const [name, v] of Object.entries(fieldsOf(d.objects))) {
    const f = fieldsOf(v);
    let data: Mesh | Curve | null = null;
    if (f.type === 'MESH') {
      data = blend.newMesh(name);
      const { me, slots } = meshOf(f.mesh, material);
      data.data = me;
      data.materials = slots;
    } else if (f.type === 'CURVE') {
      data = blend.newCurve(name);
      data.dimensions = '3D';
      data.resolutionU = numberOf(f.resolution) ?? 12;
      data.materials = listOf(f.materials).map((m) => (typeof m === 'string' ? material(m) : null));
      for (const sv of listOf(f.splines)) {
        const s = fieldsOf(sv);
        const type = s.type === 'BEZIER' ? 'BEZIER' : s.type === 'NURBS' ? 'NURBS' : 'POLY';
        const spline = newSpline(type, numberOf(s.resolution) ?? 12);
        spline.useCyclicU = s.cyclic === true;
        spline.orderU = numberOf(s.order) ?? 4;
        spline.useEndpointU = s.endpoint === true;
        spline.useBezierU = s.bezier === true;
        const [co, left, right, radius, tilt, weight] = [numbers(s.co), numbers(s.left), numbers(s.right), numbers(s.radius), numbers(s.tilt), numbers(s.weight)];
        const kind = (v: unknown): HandleType => (v === 'AUTO' || v === 'VECTOR' || v === 'ALIGNED' ? v : 'FREE');
        const [leftType, rightType] = [listOf(s.leftType), listOf(s.rightType)];
        const at3 = (a: number[], i: number): [number, number, number] => [a[i * 3] ?? 0, a[i * 3 + 1] ?? 0, a[i * 3 + 2] ?? 0];
        if (type === 'BEZIER') spline.bezierPoints = radius.map((r, i) => ({ ...newBezierPoint(), co: at3(co, i), handleLeft: at3(left, i), handleRight: at3(right, i), handleLeftType: kind(leftType[i]), handleRightType: kind(rightType[i]), radius: r, tilt: tilt[i] ?? 0 }));
        else spline.points = radius.map((r, i) => ({ ...newSplinePoint(), co: [...at3(co, i), weight[i] ?? 1], radius: r, tilt: tilt[i] ?? 0 }));
        data.splines.push(spline);
      }
    }
    const o = blend.newObject(name, data);
    o.matrixWorld = numbers(f.matrix);
    objects.set(name, o);
    for (const c of listOf(f.collections)) collections.get(String(c))?.objects.push(o);
  }
  return { blend, objects, collections };
}

/** What a socket or a setting of a dump holds: an object or a material it names is the scene's */
function named({ blend, objects, collections }: ReturnType<typeof sceneOf>, trees: Map<string, NodeGroup>, v: unknown): unknown {
  const { ref, name } = fieldsOf(v);
  if (typeof ref !== 'string' || typeof name !== 'string') return v;
  return ref === 'object' ? (objects.get(name) ?? null) : ref === 'collection' ? (collections.get(name) ?? null) : ref === 'material' ? (blend.materials.find((m) => m.name === name) ?? blend.newMaterial(name)) : ref === 'image' ? (blend.images.find((i) => i.name === name) ?? null) : ref === 'group' ? (trees.get(name) ?? null) : ref === 'font' ? (blend.fonts.find((f) => f.name === name) ?? null) : null;
}

/** The node groups of a dump as the scene's groups: what a socket or a setting names (an object, a material) is the scene's */
export function treesOf(dump: unknown, scene: ReturnType<typeof sceneOf>): Map<string, NodeGroup> {
  const trees = new Map<string, NodeGroup>();
  const value = (v: unknown): SocketValue | undefined => {
    const x = named(scene, trees, v);
    return typeof x === 'number' || typeof x === 'boolean' || typeof x === 'string' || x instanceof ID || x === null ? x : Array.isArray(x) ? numbers(x) : undefined;
  };
  const socket = (v: unknown): SocketType => {
    const f = fieldsOf(v);
    const d = value(f.v);
    return { id: String(f.id), n: String(f.n), t: String(f.t), ...(d !== undefined && { d }), ...(f.off === true && { off: true }), ...(f.many === true && { many: true }) };
  };
  const same = (a: SocketType[], b: SocketType[]): boolean => a.length === b.length && a.every((x, i) => x.id === b[i]?.id && x.t === b[i]?.t && x.n === b[i]?.n);
  const groups = fieldsOf(fieldsOf(dump).groups);
  for (const name of Object.keys(groups)) {
    const g = new NodeGroup();
    g.name = name;
    g.idname = 'GeometryNodeTree';
    scene.blend.node_groups.push(g);
    trees.set(name, g);
  }
  for (const [name, g] of Object.entries(groups)) {
    const tree = trees.get(name);
    if (!tree) continue;
    const f = fieldsOf(g);
    tree.sockets = listOf(f.interface).map((s) => {
      const i = fieldsOf(s);
      const kind = /^NodeSocket([A-Z][a-z]+)/.exec(String(i.c))?.[1] ?? '';
      const t = BY_CLASS.get(kind);
      // A type taken for another would have its links dropped without a word
      if (!t) throw new Error(`The group "${name}" has a socket of a class this comparison does not know: ${String(i.c)}`);
      const d = value(i.v);
      return { id: String(i.id), n: String(i.n), t, out: i.io === 'OUTPUT', props: new Map(typeof i.from === 'string' ? [['default_input', i.from]] : []), ...(d !== undefined && { d }) };
    });
    tree.arrange();
  }
  for (const [name, g] of Object.entries(groups)) {
    const tree = trees.get(name);
    if (!tree) continue;
    const f = fieldsOf(g);
    const nodes = new Map<string, ShaderNode>();
    for (const nv of listOf(f.nodes)) {
      const n = fieldsOf(nv);
      const node = new ShaderNode(String(n.name), String(n.idname));
      node.group = tree;
      for (const [k, v] of Object.entries(fieldsOf(n.props))) node.props.set(k, named(scene, trees, v));
      // Where the table of node types has other sockets than Blender gave this node, it has its own: a node with items
      const [inputs, outputs] = [listOf(n.inputs).map(socket), listOf(n.outputs).map(socket)];
      if (!same(inputs, node.kind.inputs) || !same(outputs, node.kind.outputs) || typeof n.paired === 'string') node.sockets = { inputs, outputs };
      for (const s of inputs) if (s.d !== undefined) node.inputs.set(s.id, s.d);
      for (const s of outputs) if (s.d !== undefined) node.outputs.set(s.id, s.d);
      node.mute = n.mute === true;
      for (const [list, all] of Object.entries(fieldsOf(n.items))) {
        const held = node.items?.get(list);
        const ids = inputs.flatMap((x) => (x.id.startsWith('Generation_') ? [Number(x.id.slice(11))] : []));
        if (held) held.all = listOf(all).map((x, i) => ({ id: ids[i] ?? 0, name: '', type: '', props: new Map(Object.entries(fieldsOf(x))) }));
      }
      const ramp = fieldsOf(n.ramp);
      if (n.ramp) node.ramp = { interpolation: String(ramp.interpolation), colorMode: String(ramp.colorMode), stops: listOf(ramp.stops).map((s) => ({ position: numberOf(fieldsOf(s).position) ?? 0, color: numbers(fieldsOf(s).color) })) };
      if (n.curves && node.mapping) node.mapping = readMapping(n.curves, node.mapping);
      nodes.set(node.name, node);
      tree.nodes.push(node);
    }
    // A zone's start knows its end
    for (const nv of listOf(f.nodes)) {
      const [start, end] = [nodes.get(String(fieldsOf(nv).name)), nodes.get(String(fieldsOf(nv).paired))];
      if (start && end) start.pair = end;
    }
    // The links into an input that takes several are in the order Blender counts them
    const links = listOf(f.links).map(fieldsOf).sort((x, y) => (numberOf(x.order) ?? 0) - (numberOf(y.order) ?? 0));
    for (const l of links) {
      const [from, to] = [nodes.get(String(l.from)), nodes.get(String(l.to))];
      if (from && to) tree.links.push({ from, fromSocket: String(l.fromSocket), to, toSocket: String(l.toSocket), ...(l.mute === true && { mute: true }) });
    }
  }
  return trees;
}

/** What the evaluator here makes of each object of a scene that has a geometry nodes modifier */
export function evaluateScene({ objects, scene }: Blend): Map<string, Geo> {
  const out = new Map<string, Geo>();
  const nodes = (o: Obj): Modifier[] => o.modifiers.filter((m) => m.settings.get('node_group') instanceof NodeGroup);
  const geometryOf = (o: Obj): Geo => {
    const have = out.get(o.name);
    if (have) return have;
    let g = objectGeo(o, (_, me) => me.data, (x, me) => materialSlots(x, me));
    const env: Env = { self: o, geometryOf, matrixOf: (x) => x.matrixWorld, objectsOf: (c) => c.allObjects(), time: { frame: scene.frameCurrent, fps: scene.fps } };
    for (const { settings } of nodes(o)) {
      const group = settings.get('node_group');
      if (group instanceof NodeGroup) g = groupOn(g, group, settings, env);
    }
    out.set(o.name, g);
    return g;
  };
  return new Map(objects.filter((o) => nodes(o).length).map((o) => [o.name, geometryOf(o)]));
}

/** The scene of a dump, with its groups and the modifiers that show them */
export function dumpScene(dump: unknown): Blend {
  const scene = sceneOf(dump);
  const trees = treesOf(dump, scene);
  const d = fieldsOf(dump);
  scene.blend.scene.frameCurrent = numberOf(d.frame) ?? 1;
  scene.blend.scene.fps = numberOf(d.fps) ?? 24;
  for (const [name, v] of Object.entries(fieldsOf(d.objects))) for (const m of listOf(fieldsOf(v).modifiers)) {
    const f = fieldsOf(m);
    const given = Object.entries(fieldsOf(f.inputs)).map(([id, x]): [string, Record<string, unknown>] => [id, fieldsOf(x)]);
    const settings = new Map<string, unknown>([['node_group', trees.get(stringOf(f.group) ?? '')]]);
    settings.set('inputs', new Map(given.map(([id, x]) => [id, named(scene, trees, x.v)])));
    // The attributes inputs are read from, and those outputs are stored as
    const attributes = [...given.map(([id, x]): [string, unknown] => [id, x.attribute]), ...Object.entries(fieldsOf(f.outputs))];
    settings.set('attributes', new Map(attributes.flatMap(([id, name]) => (typeof name === 'string' ? [[id, { name, on: true }]] : []))));
    scene.objects.get(name)?.modifiers.push({ name: 'GN', type: NODES, showViewport: true, showRender: true, onSpline: false, settings });
  }
  return scene.blend;
}

const TYPES: Record<string, Kind | undefined> = { FLOAT: 'VALUE', INT: 'INT', BOOLEAN: 'BOOLEAN', FLOAT_VECTOR: 'VECTOR', FLOAT_COLOR: 'RGBA', BYTE_COLOR: 'RGBA', QUATERNION: 'ROTATION', FLOAT4X4: 'MATRIX', FLOAT2: 'VECTOR', INT8: 'INT' };

/** Where two rows of numbers differ by more than the room, if anywhere */
function apart(what: string, ours: ArrayLike<number>, theirs: number[], room: number, width = 1): string[] {
  if (ours.length !== theirs.length) return [`${what}: ${ours.length / width} here, ${theirs.length / width} in Blender`];
  let worst = 0;
  let where = -1;
  for (let i = 0; i < theirs.length; i++) {
    const d = Math.abs((ours[i] ?? 0) - (theirs[i] ?? 0)) / Math.max(1, Math.abs(theirs[i] ?? 0));
    if (d > worst) [worst, where] = [d, i];
  }
  return worst > room ? [`${what}: off by ${worst.toPrecision(3)} at ${Math.floor(where / width)} (${ours[where]} here, ${theirs[where]} in Blender)`] : [];
}

/** What the dump leaves out, or Blender has only once it is set */
const UNSEEN = ['position', 'radius', 'instance_transform', 'curve_type', 'cyclic', 'tilt', 'normal_mode', 'sharp_edge', 'material_index'];
function attrsApart(what: string, ours: Attrs, theirs: unknown, room: number): string[] {
  const out: string[] = [];
  const names = new Set<string>();
  for (const a of listOf(theirs)) {
    const { name, type, domain, v } = fieldsOf(a);
    if (typeof name !== 'string' || typeof type !== 'string' || name.startsWith('.')) continue;
    names.add(name);
    const have = ours.get(name);
    const kind = TYPES[type];
    if (!have) {
      out.push(`${what}: no attribute "${name}" here`);
      continue;
    }
    if (!kind || have.t !== kind || (have.domain !== domain && !(have.domain === 'INSTANCE' && domain === 'POINT'))) {
      out.push(`${what}: attribute "${name}" is ${have.t} on ${have.domain} here, ${type} on ${String(domain)} in Blender`);
      continue;
    }
    // A FLOAT2 has two numbers in Blender, three here
    const w = WIDTH[kind];
    if (kind === 'ROTATION') {
      // A rotation and its negative turn the same way
      const theirs = numbers(v);
      for (let i = 0; i < theirs.length; i += 4) if ([0, 1, 2, 3].reduce((sum, k) => sum + (have.a[i + k] ?? 0) * (theirs[i + k] ?? 0), 0) < 0) for (let k = 0; k < 4; k++) theirs[i + k] = -(theirs[i + k] ?? 0);
      out.push(...apart(`${what}: attribute "${name}"`, have.a, theirs, room, 4));
      continue;
    }
    const mine = type === 'FLOAT2' ? Array.from({ length: (have.a.length / 3) * 2 }, (_, i) => have.a[Math.floor(i / 2) * 3 + (i % 2)] ?? 0) : have.a;
    out.push(...apart(`${what}: attribute "${name}"`, mine, numbers(v), room, type === 'FLOAT2' ? 2 : w));
  }
  for (const name of ours.keys()) if (!name.startsWith('.') && !isAnonymous(name) && !names.has(name) && !UNSEEN.includes(name)) out.push(`${what}: attribute "${name}" is not in Blender's`);
  return out;
}

export interface Rules {
  /** How far numbers may be apart, as a share of the larger */
  room: number;
  /** Scattered by chance: the numbers of points and instances are compared within this share, and nothing of each */
  scattered?: number;
}

/** How a geometry here differs from what Blender wrote down */
export function geometryApart(ours: Geo, theirs: unknown, rules: Rules, what = ''): string[] {
  const t = fieldsOf(theirs);
  const out: string[] = [];
  const count = (name: string, a: number, b: number): boolean => {
    const ok = rules.scattered !== undefined ? Math.abs(a - b) <= Math.max(3, rules.scattered * Math.max(a, b)) : a === b;
    if (!ok) out.push(`${what}${name}: ${a} here, ${b} in Blender`);
    return ok && rules.scattered === undefined;
  };
  for (const part of ['mesh', 'points', 'curves', 'instances'] as const) if ((ours[part] !== undefined) !== (t[part] !== undefined) && !(part === 'instances' && !ours.instances?.n && !t.instances) && !(part === 'mesh' && !ours.mesh?.me.vertCount && !t.mesh) && !(part === 'points' && !ours.points?.n && !t.points) && !(part === 'curves' && !ours.curves?.pointCount && !t.curves)) out.push(`${what}${part}: ${ours[part] ? 'here only' : 'in Blender only'}`);
  if (ours.mesh && t.mesh) {
    const m = fieldsOf(t.mesh);
    const me = ours.mesh.me;
    if (count('vertices', me.vertCount, numbers(m.co).length / 3)) {
      out.push(...apart(`${what}vertices`, me.co, numbers(m.co), rules.room, 3));
      out.push(...apart(`${what}faces' sizes`, me.loopTotal, numbers(m.loopTotal), 0));
      out.push(...apart(`${what}faces' vertices`, me.loopVert, numbers(m.loopVert), 0));
      const sorted = (e: ArrayLike<number>): string[] => Array.from({ length: e.length / 2 }, (_, i) => [e[i * 2] ?? 0, e[i * 2 + 1] ?? 0].sort((a, b) => a - b).join('-'));
      const [mine, others] = [sorted(me.edges), sorted(numbers(m.edges))];
      if (mine.length !== others.length) out.push(`${what}edges: ${mine.length} here, ${others.length} in Blender`);
      else if (mine.join() !== others.join()) out.push(`${what}edges: ${[...mine].sort().join() === [...others].sort().join() ? 'the same in another order' : 'others'} (first apart at ${mine.findIndex((e, i) => e !== others[i])})`);
      if (me.faceCount) {
        out.push(...apart(`${what}smooth faces`, me.sharpFace, numbers(m.sharpFace), 0));
        const names = (me.slots ?? []).map((s) => s?.name ?? null);
        const theirNames = listOf(m.materials).map((x) => (typeof x === 'string' ? x : null));
        const used = (index: ArrayLike<number>, slots: (string | null)[]): string => Array.from(index, (i) => slots[i] ?? null).join();
        if (used(me.materialIndex, names) !== used(numbers(m.materialIndex), theirNames)) out.push(`${what}materials of the faces differ (${names.join()} here, ${theirNames.join()} in Blender)`);
      }
      const own: Attrs = new Map(ours.mesh.attrs);
      own.set('sharp_edge', { t: 'BOOLEAN', domain: 'EDGE', a: me.sharpEdge });
      out.push(...attrsApart(`${what}mesh`, own, m.attributes, rules.room));
    }
  }
  if (ours.points && t.points) {
    const p = fieldsOf(t.points);
    if (count('points', ours.points.n, numbers(p.co).length / 3)) {
      out.push(...apart(`${what}points`, ours.points.attrs.get('position')?.a ?? [], numbers(p.co), rules.room, 3));
      out.push(...attrsApart(`${what}points`, ours.points.attrs, p.attributes, rules.room));
    }
  }
  if (ours.curves && t.curves) {
    const c = fieldsOf(t.curves);
    const sizes = Array.from({ length: ours.curves.curveCount }, (_, i) => (ours.curves?.offsets[i + 1] ?? 0) - (ours.curves?.offsets[i] ?? 0));
    out.push(...apart(`${what}curves' sizes`, sizes, numbers(c.sizes), 0));
    out.push(...apart(`${what}curves' points`, ours.curves.attrs.get('position')?.a ?? [], numbers(c.co), rules.room, 3));
    if (!out.length) out.push(...attrsApart(`${what}curves`, ours.curves.attrs, c.attributes, rules.room));
  }
  if (ours.instances && t.instances) {
    const i = fieldsOf(t.instances);
    const inst = ours.instances;
    if (count('instances', inst.n, numbers(i.index).length)) {
      out.push(...apart(`${what}instances' matrices`, inst.transforms, numbers(i.transforms), rules.room, 16));
      // The references may be numbered otherwise: each instance must show the same thing
      const refs = listOf(i.refs);
      const index = numbers(i.index);
      const pairs = new Map<number, number>();
      for (let k = 0; k < inst.n; k++) {
        const [a, b] = [inst.index[k] ?? 0, index[k] ?? 0];
        if (pairs.has(a) && pairs.get(a) !== b) {
          out.push(`${what}instance ${k} shows another thing than in Blender`);
          break;
        }
        pairs.set(a, b);
      }
      for (const [a, b] of pairs) {
        const mine = inst.refs[a];
        const other = fieldsOf(refs[b]);
        if (!mine) out.push(`${what}reference ${a} is missing here`);
        else if ('geometry' in mine) out.push(...(other.geometry ? geometryApart(mine.geometry, other.geometry, rules, `${what}reference ${a}: `) : [`${what}reference ${a} is a geometry here, ${JSON.stringify(other).slice(0, 60)} in Blender`]));
        else if ('object' in mine ? other.object !== mine.object.name : other.collection !== mine.collection.name) out.push(`${what}reference ${a} is ${'object' in mine ? mine.object.name : mine.collection.name} here, ${JSON.stringify(other).slice(0, 60)} in Blender`);
      }
      out.push(...attrsApart(`${what}instances`, inst.attrs, i.attributes, rules.room));
    }
  }
  return out;
}
