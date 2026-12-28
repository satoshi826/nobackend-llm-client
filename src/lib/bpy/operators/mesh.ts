// bpy.ops.mesh: the operators of edit mode that change the mesh. What is selected after each is what Blender leaves selected
import type { Session } from '../api';
import { CREASE_VERT } from '../attributes';
import { bisectPlane } from '../bisect';
import { BMEdge, BMFace, deleteGeom, recalcFaceNormals, removeDoubles, type BMElem, type BMesh, type SelectMode } from '../bmesh';
import { attributeLayers, layersOf } from '../carry';
import { closedLoops, contextualCreate, copyUvs, fillLoops } from '../edit';
import { bevelEdges, bevelVerts } from '../edit-bevel';
import { marksAcross } from '../bevel';
import { duplicate, extrudeDiscrete, extrudeEdges, extrudeFaceRegion } from '../extrude';
import { insetIndividual, insetRegion } from '../inset';
import { at, dot, f32, invert, normalize, normalMatrix, transformDir, transformPoint, type Vec3 } from '../math';
import { faceAngle } from '../meeting';
import { BpyError, unsupported, type Obj } from '../scene';
import { selectOnly, setSelect } from '../select';
import { spin } from '../spin';
import { subdivideEdges } from '../subdivide';
import type { OpArgs } from './args';
import { CANCELLED, editedMeshes, FINISHED, type OpFn } from './operator';
import { withMove } from './transform';

/** What mesh.delete takes of the selection, and how, for each type */
const DELETE = {
  VERT: ['verts', 'VERTS'],
  EDGE: ['edges', 'EDGES'],
  FACE: ['faces', 'FACES'],
  EDGE_FACE: ['edges', 'EDGES_FACES'],
  ONLY_FACE: ['faces', 'FACES_ONLY']
} as const;

/**
 * An operator of edit mode, over each mesh that is edited: it did something when it did to any. `needs` passes over a
 * mesh with none of those selected; without it the operator itself says when it did nothing
 */
export const edit =
  (run: (bm: BMesh, a: OpArgs, s: Session, o: Obj) => string[] | void, needs?: 'verts' | 'edges' | 'faces'): OpFn =>
  (s, a) => {
    const all = editedMeshes(s, a.op).filter(({ bm }) => !needs || bm[needs].all.some((x) => x.select));
    if (!all.length) for (const k of a.remaining()) a.any(k);
    const results = all.map(({ bm, o }) => {
      const result = run(bm, a, s, o) ?? FINISHED;
      bm.normalUpdate();
      bm.index();
      return result;
    });
    return results.find((r) => r === FINISHED) ?? CANCELLED;
  };
export const chosen = <T extends BMElem>(of: { all: readonly T[] }): T[] => of.all.filter((x) => x.select);
export const everything = (bm: BMesh): BMElem[] => [...bm.verts.all, ...bm.edges.all, ...bm.faces.all];
export const selection = (bm: BMesh): BMElem[] => everything(bm).filter((x) => x.select);

/** Extrudes the selected elements, which leaves the copies selected. Edges without a face go as part of a region where vertices are what one selects, else alone */
function extrudeSelected(bm: BMesh, a: OpArgs, modes: SelectMode[]): void {
  const flip = a.bool('use_normal_flip', false);
  a.onlyDefault('use_dissolve_ortho_edges', false, 'Leave it off.');
  a.bool('mirror', false);
  const all = everything(bm);
  const edges = chosen(bm.edges);
  const faces = chosen(bm.faces);
  const byVert = modes.includes('VERT');
  const verts = chosen(bm.verts).filter((v) => byVert || !v.edges.some((e) => e.select));
  const geom = byVert || faces.length ? extrudeFaceRegion(bm, [...verts, ...edges, ...faces], { normalFlip: flip }).geom : extrudeEdges(bm, edges).filter((x) => !(x instanceof BMFace));
  for (const x of all) x.select = false;
  for (const x of geom) x.select = true;
}

const extrudeRegion = edit((bm, a, s) => extrudeSelected(bm, a, s.blend.selectMode));

const extrudeFaces = edit((bm, a) => {
  a.bool('mirror', false);
  selectOnly(bm, extrudeDiscrete(bm, chosen(bm.faces)));
}, 'faces');
const extrudeOnlyEdges = edit((bm, a) => {
  if (a.bool('use_normal_flip', false)) throw unsupported(`${a.op}(use_normal_flip=True)`, 'Turn the new faces with bpy.ops.mesh.flip_normals.');
  a.bool('mirror', false);
  selectOnly(bm, extrudeEdges(bm, chosen(bm.edges)).filter((x) => !(x instanceof BMFace)));
}, 'edges');
const extrudeVertices = edit((bm, a) => {
  a.bool('mirror', false);
  selectOnly(bm, chosen(bm.verts).map((v) => {
    const copy = bm.newVert(v.co);
    bm.copyTo(copy, v);
    bm.newEdge(v, copy);
    return copy;
  }));
}, 'verts');

const copySelected = edit((bm, a) => {
  a.any('mode');
  const d = duplicate(bm, selection(bm));
  selectOnly(bm, [...d.verts.values(), ...d.edges.values(), ...d.faces.values()]);
}, 'verts');

const mergeDoubles = edit((bm, a) => {
  a.onlyDefault('use_unselected', false, 'Select the vertices to merge with too.');
  a.onlyDefault('use_sharp_edge_from_normals', false, 'Leave it out.');
  removeDoubles(bm, chosen(bm.verts), a.num('threshold', 0.0001), a.bool('use_centroid', true));
});

/** A plane or an axis given in the world, in an object's own space */
const inward = (o: Obj, co: Vec3): Vec3 => transformPoint(invert(o.matrixWorld), co);
const planeNormal = (o: Obj, no: Vec3): Vec3 => normalize(transformDir(normalMatrix(invert(o.matrixWorld)), no));

/** transform.edge_crease and vert_crease: adds to the crease of what is selected */
const crease = (of: 'verts' | 'edges'): OpFn => edit((bm, a) => {
  const value = a.num('value', 0, -1, 1);
  // The rest say how the mouse takes part
  for (const k of a.remaining()) a.any(k);
  const more = (x: number): number => f32(Math.min(1, Math.max(0, x + value)));
  if (of === 'edges') {
    bm.creased = true;
    for (const e of chosen(bm.edges)) e.crease = more(e.crease);
    return;
  }
  const own = { name: CREASE_VERT, type: 'FLOAT', domain: 'POINT' } as const;
  const held = bm.carried.attributes.find((x) => x.name === own.name);
  if (held && (held.type !== own.type || held.domain !== own.domain)) throw unsupported(`${a.op} on a mesh with an attribute ${own.name} of another kind`, `Remove it: mesh.attributes.remove(mesh.attributes['${own.name}']).`);
  if (!held) bm.addAttribute(own);
  const layer = layersOf(bm.carried).find((l) => attributeLayers(own).includes(l.name));
  if (layer) for (const v of chosen(bm.verts)) bm.setOfVert(v, layer.name, [more(at(bm.ofVert(v, layer), 0)), 0]);
}, of);

export const MESH_OPS: Record<string, OpFn> = {
  'transform.edge_crease': crease('edges'),
  'transform.vert_crease': crease('verts'),
  'mesh.delete': edit((bm, a) => {
    const type = a.enum('type', ['VERT', 'EDGE', 'FACE', 'EDGE_FACE', 'ONLY_FACE'], 'VERT');
    const [of, context] = DELETE[type];
    const own = chosen<BMElem>(bm[of]);
    if (!own.length) return CANCELLED;
    deleteGeom(bm, own, context);
    selectOnly(bm, []);
    return FINISHED;
  }),
  'mesh.edge_face_add': edit((bm) => {
    const made = contextualCreate(bm, { verts: chosen(bm.verts), edges: chosen(bm.edges), faces: chosen(bm.faces) }, 0, false).filter((x) => !x.select);
    for (const x of made) x.select = true;
    return made.length ? FINISHED : CANCELLED;
  }),
  'mesh.extrude_region': extrudeRegion,
  'mesh.extrude_context': extrudeRegion,
  'mesh.extrude_context_move': withMove('mesh.extrude_context', 'transform.translate', extrudeRegion),
  'mesh.extrude_region_move': withMove('mesh.extrude_region', 'transform.translate', extrudeRegion),
  'mesh.extrude_region_shrink_fatten': withMove('mesh.extrude_region', 'transform.shrink_fatten', extrudeRegion),
  'mesh.extrude_faces_indiv': extrudeFaces,
  'mesh.extrude_faces_move': withMove('mesh.extrude_faces_indiv', 'transform.shrink_fatten', extrudeFaces),
  'mesh.extrude_edges_indiv': extrudeOnlyEdges,
  'mesh.extrude_edges_move': withMove('mesh.extrude_edges_indiv', 'transform.translate', extrudeOnlyEdges),
  'mesh.extrude_verts_indiv': extrudeVertices,
  'mesh.extrude_vertices_move': withMove('mesh.extrude_verts_indiv', 'transform.translate', extrudeVertices),
  'mesh.duplicate': copySelected,
  'mesh.duplicate_move': withMove('mesh.duplicate', 'transform.translate', copySelected),
  'mesh.split': edit((bm) => {
    const geom = selection(bm);
    const d = duplicate(bm, geom);
    deleteGeom(bm, geom.filter((x) => x instanceof BMFace), 'FACES');
    selectOnly(bm, [...d.verts.values(), ...d.edges.values(), ...d.faces.values()]);
  }, 'verts'),
  'mesh.inset': edit((bm, a) => {
    const o = { thickness: a.num('thickness', 0, 0), depth: a.num('depth', 0), even: a.bool('use_even_offset', true), relative: a.bool('use_relative_offset', false), interpolate: a.bool('use_interpolate', true) };
    const region = { boundary: a.bool('use_boundary', true), rail: a.bool('use_edge_rail', false) };
    const outset = a.bool('use_outset', false);
    const selectFrame = a.bool('use_select_inset', false);
    a.bool('release_confirm', false);
    const faces = chosen(bm.faces);
    const alone = a.bool('use_individual', false);
    const frame = alone ? insetIndividual(bm, faces, o) : insetRegion(bm, new Set(outset ? bm.faces.all.filter((f) => !f.select) : faces), { ...o, ...region });
    selectOnly(bm, selectFrame ? frame : faces);
  }, 'faces'),
  'mesh.bevel': edit((bm, a) => {
    const ofVerts = a.enum('affect', ['VERTICES', 'EDGES'], 'EDGES') === 'VERTICES';
    const kind = a.enum('offset_type', ['OFFSET', 'WIDTH', 'DEPTH', 'PERCENT', 'ABSOLUTE'], 'OFFSET', ofVerts ? ['OFFSET', 'PERCENT'] : ['OFFSET', 'WIDTH', 'DEPTH', 'PERCENT']);
    const [offset, percent] = [a.num('offset', 0, 0), a.num('offset_pct', 0, 0, 100)];
    a.enum('profile_type', ['SUPERELLIPSE', 'CUSTOM'], 'SUPERELLIPSE', ['SUPERELLIPSE']);
    a.onlyDefault('harden_normals', false, 'Leave it out.');
    a.enum('face_strength_mode', ['NONE', 'NEW', 'AFFECTED', 'ALL'], 'NONE', ['NONE']);
    a.enum('miter_outer', ['SHARP', 'PATCH', 'ARC'], 'SHARP', ['SHARP']);
    a.enum('miter_inner', ['SHARP', 'ARC'], 'SHARP', ['SHARP']);
    a.any('spread');
    a.enum('vmesh_method', ['ADJ', 'CUTOFF'], 'ADJ', ['ADJ']);
    a.any('release_confirm');
    const o = { kind, profile: a.num('profile', 0.5, 0, 1), slide: a.bool('loop_slide', true), clamp: a.bool('clamp_overlap', false), across: marksAcross(a.bool('mark_sharp', false), a.bool('mark_seam', false)), material: a.int('material', -1, -1) };
    const [width, segments] = [kind === 'PERCENT' ? percent : offset, a.int('segments', 1, 1, 1000)];
    selectOnly(bm, ofVerts ? bevelVerts(bm, chosen(bm.verts), width, segments, o).verts : bevelEdges(bm, chosen(bm.edges), width, segments, o).faces);
  }, 'verts'),
  'mesh.bisect': edit((bm, a, _s, o) => {
    const [co, no] = [a.vec('plane_co', [0, 0, 0]), a.vec('plane_no', [0, 0, Number(a.kw.plane_no === undefined)])];
    // Where a line was drawn over the view, which there is none of
    for (const k of ['xstart', 'xend', 'ystart', 'yend', 'flip', 'cursor']) a.any(k);
    const [inner, outer, fill] = [a.bool('clear_inner', false), a.bool('clear_outer', false), a.bool('use_fill', false)];
    const dist = a.num('threshold', 0.0001, 0);
    if (!no.some(Boolean)) {
      selectOnly(bm, []);
      return CANCELLED;
    }
    const normal = planeNormal(o, no);
    const { cut } = bisectPlane(bm, selection(bm), inward(o, co), normal, dist, inner, outer, false);
    const edges = cut.filter((x): x is BMEdge => x instanceof BMEdge && x.alive);
    const filled = fill ? fillLoops(bm, closedLoops(bm, edges) ?? [], 0, false) : [];
    for (const f of filled) {
      const turned = dot(f.normal, normal) < 0;
      const edges = bm.faceEdges(f);
      const beside = (turned ? edges : edges.reverse()).flatMap((e) => bm.facesOfEdge(e)).find((g) => g !== f);
      if (beside) bm.copyTo(f, beside);
      copyUvs(bm, f, turned);
    }
    selectOnly(bm, [...cut.filter((x) => x.alive), ...filled]);
    return FINISHED;
  }),
  'mesh.spin': edit((bm, a, _s, o) => {
    const steps = a.int('steps', 12, 0);
    const duplicates = a.bool('dupli', false);
    const angle = a.num('angle', Math.PI / 2);
    const merge = a.bool('use_auto_merge', true);
    const flip = a.bool('use_normal_flip', false);
    const [cent, axis] = [a.vec('center', [0, 0, 0]), a.vec('axis', [0, 0, 0])];
    if (!axis.some(Boolean)) throw new BpyError('RuntimeError', 'Error: Invalid/unset axis');
    const whole = merge && !duplicates && Math.abs(Math.abs(angle) - 2 * Math.PI) < 1e-4;
    const from = selection(bm);
    const last = spin(bm, from, { cent, axis, angle: -angle, steps, space: o.matrixWorld, merge: whole, flip, duplicate: duplicates });
    // Round to its start, the first ring is the last
    selectOnly(bm, whole ? from.filter((x) => x.alive) : last);
  }),
  'mesh.normals_make_consistent': edit((bm, a) => {
    const faces = chosen(bm.faces);
    recalcFaceNormals(bm, faces);
    if (a.bool('inside', false)) for (const f of faces) bm.reverseFace(f);
  }),
  'mesh.faces_shade_smooth': edit((bm) => {
    for (const f of chosen(bm.faces)) f.smooth = true;
  }),
  'mesh.faces_shade_flat': edit((bm) => {
    for (const f of chosen(bm.faces)) f.smooth = false;
  }),
  'mesh.mark_seam': edit((bm, a) => {
    const on = !a.bool('clear', false);
    for (const e of chosen(bm.edges)) e.seam = on;
  }, 'edges'),
  'mesh.mark_sharp': edit((bm, a) => {
    const smooth = a.bool('clear', false);
    for (const e of a.bool('use_verts', false) ? bm.edges.all.filter((x) => x.v1.select || x.v2.select) : chosen(bm.edges)) e.smooth = smooth;
  }),
  'mesh.set_sharpness_by_angle': edit((bm, a) => {
    const most = a.num('angle', Math.PI / 6);
    const extend = a.bool('extend', false);
    for (const e of chosen(bm.edges)) {
      const angle = faceAngle(e);
      if (angle === undefined) continue;
      const smooth = angle <= most;
      e.smooth = extend ? e.smooth && smooth : smooth;
    }
  }),
  'mesh.delete_loose': edit((bm, a) => {
    const [verts, edges, faces] = [a.bool('use_verts', true), a.bool('use_edges', true), a.bool('use_faces', false)];
    const all = new Set(selection(bm));
    if (faces) deleteGeom(bm, bm.faces.all.filter((f) => all.has(f) && bm.faceEdges(f).every((e) => bm.facesOfEdge(e).length === 1)), 'FACES');
    if (edges) deleteGeom(bm, bm.edges.all.filter((e) => all.has(e) && !bm.facesOfEdge(e).length), 'EDGES');
    if (verts) deleteGeom(bm, bm.verts.all.filter((v) => all.has(v) && !v.edges.length), 'VERTS');
    selectOnly(bm, []);
  }),
  'mesh.flip_normals': edit((bm, a) => {
    a.onlyDefault('only_clnors', false, 'Leave it out.');
    for (const f of chosen(bm.faces)) bm.reverseFace(f);
  }),
  'mesh.subdivide': edit((bm, a) => {
    for (const k of ['smoothness', 'fractal']) a.onlyDefault(k, 0, 'Leave it out, and move the vertices afterwards.');
    a.onlyDefault('ngon', true, 'Leave it out.');
    a.enum('quadcorner', ['INNERVERT', 'PATH', 'STRAIGHT_CUT', 'FAN'], 'STRAIGHT_CUT', ['STRAIGHT_CUT']);
    for (const k of ['fractal_along_normal', 'seed']) a.any(k);
    for (const x of subdivideEdges(bm, chosen(bm.edges), a.int('number_cuts', 1, 1, 100), true).inner) x.select = true;
    for (const f of bm.faces.all) if (bm.faceEdges(f).every((e) => e.select)) setSelect(f, true);
  }),
  'mesh.remove_doubles': (s, a) => {
    const all = editedMeshes(s, a.op);
    const count = () => all.reduce((n, { bm }) => n + bm.verts.size, 0);
    const before = count();
    const done = mergeDoubles(s, a);
    s.messages.push(`Info: Removed ${before - count()} vertice(s)`);
    return done;
  }
};
