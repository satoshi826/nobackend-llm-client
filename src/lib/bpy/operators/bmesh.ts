// bmesh.ops
import type { Session } from '../api';
import { beautifyFill, type BeautifyMethod } from '../beautify';
import { marksAcross } from '../bevel';
import { bevelEdges, bevelVerts } from '../edit-bevel';
import { bisectPlane } from '../bisect';
import { BMEdge, BMesh, BMFace, BMVert, deleteGeom, recalcFaceNormals, removeDoubles, weldVerts, type BMElem, type DeleteContext } from '../bmesh';
import { bridgeLoops } from '../bridge';
import { connectVerts } from '../connect';
import { connectPair } from '../connect-pair';
import { dissolveDegenerate } from '../degenerate';
import { dissolveLimited, type Delimit } from '../dissolve-limit';
import { dissolveEdges, dissolveFaces, dissolveVerts, splitEdges } from '../dissolve';
import { closedLoops, contextualCreate, fillLoops } from '../edit';
import { copiesOf, duplicate, extrudeDiscrete, extrudeEdges, extrudeFaceRegion, mirrorGeom, solidify, split } from '../extrude';
import { gridFill } from '../grid-fill';
import { subdivideRings } from '../edge-ring';
import { wireframeFaces } from '../edit-wireframe';
import { fillHoles } from '../holes';
import { convexHull } from '../hull';
import { CENTERS, insetIndividual, insetRegion, poke, type Inset } from '../inset';
import { joinTriangles } from '../join-triangles';
import { f32v, invert, mul, normalize, scaling, translation, type Mat4 } from '../math';
import { collapseEdges, findDoubles, pointMerge } from '../merge';
import { createCircle, createCone, createCube, createGrid, createIcosphere, createUvSphere, type Fill } from '../primitives';
import { BpyError, unsupported } from '../scene';
import { rotateEdges } from '../rotate-edges';
import { flattenFaces, smoothVerts } from '../smooth';
import { spin } from '../spin';
import { subdivideEdges } from '../subdivide';
import { symmetrize } from '../symmetrize';
import { triangleFill } from '../triangle-fill';
import { triangulateFaces, type NgonMethod, type QuadMethod } from '../triangulate';
import { offsetEdges } from '../offset-edges';
import { unsubdivide } from '../unsubdivide';
import { OpArgs } from './args';

type BmOpFn = (s: Session, bm: BMesh, a: OpArgs) => unknown;
const out = (s: Session, es: BMElem[]) => es.map((e) => s.elem(e));
/** A dictionary of elements by element */
const pairsOut = (s: Session, pairs: (readonly [BMElem, BMElem])[]) => ({ $d: pairs.map((p) => out(s, [...p])) });
const vertsOut = (s: Session, vs: BMVert[]) => ({ verts: out(s, vs) });
/** What an operator gives comes in the order of the mesh */
const inOrder = (a: { slot: number }, b: { slot: number }) => a.slot - b.slot;
const insetArgs = (a: OpArgs): Inset => ({ thickness: a.num('thickness', 0), depth: a.num('depth', 0), even: a.bool('use_even_offset', false), relative: a.bool('use_relative_offset', false), interpolate: a.bool('use_interpolate', false) });
/** How the ends of a circle or cone are filled */
const caps = (a: OpArgs): Fill => {
  const [ends, tris] = [a.bool('cap_ends', false), a.bool('cap_tris', false)];
  return ends ? (tris ? 'TRIFAN' : 'NGON') : 'NOTHING';
};
/** Shape keys keep their places: those of a bmesh without any would not move either */
const keysAlone = (bm: BMesh, a: OpArgs): void => {
  if (a.bool('use_shapekey', false) && bm.carried.shapes.length) throw unsupported(`${a.op}(use_shapekey=True) on a mesh with shape keys`, 'Move their places yourself: v[bm.verts.layers.shape[name]] = ….');
};
/** What copies stays in its own bmesh */
const notInto = (bm: BMesh, a: OpArgs): void => {
  const dest = a.take('dest');
  if (dest !== undefined && dest !== null && dest !== bm) throw unsupported(`${a.op}(dest=…) into another bmesh`, 'Put the bmesh in a mesh (bm.to_mesh) and add that to the other one (from_mesh).');
};
/** Moves vertices by a transform done in a space: space⁻¹ · m · space */
const moved =
  (transform: (a: OpArgs) => Mat4): BmOpFn =>
  (_s, bm, a) => {
    const space = a.matrix('space');
    keysAlone(bm, a);
    bm.transformVerts(mul(mul(invert(space), transform(a)), space), a.elems('verts', BMVert));
    return {};
  };

export const BMESH_OPS: Record<string, BmOpFn> = {
  create_vert: (s, bm, a) => ({ vert: out(s, [bm.newVert(f32v(a.vec('co', [0, 0, 0])))]) }),
  // A size of 0 stands for 1
  create_cube: (s, bm, a) => vertsOut(s, createCube(bm, a.matrix('matrix'), a.num('size', 0) || 1, a.bool('calc_uvs', false))),
  create_grid: (s, bm, a) => vertsOut(s, createGrid(bm, a.matrix('matrix'), a.int('x_segments', 0), a.int('y_segments', 0), a.num('size', 0), a.bool('calc_uvs', false))),
  create_circle: (s, bm, a) => vertsOut(s, createCircle(bm, a.matrix('matrix'), a.int('segments', 0), a.num('radius', 0), caps(a), a.bool('calc_uvs', false))),
  create_cone: (s, bm, a) => vertsOut(s, createCone(bm, a.matrix('matrix'), a.int('segments', 0), a.num('radius1', 0), a.num('radius2', 0), a.num('depth', 0), caps(a), a.bool('calc_uvs', false))),
  create_uvsphere: (s, bm, a) => vertsOut(s, createUvSphere(bm, a.matrix('matrix'), a.int('u_segments', 0), a.int('v_segments', 0), a.num('radius', 0), a.bool('calc_uvs', false))),
  create_icosphere: (s, bm, a) => vertsOut(s, createIcosphere(bm, a.matrix('matrix'), a.int('subdivisions', 0), a.num('radius', 0), a.bool('calc_uvs', false))),
  recalc_face_normals: (_s, bm, a) => {
    recalcFaceNormals(bm, a.elems('faces', BMFace));
    return {};
  },
  reverse_faces: (_s, bm, a) => {
    a.bool('flip_multires', false);
    for (const f of a.elems('faces', BMFace)) bm.reverseFace(f);
    return {};
  },
  remove_doubles: (_s, bm, a) => {
    removeDoubles(bm, a.elems('verts', BMVert), a.num('dist', 0));
    return {};
  },
  find_doubles: (s, _bm, a) => ({ targetmap: pairsOut(s, findDoubles(a.elems('verts', BMVert), a.num('dist', 0), new Set(a.elems('keep_verts', BMVert)), a.bool('use_connected', false))) }),
  pointmerge: (_s, bm, a) => {
    const target = a.take('vert_target');
    pointMerge(bm, a.elems('verts', BMVert), a.vec('merge_co', [0, 0, 0]), target instanceof BMVert ? target : undefined);
    return {};
  },
  collapse: (_s, bm, a) => {
    collapseEdges(bm, a.elems('edges', BMEdge), a.bool('uvs', false));
    return {};
  },
  weld_verts: (_s, bm, a) => {
    weldVerts(bm, new Map(a.verts('targetmap')), a.bool('use_centroid', false));
    return {};
  },
  translate: moved((a) => translation(a.vec('vec', [0, 0, 0]))),
  scale: moved((a) => scaling(a.vec('vec', [0, 0, 0]))),
  rotate: moved((a) => {
    const c = a.vec('cent', [0, 0, 0]);
    return mul(mul(translation(c), a.matrix('matrix')), translation([-c[0], -c[1], -c[2]]));
  }),
  transform: moved((a) => a.matrix('matrix')),
  bisect_plane: (s, bm, a) => {
    const r = bisectPlane(bm, a.geom('geom'), a.vec('plane_co', [0, 0, 0]), normalize(a.vec('plane_no', [0, 0, 0])), a.num('dist', 0), a.bool('clear_inner', false), a.bool('clear_outer', false), a.bool('use_snap_center', false));
    return { geom_cut: out(s, r.cut), geom: out(s, r.geom) };
  },
  delete: (_s, bm, a) => {
    const geom = a.geom('geom');
    const ctx = a.enum<DeleteContext>('context', ['VERTS', 'EDGES', 'FACES_ONLY', 'EDGES_FACES', 'FACES', 'FACES_KEEP_BOUNDARY', 'TAGGED_ONLY'], 'VERTS');
    deleteGeom(bm, geom, ctx);
    return {};
  },
  spin: (s, bm, a) => {
    const o = { cent: a.vec('cent', [0, 0, 0]), axis: a.vec('axis', [0, 0, 0]), dvec: a.vec('dvec', [0, 0, 0]), angle: a.num('angle', 0), space: a.matrix('space'), steps: a.int('steps', 0, 0), merge: a.bool('use_merge', false), flip: a.bool('use_normal_flip', false), duplicate: a.bool('use_duplicate', false) };
    return { geom_last: out(s, spin(bm, a.geom('geom'), o)) };
  },
  extrude_face_region: (s, bm, a) => {
    if (a.elems('edges_exclude', BMEdge).length) throw unsupported('bmesh.ops.extrude_face_region(edges_exclude=…)', 'Delete the faces it makes at those edges afterwards.');
    const x = extrudeFaceRegion(bm, a.geom('geom'), { keepOrig: a.bool('use_keep_orig', false), normalFlip: a.bool('use_normal_flip', false), normalFromAdjacent: a.bool('use_normal_from_adjacent', false), keepSide: a.bool('skip_input_flip', false) });
    a.bool('use_select_history', false);
    return { geom: out(s, x.geom) };
  },
  solidify: (s, bm, a) => ({ geom: out(s, solidify(bm, a.geom('geom'), a.num('thickness', 0))) }),
  extrude_discrete_faces: (s, bm, a) => {
    a.onlyDefault('use_normal_flip', false, 'Turn the new faces with bmesh.ops.reverse_faces.');
    a.bool('use_select_history', false);
    return { faces: out(s, extrudeDiscrete(bm, a.elems('faces', BMFace))) };
  },
  extrude_vert_indiv: (s, bm, a) => {
    a.bool('use_select_history', false);
    const { verts } = duplicate(bm, a.elems('verts', BMVert), true);
    return { edges: out(s, [...verts].map(([v, copy]) => bm.newEdge(v, copy))), verts: out(s, [...verts.values()]) };
  },
  split: (s, bm, a) => {
    notInto(bm, a);
    const r = split(bm, a.geom('geom'), a.bool('use_only_faces', false));
    // Only what is still there can be told apart
    const kept = <T extends BMElem>(pairs: [T, T][]) => pairsOut(s, pairs.filter(([x]) => x.alive).sort(([x], [y]) => x.slot - y.slot));
    return { geom: out(s, copiesOf(r)), boundary_map: kept(r.boundary), isovert_map: kept(r.isolated) };
  },
  inset_individual: (s, bm, a) => ({ faces: out(s, insetIndividual(bm, a.elems('faces', BMFace), insetArgs(a)).sort(inOrder)) }),
  inset_region: (s, bm, a) => {
    const faces = new Set(a.elems('faces', BMFace));
    for (const f of a.elems('faces_exclude', BMFace)) faces.delete(f);
    const outset = a.bool('use_outset', false);
    const region = outset ? new Set(bm.faces.all.filter((f) => !faces.has(f))) : faces;
    return { faces: out(s, insetRegion(bm, region, { ...insetArgs(a), boundary: a.bool('use_boundary', false), rail: a.bool('use_edge_rail', false) }).sort(inOrder)) };
  },
  poke: (s, bm, a) => {
    const r = poke(bm, a.elems('faces', BMFace), a.num('offset', 0), a.enum('center_mode', CENTERS, 'MEAN_WEIGHTED'), a.bool('use_relative_offset', false));
    return { verts: out(s, r.verts.sort(inOrder)), faces: out(s, r.faces.sort(inOrder)) };
  },
  dissolve_verts: (_s, bm, a) => {
    for (const k of ['use_face_split', 'use_boundary_tear']) a.onlyDefault(k, false, 'Leave it out.');
    dissolveVerts(bm, a.elems('verts', BMVert));
    return {};
  },
  dissolve_edges: (_s, bm, a) => {
    for (const k of ['use_face_split', 'use_preserve_quads']) a.onlyDefault(k, false, 'Leave it out.');
    const verts = a.bool('use_verts', false);
    if (a.num('angle_threshold', Math.PI) < 3.1415 && verts) throw unsupported('bmesh.ops.dissolve_edges(angle_threshold=…)', 'Leave it out, or leave use_verts out and dissolve the vertices to go with bmesh.ops.dissolve_verts.');
    dissolveEdges(bm, a.elems('edges', BMEdge), verts);
    return { region: [] };
  },
  dissolve_degenerate: (_s, bm, a) => {
    dissolveDegenerate(bm, a.elems('edges', BMEdge), a.num('dist', 0));
    return {};
  },
  dissolve_limit: (s, bm, a) => {
    const [verts, edges] = [a.elems('verts', BMVert), a.elems('edges', BMEdge)];
    // Left out it is not the empty set
    const delimit = a.kw.delimit === undefined ? new Set<Delimit>(['NORMAL']) : a.flags<Delimit>('delimit', ['NORMAL', 'MATERIAL', 'SEAM', 'SHARP', 'UV']);
    return { region: out(s, dissolveLimited(bm, verts, edges, a.num('angle_limit', 0), a.bool('use_dissolve_boundaries', false), delimit)) };
  },
  join_triangles: (s, bm, a) => {
    a.onlyDefault('topology_influence', 0, 'Leave it out.');
    a.onlyDefault('cmp_vcols', false, 'Leave it out.');
    a.onlyDefault('deselect_joined', false, 'Leave it out.');
    const by = { cmp_uvs: 'UV', cmp_seam: 'SEAM', cmp_sharp: 'SHARP', cmp_materials: 'MATERIAL' } as const;
    const alike = new Set((['cmp_uvs', 'cmp_seam', 'cmp_sharp', 'cmp_materials'] as const).flatMap((k) => (a.bool(k, false) ? [by[k]] : [])));
    const made = joinTriangles(bm, a.elems('faces', BMFace), { face: a.num('angle_face_threshold', 0), shape: a.num('angle_shape_threshold', 0), alike });
    return { faces: out(s, made.sort(inOrder)) };
  },
  dissolve_faces: (s, bm, a) => ({ region: out(s, dissolveFaces(bm, a.elems('faces', BMFace), a.bool('use_verts', false)).sort(inOrder)) }),
  split_edges: (s, bm, a) => {
    a.elems('verts', BMVert);
    a.onlyDefault('use_verts', false, 'Leave it out.');
    return { edges: out(s, splitEdges(bm, a.elems('edges', BMEdge)).sort(inOrder)) };
  },
  mirror: (s, bm, a) => {
    a.onlyDefault('mirror_udim', false, 'Leave it out.');
    keysAlone(bm, a);
    const axis = { X: 0, Y: 1, Z: 2 } as const;
    return { geom: out(s, mirrorGeom(bm, a.geom('geom'), a.matrix('matrix'), axis[a.enum('axis', ['X', 'Y', 'Z'], 'X')], a.num('merge_dist', 0), [a.bool('mirror_u', false), a.bool('mirror_v', false)])) };
  },
  extrude_edge_only: (s, bm, a) => {
    const flip = a.bool('use_normal_flip', false);
    a.bool('use_select_history', false);
    if (flip) throw unsupported('extrude_edge_only(use_normal_flip=True)', 'Turn the new faces with bmesh.ops.reverse_faces, or bmesh.ops.recalc_face_normals.');
    return { geom: out(s, extrudeEdges(bm, a.elems('edges', BMEdge))) };
  },
  bevel: (s, bm, a) => {
    const geom = a.geom('geom');
    const offset = a.num('offset', 0);
    const ofVerts = a.enum('affect', ['VERTICES', 'EDGES'], 'VERTICES') === 'VERTICES';
    const kind = a.enum('offset_type', ['OFFSET', 'WIDTH', 'DEPTH', 'PERCENT', 'ABSOLUTE'], 'OFFSET', ofVerts ? ['OFFSET', 'PERCENT'] : ['OFFSET', 'WIDTH', 'DEPTH', 'PERCENT']);
    a.enum('profile_type', ['SUPERELLIPSE', 'CUSTOM'], 'SUPERELLIPSE', ['SUPERELLIPSE']);
    const segments = a.int('segments', 1, 1, 1000);
    const profile = a.num('profile', 0, 0, 1);
    const material = a.int('material', 0, -1, 32767);
    a.onlyDefault('harden_normals', false, 'Leave harden_normals out.');
    a.enum('face_strength_mode', ['NONE', 'NEW', 'AFFECTED', 'ALL'], 'NONE', ['NONE']);
    a.enum('miter_outer', ['SHARP', 'PATCH', 'ARC'], 'SHARP', ['SHARP']);
    a.enum('miter_inner', ['SHARP', 'ARC'], 'SHARP', ['SHARP']);
    a.num('spread', 0.1);
    a.enum('vmesh_method', ['ADJ', 'CUTOFF'], 'ADJ', ['ADJ']);
    a.any('custom_profile');
    const o = { kind, profile, slide: a.bool('loop_slide', false), clamp: a.bool('clamp_overlap', false), across: marksAcross(a.bool('mark_sharp', false), a.bool('mark_seam', false)), material };
    const r = ofVerts ? bevelVerts(bm, geom.filter((x) => x instanceof BMVert), offset, segments, o) : bevelEdges(bm, geom.filter((x) => x instanceof BMEdge), offset, segments, o);
    return { faces: out(s, r.faces), edges: out(s, r.edges), verts: out(s, r.verts) };
  },
  edgeloop_fill: (s, bm, a) => {
    const loops = closedLoops(bm, a.elems('edges', BMEdge));
    if (!loops) throw new BpyError('RuntimeError', 'Select two or more edge loops');
    return { faces: out(s, fillLoops(bm, loops, a.int('mat_nr', 0), a.bool('use_smooth', false))) };
  },
  subdivide_edgering: (s, bm, a) => {
    const [edges, cuts] = [a.elems('edges', BMEdge), a.int('cuts', 0)];
    const straight = 'Leave it out, and move the new vertices afterwards.';
    a.onlyDefault('interp_mode', 'LINEAR', straight);
    a.onlyDefault('profile_shape_factor', 0, straight);
    // Of no effect on straight cuts
    a.any('smooth');
    a.any('profile_shape');
    return { faces: out(s, [...subdivideRings(bm, edges, cuts)].filter((f) => f.alive).sort(inOrder)) };
  },
  triangle_fill: (s, bm, a) => {
    // The triangles are as even as they get without it too
    a.bool('use_beauty', false);
    const normal = a.vec('normal', [0, 0, 0]);
    const made = triangleFill(bm, a.elems('edges', BMEdge), normal.some(Boolean) ? normalize(normal) : undefined, a.bool('use_dissolve', false));
    return { geom: out(s, [...made.edges.sort(inOrder), ...made.faces.sort(inOrder)]) };
  },
  edgenet_fill: (s, bm, a) => {
    // Taken, but of no effect in Blender either
    a.int('sides', 0);
    const made = fillHoles(bm, a.elems('edges', BMEdge), 0, { material: a.int('mat_nr', 0), smooth: a.bool('use_smooth', false) });
    return { faces: out(s, made) };
  },
  holes_fill: (s, bm, a) => {
    const faces = fillHoles(bm, a.elems('edges', BMEdge), a.int('sides', 0, 0));
    return { faces: out(s, faces) };
  },
  triangulate: (s, bm, a) => {
    const faces = a.elems('faces', BMFace);
    const r = triangulateFaces(bm, faces, a.enum<QuadMethod>('quad_method', ['BEAUTY', 'FIXED', 'ALTERNATE', 'SHORT_EDGE', 'LONG_EDGE'], 'BEAUTY'), a.enum<NgonMethod>('ngon_method', ['BEAUTY', 'EAR_CLIP'], 'BEAUTY'));
    return { edges: out(s, r.edges), faces: out(s, r.faces) };
  },
  convex_hull: (s, bm, a) => {
    const input = a.geom('input');
    a.onlyDefault('use_existing_faces', false, 'Leave it out; bmesh.ops.delete removes the old faces.');
    const r = convexHull(bm, input);
    for (const x of r.geom) x.select = true;
    return { geom: out(s, r.geom), geom_interior: out(s, r.interior), geom_unused: out(s, r.unused), geom_holes: [] };
  },
  subdivide_edges: (s, bm, a) => {
    const edges = a.elems('edges', BMEdge);
    const plain = 'Leave it out; it is not supported here.';
    for (const k of ['smooth', 'fractal', 'along_normal']) a.onlyDefault(k, 0, plain);
    for (const k of ['use_single_edge', 'use_only_quads', 'use_sphere', 'use_smooth_even']) a.onlyDefault(k, false, plain);
    a.enum('quad_corner_type', ['STRAIGHT_CUT', 'INNER_VERT', 'PATH', 'FAN'], 'STRAIGHT_CUT', ['STRAIGHT_CUT']);
    for (const k of ['smooth_falloff', 'seed']) a.any(k);
    for (const k of ['custom_patterns', 'edge_percents']) a.onlyDefault(k, {}, plain);
    const r = subdivideEdges(bm, edges, a.int('cuts', 0), a.bool('use_grid_fill', false));
    return { geom_inner: out(s, r.inner), geom_split: out(s, r.split), geom: out(s, r.geom) };
  },
  bridge_loops: (s, bm, a) => {
    const r = bridgeLoops(bm, a.elems('edges', BMEdge), { pairs: a.bool('use_pairs', false), cyclic: a.bool('use_cyclic', false), merge: a.bool('use_merge', false) ? a.num('merge_factor', 0) : undefined, twist: a.int('twist_offset', 0) });
    a.any('merge_factor');
    return { faces: out(s, r.faces), edges: out(s, r.edges) };
  },
  grid_fill: (s, bm, a) => ({ faces: out(s, gridFill(bm, a.elems('edges', BMEdge), { material: a.int('mat_nr', 0), smooth: a.bool('use_smooth', false), simple: a.bool('use_interp_simple', false) })) }),
  rotate_edges: (s, bm, a) => ({ edges: out(s, rotateEdges(bm, a.elems('edges', BMEdge), a.bool('use_ccw', false)).sort(inOrder)) }),
  connect_vert_pair: (s, bm, a) => {
    const [v, w, ...more] = a.elems('verts', BMVert);
    const [notVerts, notFaces] = [new Set(a.elems('verts_exclude', BMVert)), new Set(a.elems('faces_exclude', BMFace))];
    return { edges: v && w && !more.length ? out(s, connectPair(bm, [v, w], notVerts, notFaces)) : [] };
  },
  connect_verts: (s, bm, a) => ({ edges: out(s, connectVerts(bm, a.elems('verts', BMVert), new Set(a.elems('faces_exclude', BMFace)), a.bool('check_degenerate', false))) }),
  beautify_fill: (s, bm, a) => {
    if (a.bool('use_restrict_tag', false)) throw unsupported('bmesh.ops.beautify_fill(use_restrict_tag=True)', 'Give only the edges that may turn.');
    const faces = new Set(a.elems('faces', BMFace));
    const r = beautifyFill(bm, a.elems('edges', BMEdge).filter((e) => bm.facesOfEdge(e).every((f) => faces.has(f))), a.enum<BeautifyMethod>('method', ['AREA', 'ANGLE'], 'AREA'));
    return { geom: out(s, [...r.edges.sort(inOrder), ...r.faces.sort(inOrder)]) };
  },
  smooth_vert: (_s, _bm, a) => {
    const axes = (['x', 'y', 'z'] as const).map((k) => ({ on: a.bool(`use_axis_${k}`, false), mirror: a.bool(`mirror_clip_${k}`, false) }));
    smoothVerts(a.elems('verts', BMVert), a.num('factor', 0), axes, a.num('clip_dist', 0));
    return {};
  },
  wireframe: (s, bm, a) => {
    const faces = a.elems('faces', BMFace);
    // Taken, but of no effect in Blender either
    a.int('material_offset', 0);
    const on = (['use_boundary', 'use_even_offset', 'use_crease', 'use_relative_offset'] as const).map((k): [string, unknown] => [k, a.bool(k, false)]);
    const sizes = (['thickness', 'offset', 'crease_weight'] as const).map((k): [string, unknown] => [k, a.num(k, 0)]);
    return { faces: out(s, wireframeFaces(bm, faces, Object.fromEntries([...on, ...sizes]), a.bool('use_replace', false))) };
  },
  offset_edgeloops: (s, bm, a) => ({ edges: out(s, offsetEdges(bm, a.elems('edges', BMEdge), a.bool('use_cap_endpoint', false)).sort(inOrder)) }),
  unsubdivide: (_s, bm, a) => {
    unsubdivide(bm, a.elems('verts', BMVert), a.int('iterations', 0));
    return {};
  },
  planar_faces: (_s, _bm, a) => {
    flattenFaces(a.elems('faces', BMFace), a.int('iterations', 0), a.num('factor', 0));
    return { geom: [] };
  },
  contextual_create: (s, bm, a) => {
    const geom = a.geom('geom');
    const of = <T extends BMElem>(kind: new (...x: never[]) => T) => geom.filter((x): x is T => x instanceof kind).sort(inOrder);
    const made = contextualCreate(bm, { verts: of(BMVert), edges: of(BMEdge), faces: of(BMFace) }, a.int('mat_nr', 0), a.bool('use_smooth', false));
    return { faces: out(s, made.filter((x) => x instanceof BMFace).sort(inOrder)), edges: out(s, made.filter((x) => x instanceof BMEdge)) };
  },
  symmetrize: (s, bm, a) => {
    keysAlone(bm, a);
    return { geom: out(s, symmetrize(bm, a.geom('input'), a.enum('direction', ['-X', '-Y', '-Z', 'X', 'Y', 'Z'], '-X'), a.num('dist', 0))) };
  },
  duplicate: (s, bm, a) => {
    notInto(bm, a);
    const d = duplicate(bm, a.geom('geom'));
    a.bool('use_select_history', false);
    a.bool('use_edge_flip_from_face', true);
    return { geom: [...d.verts.values(), ...d.edges.values(), ...d.faces.values()].map((e) => s.elem(e)) };
  }
};
