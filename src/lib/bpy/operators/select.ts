// bpy.ops.mesh: the operators of edit mode that select
import { SELECT_MODES, type BMEdge, type BMElem, type BMesh, type BMFace, type BMVert } from '../bmesh';
import { groupLayer, layersOf } from '../carry';
import { interiorFaces } from '../interior';
import { at, length, sub, type Vec3 } from '../math';
import { faceAngle, isManifold } from '../meeting';
import { unsupported } from '../scene';
import { changeMode, finest, flushMode, ofMode, selectOnly, setHide, setSelect } from '../select';
import type { OpArgs } from './args';
import { chosen, edit, everything } from './mesh';
import { CANCELLED, editedMeshes, FINISHED, pollFailed, type OpFn } from './operator';
import { randoms } from './random';

/** Selects more, or only these */
function select(bm: BMesh, found: Iterable<BMElem>, extend = true): void {
  if (!extend) for (const x of everything(bm)) x.select = false;
  for (const x of found) setSelect(x, true);
  flushMode(bm);
}

const vertsOf = (x: BMElem): BMVert[] => ('verts' in x ? x.verts : 'v1' in x ? [x.v1, x.v2] : [x]);

/** All there is to reach from some elements, step by step */
export function reach<T>(from: Iterable<T>, next: (x: T) => T[]): Set<T> {
  const reached = new Set(from);
  for (const x of reached) for (const y of next(x)) reached.add(y);
  return reached;
}

const COMPARE = {
  LESS: (a: number, b: number) => a < b,
  EQUAL: (a: number, b: number) => a === b,
  GREATER: (a: number, b: number) => a > b,
  NOTEQUAL: (a: number, b: number) => a !== b
};
const compared = (a: OpArgs, count: number, initial: keyof typeof COMPARE): ((n: number) => boolean) => {
  const how = a.enum('type', ['LESS', 'EQUAL', 'GREATER', 'NOTEQUAL'], initial);
  return (n) => COMPARE[how](n, count);
};
const DELIMIT = ['NORMAL', 'MATERIAL', 'SEAM', 'SHARP', 'UV'] as const;

/** The faces across a face's edges, but for those edges that are no way through */
const across = (bm: BMesh, stops: (e: BMEdge) => boolean = () => false) => (f: BMFace): BMFace[] => bm.faceEdges(f).flatMap((e) => (stops(e) ? [] : bm.facesOfEdge(e).filter((g) => !g.hide)));
const regions = (bm: BMesh, stops: (e: BMEdge) => boolean): Map<BMFace, Set<BMFace>> => {
  const of = new Map<BMFace, Set<BMFace>>();
  for (const f of bm.faces.all) if (!of.has(f)) {
    const region = reach([f], across(bm, stops));
    for (const g of region) of.set(g, region);
  }
  return of;
};

/** The elements in the order in which Blender takes them at random for a seed: select_random takes the first of them */
function mixed<T>(of: readonly T[], seed: number): T[] {
  const out = [...of];
  const draw = randoms(seed);
  // Each trades places with any of all, not only of those left as in a fair shuffle: so Blender's come out
  for (let i = out.length - 1; i >= 0; i--) {
    const j = draw.next().value % out.length;
    out.splice(i, 1, ...out.splice(j, 1, ...out.slice(i, i + 1)));
  }
  return out;
}

export const SELECT_OPS: Record<string, OpFn> = {
  'mesh.select_all': edit((bm, a) => {
    const action = a.enum('action', ['TOGGLE', 'SELECT', 'DESELECT', 'INVERT'], 'TOGGLE');
    if (action === 'INVERT') {
      selectOnly(bm, ofMode(bm).filter((x) => !x.select));
      return;
    }
    const on = action === 'TOGGLE' ? !bm.verts.all.some((v) => v.select) : action === 'SELECT';
    for (const x of everything(bm)) x.select = on && !x.hide;
  }),
  'mesh.select_mode': (s, a) => {
    const all = editedMeshes(s, a.op);
    const type = a.enum('type', SELECT_MODES, 'VERT');
    a.onlyDefault('use_expand', false, 'Leave it off, and select what is wanted in the new mode.');
    a.enum('action', ['DISABLE', 'ENABLE', 'TOGGLE'], 'TOGGLE', ['ENABLE', 'TOGGLE']);
    const now = s.blend.selectMode;
    const to = a.bool('use_extend', false) ? SELECT_MODES.filter((m) => m === type || now.includes(m)) : [type];
    if (to.join() === now.join()) return CANCELLED;
    for (const { bm } of all) changeMode(bm, to);
    s.blend.selectMode = to;
    return FINISHED;
  },
  'mesh.select_non_manifold': edit((bm, a) => {
    if (finest(bm) === 'FACE') throw pollFailed(a.op, 'An edit-mesh with vertex or edge selection mode is required');
    const [wire, boundary, many, turned, verts] = [a.bool('use_wire', true), a.bool('use_boundary', true), a.bool('use_multi_face', true), a.bool('use_non_contiguous', true), a.bool('use_verts', true)];
    const edges = bm.edges.all.filter((e) => {
      const [one, two, ...more] = bm.loopsOfEdge(e);
      if (!one) return wire;
      if (!two) return boundary;
      return more.length ? many : turned && one.face.verts[one.i] === two.face.verts[two.i];
    });
    select(bm, [...(verts ? bm.verts.all.filter((v) => !isManifold(v)) : []), ...edges], a.bool('extend', true));
  }),
  'mesh.select_interior_faces': edit((bm, a) => {
    const inside = interiorFaces(bm);
    if (!inside) throw unsupported(`${a.op} on this mesh, where the parts that meet are too alike to tell which is inside,`, 'Select the faces yourself in a bmesh: those with all(len(e.link_faces) > 2 for e in f.edges).');
    // As in Blender, what else has all its corners selected by this is not
    for (const f of inside) setSelect(f, true);
  }),
  'mesh.select_face_by_sides': edit((bm, a) => {
    const fits = compared(a, a.int('number', 4, 3), 'EQUAL');
    select(bm, bm.faces.all.filter((f) => fits(f.verts.length)), a.bool('extend', true));
  }),
  'mesh.select_by_pole_count': edit((bm, a) => {
    const fits = compared(a, a.int('pole_count', 4, 0), 'NOTEQUAL');
    const whole = a.bool('exclude_nonmanifold', true);
    const inner = (v: BMVert) => isManifold(v) && v.edges.every((e) => bm.facesOfEdge(e).length === 2);
    const poles = bm.verts.all.filter((v) => fits(v.edges.length) && !(whole && !inner(v)));
    const mode = finest(bm);
    select(bm, poles.flatMap((v): BMElem[] => (mode === 'VERT' ? [v] : mode === 'EDGE' ? v.edges : v.faces)), a.bool('extend', false));
  }),
  'mesh.select_linked': edit((bm, a) => {
    const delimit = a.kw.delimit === undefined ? new Set<string>(['SEAM']) : a.flags('delimit', DELIMIT);
    if (delimit.has('UV')) throw unsupported(`${a.op}(delimit={'UV'})`, "Mark the seams with bpy.ops.mesh.mark_seam(), and give delimit={'SEAM'}.");
    const stops = (e: BMEdge): boolean => {
      if (delimit.has('SEAM') && e.seam) return true;
      if (delimit.has('SHARP') && !e.smooth) return true;
      const [one, two, ...more] = bm.loopsOfEdge(e);
      if (!one || !two || more.length) return false;
      return (delimit.has('MATERIAL') && one.face.materialIndex !== two.face.materialIndex) || (delimit.has('NORMAL') && one.face.verts[one.i] === two.face.verts[two.i]);
    };
    const mode = finest(bm);
    const faces = mode === 'FACE' ? chosen(bm.faces) : bm.edges.all.some(stops) ? bm.faces.all.filter((f) => (mode === 'VERT' ? f.verts : bm.faceEdges(f)).some((x) => x.select)) : [];
    const linked = reach(faces, across(bm, stops));
    const alone = mode === 'FACE' ? [] : reach(chosen(bm.verts).filter((v) => ![...v.faces].some((f) => linked.has(f))), (v) => v.edges.filter((e) => !e.hide).map((e) => e.other(v)));
    select(bm, [...linked, ...alone, ...[...alone].flatMap((v) => v.edges)]);
  }),
  'mesh.select_more': edit((bm, a) => {
    const byFace = a.bool('use_face_step', true);
    const verts = chosen(bm.verts);
    if (finest(bm) === 'FACE') select(bm, byFace ? verts.flatMap((v) => v.faces) : chosen(bm.faces).flatMap(across(bm)));
    else {
      const faces = verts.flatMap((v) => v.faces);
      const edges = verts.flatMap((v) => v.edges);
      select(bm, byFace ? [...faces, ...edges.filter((e) => !bm.facesOfEdge(e).length)] : edges);
    }
  }),
  'mesh.select_less': edit((bm, a) => {
    const byFace = a.bool('use_face_step', true);
    if (finest(bm) === 'FACE') selectOnly(bm, chosen(bm.faces).filter((f) => (byFace ? f.verts.flatMap((v) => v.faces) : across(bm)(f)).every((g) => g.select)));
    else {
      const kept = new Set(chosen(bm.verts).filter((v) => (byFace ? v.faces.flatMap((f) => f.verts) : []).concat(v.edges.map((e) => e.other(v))).every((w) => w.select)));
      selectOnly(bm, [...kept, ...bm.edges.all.filter((e) => kept.has(e.v1) && kept.has(e.v2))]);
    }
  }),
  'mesh.select_loose': edit((bm, a) => {
    const loose = {
      VERT: () => bm.verts.all.filter((v) => !v.edges.length),
      EDGE: () => bm.edges.all.filter((e) => !bm.facesOfEdge(e).length),
      FACE: () => bm.faces.all.filter((f) => bm.faceEdges(f).every((e) => bm.facesOfEdge(e).length === 1))
    };
    select(bm, loose[finest(bm)](), a.bool('extend', false));
  }),
  'mesh.select_random': edit((bm, a) => {
    const ratio = a.num('ratio', 0.5, 0, 1);
    const on = a.enum('action', ['SELECT', 'DESELECT'], 'SELECT') === 'SELECT';
    const all = mixed(ofMode(bm), a.int('seed', 0, 0));
    for (const x of all.slice(0, Math.floor(all.length * ratio))) setSelect(x, on);
    flushMode(bm);
  }),
  'mesh.edges_select_sharp': edit((bm, a) => {
    const least = a.num('sharpness', Math.PI / 6);
    select(bm, bm.edges.all.filter((e) => (faceAngle(e) ?? 0) > least));
    if (finest(bm) === 'FACE') select(bm, chosen(bm.edges).flatMap((e) => bm.facesOfEdge(e)));
  }),
  'mesh.faces_select_linked_flat': edit((bm, a) => {
    const least = a.num('sharpness', Math.PI / 180);
    select(bm, reach(chosen(bm.faces), across(bm, (e) => (faceAngle(e) ?? Infinity) >= least)));
  }),
  'mesh.region_to_loop': (s, a) => {
    const all = editedMeshes(s, a.op);
    let any = false;
    for (const { bm } of all) {
      const inside = new Set(chosen(bm.faces));
      if (!inside.size) continue;
      any = true;
      const rim = [...new Set([...inside].flatMap((f) => bm.faceEdges(f)))].filter((e) => bm.facesOfEdge(e).filter((f) => inside.has(f)).length === 1);
      const inFaces = finest(bm) === 'FACE';
      if (inFaces) bm.selectMode = ['EDGE'];
      selectOnly(bm, rim);
      if (!inFaces) for (const f of bm.faces.all) f.select = false;
    }
    if (any && s.blend.selectMode.join() === 'FACE') s.blend.selectMode = ['EDGE'];
    return FINISHED;
  },
  'mesh.loop_to_region': edit((bm, a) => {
    const bigger = a.bool('select_bigger', false);
    const rim = chosen(bm.edges);
    const of = regions(bm, (e) => e.select);
    const onRim = (v: BMVert) => v.edges.filter((e) => e.select);
    if (rim.some((e) => onRim(e.v1).length > 2 || onRim(e.v2).length > 2)) throw unsupported(`${a.op} with loops that cross`, 'Select loops that do not touch each other, or select the faces by where they are.');
    const loops = new Set(rim.map((e) => reach([e], (x) => [...onRim(x.v1), ...onRim(x.v2)])));
    const found = [...loops].flatMap((loop) => {
      const sides = [...new Set([...loop].flatMap((e) => bm.facesOfEdge(e)).flatMap((f) => of.get(f) ?? []))].sort((x, y) => (bigger ? y.size - x.size : x.size - y.size));
      if (sides[0] && sides[0].size === sides[1]?.size) throw unsupported(`${a.op} between two sides of as many faces`, 'Select the faces of the side by where they are.');
      return [...(sides[0] ?? [])];
    });
    if (rim.length) select(bm, found, false);
  }),
  'mesh.select_mirror': edit((bm, a) => {
    const axes = a.flags('axis', ['X', 'Y', 'Z']);
    const extend = a.bool('extend', false);
    let from: readonly BMElem[] = ofMode(bm).filter((x) => x.select);
    for (const axis of a.kw.axis === undefined ? (['X'] as const) : (['X', 'Y', 'Z'] as const).filter((k) => axes.has(k))) {
      const k = { X: 0, Y: 1, Z: 2 }[axis];
      const faced = new Map(from.flatMap(vertsOf).map((v): [BMVert, BMVert | undefined] => {
        const place: Vec3 = [k === 0 ? -v.co[0] : v.co[0], k === 1 ? -v.co[1] : v.co[1], k === 2 ? -v.co[2] : v.co[2]];
        return [v, bm.verts.all.find((w) => length(sub(w.co, place)) < 1e-4)];
      }));
      const key = (verts: (BMVert | undefined)[]) => verts.map((v) => v?.slot ?? -1).sort((x, y) => x - y).join();
      const wanted = new Set(from.map((x) => key(vertsOf(x).map((v) => faced.get(v)))));
      from = ofMode(bm).filter((x) => wanted.has(key(vertsOf(x))));
    }
    select(bm, from, extend);
  }),
  'mesh.select_ungrouped': edit((bm, a) => {
    if (finest(bm) !== 'VERT') throw pollFailed(a.op, 'Must be in vertex selection mode');
    if (!bm.carried.groups.length) throw pollFailed(a.op, 'No weights/vertex groups on object');
    const names = bm.carried.groups.map(groupLayer);
    const layers = layersOf(bm.carried).filter((l) => names.includes(l.name));
    select(bm, bm.verts.all.filter((v) => !layers.some((l) => at(bm.ofVert(v, l), 1))), a.bool('extend', false));
  }),
  'mesh.hide': edit((bm, a) => {
    const rest = a.bool('unselected', false);
    for (const x of ofMode(bm).filter((y) => y.select !== rest)) setHide(x, true);
    flushMode(bm);
  }),
  'mesh.reveal': edit((bm, a) => {
    const on = a.bool('select', true);
    const shown = everything(bm).filter((x) => x.hide);
    for (const x of shown) x.hide = false;
    for (const x of on ? shown : []) setSelect(x, true);
    flushMode(bm);
  })
};
