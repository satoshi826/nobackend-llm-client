// What binding a Surface Deform, Mesh Deform or Corrective Smooth modifier left in the file
import { columns, fromColumns } from './armature';
import { isCageBind, isSurfaceBind, weightsIn, type CageBind, type SurfaceBind } from './core';
import type { Fields, Rec } from './rec';
import type { BlendWriter } from './writer';

/** The flag of a Surface Deform modifier that is bound */
const BOUND = 1;
const DYNAMIC = 2;

const numbers = (r: Rec, field: string, whole = false): Float32Array => {
  const raw = r.raw(field);
  const { buffer } = raw.slice(0, raw.length & ~3);
  return whole ? Float32Array.from(new Int32Array(buffer)) : new Float32Array(buffer);
};

/** What the modifier's setting `bound` is, none for one that is not bound. told: what of it is not read */
export function readBind(type: string, m: Rec): { bound?: SurfaceBind | CageBind | Float32Array; told?: string } {
  if (type === 'CORRECTIVE_SMOOTH') return m.pointer('bind_coords') ? { bound: numbers(m, 'bind_coords').slice(0, m.num('bind_coords_num') * 3) } : {};
  if (type === 'MESH_DEFORM') {
    if (m.num('flag') & DYNAMIC) return m.pointer('dyngrid') ? { told: 'the dynamic binding' } : {};
    if (!m.pointer('bindinfluences')) return {};
    return {
      bound: {
        matrix: fromColumns(m.nums('bindmat')), cage: numbers(m, 'bindcagecos').slice(0, m.num('totcagevert') * 3), starts: numbers(m, 'bindoffsets', true).slice(0, m.num('totvert') + 1),
        parts: Float32Array.from(m.many('bindinfluences').flatMap((r) => [r.num('vertex'), r.num('weight')]))
      }
    };
  }
  if (type !== 'SURFACE_DEFORM' || !(m.num('flags') & BOUND)) return {};
  const parts = m.many('verts').flatMap((v) => v.many('binds').flatMap((b) => {
    const [mode, n] = [b.num('mode'), b.num('numverts')];
    const [on, weights] = [numbers(b, 'vert_inds', true), numbers(b, 'vert_weights')];
    if (on.length < n || weights.length < weightsIn(mode, n)) return [];
    return [v.num('vertex_idx'), mode, b.num('normal_dist'), b.num('influence'), n, ...on.slice(0, n), ...weights.slice(0, weightsIn(mode, n))];
  }));
  return { bound: { matrix: fromColumns(m.nums('mat')), counts: [m.num('num_mesh_verts'), m.num('target_verts_num'), m.num('numpoly')], parts: Float32Array.from(parts) } };
}

export function writeBind(w: BlendWriter, m: Rec, bound: unknown): void {
  if (bound instanceof Float32Array) m.set({ bind_coords: w.raw(bound), bind_coords_num: bound.length / 3 });
  if (isCageBind(bound)) {
    const { matrix, cage, starts, parts } = bound;
    const influences = Array.from({ length: parts.length / 2 }, (_, i): Fields => ({ vertex: parts[i * 2], weight: parts[i * 2 + 1] }));
    m.set({ bindmat: columns(matrix), bindcagecos: w.raw(cage), totcagevert: cage.length / 3, bindoffsets: w.raw(Int32Array.from(starts)), totvert: starts.length - 1, bindinfluences: w.data('MDefInfluence', influences) });
  }
  if (!isSurfaceBind(bound)) return;
  const [verts, target, faces] = bound.counts;
  const { parts } = bound;
  const on = new Map<number, Fields[]>();
  for (let i = 0; i < parts.length; ) {
    const [v = 0, mode = 0, along = 0, share = 0, n = 0] = parts.subarray(i, i + 5);
    const end = i + 5 + n + weightsIn(mode, n);
    const all = on.get(v) ?? [];
    all.push({ mode, numverts: n, normal_dist: along, influence: share, vert_inds: w.raw(Int32Array.from(parts.subarray(i + 5, i + 5 + n))), vert_weights: w.raw(parts.slice(i + 5 + n, end)) });
    on.set(v, all);
    i = end;
  }
  const recs = [...on].map(([v, binds]): Fields => ({ vertex_idx: v, numbinds: binds.length, binds: w.data('SDefBind', binds) }));
  m.set({ mat: columns(bound.matrix), num_mesh_verts: verts, target_verts_num: target, numpoly: faces, numverts: recs.length, verts: w.data('SDefVert', recs), flags: m.num('flags') | BOUND });
}
