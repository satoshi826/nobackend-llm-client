// A mesh made from another: each new element says which old ones it comes from, and so has their attributes
import { at } from '../../math';
import { MeshData } from '../../mesh';
import { Mix, type Share } from '../curve-eval';
import { asBytes, asVectors } from '../ops';
import { GeoMesh, WIDTH, type Attr, type Attrs, type Row } from '../set';
import { mixedMatrices } from './matrices';

const shares = (from: number | Share[] | undefined): Share[] => (from === undefined ? [] : typeof from === 'number' ? [[from, 1]] : from);

/** A switch on where any of what an element is made of has it on */
export const anyOf = (mix: Mix, a: Attr): Row => Uint8Array.from(mix.of({ ...a, t: 'VALUE', a: Float32Array.from(a.a) }).a, (x) => Number(x > 0));
/** Matrices mixed part by part; one like a single old one is as that was, one of none is all zeros */
function matricesOf(mix: Mix, a: Attr, parts: (part: Attr) => Row): Row {
  const row = mixedMatrices(a.a, (t, part) => parts({ ...a, t, a: part }));
  for (let i = 0; i < mix.n; i++) {
    const [one, more] = mix.sources(i);
    if (more === undefined) row.set(one === undefined ? new Float32Array(16) : a.a.subarray(one * 16, one * 16 + 16), i * 16);
  }
  return row;
}

export class Remade {
  private readonly from: GeoMesh;
  private readonly any: boolean;
  private mixed = false;
  private readonly turned = new Set<number>();
  private readonly made = { POINT: new Mix(), EDGE: new Mix(), FACE: new Mix(), CORNER: new Mix() };
  private readonly hollow = { FACE: new Array<number>(), CORNER: new Array<number>() };
  /** The faces that are like none */
  private readonly unlike: number[] = [];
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
    this.made.POINT.add(...from);
    this.mixed ||= from.length > 1;
    return this.made.POINT.n - 1;
  }
  /** A vertex a part of the way along an edge. A rotation there is the first turned that part of the way to the second */
  vertOn(a: number, b: number, t: number): number {
    const v = this.vert([a, 1 - t], [b, t]);
    this.turned.add(v);
    return v;
  }
  /** An edge like an old one; without one it starts with zeros */
  edge(a: number, b: number, ...from: Share[]): number {
    this.ends.push(a, b);
    this.made.EDGE.add(...from);
    this.mixed ||= from.length > 1;
    return this.made.EDGE.n - 1;
  }
  /** A face like an old one, or a mix (one of nothing has an opaque color), or like none, with zeros, and the old corner, or the mix of some, that each of its corners is like */
  face(verts: ArrayLike<number>, corners: (number | Share[] | undefined)[], from?: number | Share[]): number {
    this.starts.push(this.loops.length);
    for (let i = 0; i < verts.length; i++) {
      this.loops.push(verts[i] ?? 0);
      this.add('CORNER', corners[i]);
    }
    if (from === undefined) this.unlike.push(this.made.FACE.n);
    this.add('FACE', from);
    return this.made.FACE.n - 1;
  }
  private add(domain: 'FACE' | 'CORNER', from: number | Share[] | undefined): void {
    if (Array.isArray(from) && !from.length) this.hollow[domain].push(this.made[domain].n);
    this.made[domain].add(...shares(from));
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
    const row = this.mixes(a);
    // What all faces have the same Blender keeps as one value for the whole mesh: a face like none has it too
    const w = WIDTH[a.t];
    if (a.domain === 'FACE' && this.unlike.length && a.a.every((x, i) => x === a.a[i % w])) for (const f of this.unlike) row.set(a.a.subarray(0, w), f * w);
    return row;
  }
  private mixes(a: Attr): Row {
    const mix = a.domain === 'CURVE' || a.domain === 'INSTANCE' ? undefined : this.made[a.domain];
    if (!mix) return a.a;
    if (a.t === 'BOOLEAN' && this.any) return anyOf(mix, a);
    if (this.mixed && a.t === 'MATRIX') return matricesOf(mix, a, (part) => this.mixes(part));
    if (a.t !== 'ROTATION' || !this.mixed) {
      const row = this.mixed && a.as === 'BYTE_COLOR' ? asBytes(a, (bytes) => mix.of(bytes).a) : mix.of(a).a;
      if (a.t === 'RGBA' && (a.domain === 'FACE' || a.domain === 'CORNER')) for (const i of this.hollow[a.domain]) row[i * 4 + 3] = 1;
      return row;
    }
    const [ways, all] = [mix.of(a).a, asVectors(a, (v) => mix.of(v).a)];
    return Float32Array.from(all, (x, i) => (this.turned.has(Math.floor(i / 4)) ? at(ways, i) : x));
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
    // A face made of none is flat where all are: Blender keeps that as one value for the whole mesh
    if (old.faceCount && old.sharpFace.every(Boolean)) for (const f of this.hollow.FACE) me.sharpFace[f] = 1;
    me.materialIndex = this.of({ t: 'INT', domain: 'FACE', a: old.materialIndex });
    me.slots = old.slots;
    const attrs: Attrs = new Map([...had].map(([name, a]) => [name, { ...a, a: this.of(a) }]));
    return new GeoMesh(me, attrs);
  }
}
