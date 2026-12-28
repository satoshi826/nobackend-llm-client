// The nodes that make a mesh from nothing
import { BMesh } from '../../bmesh';
import { at, f32, identity, type Vec3 } from '../../math';
import { edgeEnds, edgeKey, MeshData } from '../../mesh';
import { createIcosphere } from '../../primitives';
import { attributeField } from '../field';
import type { NodeCall, NodeFn } from '../node';
import { Geo, GeoMesh, type Attr, type Attrs } from '../set';

type Fill = 'NONE' | 'NGON' | 'TRIANGLE_FAN';
const PARTS = ['Top', 'Side', 'Bottom'] as const;
type Part = (typeof PARTS)[number];
interface Made {
  me: MeshData;
  /** Three numbers per corner, the last 0 */
  uv: Float32Array;
  /** Which faces are of each part of a cone or a cylinder; of a top or a bottom without faces, which vertices */
  parts?: Record<Part, Attr>;
}

/** The numbers from 0 to n - 1 */
const upTo = (n: number): number[] => Array.from({ length: Math.max(0, n) }, (_, i) => i);
/** Where the i-th of n vertices is along a side of a grid around the origin; a single one is in the middle. In Blender's
 * 32-bit steps, here from the middle: where faces are folded, a vertex's normal can turn a thousand times as far as the last bit */
const along = (size: number, n: number, i: number): number => (n > 1 ? f32((i - (n - 1) / 2) * f32(size / (n - 1))) : 0);
/** The same along a side of a cube: from its start */
const alongCube = (size: number, n: number, i: number): number => (n > 1 ? f32(f32(-size / 2) + f32(i * f32(size / (n - 1)))) : 0);
/** What a quarter turn takes of a number to the side it turns to and leaves on its own: Blender works them out from a 32-bit quaternion */
const [TURNED, LEFT] = [f32(2 * f32(Math.SQRT1_2) ** 2), f32(1 - 2 * f32(Math.SQRT1_2) ** 2)];

/** The angles of n vertices around, the first so many steps on. In 32 bits, for the last bit decides how Triangulate cuts a cap */
const around = (n: number, first = 0): number[] => upTo(n).map((i) => f32((i + first) * f32((2 * Math.PI) / n)));
/** The same from 0 with the steps added up, as Blender has them in a cone */
function aroundCone(n: number): number[] {
  let a = 0;
  return upTo(n).map((i) => (a = i ? f32(a + f32((2 * Math.PI) / n)) : 0));
}

/** A mesh under way: the vertices, edges and faces in the order they are added */
class Draft {
  readonly co: number[] = [];
  edges: number[] = [];
  readonly sizes: number[] = [];
  readonly corners: number[] = [];
  readonly uv: number[] = [];
  /** A circle's vertices at these angles from the X axis, scaled in a step of its own */
  circle(angles: number[], radius: number, z: number, scale = 1): void {
    for (const a of angles) this.co.push(f32(f32(f32(radius) * f32(Math.cos(a))) * f32(scale)), f32(f32(f32(radius) * f32(Math.sin(a))) * f32(scale)), z);
  }
  face(verts: number[], uv: [number, number][] = []): void {
    this.sizes.push(verts.length);
    verts.forEach((v, i) => {
      const [x, y] = uv[i] ?? [0, 0];
      this.corners.push(v);
      this.uv.push(x, y, 0);
    });
  }
  made(): Made {
    const me = new MeshData();
    me.co = this.co;
    me.edges = this.edges;
    me.sharpEdge = new Uint8Array(this.edges.length / 2);
    me.loopTotal = this.sizes;
    let corner = 0;
    me.loopStart = this.sizes.map((n) => (corner += n) - n);
    me.loopVert = this.corners;
    me.materialIndex = new Int32Array(this.sizes.length);
    // A primitive's faces are flat
    me.sharpFace = new Uint8Array(this.sizes.length).fill(1);
    return { me, uv: Float32Array.from(this.uv) };
  }
}

/** A flat grid in X and Y around the origin: the vertices in rows along Y, one row after the other along X */
export function grid(sizeX: number, sizeY: number, vx: number, vy: number): Made {
  const d = new Draft();
  if (vx < 1 || vy < 1) return d.made();
  const [xs, ys] = [upTo(vx), upTo(vy)];
  for (const x of xs) for (const y of ys) d.co.push(along(sizeX, vx, x), along(sizeY, vy, y), 0);
  for (const x of xs) for (const y of ys.slice(1)) d.edges.push(x * vy + y - 1, x * vy + y);
  for (const y of ys) for (const x of xs.slice(1)) d.edges.push((x - 1) * vy + y, x * vy + y);
  for (const x of xs.slice(1)) {
    for (const y of ys.slice(1)) {
      const [u, v, u1, v1] = [(x - 1) / (vx - 1), (y - 1) / (vy - 1), x / (vx - 1), y / (vy - 1)];
      d.face([(x - 1) * vy + y - 1, x * vy + y - 1, x * vy + y, (x - 1) * vy + y], [[u, v], [u1, v], [u1, v1], [u, v1]]);
    }
  }
  return d.made();
}

/** The edges of faces, each where a face first has it, the one into a face's first corner first */
function edgesOf(sizes: number[], corners: number[]): number[] {
  const keys = new Set<number>();
  let start = 0;
  for (const n of sizes) {
    for (const i of upTo(n)) keys.add(edgeKey(at(corners, start + ((i + n - 1) % n)), at(corners, start + i)));
    start += n;
  }
  const edges = Array.from(keys, edgeEnds);
  // Blender finds the edges of many faces in parallel, in eight groups on a computer of eight threads or more
  return (sizes.length < 1000 ? edges : upTo(8).flatMap((k) => edges.filter(([low]) => low % 8 === k))).flat();
}

/** Blender's cube around the origin, with so many vertices along each side: with 1 along one it is a flat grid */
export function cube([sx, sy, sz]: Vec3, [vx, vy, vz]: Vec3): Made {
  if (vx < 1 || vy < 1 || vz < 1) return new Draft().made();
  if (vx === 1 || vy === 1 || vz === 1) {
    // A grid that Blender turns upright, or a line it makes from its start
    const line = [vx, vy, vz].filter((n) => n === 1).length > 1;
    const flat = vz === 1 ? grid(sx, sy, vx, vy) : vy === 1 ? grid(sx, sz, vx, vz) : grid(sz, sy, vz, vy);
    const stood = (a: number, b: number): Vec3 => (vz === 1 ? [a, b, 0] : vy === 1 ? [a, f32(LEFT * b), f32(TURNED * b)] : [f32(LEFT * a), b, f32(-TURNED * a)]);
    flat.me.co = upTo(flat.me.vertCount).flatMap((i) => (line ? [alongCube(sx, vx, i), alongCube(sy, vy, i), alongCube(sz, vz, i)] : stood(at(flat.me.co, i * 3), at(flat.me.co, i * 3 + 1))));
    return flat;
  }
  const d = new Draft();
  // Layers from the bottom up, each in rows along X; those between the first and the last have only their rim
  const rim = 2 * (vx + vy) - 4;
  for (const z of upTo(vz)) for (const y of upTo(vy)) for (const x of upTo(vx)) if (z % (vz - 1) === 0 || y % (vy - 1) === 0 || x % (vx - 1) === 0) d.co.push(alongCube(sx, vx, x), alongCube(sy, vy, y), alongCube(sz, vz, z));
  const id = (x: number, y: number, z: number): number => {
    const layer = z && vx * vy + (z - 1) * rim;
    if (z % (vz - 1) === 0 || y === 0) return layer + y * vx + x;
    return layer + vx + (y - 1) * 2 + (y === vy - 1 ? x : Number(x > 0));
  };
  /** One side: its faces in rows, each from its lowest corner first across the rows or first along its own */
  const side = (rows: number, columns: number, across: boolean, vert: (row: number, column: number) => number, uv: (row: number, column: number) => [number, number]): void => {
    for (const r of upTo(rows - 1)) {
      for (const c of upTo(columns - 1)) {
        const corners = across ? [[r, c], [r + 1, c], [r + 1, c + 1], [r, c + 1]] : [[r, c], [r, c + 1], [r + 1, c + 1], [r + 1, c]];
        d.face(corners.map(([i = 0, j = 0]) => vert(i, j)), corners.map(([i = 0, j = 0]) => uv(i / (rows - 1) / 4, j / (columns - 1) / 4)));
      }
    }
  };
  side(vy, vx, true, (y, x) => id(x, y, 0), (y, x) => [0.25 + x, 0.375 - y]);
  side(vz, vx, false, (z, x) => id(x, 0, z), (z, x) => [0.25 + x, 0.375 + z]);
  side(vy, vx, false, (y, x) => id(x, y, vz - 1), (y, x) => [0.25 + x, 0.625 + y]);
  side(vz, vx, true, (z, x) => id(x, vy - 1, z), (z, x) => [1 - x, 0.375 + z]);
  side(vz, vy, true, (z, y) => id(0, y, z), (z, y) => [0.25 - y, 0.375 + z]);
  side(vz, vy, false, (z, y) => id(vx - 1, y, z), (z, y) => [0.5 + y, 0.375 + z]);
  d.edges = edgesOf(d.sizes, d.corners);
  return d.made();
}

/** Circles of n vertices one below the other, with a tip before the first and after the last where a height is given,
 * and the edges between them all. A ball's circles are given for a radius of 1, and start one step on. Gives the number
 * of a vertex by circle (-1: the first tip) and place in it */
function tube(d: Draft, n: number, circles: [radius: number, z: number][], first: number | undefined, last: number | undefined, ball?: number): (circle: number, i: number) => number {
  const from = first === undefined ? 0 : 1;
  const id = (k: number, i: number): number => (k < 0 ? 0 : from + k * n + (k < circles.length ? i % n : 0));
  if (first !== undefined) d.co.push(0, 0, first);
  const angles = ball === undefined ? aroundCone(n) : around(n, 1);
  for (const [radius, z] of circles) d.circle(angles, radius, z, ball);
  if (last !== undefined) d.co.push(0, 0, last);
  const all = upTo(n);
  if (first !== undefined) for (const i of all) d.edges.push(0, id(0, i));
  for (const k of circles.keys()) {
    for (const i of all) d.edges.push(id(k, i), id(k, i + 1));
    if (k < circles.length - 1) for (const i of all) d.edges.push(id(k, i), id(k + 1, i));
    else if (last !== undefined) for (const i of all) d.edges.push(...(ball ? [id(k + 1, 0), id(k, i)] : [id(k, i), id(k + 1, 0)]));
  }
  return id;
}

/** Vertices from a start, each a step from the one before, with edges between them */
function line(start: Vec3, step: Vec3, n: number): Made {
  const d = new Draft();
  for (const i of upTo(n)) d.co.push(start[0] + step[0] * i, start[1] + step[1] * i, start[2] + step[2] * i);
  for (const i of upTo(n - 1)) d.edges.push(i, i + 1);
  return d.made();
}

/** A cone that stands on the XY plane, or a cylinder: from the middle of the top, down the side, to the middle of the bottom */
function cone(n: number, side: number, fillSegments: number, top: number, bottom: number, depth: number, fill: Fill, base = 0): Made {
  const inner = fill === 'NONE' ? 1 : fillSegments;
  if (n < 3 || side < 1 || inner < 1) return new Draft().made();
  if (!top && !bottom) return line([0, 0, base + depth], [0, 0, -depth / side], depth ? side + 1 : 1);
  const d = new Draft();
  // The circles at the rims of the top and the bottom, by number; a tip counts as one
  const rimTop = top ? inner - 1 : -1;
  const rimBottom = rimTop + side;
  const last = bottom ? rimBottom + inner - 1 : rimBottom - 1;
  const circles = upTo(last + 1).map((k): [number, number] => {
    if (k < rimTop) return [(top * (k + 1)) / inner, base + depth];
    if (k > rimBottom) return [bottom * (1 - (k - rimBottom) / inner), base];
    const down = (k - rimTop) / side;
    return [top + (bottom - top) * down, base + depth * (1 - down)];
  });
  const fan = fill === 'TRIANGLE_FAN';
  const id = tube(d, n, circles, fan || !top ? base + depth : undefined, fan || !bottom ? base : undefined);
  const parts: Part[] = [];
  /** The part between a circle and the next */
  const partOf = (k: number): Part => (k < rimTop ? 'Top' : k < rimBottom ? 'Side' : 'Bottom');
  const add = (part: Part, corners: [circle: number, i: number][]): void => {
    parts.push(part);
    // The top and the bottom are discs in the UV map, and so is the side of a cone with a tip there; another side is a strip
    const strip = part === 'Side' && top !== 0 && bottom !== 0;
    const onTop = part === 'Top' || !top;
    d.face(
      corners.map(([k, i]) => id(k, i)),
      corners.map(([k, i]) => {
        if (strip) return [i / n, fill === 'NONE' ? (k - rimTop) / side : 0.5 + (k - rimTop) / side / 2];
        const low = part === 'Bottom' || (part === 'Side' && !onTop);
        const r = 0.225 * (part === 'Top' ? (k + 1) / inner : part === 'Bottom' ? 1 - (k - rimBottom) / inner : low ? (rimBottom - k) / side : (k - rimTop) / side);
        const a = (2 * Math.PI * i) / n;
        return [(low ? 0.75 : 0.25) + r * Math.cos(a), 0.25 + r * Math.sin(a)];
      })
    );
  };
  const all = upTo(n);
  if (fan || !top) for (const i of all) add(partOf(-1), [[0, i], [0, i + 1], [-1, 0]]);
  else if (fill === 'NGON') add('Top', all.map((i) => [0, i]));
  for (const k of upTo(last)) for (const i of all) add(partOf(k), [[k, i], [k + 1, i], [k + 1, i + 1], [k, i + 1]]);
  if (fan || !bottom) for (const i of all) add(partOf(last), [[last, i], [last + 1, 0], [last, i + 1]]);
  else if (fill === 'NGON') add('Bottom', all.map((i) => [last, n - 1 - i]));
  const flags = (domain: 'POINT' | 'FACE', n: number, test: (i: number) => boolean): Attr => ({ t: 'BOOLEAN', domain, a: Uint8Array.from(upTo(n), (i) => Number(test(i))) });
  const faces = (part: Part): Attr => flags('FACE', parts.length, (f) => parts[f] === part);
  const verts = (k: number): Attr => flags('POINT', d.co.length / 3, (v) => v >= id(k, 0) && v <= id(k, n - 1));
  return { ...d.made(), parts: { Top: parts.includes('Top') ? faces('Top') : verts(rimTop), Side: faces('Side'), Bottom: parts.includes('Bottom') ? faces('Bottom') : verts(rimBottom) } };
}

function uvSphere(n: number, rings: number, radius: number): Made {
  const d = new Draft();
  if (n < 3 || rings < 2) return d.made();
  const last = rings - 2;
  const circles = upTo(rings - 1).map((k): [number, number] => {
    const a = f32((k + 1) * f32(Math.PI / rings));
    return [f32(Math.sin(a)), f32(f32(Math.cos(a)) * radius)];
  });
  const id = tube(d, n, circles, radius, -radius, radius);
  const add = (...corners: [circle: number, i: number][]): void => d.face(corners.map(([k, i]) => id(k, Math.floor(i))), corners.map(([k, i]) => [i / n, (k + 1) / rings]));
  const all = upTo(n);
  for (const i of all) add([-1, i + 0.5], [0, i], [0, i + 1]);
  for (const k of upTo(last)) for (const i of all) add([k, i], [k + 1, i], [k + 1, i + 1], [k, i + 1]);
  for (const i of all) add([last + 1, i + 0.5], [last, i + 1], [last, i]);
  return d.made();
}

function icoSphere(subdivisions: number, radius: number): Made {
  const bm = new BMesh();
  bm.uvLayers.push('UVMap');
  createIcosphere(bm, identity(), Math.min(10, subdivisions), radius, true);
  const me = bm.toMesh();
  me.sharpFace.fill(1);
  const uv = new Float32Array(me.loopCount * 3);
  const flat = me.uvLayers[0]?.uv ?? [];
  for (let i = 0; i < me.loopCount; i++) uv.set([at(flat, i * 2), at(flat, i * 2 + 1)], i * 3);
  me.uvLayers = [];
  return { me, uv };
}

function disc(n: number, radius: number, fill: Fill): Made {
  const d = new Draft();
  if (n < 3) return d.made();
  const all = upTo(n);
  d.circle(around(n), radius, 0);
  for (const i of all) d.edges.push(i, (i + 1) % n);
  if (fill === 'NGON') d.face(all);
  if (fill === 'TRIANGLE_FAN') {
    d.co.push(0, 0, 0);
    for (const i of all) d.edges.push(n, i);
    for (const i of all) d.face([i, (i + 1) % n, n]);
  }
  return d.made();
}

function lineOf(c: NodeCall): Made {
  const start = c.vec('Start Location');
  const offset = c.vec('Offset');
  const count = c.int('Count');
  if (c.prop('mode') !== 'END_POINTS') return line(start, offset, count);
  // The offset is where the line ends
  const way: Vec3 = [offset[0] - start[0], offset[1] - start[1], offset[2] - start[2]];
  const part = (share: number): Vec3 => [way[0] * share, way[1] * share, way[2] * share];
  if (c.prop('count_mode') !== 'RESOLUTION') return line(start, part(1 / Math.max(1, count - 1)), count);
  const length = f32(Math.hypot(...way));
  const step = Math.max(f32(0.0001), c.num('Resolution'));
  return line(start, part(length && step / length), Math.floor(f32(length / step)) + 1);
}

const fillOf = (c: NodeCall): Fill => {
  const fill = c.prop('fill_type');
  return fill === 'NGON' || fill === 'TRIANGLE_FAN' ? fill : 'NONE';
};
/** A node that makes one mesh: the UV map and the faces of each part are attributes of it, which the other outputs read */
const primitive = (make: (c: NodeCall) => Made): NodeFn => (c) => {
  const name = c.anonymous();
  return {
    Mesh: () => {
      const { me, uv, parts } = make(c);
      const attrs: Attrs = new Map([[name, { t: 'VECTOR', domain: 'CORNER', a: uv }]]);
      if (parts) for (const part of PARTS) attrs.set(name + part, parts[part]);
      return new Geo({ mesh: new GeoMesh(me, attrs) });
    },
    'UV Map': attributeField(name, 'VECTOR'),
    ...Object.fromEntries(PARTS.map((part) => [part, attributeField(name + part, 'BOOLEAN')]))
  };
};

export const MESH_NODES: Record<string, NodeFn> = {
  GeometryNodeMeshGrid: primitive((c) => grid(c.num('Size X'), c.num('Size Y'), c.int('Vertices X'), c.int('Vertices Y'))),
  GeometryNodeMeshCube: primitive((c) => cube(c.vec('Size'), [c.int('Vertices X'), c.int('Vertices Y'), c.int('Vertices Z')])),
  GeometryNodeMeshCone: primitive((c) => cone(c.int('Vertices'), c.int('Side Segments'), c.int('Fill Segments'), c.num('Radius Top'), c.num('Radius Bottom'), c.num('Depth'), fillOf(c))),
  GeometryNodeMeshCylinder: primitive((c) => cone(c.int('Vertices'), c.int('Side Segments'), c.int('Fill Segments'), c.num('Radius'), c.num('Radius'), c.num('Depth'), fillOf(c), -c.num('Depth') / 2)),
  GeometryNodeMeshUVSphere: primitive((c) => uvSphere(c.int('Segments'), c.int('Rings'), c.num('Radius'))),
  GeometryNodeMeshIcoSphere: primitive((c) => icoSphere(c.int('Subdivisions'), c.num('Radius'))),
  GeometryNodeMeshCircle: primitive((c) => disc(c.int('Vertices'), c.num('Radius'), fillOf(c))),
  GeometryNodeMeshLine: primitive(lineOf)
};
