// What many nodes do: change a copy of each part of a geometry, and put a field's values on the elements
import { at } from '../../math';
import { convert, ctxOf, pick, type Field } from '../field';
import { Geo, readAttr, rowOf, sizeOf, WIDTH, writeAttr, type Attr, type Comp, type Domain, type Kind } from '../set';

/** A geometry with each of its parts copied and changed; kinds: only those parts */
export function changed(g: Geo, change: (c: Comp) => void, kinds?: Comp['k'][]): Geo {
  const want = (k: Comp['k']) => !kinds || kinds.includes(k);
  const mesh = g.mesh && want('MESH') ? g.mesh.copy() : g.mesh;
  const points = g.points && want('POINTCLOUD') ? g.points.copy() : g.points;
  const curves = g.curves && want('CURVE') ? g.curves.copy() : g.curves;
  const instances = g.instances && want('INSTANCES') ? g.instances.copy() : g.instances;
  const out = new Geo({ mesh, points, curves, instances });
  for (const c of out.comps) if (want(c.k)) change(c);
  return out;
}

/** The start value of a kind: a rotation that turns nothing, a matrix that moves nothing, else zeros */
export function blank(t: Kind, n: number): Attr['a'] {
  const a = rowOf(t, n);
  if (t === 'ROTATION') for (let i = 0; i < n; i++) a[i * 4] = 1;
  if (t === 'MATRIX') for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) a[i * 16 + k * 5] = 1;
  return a;
}

/** Puts a field's values on the selected elements of a domain under a name; the others keep what they had, or the start value */
export function store(c: Comp, name: string, t: Kind, domain: Domain, value: Field, selection?: Field, as?: Attr['as']): void {
  const n = sizeOf(c, domain);
  // A mesh without vertices takes no attribute, as in Blender
  if (c.k === 'MESH' && !c.mesh.me.vertCount) return;
  const ctx = ctxOf(c, domain);
  const sel = selection?.at(ctx);
  const v = convert(value, t).at(ctx);
  const had = readAttr(c, name);
  const w = WIDTH[t];
  const out = had?.t === t && had.domain === domain ? had.a.slice() : blank(t, n);
  for (let i = 0; i < n; i++) {
    if (sel && !pick(sel, i)) continue;
    const from = v.n === 1 ? 0 : i * w;
    for (let k = 0; k < w; k++) out[i * w + k] = at(v.a, from + k);
  }
  writeAttr(c, name, { t, domain, a: out, ...(as ? { as } : {}) });
}

/** The attributes of some elements of a domain, in the order given */
export function taken(attrs: Map<string, Attr>, domain: Domain, which: ArrayLike<number>, to: Domain = domain): Map<string, Attr> {
  const out = new Map<string, Attr>();
  for (const [name, a] of attrs) {
    if (a.domain !== domain) continue;
    const w = WIDTH[a.t];
    const row = rowOf(a.t, which.length);
    for (let i = 0; i < which.length; i++) {
      const from = at(which, i) * w;
      for (let k = 0; k < w; k++) row[i * w + k] = at(a.a, from + k);
    }
    out.set(name, { ...a, domain: to, a: row });
  }
  return out;
}
