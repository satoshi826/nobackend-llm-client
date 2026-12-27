// A curve object's mesh, as Blender makes it. Text and 2D curves are outlines (outline.ts). A 3D curve has a bevel, a
// circle, what it is extruded to, or another curve's splines: its points around each sample of a spline, turned with the least twist along the
// curve, joined by quads from sample to sample, the ends closed when use_fill_caps is on
import { UvLayer } from './columns';
import { beveled, drawAlong, profilesOf, radiiAt, thickness, type AddFace } from './curve-bevel';
import { add, scale, slerp } from './math';
import { MeshData } from './mesh';
import { outlineMesh } from './outline';
import { TextCurve, type Curve, type Obj, type Spline } from './scene';
import { distinct, frames, rotate, samples, tangents } from './spline';
import { letters } from './text';

export { frames, rotate, tangents };

/** A letter is drawn as its font has it: handles nearly in line are only turned in line once the text is made a curve */
const asInFont = (s: Spline): Spline => ({ ...s, bezierPoints: s.bezierPoints.map((p) => (p.handleLeftType === 'ALIGNED' ? { ...p, handleLeftType: 'FREE', handleRightType: 'FREE' } : p)) });
/** o: the object it is seen in */
export const shapesOf = (c: Curve, o?: Obj): Spline[][] => (c instanceof TextCurve ? letters(c, o).map((shape) => shape.map(asInFont)) : [c.splines]);

/** shapes: the splines filled together where it is flat, of a text each letter on its own */
export function curveToMesh(c: Curve, shapes = shapesOf(c)): MeshData {
  if (c instanceof TextCurve || c.dimensions === '2D') return outlineMesh(c, shapes);
  const me = new MeshData();
  const uv: number[] = [];
  const profiles = profilesOf(c);
  const thick = thickness(c);
  for (const s of shapes.flat()) {
    const cyclic = s.useCyclicU;
    const { pts: all, first, last } = samples(s);
    const pts = profiles.length ? distinct(all, cyclic) : all;
    if (pts.length < 2) continue;
    const base = me.vertCount;
    if (!profiles.length) {
      for (const p of pts) me.addVert(...p.co);
      for (let i = 0; i + 1 < pts.length; i++) me.addEdge(base + i, base + i + 1);
      if (cyclic) me.addEdge(base + pts.length - 1, base);
      continue;
    }
    const n = pts.length;
    const qs = frames(tangents(pts, cyclic, first, last), pts, cyclic, c);
    // The samples between the factors, and the places of the factors themselves, as far along the samples
    const places = cyclic ? pts.map((_, i) => i) : beveled(c, pts);
    const radii = thick(places, radiiAt(places, pts.map((p) => p.radius)), n - 1);
    const spots = places.map((x, k) => {
      const i = Math.min(Math.floor(x), n - 2);
      const share = x - i;
      const [a, b] = [at2(pts, i), at2(pts, i + 1)];
      const q = slerp(at2(qs, i), at2(qs, i + 1), share);
      return {
        co: add(scale(a.co, 1 - share), scale(b.co, share)),
        radius: radii[k] ?? 1,
        side: rotate(q, [0, 0, 1]),
        up: rotate(q, [1, 0, 0])
      };
    });
    const face: AddFace = (vs, uvs) => {
      me.addFace(vs, !s.useSmooth, s.materialIndex);
      uv.push(...uvs);
    };
    for (const profile of spots.length ? profiles : []) {
      const rings = spots.map(({ co, radius, side, up }) => profile.points.map(([x, y]) => add(co, add(scale(side, (c.offset + x) * radius), scale(up, y * radius)))));
      drawAlong(me, face, rings, profile, cyclic, c.useFillCaps);
    }
  }
  me.calcEdges();
  if (me.faceCount) me.uvLayers = [new UvLayer('UVMap', uv)];
  return me;
}

// Vectors -----------------------------------------------------------------------------------------------------

const at2 = <T>(a: readonly T[], i: number): T => {
  const x = a[i];
  if (x === undefined) throw new RangeError(`index ${i} of ${a.length}`);
  return x;
};
