// Metaballs as a mesh: balls, capsules, plates, ellipsoids and boxes that each make a field, whose sum is at the
// threshold on the surface. The surface is found in cells of a grid, from polygons over the edges it crosses, as in
// Bloomenthal's "An implicit surface polygonizer" (Graphics Gems IV, 1994)
import { add, at, decompose, f32, f32v, invert, mul, mulQuat, normalizeQuat, quatToMat, transformPoint, translation, type Mat4, type Vec3 } from './math';
import { MeshData } from './mesh';
import { MetaBall, unsupported, type BpyError, type Blend, type MetaElement, type Obj } from './scene';

/** An element in the space of the object that shows the family */
interface Source {
  /** From that space to the element's own */
  to: Mat4;
  /** Half its flat size on each axis, and how much each axis is squeezed (an ellipsoid) */
  flat: Vec3;
  squeeze: Vec3;
  /** Beyond this distance it does nothing */
  reach: number;
  strength: number;
  /** Where its middle is, and the box it reaches */
  middle: Vec3;
  lo: Vec3;
  hi: Vec3;
}

/** The mesh a metaball object shows: that of all objects in the scene whose names differ in the number only, on the one with the lowest */
export function metaMesh(o: Obj, blend: Blend): MeshData {
  const { data } = o;
  const family = familyOf(o, blend.sceneObjects());
  if (!(data instanceof MetaBall) || family[0] !== o || o.hideViewport || data.updateMethod === 'NEVER') return new MeshData();
  const own = invert(o.matrixWorld);
  return surface(family.flatMap((x) => (x.data instanceof MetaBall ? x.data.elements.filter((e) => !e.hide && e.radius > 0 && e.stiffness > 0).map((e) => source(e, mul(own, x.matrixWorld))) : [])), data.resolution, data.threshold);
}
/** A name and its number: Blob.001 is the first after Blob */
function numberOf(name: string): { base: string; number: number } {
  const [, base = name, digits = '0'] = /^(.*)\.(\d+)$/.exec(name) ?? [];
  return { base, number: Number(digits) };
}
/** The metaball objects among these that melt together with one, itself too: first the one that shows them */
export function familyOf(o: Obj, objects: Obj[]): Obj[] {
  const { base } = numberOf(o.name);
  return objects.filter((x) => x.data instanceof MetaBall && numberOf(x.name).base === base).sort((a, b) => numberOf(a.name).number - numberOf(b.name).number);
}

/** What the data of a family's objects have in common, which the last change to any of them says, as in Blender */
export function agree(from: MetaBall, blend: Blend): void {
  const { resolution, renderResolution, threshold, updateMethod } = from;
  for (const o of blend.objects) if (o.data === from) for (const x of familyOf(o, blend.objects)) Object.assign(x.data ?? {}, { resolution, renderResolution, threshold, updateMethod });
}

function source(e: MetaElement, place: Mat4): Source {
  const flat: Vec3 = [0, 0, 0];
  const sizes: Vec3 = [e.sizeX, e.sizeY, e.sizeZ];
  const axes = { BALL: 0, ELLIPSOID: 0, CAPSULE: 1, PLANE: 2, CUBE: 3 }[e.type];
  for (let k = 0; k < axes; k++) flat[k] = at(sizes, k);
  const squeeze: Vec3 = e.type === 'ELLIPSOID' ? sizes : [1, 1, 1];
  const from = mul(place, mul(translation(e.co), quatToMat(e.rotation)));
  const middle = transformPoint(from, [0, 0, 0]);
  const half = [0, 1, 2].map((i) => [0, 1, 2].reduce((sum, k) => sum + Math.abs(at(from, i * 4 + k)) * (at(flat, k) + e.radius * at(squeeze, k)), 0));
  const [x = 0, y = 0, z = 0] = half;
  return { to: invert(from), flat, squeeze, reach: e.radius, strength: e.useNegative ? -e.stiffness : e.stiffness, middle, lo: add(middle, [-x, -y, -z]), hi: add(middle, [x, y, z]) };
}

function strengthAt(s: Source, x: number, y: number, z: number): number {
  const { lo, hi, to, flat, squeeze } = s;
  if (x < lo[0] || x > hi[0] || y < lo[1] || y > hi[1] || z < lo[2] || z > hi[2]) return 0;
  let far = 0;
  for (let k = 0; k < 3; k++) {
    const p = (to[k * 4] ?? 0) * x + (to[k * 4 + 1] ?? 0) * y + (to[k * 4 + 2] ?? 0) * z + (to[k * 4 + 3] ?? 0);
    const d = Math.max(0, Math.abs(p) - (flat[k] ?? 0)) / (squeeze[k] ?? 1);
    far += d * d;
  }
  const near = 1 - far / (s.reach * s.reach);
  return near > 0 ? s.strength * near * near * near : 0;
}

// The corners of a cell are numbered by their place: 4 for x, 2 for y and 1 for z. Its sides, each seen from outside:
const SIDES = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
/** The edges of a cell, by their corners, the lower first, in the order of Bloomenthal's polygonizer, which decides where a polygon is cut */
const EDGES: [number, number][] = [[0, 1], [2, 3], [0, 2], [1, 3], [4, 5], [6, 7], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];

/** The faces of a cell whose corners inside are the bits of a number: each over edges of the cell */
const FACES = new Map<number, number[][]>();
function facesOf(inside: number): number[][] {
  const known = FACES.get(inside);
  if (known) return known;
  const isIn = (corner: number) => (inside >> corner) & 1;
  /** On each side the surface runs from where a corner inside begins to where it ends */
  const next = new Map<number, number>();
  for (const side of SIDES) {
    const crossed = side.map((a, i): [number, number] => [a, at(side, (i + 1) % 4)]).filter(([a, b]) => isIn(a) !== isIn(b));
    crossed.forEach(([a, b], i) => {
      const [c, d] = crossed[(i + 1) % crossed.length] ?? [a, b];
      if (!isIn(a)) next.set(edgeOf(a, b), edgeOf(c, d));
    });
  }
  const faces: number[][] = [];
  for (let first = 0; first < EDGES.length; first++) {
    if (!next.has(first)) continue;
    const ring: number[] = [];
    for (let e = next.get(first); e !== undefined; e = next.get(e)) {
      ring.push(e);
      if (e === first) break;
    }
    for (const e of ring) next.delete(e);
    // Cut into faces of four from its end on; what is left may have three
    while (ring.length > 4) {
      faces.push(ring.slice(-4));
      ring.splice(-3, 2);
    }
    faces.push(ring);
  }
  FACES.set(inside, faces);
  return faces;
}
const edgeOf = (a: number, b: number): number => EDGES.findIndex(([x, y]) => x === Math.min(a, b) && y === Math.max(a, b));

/** The most cells the surface may go through, and how many it may be away from the middle */
const MOST = 4e6;
const HALF = 2 ** 16;
const tooFine = (): BpyError => unsupported(`A metaball surface through more than ${MOST / 1e6} million cells, or ${HALF} cells away from its object`, 'Raise resolution on the metaball data: it is the size of a cell.');

function surface(sources: Source[], size: number, threshold: number): MeshData {
  const me = new MeshData();
  if (sources.some((s) => [...s.lo, ...s.hi].some((x) => Math.abs(x / size) > HALF - 2))) throw tooFine();
  const key = (x: number, y: number, z: number): number => ((x + HALF) * 2 ** 17 + y + HALF) * 2 ** 17 + z + HALF;
  // Corners of the cells lie half a cell from the middle of the space
  const place = (i: number): number => (i - 0.5) * size;
  // Which elements reach into each block of 8 cells a side
  const reaching = new Map<number, Source[]>();
  const block = 8 * size;
  const fieldAt = (x: number, y: number, z: number): number => {
    const [i, j, k] = [Math.floor(x / block), Math.floor(y / block), Math.floor(z / block)];
    const where = key(i, j, k);
    let here = reaching.get(where);
    if (!here) reaching.set(where, (here = sources.filter(({ lo, hi }) => lo[0] <= (i + 1) * block && hi[0] >= i * block && lo[1] <= (j + 1) * block && hi[1] >= j * block && lo[2] <= (k + 1) * block && hi[2] >= k * block)));
    let sum = -threshold;
    for (const s of here) sum += strengthAt(s, x, y, z);
    return sum;
  };
  const fields = new Map<number, number>();
  const field = (x: number, y: number, z: number): number => {
    const k = key(x, y, z);
    let v = fields.get(k);
    if (v === undefined) fields.set(k, (v = fieldAt(place(x), place(y), place(z))));
    return v;
  };
  const insideOf = (x: number, y: number, z: number): number => {
    let bits = 0;
    for (let c = 0; c < 8; c++) if (field(x + (c >> 2), y + ((c >> 1) & 1), z + (c & 1)) > 0) bits |= 1 << c;
    return bits;
  };

  const seen = new Set<number>();
  const waiting: Vec3[] = [];
  const visit = (x: number, y: number, z: number): void => {
    const k = key(x, y, z);
    if (seen.has(k)) return;
    seen.add(k);
    if (seen.size > MOST) throw tooFine();
    waiting.push([x, y, z]);
  };
  // As in Blender, the surface is followed from where the lines along the axes through each element's middle first
  // meet it. What no such line meets first is not there, such as the outside of a ball that is hollow in its middle
  for (const s of sources) {
    const corner = s.middle.map((x) => Math.round(x / size + 0.5));
    for (let axis = 0; axis < 3; axis++) for (const way of [-1, 1]) {
      const c: Vec3 = [at(corner, 0), at(corner, 1), at(corner, 2)];
      const inside = field(...c) > 0;
      const end = way * at(way < 0 ? s.lo : s.hi, axis) / size + 2;
      while (way * at(c, axis) <= end) {
        c[axis] = at(c, axis) + way;
        if (field(...c) > 0 === inside) continue;
        if (way > 0) c[axis] = at(c, axis) - 1;
        visit(...c);
        break;
      }
    }
  }

  const verts = new Map<number, number>();
  const vertOn = (cell: Vec3, edge: number): number => {
    const [a, b] = EDGES[edge] ?? [0, 0];
    const p: Vec3 = [cell[0] + (a >> 2), cell[1] + ((a >> 1) & 1), cell[2] + (a & 1)];
    const axis = [4, 2, 1].indexOf(b - a);
    const k = key(...p) * 3 + axis;
    const known = verts.get(k);
    if (known !== undefined) return known;
    const q: Vec3 = [...p];
    q[axis] = at(q, axis) + 1;
    verts.set(k, me.vertCount);
    me.addVert(...crossing(fieldAt, [place(p[0]), place(p[1]), place(p[2])], field(...p), axis, size, field(...q)));
    return me.vertCount - 1;
  };
  for (let cell = waiting.pop(); cell; cell = waiting.pop()) {
    const [x, y, z] = cell;
    const bits = insideOf(x, y, z);
    for (const face of facesOf(bits)) me.addFace(face.map((e) => vertOn(cell, e)));
    // On through the sides the surface crosses
    SIDES.forEach((side, i) => {
      const n = side.reduce((sum, c) => sum + ((bits >> c) & 1), 0);
      if (!n || n === 4) return;
      const way = i % 2 ? 1 : -1;
      visit(x + (i < 2 ? way : 0), y + (i === 2 || i === 3 ? way : 0), z + (i > 3 ? way : 0));
    });
  }
  me.calcEdges();
  return me;
}

/** How often an edge is halved before the field counts as growing evenly */
const HALVINGS = 2;
/** Where the surface crosses an edge: halved, then as if the field grew evenly */
function crossing(field: (x: number, y: number, z: number) => number, from: Vec3, start: number, axis: number, size: number, end: number): Vec3 {
  const on = (t: number): Vec3 => {
    const p: Vec3 = [...from];
    p[axis] = at(p, axis) + t * size;
    return p;
  };
  let [a, fa, b, fb] = [0, start, 1, end];
  for (let i = 0; i < HALVINGS; i++) {
    const m = (a + b) / 2;
    const fm = field(...on(m));
    if (fm > 0 === fa > 0) [a, fa] = [m, fm];
    else [b, fb] = [m, fm];
  }
  return on(a + ((b - a) * fa) / (fa - fb));
}

/** Moves the elements; their sizes take the mean of the scale when they are to */
export function transformMeta(data: MetaBall, m: Mat4, properties = true): void {
  const { r, s } = decompose(m);
  const mean = properties ? Math.hypot(...s) / Math.sqrt(3) : 1;
  for (const e of data.elements) {
    e.co = f32v(transformPoint(m, e.co));
    e.rotation = f32v(normalizeQuat(mulQuat(r, e.rotation)));
    for (const k of ['radius', 'sizeX', 'sizeY', 'sizeZ'] as const) e[k] = f32(e[k] * mean);
  }
}
