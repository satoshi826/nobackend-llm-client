// The Data Transfer modifier: takes vertex groups, custom normals, UV maps and colors over from the places of another
// object's mesh that are nearest, as clothes take the weights of a body and low meshes the normals of a round one
import { influence } from './influence';
import { add, at, cross, dot, f32, identity, invert, length, mul, normalize, normalMatrix, scale, sub, transformDir, transformPoint, UP, type Mat4, type Vec3 } from './math';
import type { MeshData, VertexGroup } from './mesh';
import { turned } from './mod-normal-edit';
import type { EvalContext, Settings } from './modifiers';
import { Obj, unsupported } from './scene';
import { TriTree, type Spot } from './tri-tree';

/** The items of the source that one of the mesh takes from, with how much of it each gives; none where nothing is near enough */
type Shares = [item: number, share: number][] | undefined;

/** What of the settings makes the layers of the vertices, the UV maps and the colors, by the names they go by there */
export const LAYERS = { VGROUP_WEIGHTS: 'vgroup', UV: 'uv', COLOR_VERTEX: 'vcol_vert', COLOR_CORNER: 'vcol_loop' } as const;

interface Source {
  me: MeshData;
  tree: TriTree;
  /** Into its space */
  to: Mat4;
  reach: number;
}

export function dataTransfer(me: MeshData, s: Settings, ctx: EvalContext, o: Obj): MeshData {
  const other = s.get('object');
  const from = other instanceof Obj && other !== o ? ctx.ownMeshOf(other) : null;
  if (!from?.vertCount || !(other instanceof Obj)) return me;
  return transferred(me, from, s.bool('use_object_transform') ? mul(invert(other.matrixWorld), o.matrixWorld) : identity(), s);
}

/** The mesh with what the settings say of another; to: into that one's space */
export function transferred(me: MeshData, from: MeshData, to: Mat4, s: Settings): MeshData {
  const src: Source = {
    me: from,
    tree: new TriTree(from),
    to,
    reach: s.bool('use_max_distance') ? s.num('max_distance') : Infinity
  };
  const out = me.copy();
  const share = influence(me.groups, s);
  const mixed = (v: number) => mixer(s, share(v));
  const takes = (what: string, kind: string) => s.bool(`use_${what === 'verts' ? 'vert' : 'loop'}_data`) && asked(s, `data_types_${what}`, kind);
  const [groups, vertexColors] = [takes('verts', 'VGROUP_WEIGHTS'), takes('verts', 'COLOR_VERTEX')];
  if (groups || vertexColors) {
    const shares = toVerts(me, s.str('vert_mapping'), src);
    const [theirs, own] = [from.groups, out.groups].map((all) => all.filter((g) => g.name !== undefined));
    const active = (all: VertexGroup[], id: number) => all.findIndex((g) => g.id === id);
    if (groups && theirs && own) for (const [a, b] of pairs(theirs, own, s, LAYERS.VGROUP_WEIGHTS, active(theirs, from.activeGroup), active(own, out.activeGroup))) {
      shares.forEach((list, v) => {
        if (!list) return;
        const had = at(b.w, v);
        const given = list.reduce((sum, [i, x]) => sum + x * Math.max(0, at(a.w, i)), 0);
        if (had < 0 && s.str('mix_mode') === 'ABOVE_THRESHOLD') return;
        const w = f32(Math.min(1, Math.max(0, mixed(v)(Math.max(0, had), given))));
        if (had >= 0 || (given > 0 && (w > 0 || !s.str('mix_mode').endsWith('THRESHOLD')))) b.w[v] = w;
      });
    }
    if (vertexColors) colors(from, out, s, 'vert', shares, mixed);
  }
  const [normals, uvs, cornerColors] = ['CUSTOM_NORMAL', 'UV', 'COLOR_CORNER'].map((k) => takes('loops', k));
  if (normals || uvs || cornerColors) {
    const shares = toCorners(me, s.str('loop_mapping'), src);
    const mixAt = (l: number) => mixed(at(me.loopVert, l));
    if (normals) {
      const own = me.cornerNormals();
      const given = from.cornerNormals();
      const back = normalMatrix(invert(src.to));
      out.setNormals(own.map((n, l) => {
        const list = shares[l];
        if (!list) return n;
        const sum = list.reduce<Vec3>((total, [i, x]) => add(total, scale(given[i] ?? UP, x)), [0, 0, 0]);
        const to = normalize(transformDir(back, normalize(sum)));
        return mixedNormal(s, n, to, share(at(me.loopVert, l)));
      }));
    }
    if (uvs) for (const [a, b] of pairs(from.uvLayers, out.uvLayers, s, LAYERS.UV, from.activeUv, out.activeUv)) {
      shares.forEach((list, l) => {
        if (list) for (const k of [0, 1]) b.uv[2 * l + k] = mixAt(l)(at(b.uv, 2 * l + k), list.reduce((sum, [i, x]) => sum + x * at(a.uv, 2 * i + k), 0));
      });
    }
    if (cornerColors) colors(from, out, s, 'loop', shares, mixAt);
  }
  return out;
}

const asked = (s: Settings, setting: string, kind: string): boolean => {
  const all = s.get(setting);
  return Array.isArray(all) && all.includes(kind);
};

function colors(from: MeshData, out: MeshData, s: Settings, what: 'vert' | 'loop', shares: Shares[], mix: (i: number) => Mix): void {
  const domain = what === 'vert' ? 'POINT' : 'CORNER';
  const of = (m: MeshData) => m.colors.filter((c) => c.domain === domain);
  const active = (m: MeshData) => of(m).findIndex((c) => c === m.colors[m.activeColor]);
  for (const [x, y] of pairs(of(from), of(out), s, what === 'vert' ? LAYERS.COLOR_VERTEX : LAYERS.COLOR_CORNER, active(from), active(out))) {
    shares.forEach((list, i) => {
      if (list) for (let k = 0; k < 4; k++) y.v[4 * i + k] = mix(i)(at(y.v, 4 * i + k), list.reduce((sum, [j, w]) => sum + w * at(x.v, 4 * j + k), 0));
    });
  }
}

/** Which layer goes into which: all or the active one, into those of the same name, of the same place in the list, or the active one */
function pairs<T extends { name?: string }>(from: T[], to: T[], s: Settings, kind: string, active: number, mine: number): [T, T][] {
  const [which, where] = [s.get(`layers_${kind}_select_src`), s.get(`layers_${kind}_select_dst`)];
  if (which === 'BONE_SELECT' || which === 'BONE_DEFORM') throw unsupported(`Data Transfer of the groups of some bones (${which})`, "Use 'ALL', or the name of one group.");
  const one = which === 'ACTIVE' ? active : which;
  return (typeof one === 'number' ? from.slice(Math.max(0, one), one + 1) : from).flatMap((a): [T, T][] => {
    const b = where === 'NAME' ? to.find((x) => x.name === a.name) : to[where === 'ACTIVE' ? mine : typeof where === 'number' ? where : from.indexOf(a)];
    return b ? [[a, b]] : [];
  });
}

// Mixing --------------------------------------------------------------------------------------------------------

type Mix = (own: number, given: number) => number;
function mixer(s: Settings, share: number): Mix {
  const mode = s.str('mix_mode');
  // For these the factor is the threshold of what was there
  if (mode === 'ABOVE_THRESHOLD') return (own, given) => (own >= s.num('mix_factor') ? own + (given - own) * share : own);
  if (mode === 'BELOW_THRESHOLD') return (own, given) => (own < s.num('mix_factor') ? own + (given - own) * share : own);
  const factor = s.num('mix_factor') * share;
  const to = blend(mode);
  return (own, given) => own + (to(own, given) - own) * factor;
}
const blend = (mode: string): Mix => (own, given) => ({ MIX: (own + given) / 2, ADD: own + given, SUB: own - given, MUL: own * given })[mode] ?? given;
/** The cosine above which two normals are nearly alike */
const ALIKE = 0.9999;
function mixedNormal(s: Settings, own: Vec3, given: Vec3, share: number): Vec3 {
  const to = blend(s.str('mix_mode'));
  const full = normalize([to(own[0], given[0]), to(own[1], given[1]), to(own[2], given[2])]);
  const t = s.num('mix_factor') * share;
  const along = Math.min(1, Math.max(-1, dot(own, full)));
  // Nearly alike, Blender goes farther toward it than the factor says
  return turned(own, full, Math.acos(along), along > ALIKE ? Math.sqrt(Math.max(0, t)) : t);
}

// Where each item takes from ------------------------------------------------------------------------------------

const least = <T>(items: Iterable<T>, of: (x: T) => number): T | undefined => {
  let [best, low]: [T | undefined, number] = [undefined, Infinity];
  for (const x of items) {
    const v = of(x);
    if (v < low) [best, low] = [x, v];
  }
  return best;
};
const every = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

function toVerts(me: MeshData, mapping: string, src: Source): Shares[] {
  const { me: from, tree, to, reach } = src;
  const normals = mapping === 'POLYINTERP_VNORPROJ' ? me.vertexNormals() : [];
  return every(me.vertCount).map((v): Shares => {
    if (mapping === 'TOPOLOGY') return me.vertCount === from.vertCount ? [[v, 1]] : undefined;
    const p = transformPoint(to, me.vert(v));
    if (mapping === 'NEAREST') return nearestVertex(src, p);
    if (mapping === 'EDGE_NEAREST' || mapping === 'EDGEINTERP_NEAREST') return onEdge(src, p, mapping === 'EDGE_NEAREST');
    const on = mapping === 'POLYINTERP_VNORPROJ' ? projected(src, p, normalize(transformDir(to, normals[v] ?? UP))) : tree.nearest(p, reach);
    if (on.tri < 0 || on.far > reach) return undefined;
    const corners = cornersOf(from, at(tree.faceOf, on.tri));
    if (mapping === 'POLY_NEAREST') return nearestOf(from, corners, tree.point(on.tri, on.parts)).map(([l, x]) => [at(from.loopVert, l), x]);
    return within(from, corners, tree.point(on.tri, on.parts)).map(([l, x]) => [at(from.loopVert, l), x]);
  });
}

function toCorners(me: MeshData, mapping: string, src: Source): Shares[] {
  const { me: from, tree, to, reach } = src;
  const normals = me.cornerNormals();
  const faces = me.faceNormals();
  const faceOf = me.loopFaces();
  const turn = (n: Vec3 | undefined) => normalize(transformDir(to, n ?? UP));
  const around = new Map<number, number[]>();
  const [theirs, theirFaces, theirFaceOf] = [from.cornerNormals(), from.faceNormals(), from.loopFaces()];
  from.loopVert.forEach((v, l) => around.set(v, [...(around.get(v) ?? []), l]));
  /** Of the faces that meet where the nearest place is, the last */
  const lastFace = ({ tri, parts }: Spot): number => {
    const verts = parts.flatMap((x, i) => (x > 1e-6 ? [at(from.loopVert, at(tree.loops, 3 * tri + i))] : []));
    const faces = verts.map((v) => (around.get(v) ?? []).map((k) => at(theirFaceOf, k)));
    return Math.max(...(faces[0] ?? []).filter((f) => faces.every((some) => some.includes(f))));
  };
  return every(me.loopCount).map((l): Shares => {
    if (mapping === 'TOPOLOGY') return me.loopCount === from.loopCount ? [[l, 1]] : undefined;
    const p = transformPoint(to, me.vert(at(me.loopVert, l)));
    if (mapping === 'NEAREST_NORMAL' || mapping === 'NEAREST_POLYNOR') {
      const v = nearestVertex(src, p)?.[0]?.[0];
      const byFace = mapping === 'NEAREST_POLYNOR';
      const [n, facing] = [turn(normals[l]), turn(faces[at(faceOf, l)])];
      // Corners of a smooth surface have one normal: then their faces' count
      const unlike = (k: number) => -dot(facing, theirFaces[at(theirFaceOf, k)] ?? UP);
      const all = around.get(v ?? -1) ?? [];
      const nearest = byFace ? 0 : Math.min(...all.map((k) => -dot(n, theirs[k] ?? UP)));
      const best = least(byFace ? all : all.filter((k) => -dot(n, theirs[k] ?? UP) < nearest + 1e-6), unlike);
      return best === undefined ? undefined : [[best, 1]];
    }
    const on = mapping === 'POLYINTERP_LNORPROJ' ? projected(src, p, turn(normals[l])) : tree.nearest(p, reach);
    if (on.tri < 0 || on.far > reach) return undefined;
    const corners = cornersOf(from, mapping === 'POLYINTERP_LNORPROJ' ? at(tree.faceOf, on.tri) : lastFace(on));
    return mapping === 'NEAREST_POLY' ? nearestOf(from, corners, tree.point(on.tri, on.parts)) : within(from, corners, tree.point(on.tri, on.parts));
  });
}

const cornersOf = (me: MeshData, f: number): number[] => every(at(me.loopTotal, f)).map((i) => at(me.loopStart, f) + i);
const away = (a: Vec3, b: Vec3): number => length(sub(a, b));

function nearestVertex({ me, reach }: Source, p: Vec3): Shares {
  const v = least(every(me.vertCount), (i) => away(me.vert(i), p));
  return v === undefined || away(me.vert(v), p) > reach ? undefined : [[v, 1]];
}
function nearestOf(me: MeshData, corners: number[], p: Vec3): [number, number][] {
  const l = least(corners, (i) => away(me.vert(at(me.loopVert, i)), p));
  return l === undefined ? [] : [[l, 1]];
}

function onEdge({ me, reach }: Source, p: Vec3, whole: boolean): Shares {
  const spots = every(me.edges.length / 2).map((e) => {
    const [a, b] = [at(me.edges, 2 * e), at(me.edges, 2 * e + 1)];
    const [x, way] = [me.vert(a), sub(me.vert(b), me.vert(a))];
    const t = Math.min(1, Math.max(0, dot(sub(p, x), way) / (dot(way, way) || 1)));
    return { a, b, t, far: away(add(x, scale(way, t)), p) };
  });
  const near = least(spots, (e) => e.far);
  if (!near || near.far > reach) return undefined;
  const { a, b, t } = near;
  if (whole) return [[away(me.vert(a), p) <= away(me.vert(b), p) ? a : b, 1]];
  return [[a, 1 - t], [b, t]];
}

/** Where the line through a point along its normal meets the surface, ahead or behind, whichever is nearer; the nearest place where it does not */
function projected({ tree, reach }: Source, p: Vec3, way: Vec3): Spot {
  const [ahead, behind] = [tree.ahead(p, way, Infinity), tree.ahead(p, scale(way, -1), Infinity)];
  const back = behind.tri >= 0 && (ahead.tri < 0 || behind.far < ahead.far);
  const { tri, far } = back ? behind : ahead;
  if (tri < 0) return tree.nearest(p, reach);
  const parts: Vec3 = [0, 0, 0];
  tree.nearestOn(tri, add(p, scale(way, back ? -far : far)), parts);
  return { tri, far, parts };
}

/** How much of a place in a face is each corner's: mean value coordinates (Floater 2003) */
function within(me: MeshData, corners: number[], p: Vec3): [number, number][] {
  const legs = corners.map((l) => sub(me.vert(at(me.loopVert, l)), p));
  const far = legs.map(length);
  const near = far.findIndex((d) => d < 1e-7);
  if (near >= 0) return [[at(corners, near), 1]];
  const n = corners.length;
  // The tangent of half the angle each side is seen at
  const halves = legs.map((a, i) => {
    const b = legs[(i + 1) % n] ?? a;
    const [long, along] = [length(cross(a, b)), dot(a, b)];
    return { t: long / (at(far, i) * at(far, (i + 1) % n) + along), flat: long < 1e-9 * at(far, i) * at(far, (i + 1) % n) && along < 0 };
  });
  const side = halves.findIndex((h) => h.flat);
  if (side >= 0) {
    const [a, b] = [at(far, side), at(far, (side + 1) % n)];
    return [[at(corners, side), b / (a + b)], [at(corners, (side + 1) % n), a / (a + b)]];
  }
  const w = corners.map((_, i) => ((halves[(i + n - 1) % n]?.t ?? 0) + (halves[i]?.t ?? 0)) / at(far, i));
  const sum = w.reduce((x, y) => x + y, 0);
  return corners.map((l, i) => [l, at(w, i) / sum]);
}
