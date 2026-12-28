// bpy.ops.mesh: the operators of edit mode that make faces of what is selected, or divide, turn and move them otherwise
import { beautifyFill } from '../beautify';
import { deleteGeom, type BMEdge, type BMesh, type BMVert } from '../bmesh';
import { bridgeLoops } from '../bridge';
import { connectVerts } from '../connect';
import { connectPair } from '../connect-pair';
import { subdivideRings } from '../edge-ring';
import { closedLoops } from '../edit';
import { solidify } from '../extrude';
import { gridFill } from '../grid-fill';
import { fillHoles } from '../holes';
import { convexHull } from '../hull';
import { poke } from '../inset';
import { joinTriangles, type Joining } from '../join-triangles';
import { angle, at, sub } from '../math';
import { faceAngle } from '../meeting';
import { BpyError, unsupported } from '../scene';
import { selectOnly, setSelect } from '../select';
import { smoothVerts } from '../smooth';
import { symmetrize } from '../symmetrize';
import { triangulateFaces } from '../triangulate';
import type { OpArgs } from './args';
import { chosen, edit, selection } from './mesh';
import { CANCELLED, FINISHED, type OpFn } from './operator';

const QUADS = { BEAUTY: 'BEAUTY', FIXED: 'FIXED', FIXED_ALTERNATE: 'ALTERNATE', SHORTEST_DIAGONAL: 'SHORT_EDGE', LONGEST_DIAGONAL: 'LONG_EDGE' } as const;
const DIRECTIONS = { NEGATIVE_X: '-X', POSITIVE_X: 'X', NEGATIVE_Y: '-Y', POSITIVE_Y: 'Y', NEGATIVE_Z: '-Z', POSITIVE_Z: 'Z' } as const;
const CENTERS = { MEDIAN_WEIGHTED: 'MEAN_WEIGHTED', MEDIAN: 'MEAN', BOUNDS: 'BOUNDS' } as const;

/** How operators that make quads of triangles say which to join */
function joining(a: OpArgs): Joining {
  a.onlyDefault('topology_influence', 0, 'Leave it out.');
  a.onlyDefault('vcols', false, 'Leave it out.');
  const by = { uvs: 'UV', seam: 'SEAM', sharp: 'SHARP', materials: 'MATERIAL' } as const;
  return {
    face: a.num('face_threshold', (40 * Math.PI) / 180, 0, Math.PI),
    shape: a.num('shape_threshold', (40 * Math.PI) / 180, 0, Math.PI),
    alike: new Set((['uvs', 'seam', 'sharp', 'materials'] as const).flatMap((k) => (a.bool(k, false) ? [by[k]] : [])))
  };
}

/**
 * The edges of two opposite sides of a closed loop taken as a rectangle. Its corners are the two sharpest vertices that
 * are not across from each other and those across from them; of ones as sharp, a quarter of the loop is between them
 */
function oppositeSides(bm: BMesh, loop: BMVert[], quarter: boolean): BMEdge[] {
  const n = loop.length;
  if (n % 2) return [];
  const co = (i: number) => loop[(i + n) % n]?.co ?? [0, 0, 0];
  const turns = loop.map((v, i) => angle(sub(co(i - 1), v.co), sub(co(i + 1), v.co)));
  const least = (of: number[]) => {
    const low = Math.min(...of.map((i) => at(turns, i)));
    return of.filter((i) => at(turns, i) < low + 1e-4);
  };
  const [first = 0] = least([...loop.keys()]);
  const others = [...loop.keys()].filter((i) => (i - first + n) % (n / 2));
  const [second = 0] = (quarter ? others : least(others)).sort((i, j) => Math.abs(((first - i + n) % n) - n / 4) - Math.abs(((first - j + n) % n) - n / 4));
  // The short way from one to the other, and what lies across from it, join the two sides
  const start = (first - second + n) % n < n / 2 ? first : second;
  const length = n / 2 - Math.min((first - second + n) % n, (second - first + n) % n);
  return loop.flatMap((v, i) => {
    const e = bm.edgeBetween(v, loop[(i + 1) % n] ?? v);
    return e && (i - start + n) % (n / 2) < length ? [e] : [];
  });
}

/** Connects the selected vertices, two of them also across several faces that are not hidden; the new edges are selected with them, and given */
function connectChosen(bm: BMesh): BMEdge[] {
  const verts = chosen(bm.verts);
  const [v, w, ...more] = verts;
  const hidden = <T extends { hide: boolean }>(of: readonly T[]): Set<T> => new Set(of.filter((x) => x.hide));
  const made = v && w && !more.length ? connectPair(bm, [v, w], hidden(bm.verts.all), hidden(bm.faces.all)) : connectVerts(bm, verts, new Set(), false);
  selectOnly(bm, [...verts, ...made]);
  return made;
}

export const FILL_OPS: Record<string, OpFn> = {
  'mesh.quads_convert_to_tris': edit((bm, a) => {
    const quad = QUADS[a.enum('quad_method', ['BEAUTY', 'FIXED', 'FIXED_ALTERNATE', 'SHORTEST_DIAGONAL', 'LONGEST_DIAGONAL'], 'BEAUTY')];
    const ngon = a.enum('ngon_method', ['BEAUTY', 'CLIP'], 'BEAUTY');
    const { faces, edges } = triangulateFaces(bm, chosen(bm.faces), quad, ngon === 'CLIP' ? 'EAR_CLIP' : 'BEAUTY');
    for (const x of [...faces, ...edges]) setSelect(x, true);
  }, 'faces'),
  'mesh.tris_convert_to_quads': edit((bm, a) => {
    const [quads, deselects] = [joinTriangles(bm, chosen(bm.faces), joining(a)), a.bool('deselect_joined', false)];
    for (const f of quads) f.select = true;
    if (deselects) selectOnly(bm, chosen(bm.faces).filter((f) => !quads.includes(f)));
  }, 'faces'),
  'mesh.bridge_edge_loops': edit((bm, a) => {
    const type = a.enum('type', ['SINGLE', 'CLOSED', 'PAIRS'], 'SINGLE');
    const merge = a.bool('use_merge', false);
    const factor = a.num('merge_factor', 0.5, 0, 1);
    a.onlyDefault('number_cuts', 0, 'Leave it out.');
    for (const k of ['interpolation', 'smoothness', 'profile_shape_factor', 'profile_shape']) a.any(k);
    const faces = chosen(bm.faces);
    const edges = chosen(bm.edges).filter((e) => !bm.facesOfEdge(e).length || bm.facesOfEdge(e).some((f) => !f.select));
    if (faces.length) deleteGeom(bm, faces, 'FACES');
    const r = bridgeLoops(bm, edges, { pairs: type === 'PAIRS', cyclic: type === 'CLOSED', merge: merge ? factor : undefined, twist: a.int('twist_offset', 0) });
    for (const x of [...r.faces, ...r.edges]) setSelect(x, true);
  }, 'edges'),
  'mesh.subdivide_edgering': edit((bm, a) => {
    const cuts = a.int('number_cuts', 10, 0, 1000);
    if (cuts) a.enum('interpolation', ['LINEAR', 'PATH', 'SURFACE'], 'PATH', ['LINEAR']);
    a.any('interpolation');
    if (cuts) a.onlyDefault('profile_shape_factor', 0, 'Leave it out, and move the new vertices afterwards.');
    for (const k of a.remaining()) a.any(k);
    const had = new Set(bm.verts.all);
    if (cuts) subdivideRings(bm, chosen(bm.edges), cuts);
    // Of what is new, the parts of the edges are selected, and not the vertices between them
    for (const f of had.size < bm.verts.all.length ? bm.faces.all : []) f.select = false;
    for (const v of bm.verts.all) if (!had.has(v)) v.select = false;
  }, 'edges'),
  'mesh.fill_grid': edit((bm, a) => {
    const edges = chosen(bm.edges);
    const [loop, more] = closedLoops(bm, edges) ?? [];
    const [span, offset] = [a.int('span', 1, 1, 1000), a.int('offset', 0, -1000, 1000)];
    // Which way round Blender counts is not to be seen, so only a grid that is the same both ways can be asked for
    if (loop && a.kw.span !== undefined && (span * 4 !== loop.length || offset)) throw unsupported(`${a.op} with a span other than a quarter of the loop, or an offset`, 'Leave span and offset out, or select two opposite sides of the hole.');
    const sides = loop && (more ? [] : oppositeSides(bm, loop, a.kw.span !== undefined));
    for (const f of gridFill(bm, sides ?? edges, { material: 0, smooth: false, simple: a.bool('use_interp_simple', false) })) setSelect(f, true);
  }, 'edges'),
  'mesh.fill_holes': edit((bm, a) => {
    for (const f of fillHoles(bm, chosen(bm.edges), a.int('sides', 4, 0, 1000))) setSelect(f, true);
  }, 'edges'),
  'mesh.symmetrize': edit((bm, a) => {
    const direction = DIRECTIONS[a.enum('direction', ['NEGATIVE_X', 'POSITIVE_X', 'NEGATIVE_Y', 'POSITIVE_Y', 'NEGATIVE_Z', 'POSITIVE_Z'], 'NEGATIVE_X')];
    selectOnly(bm, symmetrize(bm, selection(bm), direction, a.num('threshold', 0.0001, 0, 10)));
  }, 'verts'),
  'mesh.vertices_smooth': edit((bm, a) => {
    const factor = a.num('factor', 0, -10, 10);
    const axes = ['xaxis', 'yaxis', 'zaxis'].map((k) => ({ on: a.bool(k, true), mirror: false }));
    a.bool('wait_for_input', true);
    const verts = chosen(bm.verts);
    for (let i = a.int('repeat', 1, 1, 1000); i > 0; i--) smoothVerts(verts, factor, axes, 0);
  }, 'verts'),
  'mesh.poke': edit((bm, a) => {
    const center = CENTERS[a.enum('center_mode', ['MEDIAN_WEIGHTED', 'MEDIAN', 'BOUNDS'], 'MEDIAN_WEIGHTED')];
    for (const f of poke(bm, chosen(bm.faces), a.num('offset', 0), center, a.bool('use_relative_offset', false)).faces) setSelect(f, true);
  }, 'faces'),
  'mesh.convex_hull': edit((bm, a) => {
    const [unused, existing, holes] = [a.bool('delete_unused', true), a.bool('use_existing_faces', true), a.bool('make_holes', false)];
    const join = a.bool('join_triangles', true) ? joining(a) : undefined;
    for (const k of a.remaining()) a.any(k);
    const r = convexHull(bm, selection(bm), existing);
    if (unused) deleteGeom(bm, [...r.interior, ...r.unused], 'TAGGED_ONLY');
    if (holes) {
      const around = r.kept.flatMap((f) => bm.faceEdges(f));
      deleteGeom(bm, r.kept, 'FACES_ONLY');
      for (const e of new Set(around)) if (!bm.facesOfEdge(e).length) bm.killLooseEdge(e);
    }
    for (const x of r.geom) if (x.alive) setSelect(x, true);
    // Only those it made are joined
    if (join) for (const f of joinTriangles(bm, chosen(bm.faces).filter((f) => !r.kept.includes(f)), join)) f.select = true;
  }, 'verts'),
  'mesh.beautify_fill': edit((bm, a) => {
    const most = a.num('angle_limit', Math.PI, 0, Math.PI);
    const r = beautifyFill(bm, chosen(bm.edges).filter((e) => (faceAngle(e) ?? 0) <= most), 'AREA');
    for (const x of [...r.edges, ...r.faces]) setSelect(x, true);
  }, 'edges'),
  'mesh.vert_connect': edit((bm) => (connectChosen(bm).length ? FINISHED : CANCELLED), 'verts'),
  'mesh.vert_connect_path': (s, a) => {
    const outcomes = new Set<string>();
    const result = edit((bm) => {
      const { length } = chosen(bm.verts);
      // It goes by the order they were selected in, which a script's selection does not have; for two there is but one
      if (length && length !== 2) outcomes.add('Error: Invalid selection order');
      else outcomes.add(length && !connectChosen(bm).length ? 'Error: Could not connect vertices' : '');
    })(s, a);
    // Of several meshes one that fails is passed over, unless all fail alike
    const [outcome, ...others] = outcomes;
    if (outcome && !others.length) throw new BpyError('RuntimeError', outcome);
    return result;
  },
  'mesh.solidify': edit((bm, a) => {
    selectOnly(bm, solidify(bm, selection(bm), a.num('thickness', 0.01)));
  }, 'faces')
};
