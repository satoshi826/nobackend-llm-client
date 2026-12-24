// The meshes of a glTF as Blender's importer makes them: one vertex for each of the file's, its triangles as faces, and
// what the file has for a vertex (normals, UV maps, colors) at the corners that use it
import type { AttributeType } from './attributes';
import { keptColor } from './colors';
import { UvLayer } from './columns';
import { arr, numOr, obj, type GltfFile, type Json, type Values } from './gltfread';
import { colorName, uvMapName, type Materials } from './import-material';
import { at, cross, f32, length, normalize, sub, UP, type Vec3 } from './math';
import { MeshData } from './mesh';
import type { Blend, Mesh } from './scene';
import { addShape } from './shapes';

export const SHADINGS = ['NORMALS', 'FLAT', 'SMOOTH'] as const;
export interface MeshOptions {
  /** Faces as the file's normals have them, or all of them flat or smooth without those */
  shading: (typeof SHADINGS)[number];
  /** Whether parts of a mesh with one material share a slot */
  mergeSlots: boolean;
}

/** One part of a mesh: what it has for its vertices, which start at `base` in the mesh, and its faces' corners */
interface Part {
  attributes: Json;
  targets: Json[];
  base: number;
  count: number;
  corners: number[];
  slot: number;
}

/** The numbers in the order a mode goes through them: three for each triangle, two for each edge */
function elements(mode: number, idx: ArrayLike<number>): { size: 0 | 2 | 3; order: number[] } {
  const n = idx.length;
  const order: number[] = [];
  const add = (...k: number[]) => {
    for (const i of k) order.push(at(idx, i));
  };
  switch (mode) {
    case 0:
      return { size: 0, order };
    case 1:
      for (let i = 0; i + 1 < n; i += 2) add(i, i + 1);
      return { size: 2, order };
    case 2:
    case 3:
      for (let i = 0; i + 1 < n; i++) add(i, i + 1);
      if (mode === 2 && n > 1) add(n - 1, 0);
      return { size: 2, order };
    case 5:
      for (let i = 0; i + 2 < n; i++) add(i, i + 1 + (i % 2), i + 2 - (i % 2));
      return { size: 3, order };
    case 6:
      for (let i = 1; i + 1 < n; i++) add(0, i, i + 1);
      return { size: 3, order };
    default:
      for (let i = 0; i + 2 < n; i += 3) add(i, i + 1, i + 2);
      return { size: 3, order };
  }
}

/** The types a named attribute (_NAME) of so many numbers has */
const TYPES: Partial<Record<number, AttributeType>> = { 1: 'FLOAT', 2: 'FLOAT2', 3: 'FLOAT_VECTOR' };

/** weights: how much of each shape key shows, when the node that has the mesh says so; left: told what is left out */
export function importMesh(blend: Blend, file: GltfFile, index: number, weights: unknown[], materials: Materials, opt: MeshOptions, left: Set<string>): Mesh {
  const json = obj(arr(file.json.meshes)[index]);
  const me = blend.newMesh(typeof json.name === 'string' ? json.name : `Mesh_${index}`);
  const d = new MeshData();
  const primitives = arr(json.primitives).map(obj);
  const bare = primitives.every((p) => typeof p.material !== 'number' && obj(p.attributes).COLOR_0 === undefined);
  const parts: Part[] = [];
  const co: number[] = [];
  const edges: number[] = [];
  const faces = new Map<number, number[]>();
  for (const p of primitives) {
    const attributes = obj(p.attributes);
    const { v: pos } = file.accessor(attributes.POSITION);
    const [base, count] = [co.length / 3, pos.length / 3];
    for (let i = 0; i < pos.length; i += 3) co.push(at(pos, i), -at(pos, i + 2), at(pos, i + 1));
    const { size, order } = elements(numOr(p.mode, 4), p.indices === undefined ? Array.from({ length: count }, (_, i) => i) : file.accessor(p.indices).v);
    const corners: number[] = [];
    if (size === 2) for (const i of order) edges.push(i + base);
    // Faces of no area by their vertices, and those that are there already, are left out
    for (let i = 0; size === 3 && i < order.length; i += 3) {
      const [a, b, c] = [at(order, i), at(order, i + 1), at(order, i + 2)];
      if (a === b || b === c || a === c) continue;
      const [low, high] = [Math.min(a, b, c), Math.max(a, b, c)];
      const key = (low + base) * 0x4000000 + high + base;
      const third = a + b + c - low - high + base;
      const same = faces.get(key);
      if (same?.includes(third)) continue;
      if (same) same.push(third);
      else faces.set(key, [third]);
      corners.push(a, b, c);
    }
    let slot = 0;
    if (size === 3 && !bare) {
      const colored = attributes.COLOR_0 !== undefined;
      const material = typeof p.material === 'number' || colored ? materials.get(typeof p.material === 'number' ? p.material : undefined, colored) : null;
      slot = opt.mergeSlots ? me.materials.indexOf(material) : -1;
      if (slot < 0) slot = me.materials.push(material) - 1;
    }
    parts.push({ attributes, targets: arr(p.targets).map(obj), base, count, corners, slot });
  }

  const count = parts.reduce((n, p) => n + p.corners.length, 0) / 3;
  d.co = co;
  d.edges = edges;
  d.loopStart = Int32Array.from({ length: count }, (_, f) => f * 3);
  d.loopTotal = new Int32Array(count).fill(3);
  d.loopVert = parts.flatMap(({ corners, base }) => corners.map((i) => i + base));
  d.materialIndex = parts.flatMap(({ corners, slot }) => Array.from({ length: corners.length / 3 }, () => slot));
  d.sharpFace = new Uint8Array(count);

  /** What an attribute has at each corner, n numbers each, as `give` makes them of the file's; `none` where a part has not got it */
  const atCorners = (name: string, n: number, none: number[], give: (x: Values, i: number) => number[]): Float32Array | undefined => {
    if (parts.every((p) => p.attributes[name] === undefined)) return undefined;
    const out = new Float32Array(count * 3 * n);
    let k = 0;
    for (const { attributes, corners } of parts) {
      const x = attributes[name] === undefined ? undefined : file.accessor(attributes[name]);
      for (const i of corners) for (const v of x ? give(x, i * x.n) : none) out[k++] = v;
    }
    return out;
  };
  const layers = <T>(prefix: string, make: (name: string, i: number) => T | undefined): T[] => {
    const out: T[] = [];
    for (let i = 0; ; i++) {
      const made = make(`${prefix}_${i}`, i);
      if (made === undefined) return out;
      out.push(made);
    }
  };
  d.uvLayers = layers('TEXCOORD', (name, i) => {
    const uv = atCorners(name, 2, [0, 1], ({ v }, k) => [at(v, k), 1 - at(v, k + 1)]);
    return uv && new UvLayer(uvMapName(i), uv);
  });
  d.colors = layers('COLOR', (name, i) => {
    const v = atCorners(name, 4, [1, 1, 1, 1], ({ n, v }, k) => keptColor('BYTE_COLOR', [at(v, k), at(v, k + 1), at(v, k + 2), n > 3 ? at(v, k + 3) : 1]));
    return v && { name: colorName(i), type: 'BYTE_COLOR' as const, domain: 'CORNER' as const, v: Array.from(v) };
  });
  const normals = opt.shading === 'NORMALS' ? atCorners('NORMAL', 3, [0, 0, 0], ({ v }, k) => [at(v, k), -at(v, k + 2), at(v, k + 1)]) : undefined;
  // glTF has a mesh without normals flat
  if (opt.shading === 'FLAT' || (opt.shading === 'NORMALS' && !normals)) d.sharpFace.fill(1);
  else if (normals) {
    d.customNormals = Array.from(normals);
    d.customCo = Array.from(d.co);
    // A face whose corners look its own way is a flat one
    for (let f = 0; f < count; f++) {
      const [p, q, r] = d.facePoints(f);
      const face = p && q && r ? normalize(cross(sub(q, p), sub(r, p))) : UP;
      const flat = [0, 3, 6].every((c) => {
        const n: Vec3 = [at(normals, f * 9 + c), at(normals, f * 9 + c + 1), at(normals, f * 9 + c + 2)];
        return !length(n) || length(sub(normalize(n), face)) < 3e-4;
      });
      if (flat) d.sharpFace[f] = 1;
    }
  }
  for (const name of new Set(parts.flatMap((p) => Object.keys(p.attributes)))) {
    if (!name.startsWith('_')) continue;
    const having = parts.flatMap((p) => (p.attributes[name] === undefined ? [] : [{ base: p.base, x: file.accessor(p.attributes[name]) }]));
    const n = having[0]?.x.n ?? 0;
    const type = TYPES[n];
    if (!type || having.some((h) => h.x.n !== n)) {
      left.add(`attribute ${name}`);
      continue;
    }
    const v = Array.from({ length: d.vertCount * n }, () => 0);
    for (const { base, x } of having) x.v.forEach((y: number, i: number) => (v[base * n + i] = y));
    d.attributes.push({ name, type, domain: 'POINT', v });
  }
  d.calcEdges();
  me.data = d;

  const { targetNames, ...extras } = obj(json.extras);
  for (const [k, v] of Object.entries(extras)) me.props.set(k, v);
  const targets = Math.max(0, ...parts.map((p) => p.targets.length));
  if (targets) addShape(blend, me, 'Basis', false);
  for (let t = 0; t < targets; t++) {
    const name = arr(targetNames)[t];
    const key = addShape(blend, me, typeof name === 'string' ? name : `target_${t}`, false);
    key.value = f32(numOr(weights[t], numOr(arr(json.weights)[t], 0)));
    for (const { targets, base } of parts) {
      const to = targets[t]?.POSITION;
      if (to === undefined) continue;
      const { v } = file.accessor(to);
      for (let i = 0; i < v.length; i += 3) {
        const o = base * 3 + i;
        key.co[o] = at(key.co, o) + at(v, i);
        key.co[o + 1] = at(key.co, o + 1) - at(v, i + 2);
        key.co[o + 2] = at(key.co, o + 2) + at(v, i + 1);
      }
    }
  }
  return me;
}
