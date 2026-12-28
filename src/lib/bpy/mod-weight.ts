// The Vertex Weight Edit, Mix and Proximity modifiers: they give the vertices of a group other weights, which what
// comes after them in the stack goes by
import { drawn } from './falloff';
import { toLinear } from './colors';
import { groupNamed } from './influence';
import { at, dot, f32, invert, length, mul, sub, transformPoint, type Vec3 } from './math';
import type { MeshData, VertexGroup } from './mesh';
import { textureShade } from './mod-texture';
import type { EvalContext, Settings } from './modifiers';
import { Image, Obj, Texture, unsupported } from './scene';
import { toHsv } from './shader/color';
import type { Shade } from './texture';
import { TriTree } from './tri-tree';

/** The weight a weight becomes, by falloff_type */
const SHAPES: Record<string, ((t: number) => number) | undefined> = {
  LINEAR: (t) => t,
  SHARP: (t) => t * t,
  SMOOTH: (t) => t * t * (3 - 2 * t),
  ROOT: (t) => Math.sqrt(t),
  ICON_SPHERECURVE: (t) => Math.sqrt(t * (2 - t)),
  STEP: (t) => Number(t >= 0.5)
};

const clamp = (x: number): number => Math.min(1, Math.max(0, x));

function falloff(s: Settings, of: string): (w: number) => number {
  const type = s.str('falloff_type');
  const shape = type === 'CURVE' ? drawn(s.get('map_curve')) : SHAPES[type];
  if (!shape) throw unsupported(`${of}Modifier.falloff_type '${type}'`, 'Use LINEAR, SMOOTH or another falloff_type.');
  return s.bool('invert_falloff') ? (w) => 1 - shape(w) : shape;
}

const hsv = ({ rgb }: Shade, k: number): number => {
  const out = new Float64Array(3);
  toHsv(...rgb, out);
  return at(out, k);
};
/** What of a texture counts, by mask_tex_use_channel */
const CHANNELS: Record<string, ((shade: Shade) => number) | undefined> = {
  RED: ({ rgb }) => rgb[0],
  GREEN: ({ rgb }) => rgb[1],
  BLUE: ({ rgb }) => rgb[2],
  HUE: (shade) => hsv(shade, 0),
  SAT: (shade) => hsv(shade, 1),
  VAL: (shade) => hsv(shade, 2),
  ALPHA: ({ alpha }) => alpha
};
/** How far each vertex goes from its old weight to its new one */
function masked(me: MeshData, s: Settings, o: Obj): (v: number) => number {
  const constant = s.num('mask_constant');
  const shade = textureShade(me, s.with({ texture: s.get('mask_texture'), texture_coords: s.str('mask_tex_mapping'), texture_coords_object: s.get('mask_tex_map_object'), texture_coords_bone: s.str('mask_tex_map_bone'), uv_layer: s.str('mask_tex_uv_layer') }), o);
  if (shade) {
    const channel = CHANNELS[s.str('mask_tex_use_channel')] ?? (({ value }) => value);
    const texture = s.get('mask_texture');
    const image = texture instanceof Texture && texture.type === 'IMAGE' && texture.settings.get('image');
    // An image's colors count as light, their mean as it is in the file
    const light = image instanceof Image && image.colorspace === 'sRGB' ? toLinear : (x: number) => x;
    return (v) => {
      const { rgb: [r, g, b], ...rest } = shade(v);
      return constant * channel({ ...rest, rgb: [light(r), light(g), light(b)] });
    };
  }
  const mask = groupNamed(me.groups, s, 'mask_vertex_group');
  if (!mask) return () => constant;
  const inverted = s.bool('invert_mask_vertex_group');
  return (v) => {
    const w = Math.max(0, at(mask.w, v));
    return constant * (inverted ? 1 - w : w);
  };
}

/** Gives the vertices of a group their new weights; with normalize, the lowest and highest of them and of `others` become 0 and 1 */
function give(group: VertexGroup, weights: Map<number, number>, normalize: boolean, others: number[] = []): void {
  if (normalize) {
    let [low, high] = [Infinity, -Infinity];
    for (const x of [...weights.values(), ...others]) [low, high] = [Math.min(low, x), Math.max(high, x)];
    if (high > low) for (const [v, x] of weights) weights.set(v, (x - low) / (high - low));
  }
  for (const [v, x] of weights) group.w[v] = f32(clamp(x));
}

export function weightEdit(me: MeshData, s: Settings, _: EvalContext, o: Obj): MeshData {
  const group = groupNamed(me.groups, s);
  if (!group) return me;
  const shape = falloff(s, 'VertexWeightEdit');
  const factor = masked(me, s, o);
  const start = s.num('default_weight');
  const adds = s.bool('use_add') && start >= s.num('add_threshold');
  const weights = new Map<number, number>();
  for (let v = 0; v < me.vertCount; v++) {
    const own = at(group.w, v);
    if (own < 0 && !adds) continue;
    const from = own < 0 ? start : own;
    weights.set(v, from + (shape(from) - from) * factor(v));
  }
  // A vertex outside the group counts as 0 in normalizing
  give(group, weights, s.bool('normalize'), weights.size < me.vertCount ? [0] : []);
  if (s.bool('use_remove')) for (const v of weights.keys()) if (at(group.w, v) <= s.num('remove_threshold')) group.w[v] = -1;
  return me;
}

const MIXES: Record<string, (a: number, b: number) => number> = {
  SET: (_, b) => b,
  ADD: (a, b) => a + b,
  SUB: (a, b) => a - b,
  MUL: (a, b) => a * b,
  DIV: (a, b) => (b ? a / b : Number(a > 0)),
  DIF: (a, b) => Math.abs(a - b),
  AVG: (a, b) => (a + b) / 2,
  MIN: Math.min,
  MAX: Math.max
};

export function weightMix(me: MeshData, s: Settings, _: EvalContext, o: Obj): MeshData {
  const a = groupNamed(me.groups, s, 'vertex_group_a');
  if (!a) return me;
  const b = groupNamed(me.groups, s, 'vertex_group_b');
  const mix = MIXES[s.str('mix_mode')] ?? ((x: number) => x);
  const set = s.str('mix_set');
  const factor = masked(me, s, o);
  const read = (group: VertexGroup | undefined, which: 'a' | 'b'): ((v: number) => number) => {
    const missing = s.num(`default_weight_${which}`);
    const inverted = s.bool(`invert_vertex_group_${which}`);
    return (v) => {
      const own = group ? at(group.w, v) : -1;
      const w = own < 0 ? missing : own;
      return inverted ? 1 - w : w;
    };
  };
  const [first, second] = [read(a, 'a'), read(b, 'b')];
  const weights = new Map<number, number>();
  for (let v = 0; v < me.vertCount; v++) {
    const inA = at(a.w, v) >= 0;
    const inB = !!b && at(b.w, v) >= 0;
    if (!(set === 'ALL' || (set === 'A' && inA) || (set === 'B' && inB) || (set === 'OR' && (inA || inB)) || (set === 'AND' && inA && inB))) continue;
    const from = first(v);
    weights.set(v, from + (mix(from, second(v)) - from) * factor(v));
  }
  give(a, weights, s.bool('normalize'));
  return me;
}

export function weightProximity(me: MeshData, s: Settings, ctx: EvalContext, o: Obj): MeshData {
  const group = groupNamed(me.groups, s);
  const target = s.get('target');
  if (!group || !(target instanceof Obj)) return me;
  const shape = falloff(s, 'VertexWeightProximity');
  const factor = masked(me, s, o);
  const [min, max] = [s.num('min_dist'), s.num('max_dist')];
  const distance = s.str('proximity_mode') === 'GEOMETRY' ? toGeometry(me, s, target, ctx, o) : betweenObjects(target, o);
  const weights = new Map<number, number>();
  for (let v = 0; v < me.vertCount; v++) {
    const from = at(group.w, v);
    if (from < 0) continue;
    const d = distance(v);
    const near = max === min ? Number(d >= max) : clamp((d - min) / (max - min));
    weights.set(v, from + (shape(near) - from) * factor(v));
  }
  give(group, weights, s.bool('normalize'));
  return me;
}

/** The distance between the two origins, the same for every vertex */
function betweenObjects(target: Obj, o: Obj): () => number {
  const d = length(sub(transformPoint(target.matrixWorld, [0, 0, 0]), transformPoint(o.matrixWorld, [0, 0, 0])));
  return () => d;
}

/** Each vertex's distance to the nearest of the target's vertices, edges or faces, measured in the target's own space */
function toGeometry(me: MeshData, s: Settings, target: Obj, ctx: EvalContext, o: Obj): (v: number) => number {
  const parts = s.get('proximity_geometry');
  const has = (part: string) => Array.isArray(parts) && parts.some((x) => x === part);
  const other = ctx.ownMeshOf(target);
  if (!other || !(has('VERTEX') || has('EDGE') || has('FACE'))) throw unsupported('VertexWeightProximityModifier.proximity_mode GEOMETRY without a mesh and a part of it to measure to', 'Set target to a mesh object and proximity_geometry to {\'VERTEX\'}, {\'EDGE\'} or {\'FACE\'}, or use proximity_mode OBJECT.');
  const to = mul(invert(target.matrixWorld), o.matrixWorld);
  const points = has('VERTEX') ? Array.from({ length: other.vertCount }, (_, v) => other.vert(v)) : [];
  const lines = has('EDGE') ? Array.from({ length: other.edges.length / 2 }, (_, e) => [other.vert(at(other.edges, e * 2)), other.vert(at(other.edges, e * 2 + 1))] as const) : [];
  const tree = has('FACE') && other.faceCount ? new TriTree(other) : undefined;
  return (v) => {
    const p = transformPoint(to, me.vert(v));
    let best = tree ? tree.nearest(p).far : Infinity;
    for (const q of points) best = Math.min(best, length(sub(p, q)));
    for (const [a, b] of lines) best = Math.min(best, toSegment(p, a, b));
    return best;
  };
}

function toSegment(p: Vec3, a: Vec3, b: Vec3): number {
  const [along, from] = [sub(b, a), sub(p, a)];
  const t = clamp(dot(from, along) / (dot(along, along) || 1));
  return length([from[0] - along[0] * t, from[1] - along[1] * t, from[2] - along[2] * t]);
}
