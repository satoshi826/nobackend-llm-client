// The textures that repeat a pattern
import { dot, length, sub, transformPoint, type Vec3 } from '../math';
import { unsupported } from '../scene';
import type { NodeCall, NodeFn } from './node';
import { chance, meanNoise } from './noise';
import { filled, type Column, type Columns } from './points';

const grey = (v: Column): ReturnType<NodeFn> => ({ Fac: v, Color: [v, v, v] });
function each(n: number, f: (i: number) => number): Column {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = f(i);
  return out;
}
/** One color or the other, or between them: how much of the second */
const blend = (a: Columns, b: Columns, much: Column): Columns => {
  const mix = (x: Column, y: Column): Column => each(much.length, (i) => (x[i] ?? 0) + (much[i] ?? 0) * ((y[i] ?? 0) - (x[i] ?? 0)));
  return [mix(a[0], b[0]), mix(a[1], b[1]), mix(a[2], b[2])];
};

/** The place made larger, and moved by so little that a face right on the border of two squares lies in one of them. In 32 bits as Blender's is, which decides what side of the border it falls on */
function nudged(c: NodeCall): Columns {
  const [x, y, z] = c.place();
  const scale = c.number('Scale');
  const [little, less] = [Math.fround(1e-6), Math.fround(0.999999)];
  const axis = (col: Column): Column => each(c.n, (i) => Math.fround(Math.fround((col[i] ?? 0) * (scale[i] ?? 0)) + little) * less);
  return [axis(x), axis(y), axis(z)];
}

function checker(c: NodeCall): ReturnType<NodeFn> {
  const [x, y, z] = nudged(c);
  const fac = each(c.n, (i) => (Math.floor(x[i] ?? 0) ^ Math.floor(y[i] ?? 0) ^ Math.floor(z[i] ?? 0)) & 1);
  return { Fac: fac, Color: () => blend(c.vector('Color2'), c.vector('Color1'), fac) };
}

const GRADIENTS: Record<string, ((x: number, y: number, z: number) => number) | undefined> = {
  LINEAR: (x) => x,
  QUADRATIC: (x) => Math.max(0, x) ** 2,
  EASING(x) {
    const t = Math.min(1, Math.max(0, x));
    return t * t * (3 - 2 * t);
  },
  DIAGONAL: (x, y) => (x + y) / 2,
  RADIAL: (x, y) => Math.atan2(y, x) / (2 * Math.PI) + 0.5,
  SPHERICAL: (x, y, z) => 1 - Math.sqrt(x * x + y * y + z * z),
  QUADRATIC_SPHERE: (x, y, z) => Math.max(0, 1 - Math.sqrt(x * x + y * y + z * z)) ** 2
};
function gradient(c: NodeCall): ReturnType<NodeFn> {
  const [x, y, z] = c.place();
  const f = GRADIENTS[String(c.node.props.get('gradient_type'))] ?? ((v) => v);
  return grey(each(c.n, (i) => Math.min(1, Math.max(0, f(x[i] ?? 0, y[i] ?? 0, z[i] ?? 0)))));
}

const TURN = 2 * Math.PI;
const PROFILES: Record<string, ((angle: number) => number) | undefined> = {
  SIN: (a) => 0.5 - 0.5 * Math.cos(a),
  SAW: (a) => a / TURN - Math.floor(a / TURN),
  TRI: (a) => 2 * Math.abs(a / TURN - Math.floor(a / TURN + 0.5))
};
function wave(c: NodeCall): ReturnType<NodeFn> {
  const { props } = c.node;
  const [x, y, z] = nudged(c);
  const rings = props.get('wave_type') === 'RINGS';
  const way = String(props.get(rings ? 'rings_direction' : 'bands_direction'));
  const [ax, ay, az] = rings ? [way !== 'X', way !== 'Y', way !== 'Z'].map(Number) : way === 'DIAGONAL' ? [0.5, 0.5, 0.5] : [way === 'X', way === 'Y', way === 'Z'].map(Number);
  const profile = PROFILES[String(props.get('wave_profile'))] ?? Math.sin;
  const [phase, distortion] = [c.number('Phase Offset'), c.number('Distortion')];
  const bent = distortion.some((d) => d !== 0) ? waveNoise(c, [x, y, z]) : undefined;
  return grey(
    each(c.n, (i) => {
      const [px, py, pz] = [(x[i] ?? 0) * (ax ?? 0), (y[i] ?? 0) * (ay ?? 0), (z[i] ?? 0) * (az ?? 0)];
      const far = rings ? Math.sqrt(px * px + py * py + pz * pz) : px + py + pz;
      return profile(20 * far + (phase[i] ?? 0) + (bent ? (distortion[i] ?? 0) * (2 * (bent[i] ?? 0) - 1) : 0));
    })
  );
}
function waveNoise(c: NodeCall, place: Columns): Column {
  const scale = c.number('Detail Scale');
  return meanNoise(
    place.map((col) => each(c.n, (i) => (col[i] ?? 0) * (scale[i] ?? 0))),
    { detail: c.number('Detail'), roughness: c.number('Detail Roughness').map((r) => Math.max(0, r)), lacunarity: filled(c.n, 2) }
  );
}

const toSide = (from: number, size: number): number => Math.min(from, size - from);
function brick(c: NodeCall): ReturnType<NodeFn> {
  const { props } = c.node;
  const [x, y] = c.place();
  const [scale, mortar, soft, bias, wide, high] = [c.number('Scale'), c.number('Mortar Size'), c.number('Mortar Smooth'), c.number('Bias'), c.number('Brick Width'), c.number('Row Height')];
  const [offset, offsetRows, squash, squashRows] = ['offset', 'offset_frequency', 'squash', 'squash_frequency'].map((k) => Number(props.get(k)));
  const [tint, fac] = [new Float32Array(c.n), new Float32Array(c.n)];
  for (let i = 0; i < c.n; i++) {
    const [px, py, h] = [(x[i] ?? 0) * (scale[i] ?? 0), (y[i] ?? 0) * (scale[i] ?? 0), high[i] ?? 0];
    const row = Math.floor(py / h);
    const w = (wide[i] ?? 0) * (squashRows && row % squashRows === 0 ? (squash ?? 1) : 1);
    const along = px + (offsetRows && row % offsetRows === 0 ? w * (offset ?? 0) : 0);
    const n = Math.floor(along / w);
    // Bricks of no width have no sides, and rows of no height are all mortar
    const edge = Math.min(w ? toSide(along - n * w, w) : Infinity, h ? toSide(py - row * h, h) : 0);
    tint[i] = Math.min(1, Math.max(0, chance(n, row) + (bias[i] ?? 0)));
    const m = mortar[i] ?? 0;
    if (edge >= m) continue;
    const t = soft[i] ? Math.min(1, Math.max(0, (1 - edge / m) / (soft[i] ?? 1))) : 1;
    fac[i] = t * t * (3 - 2 * t);
  }
  return { Fac: fac, Color: () => blend(blend(c.vector('Color1'), c.vector('Color2'), tint), c.vector('Mortar'), fac) };
}

/** What each step of the Magic Texture's depth puts in the place of one of its three numbers: which, the wave and its sign, and the signs of the three in it */
export const MAGIC = [
  [1, Math.cos, -1, 1, -1, 1],
  [0, Math.cos, 1, 1, -1, -1],
  [2, Math.sin, -1, 1, 1, 1],
  [0, Math.cos, -1, 1, -1, 1],
  [1, Math.sin, 1, 1, -1, -1],
  [1, Math.cos, -1, 1, -1, -1],
  [0, Math.cos, 1, 1, 1, 1],
  [2, Math.sin, 1, 1, 1, -1],
  [0, Math.cos, -1, 1, 1, -1],
  [1, Math.sin, -1, 1, -1, 1]
] as const;
function magic(c: NodeCall): ReturnType<NodeFn> {
  const [x, y, z] = c.place();
  const [scale, distortion] = [c.number('Scale'), c.number('Distortion')];
  const depth = Number(c.node.props.get('turbulence_depth'));
  const first = (wave: (a: number) => number, sy: number, sz: number): Column => each(c.n, (i) => wave(((x[i] ?? 0) + (y[i] ?? 0) * sy + (z[i] ?? 0) * sz) * 5 * (scale[i] ?? 0)) * (depth ? (distortion[i] ?? 0) : 1));
  const v: Columns = [first(Math.sin, 1, 1), first(Math.cos, -1, 1), first((a) => -Math.cos(a), 1, -1)];
  const [a, b, d] = v;
  for (const [into, wave, sign, sa, sb, sd] of MAGIC.slice(0, depth)) {
    const out = v[into];
    for (let i = 0; i < c.n; i++) out[i] = sign * wave((a[i] ?? 0) * sa + (b[i] ?? 0) * sb + (d[i] ?? 0) * sd) * (distortion[i] ?? 0);
  }
  const color = (col: Column): Column => each(c.n, (i) => 0.5 - (col[i] ?? 0) / (2 * (distortion[i] ?? 0) || 1));
  const [red, green, blue] = [color(a), color(b), color(d)];
  return { Color: [red, green, blue], Fac: () => each(c.n, (i) => ((red[i] ?? 0) + (green[i] ?? 0) + (blue[i] ?? 0)) / 3) };
}

/** The edges of the triangles the mesh is cut into, half the Size to each side of them */
function wireframe(c: NodeCall): ReturnType<NodeFn> {
  if (c.node.props.get('use_pixel_size') === true) throw unsupported('Baking a Wireframe node with use_pixel_size', "Turn it off and give the Size in the scene's units.");
  const { points } = c;
  const { on } = points;
  const size = c.number('Size');
  const places = on.places();
  const corner = (t: number, k: number): Vec3 => {
    const l = (on.corners[t * 3 + k] ?? 0) * 3;
    return transformPoint(on.world, [places[l] ?? 0, places[l + 1] ?? 0, places[l + 2] ?? 0]);
  };
  // How far each corner of each triangle is from the side across from it
  const heights = new Float32Array(on.corners.length);
  for (let t = 0; t < heights.length / 3; t++) {
    for (let k = 0; k < 3; k++) {
      const from = corner(t, (k + 1) % 3);
      const side = sub(corner(t, (k + 2) % 3), from);
      const way = sub(corner(t, k), from);
      const along = dot(way, side) / (length(side) || 1);
      heights[t * 3 + k] = Math.sqrt(Math.max(0, dot(way, way) - along * along));
    }
  }
  return {
    Fac: each(c.n, (i) => {
      const t = (points.tri[i] ?? 0) * 3;
      const b = points.b[i] ?? 0;
      const d = points.c[i] ?? 0;
      return Number(Math.min((1 - b - d) * (heights[t] ?? 0), b * (heights[t + 1] ?? 0), d * (heights[t + 2] ?? 0)) < (size[i] ?? 0) / 2);
    })
  };
}

export const PATTERN_NODES: Record<string, NodeFn> = {
  ShaderNodeTexChecker: checker,
  ShaderNodeTexGradient: gradient,
  ShaderNodeTexWave: wave,
  ShaderNodeTexBrick: brick,
  ShaderNodeTexMagic: magic,
  ShaderNodeWireframe: wireframe
};
