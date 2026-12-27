// Which modifiers a curve or a text takes, and those that move a curve's own points, before it has a surface
import { MeshData } from './mesh';
import type { Modifier, Spline } from './scene';

/** Those that only move points */
export const MOVES = new Set(['ARMATURE', 'CAST', 'CURVE', 'HOOK', 'LATTICE', 'SHRINKWRAP', 'SIMPLE_DEFORM', 'WARP', 'WAVE']);
export const CURVE_MODIFIERS = new Set([...MOVES, 'ARRAY', 'BEVEL', 'BUILD', 'DECIMATE', 'EDGE_SPLIT', 'MIRROR', 'NODES', 'REMESH', 'SCREW', 'SMOOTH', 'SOLIDIFY', 'SUBSURF', 'TRIANGULATE', 'WELD']);

/**
 * The modifiers that work on the curve's own points: of those that come before any that makes more points, up to the
 * last that is a hook or set to (use_apply_on_spline). Smooth works on the surface, and all after it
 */
export function onSpline(all: Modifier[]): Modifier[] {
  const other = all.findIndex((m) => !MOVES.has(m.type));
  const first = other < 0 ? all : all.slice(0, other);
  return first.slice(0, first.findLastIndex((m) => m.type === 'HOOK' || m.onSpline) + 1);
}

/** Splines with their points moved as `move` moves the vertices of a mesh: of a Bézier spline each point is three, its handles beside it */
export function movedSplines(shapes: Spline[][], move: (points: MeshData) => MeshData): Spline[][] {
  const to = shapes.map((splines) => splines.map((s): Spline => ({
    ...s,
    points: s.points.map((p) => ({ ...p, co: [...p.co] })),
    bezierPoints: s.bezierPoints.map((p) => ({ ...p, co: [...p.co], handleLeft: [...p.handleLeft], handleRight: [...p.handleRight] }))
  })));
  const points = to.flat().flatMap((s): number[][] => (s.type === 'BEZIER' ? s.bezierPoints.flatMap((p) => [p.handleLeft, p.co, p.handleRight]) : s.points.map((p) => p.co)));
  const me = new MeshData();
  for (const [x = 0, y = 0, z = 0] of points) me.addVert(x, y, z);
  const out = move(me);
  points.forEach((p, i) => out.vert(i).forEach((x, k) => (p[k] = x)));
  return to;
}
