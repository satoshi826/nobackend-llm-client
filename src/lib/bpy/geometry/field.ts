// Fields: values that are worked out for each element of whatever geometry a node reads them on (a position, a random
// number per point), and the single values among them, which are the same everywhere
import { at, eulerToQuat, f32, matToEuler, quatToMat, type Quat } from '../math';
import { adapted } from './ops';
import { readAttr, rowOf, sizeOf, WIDTH, type Attr, type Comp, type Domain, type Kind, type Row } from './set';

/** The values of a field on n elements; n of 1: the same for all */
export interface Vals {
  t: Kind;
  n: number;
  a: Row;
}
/** Where a field is worked out: the elements of one domain of one part; no part: a single value is asked for */
export interface Ctx {
  comp?: Comp;
  domain: Domain;
  n: number;
  memo: Map<Field, Vals>;
}
export const ctxOf = (comp: Comp, domain: Domain): Ctx => ({ comp, domain, n: sizeOf(comp, domain), memo: new Map() });
const NOWHERE = (): Ctx => ({ domain: 'POINT', n: 1, memo: new Map() });

export class Field {
  readonly t: Kind;
  /** Its value when it is the same everywhere */
  readonly single: Vals | undefined;
  private readonly work: (ctx: Ctx) => Vals;
  constructor(t: Kind, work: (ctx: Ctx) => Vals, single?: Vals) {
    this.t = t;
    this.work = work;
    this.single = single;
  }
  at(ctx: Ctx): Vals {
    if (this.single) return this.single;
    const have = ctx.memo.get(this);
    if (have) return have;
    const made = this.work(ctx);
    ctx.memo.set(this, made);
    return made;
  }
  /** Its value where there is no geometry: what a socket that takes no field reads */
  get value(): number[] {
    return Array.from(this.at(NOWHERE()).a.subarray(0, WIDTH[this.t]));
  }
}

export function constant(t: Kind, values: ArrayLike<number>): Field {
  const a = rowOf(t, 1);
  for (let k = 0; k < a.length; k++) a[k] = t === 'BOOLEAN' ? Number(at(values, k) !== 0) : at(values, k);
  const single = { t, n: 1, a };
  return new Field(t, () => single, single);
}
export const number = (x: number): Field => constant('VALUE', [x]);
export const flag = (x: boolean): Field => constant('BOOLEAN', [Number(x)]);

/** Reads one number of an input at the element being worked out, and writes one of the result there */
export type Get = (input: number, k?: number) => number;
export type Put = (k: number, v: number) => void;

/** A field whose value at each element comes from those of other fields there; single values give a single value */
export function each(t: Kind, inputs: Field[], fn: (get: Get, put: Put, i: number) => void): Field {
  const run = (vs: Vals[], n: number): Vals => {
    const out = rowOf(t, n);
    const w = WIDTH[t];
    const steps = vs.map((v) => (v.n === 1 ? 0 : WIDTH[v.t]));
    const rows = vs.map((v) => v.a);
    let i = 0;
    const get: Get = (j, k = 0) => rows[j]?.[i * (steps[j] ?? 0) + k] ?? 0;
    const put: Put = (k, v) => {
      out[i * w + k] = v;
    };
    for (i = 0; i < n; i++) fn(get, put, i);
    return { t, n, a: out };
  };
  const singles = inputs.map((f) => f.single);
  if (singles.every((s) => s !== undefined)) {
    const single = run(singles.flatMap((s) => (s ? [s] : [])), 1);
    return new Field(t, () => single, single);
  }
  return new Field(t, (ctx) => {
    const vs = inputs.map((f) => f.at(ctx));
    return run(vs, ctx.n);
  });
}

/** A field that reads the geometry it is worked out on */
export const reading = (t: Kind, work: (ctx: Ctx) => Row | undefined): Field =>
  new Field(t, (ctx) => {
    const a = ctx.comp ? work(ctx) : undefined;
    return a ? { t, n: ctx.n, a } : { t, n: 1, a: rowOf(t, 1) };
  });

/** An attribute's values on the domain a field is worked out on; none: the part has no such attribute there */
export function attrOn(ctx: Ctx, name: string): Attr | undefined {
  const c = ctx.comp;
  const a = c && readAttr(c, name);
  if (!c || !a) return undefined;
  if (a.domain === ctx.domain) return a;
  if (c.k === 'MESH') return { ...a, domain: ctx.domain, a: adapted(c.mesh.me, a, ctx.domain) };
  if (c.k === 'CURVE') {
    const { offsets, curveCount } = c.curves;
    const w = WIDTH[a.t];
    const out = rowOf(a.t, ctx.n);
    for (let i = 0; i < curveCount; i++) {
      const from = at(offsets, i);
      const to = at(offsets, i + 1);
      if (ctx.domain === 'POINT') for (let p = from; p < to; p++) for (let k = 0; k < w; k++) out[p * w + k] = at(a.a, i * w + k);
      else
        for (let k = 0; k < w; k++) {
          let sum = 0;
          for (let p = from; p < to; p++) sum += at(a.a, p * w + k);
          out[i * w + k] = to > from ? sum / (to - from) : 0;
        }
    }
    return { ...a, domain: ctx.domain, a: out };
  }
  return undefined;
}

const LUMA = [0.2126, 0.7152, 0.0722] as const;
/** A field as a field of another kind, as a link between two sockets of those kinds turns it */
export function convert(f: Field, to: Kind): Field {
  const from = f.t;
  if (from === to) return f;
  const one = from === 'VALUE' || from === 'INT' || from === 'BOOLEAN';
  return each(to, [f], (get, put) => {
    const x = get(0);
    switch (to) {
      case 'VALUE':
      case 'INT':
      case 'BOOLEAN': {
        const v = one ? x : from === 'VECTOR' ? f32(f32(f32(x + get(0, 1)) + get(0, 2)) / 3) : from === 'RGBA' ? f32(LUMA[0] * x + LUMA[1] * get(0, 1) + LUMA[2] * get(0, 2)) : 0;
        put(0, to === 'BOOLEAN' ? Number(from === 'VECTOR' ? x !== 0 || get(0, 1) !== 0 || get(0, 2) !== 0 : v > 0) : v);
        return;
      }
      case 'VECTOR':
        if (from === 'ROTATION') matToEuler(quatToMat([x, get(0, 1), get(0, 2), get(0, 3)])).forEach((e, k) => put(k, e));
        else if (from === 'MATRIX') [3, 7, 11].forEach((m, k) => put(k, get(0, m)));
        else for (let k = 0; k < 3; k++) put(k, one ? x : get(0, k));
        return;
      case 'RGBA':
        for (let k = 0; k < 3; k++) put(k, one ? x : get(0, k));
        put(3, 1);
        return;
      case 'ROTATION': {
        const q: Quat = from === 'VECTOR' ? eulerToQuat([x, get(0, 1), get(0, 2)]) : [1, 0, 0, 0];
        q.forEach((e, k) => put(k, e));
        return;
      }
      case 'MATRIX': {
        const m = from === 'ROTATION' ? quatToMat([x, get(0, 1), get(0, 2), get(0, 3)]) : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        m.forEach((e, k) => put(k, e));
        return;
      }
    }
  });
}

/** A named attribute as a field of a kind: zeros where the geometry has none */
export const attributeField = (name: string, t: Kind): Field => {
  const raw = new Field(t, (ctx) => {
    const a = attrOn(ctx, name);
    return a ? { t: a.t, n: ctx.n, a: a.a } : { t, n: 1, a: rowOf(t, 1) };
  });
  // The attribute may be of another kind than asked for: turned as a link would
  return new Field(t, (ctx) => {
    const got = raw.at(ctx);
    if (got.t === t) return got;
    return convert(new Field(got.t, () => got), t).at({ ...ctx, memo: new Map() });
  });
};

/** The number of each element */
export const INDEX = reading('INT', (ctx) => Int32Array.from({ length: ctx.n }, (_, i) => i));
/** Each element's id: the attribute id, or its number */
export const ID = new Field('INT', (ctx) => {
  const a = attrOn(ctx, 'id');
  return { t: 'INT', n: ctx.n, a: a?.t === 'INT' ? a.a : Int32Array.from({ length: ctx.n }, (_, i) => i) };
});
/** Where each element is: a point's place, the middle of an edge or a face, an instance's origin */
export const POSITION = reading('VECTOR', (ctx) => {
  const c = ctx.comp;
  if (c?.k === 'INSTANCES') {
    const t = c.instances.transforms;
    const out = new Float32Array(ctx.n * 3);
    for (let i = 0; i < ctx.n; i++) for (let k = 0; k < 3; k++) out[i * 3 + k] = at(t, i * 16 + k * 4 + 3);
    return out;
  }
  return attrOn(ctx, 'position')?.a;
});

/** The values of a field on a domain of a part */
export const valuesOn = (f: Field, comp: Comp, domain: Domain): Vals => f.at(ctxOf(comp, domain));
/** One number of a field's values */
export const pick = (v: Vals, i: number, k = 0): number => v.a[(v.n === 1 ? 0 : i) * WIDTH[v.t] + k] ?? 0;
/** A field's values as a full row, one for each of n elements */
export function full(v: Vals, n: number): Row {
  if (v.n === n) return v.a;
  const w = WIDTH[v.t];
  const out = rowOf(v.t, n);
  for (let i = 0; i < n; i++) for (let k = 0; k < w; k++) out[i * w + k] = at(v.a, k);
  return out;
}
/** Which elements a selection field takes, by number */
export function selected(f: Field, comp: Comp, domain: Domain): number[] {
  const v = valuesOn(f, comp, domain);
  const n = sizeOf(comp, domain);
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (pick(v, i)) out.push(i);
  return out;
}
