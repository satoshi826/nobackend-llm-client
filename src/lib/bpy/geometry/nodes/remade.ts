// A mesh made from another: each new element says which old ones it comes from, and so has their attributes
import { at } from '../../math';
import { MeshData } from '../../mesh';
import { Mix, type Share } from '../curve-eval';
import { asVectors } from '../ops';
import { GeoMesh, type Attr, type Attrs, type Row } from '../set';

const shares = (from: number | Share[] | undefined): Share[] => (from === undefined ? [] : typeof from === 'number' ? [[from, 1]] : from);

/** A switch on where any of what an element is made of has it on */
export const anyOf = (mix: Mix, a: Attr): Row => Uint8Array.from(mix.of({ ...a, t: 'VALUE', a: Float32Array.from(a.a) }).a, (x) => Number(x > 0));

export class Remade {
  private readonly from: GeoMesh;
  private readonly any: boolean;
  private mixed = false;
  private readonly turned = new Set<number>();
  private readonly made = { POINT: new Mix(), EDGE: new Mix(), FACE: new Mix(), CORNER: new Mix() };
  private readonly hollow = { FACE: new Array<number>(), CORNER: new Array<number>() };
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
  /** A face like an old one, or a mix (one of nothing has an opaque color), and the old corner, or the mix of some, that each of its corners is like */
  face(verts: ArrayLike<number>, corners: (number | Share[] | undefined)[], from?: number | Share[]): number {
    this.starts.push(this.loops.length);
    for (let i = 0; i < verts.length; i++) {
      this.loops.push(verts[i] ?? 0);
      this.add('CORNER', corners[i]);
    }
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
    const mix = a.domain === 'CURVE' || a.domain === 'INSTANCE' ? undefined : this.made[a.domain];
    if (!mix) return a.a;
    if (a.t === 'BOOLEAN' && this.any) return anyOf(mix, a);
    if (a.t !== 'ROTATION' || !this.mixed) {
      const row = mix.of(a).a;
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
