// A mesh made from another: each new element says which old ones it comes from, and so has their attributes
import { at, f32, identity } from '../../math';
import { MeshData } from '../../mesh';
import { Mix, type Share } from '../curve-eval';
import { asBytes, asVectors } from '../ops';
import { GeoMesh, rowOf, WIDTH, type Attr, type Attrs, type Row } from '../set';
import { mixedMatrices, sheared, sized, unsigned } from './matrices';

/** How a new element is mixed. Most nodes take the MEAN of some old ones. Subdivide Mesh takes the MIDDLE of a face that is no
 * quad, and goes between TWO old ones or the FOUR corners of a quad. The kinds differ in what is mixed of a matrix (matrices.ts).
 * Between two, a rotation is the first turned a part of the way to the second, else the mean of their vectors */
export type How = 'MEAN' | 'MIDDLE' | 'TWO' | 'FOUR';
const PARTS = { MEAN: sized, MIDDLE: sized, TWO: sheared, FOUR: unsigned };
/** A byte of a color, mixed by shares as numbers of 32 bits, before it is cut to a whole one: between two it is rounded, and
 * in the middle of a face the shares are made to add up to one, which they do not quite */
function wholeByte(x: number, how: How | undefined, parts: () => number): number {
  if (how === 'TWO') return Math.round(x);
  if (how !== 'MIDDLE') return x;
  let all = 0;
  const n = parts();
  for (let i = 0; i < n; i++) all = f32(all + f32(1 / n));
  return f32(x * f32(1 / all));
}
/** What a new element is made of, and how it is mixed, where it is */
type Made = [from: Share[], how?: How];
/** A mix, be it of a single old one or of none: Blender takes that apart too. Without how it is as the old one was */
export type Mixed = { of: Share[]; how?: How };
/** An old one by its number, a mix, or the mean of some, where one alone is as it was; undefined: like none */
type From = number | Share[] | Mixed | undefined;
function madeOf(from: From): Made {
  if (from === undefined) return [[]];
  if (typeof from === 'number') return [[[from, 1]]];
  return Array.isArray(from) ? [from, from.length === 1 ? undefined : 'MEAN'] : [from.of, from.how];
}

/** A switch on where any of what an element is made of has it on */
export const anyOf = (mix: Mix, a: Attr): Row => Uint8Array.from(mix.of({ ...a, t: 'VALUE', a: Float32Array.from(a.a) }).a, (x) => Number(x > 0));

export class Remade {
  private readonly from: GeoMesh;
  private readonly any: boolean;
  /** The elements that are a mix, be it of a single old one or of none */
  private readonly blended = { POINT: new Map<number, How>(), EDGE: new Map<number, How>(), FACE: new Map<number, How>(), CORNER: new Map<number, How>() };
  private readonly made = { POINT: new Mix(), EDGE: new Mix(), FACE: new Mix(), CORNER: new Mix() };
  private readonly ends: number[] = [];
  private readonly starts: number[] = [];
  private readonly loops: number[] = [];
  /** any: a switch is on where any of what an element is made of has it on, not from the half */
  constructor(from: GeoMesh, any = false) {
    this.from = from;
    this.any = any;
  }
  /** A vertex like an old one, or a mix of several; the number it gets */
  vert(...from: Share[]): number {
    return this.add('POINT', from, from.length > 1 ? 'MEAN' : undefined);
  }
  vertOf({ of, how }: Mixed): number {
    return this.add('POINT', of, how);
  }
  /** An edge like an old one or a mix of several, or like none, with the start values */
  edge(a: number, b: number, ...from: Share[]): number {
    this.ends.push(a, b);
    return this.add('EDGE', from, from.length > 1 ? 'MEAN' : undefined);
  }
  edgeOf(a: number, b: number, { of, how }: Mixed): number {
    this.ends.push(a, b);
    return this.add('EDGE', of, how);
  }
  /** A face and its corners */
  face(verts: ArrayLike<number>, corners: From[], from?: From): number {
    this.starts.push(this.loops.length);
    for (let i = 0; i < verts.length; i++) {
      this.loops.push(verts[i] ?? 0);
      this.add('CORNER', ...madeOf(corners[i]));
    }
    return this.add('FACE', ...madeOf(from));
  }
  private add(domain: keyof Remade['made'], ...[from, how]: Made): number {
    const { [domain]: mix } = this.made;
    if (how) this.blended[domain].set(mix.n, how);
    mix.add(...from);
    return mix.n - 1;
  }
  /** All the old vertices, under their numbers */
  keepVerts(): void {
    for (let v = 0; v < this.from.me.vertCount; v++) this.vert([v, 1]);
  }
  /** All the old edges, where the old vertices are kept */
  keepEdges(): void {
    const { edges } = this.from.me;
    for (let e = 0; e < edges.length / 2; e++) this.edge(at(edges, e * 2), at(edges, e * 2 + 1), [e, 1]);
  }
  /** The values of an attribute on the new elements of its domain */
  private of(a: Attr): Row {
    const { t, domain, as } = a;
    if (domain === 'CURVE' || domain === 'INSTANCE') return a.a;
    const [mix, blended] = [this.made[domain], this.blended[domain]];
    // What all elements have the same Blender keeps as one value for the whole mesh: the new ones have it too, as it is
    const w = WIDTH[t];
    if (a.a.length && a.a.every((x, i) => x === a.a[i % w])) return rowOf(t, mix.n).map((_, i) => at(a.a, i % w));
    if (t === 'BOOLEAN' && this.any) return anyOf(mix, a);
    const row = as === 'BYTE_COLOR' ? asBytes(a, (bytes) => mix.of(bytes).a.map((x, i) => wholeByte(x, blended.get(i >> 2), () => mix.sources(i >> 2).length))) : mix.of(a).a;
    const none = (i: number): boolean => !mix.sources(i).length;
    // A mix of none is an opaque color, or a matrix that moves nothing; what is like none has zeros. A rotation turns nothing in both
    if (t === 'RGBA') for (const i of blended.keys()) if (none(i)) row[i * 4 + 3] = 1;
    if (t === 'ROTATION') {
      const all = blended.size ? asVectors(a, (v) => mix.of(v).a) : row;
      for (const [i, how] of blended) if (how !== 'TWO') row.set(all.subarray(i * 4, i * 4 + 4), i * 4);
      for (let i = 0; i < mix.n; i++) if (none(i)) row[i * 4] = 1;
    }
    if (t === 'MATRIX') for (const kind of ['MEAN', 'MIDDLE', 'TWO', 'FOUR'] as const) {
      const which = [...blended].flatMap(([i, how]) => (how === kind ? [i] : []));
      // Only those that go in are taken apart, which not every matrix can be
      const used = new Set(which.flatMap((i) => mix.sources(i)));
      const all = which.length ? mixedMatrices(a.a.map((x, i) => (used.has(i >> 4) ? x : 0)), (part, values) => this.of({ ...a, t: part, a: values }), PARTS[kind]) : row;
      for (const i of which) row.set(none(i) ? identity() : all.subarray(i * 16, i * 16 + 16), i * 16);
    }
    return row;
  }
  done(): GeoMesh {
    const { me: old, attrs: had } = this.from;
    const me = new MeshData();
    me.co = this.of({ t: 'VECTOR', domain: 'POINT', a: old.co });
    me.edges = this.ends;
    me.sharpEdge = this.of({ t: 'BOOLEAN', domain: 'EDGE', a: old.sharpEdge });
    me.loopStart = this.starts;
    me.loopTotal = this.starts.map((s, f) => (this.starts[f + 1] ?? this.loops.length) - s);
    me.loopVert = this.loops;
    me.sharpFace = this.of({ t: 'BOOLEAN', domain: 'FACE', a: old.sharpFace });
    me.materialIndex = this.of({ t: 'INT', domain: 'FACE', a: old.materialIndex });
    me.slots = old.slots;
    const attrs: Attrs = new Map([...had].map(([name, a]) => [name, { ...a, a: this.of(a) }]));
    return new GeoMesh(me, attrs);
  }
}
