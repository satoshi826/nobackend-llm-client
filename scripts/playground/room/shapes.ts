// The shapes the room is made of. Metres, y up. Every geometry has positions, normals and uvs, the uvs in metres
// divided by what one repeat of the picture covers, so that wood has one grain size wherever it is.
import { BoxGeometry, BufferAttribute, BufferGeometry, CatmullRomCurve3, Float32BufferAttribute, TubeGeometry, Vector3 } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, noise, seeded, type Triple } from '../numbers.ts';

const numbers = (geometry: BufferGeometry, name: string): BufferAttribute => {
  const attribute = geometry.getAttribute(name);
  if (!(attribute instanceof BufferAttribute)) throw new Error(`The geometry has no ${name}`);
  return attribute;
};

type Axis = 0 | 1 | 2;
interface Grain {
  /** The axis the picture's v (the wood's grain) runs along */
  along?: Axis;
  /** What one repeat of the picture covers, in metres */
  covers?: number;
  /** Where in the picture it starts: two boards with other numbers show other wood */
  from?: [number, number];
}

/** Lays a picture onto a shape by the way each triangle faces, without stretching it. The shape comes back without an index. */
export function laid(shape: BufferGeometry, { along = 1, covers = 1, from = [0, 0] }: Grain = {}): BufferGeometry {
  const geometry = shape.index ? shape.toNonIndexed() : shape;
  const position = numbers(geometry, 'position');
  const uv = new Float32Array(position.count * 2);
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
  for (let i = 0; i < position.count; i += 3) {
    a.fromBufferAttribute(position, i);
    const face = b.fromBufferAttribute(position, i + 1).sub(a).cross(c.fromBufferAttribute(position, i + 2).sub(a)).toArray().map(Math.abs);
    const facing = face.indexOf(Math.max(...face));
    // The end of a board shows its grain across
    const v = facing === along ? (along + 1) % 3 : along;
    const u = 3 - facing - v;
    for (let k = i; k < i + 3; k++) {
      uv[k * 2] = position.getComponent(k, u) / covers + from[0];
      uv[k * 2 + 1] = position.getComponent(k, v) / covers + from[1];
    }
  }
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  return geometry;
}

export interface BoxOptions extends Grain {
  /** The radius of its edges */
  round?: number;
  /** Cuts across each rounded edge */
  cuts?: number;
}

/** A box with rounded edges around the origin */
export function box([w, h, d]: Triple, { round = 0.004, cuts = 1, ...grain }: BoxOptions = {}): BufferGeometry {
  const r = Math.min(round, w / 2, h / 2, d / 2);
  if (r <= 0) return laid(new BoxGeometry(w, h, d), grain);
  const n = cuts * 2 + 1;
  const geometry = new BoxGeometry(1, 1, 1, n, n, n);
  const [position, normal] = [numbers(geometry, 'position'), numbers(geometry, 'normal')];
  const inner = [w / 2 - r, h / 2 - r, d / 2 - r];
  for (let i = 0; i < position.count; i++) {
    // A vertex's step on its face, of n: the outer cuts lie on the rounded edge, the flat of the face between them
    const at = [0, 1, 2].map((k) => {
      const s = position.getComponent(i, k);
      return Math.abs(s) > 0.4999 ? Math.sign(s) * (cuts + 0.5) : Math.round(s * n * 2) / 2;
    });
    // The way it faces: straight on the flat, turning over the cuts
    const way = at.map((s) => Math.sign(s) * Math.max(0, Math.abs(s) - 0.5));
    const facing = [0, 1, 2].find((k) => Math.abs(normal.getComponent(i, k)) > 0.5) ?? 0;
    const turn = way.map((s, k) => (k === facing ? 1 : Math.tan((Math.abs(s) / cuts) * (Math.PI / 4)) * Math.sign(s)));
    turn[facing] = Math.sign(at[facing] ?? 1);
    const length = Math.hypot(...turn);
    const out = turn.map((t) => t / length);
    for (let k = 0; k < 3; k++) {
      const side = Math.sign(at[k] ?? 0);
      position.setComponent(i, k, side * (inner[k] ?? 0) + (out[k] ?? 0) * r);
      normal.setComponent(i, k, out[k] ?? 0);
    }
  }
  return laid(geometry, grain);
}

/** A shape of flat faces, each given by its corners counter-clockwise as its front is seen */
export function faces(list: Triple[][]): BufferGeometry {
  const corners = list.flatMap((face) => face.slice(2).flatMap((corner, i) => [face[0], face[i + 1], corner].flatMap((point) => point ?? [0, 0, 0])));
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(corners, 3));
  geometry.computeVertexNormals();
  return geometry;
}

/** The box between two corners */
export function between(from: Triple, to: Triple, options: BoxOptions = {}): BufferGeometry {
  const size: Triple = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  return box(size, options).translate(from[0] + size[0] / 2, from[1] + size[1] / 2, from[2] + size[2] / 2);
}

/**
 * A shape turned round the y axis from its outline, [radius, height] from point to point: going up on the outside
 * (and down on the inside, for a vessel with a thickness) its fronts face out. Corners sharper than 35° stay sharp.
 */
export function turned(outline: [number, number][], around = 48, covers = 0.3): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const facing = outline.slice(1).map(([r, y], i) => {
    const [r0, y0] = outline[i] ?? [0, 0];
    const length = Math.hypot(r - r0, y - y0) || 1;
    return [(y - y0) / length, (r0 - r) / length];
  });
  const joined = (i: number, own: number): [number, number] => {
    const [a, b] = [facing[own] ?? [1, 0], facing[own === i ? i - 1 : i] ?? facing[own] ?? [1, 0]];
    const [ax = 1, ay = 0] = a;
    const [bx = 1, by = 0] = b;
    if (ax * bx + ay * by < Math.cos((35 * Math.PI) / 180)) return [ax, ay];
    const length = Math.hypot(ax + bx, ay + by);
    return [(ax + bx) / length, (ay + by) / length];
  };
  let run = 0;
  for (let i = 0; i + 1 < outline.length; i++) {
    const [[r0, y0], [r1, y1]] = [outline[i] ?? [0, 0], outline[i + 1] ?? [0, 0]];
    const [n0, n1] = [joined(i, i), joined(i + 1, i)];
    const length = Math.hypot(r1 - r0, y1 - y0);
    const start = positions.length / 3;
    for (let k = 0; k <= around; k++) {
      const angle = (k / around) * Math.PI * 2;
      const [s, c] = [Math.sin(angle), Math.cos(angle)];
      positions.push(r0 * s, y0, r0 * c, r1 * s, y1, r1 * c);
      normals.push(n0[0] * s, n0[1], n0[0] * c, n1[0] * s, n1[1], n1[0] * c);
      const u = ((k / around) * Math.PI * 2 * Math.max(r0, r1)) / covers;
      uvs.push(u, run / covers, u, (run + length) / covers);
    }
    run += length;
    for (let k = 0; k < around; k++) {
      const [a, b, c, d] = [start + k * 2, start + k * 2 + 1, start + k * 2 + 2, start + k * 2 + 3];
      if (r0 > 0) index.push(a, c, b);
      if (r1 > 0) index.push(c, d, b);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  return geometry.toNonIndexed();
}

/** Points on a smooth line through [radius, height] points, for `turned` */
export function curved(points: [number, number][], steps = 24): [number, number][] {
  const curve = new CatmullRomCurve3(points.map(([r, y]) => new Vector3(r, y, 0)), false, 'centripetal');
  return Array.from({ length: steps + 1 }, (_, i) => {
    const point = curve.getPoint(i / steps);
    return [Math.max(0, point.x), point.y];
  });
}

/** A rod along a smooth line through points */
export function rod(points: Triple[], radius: number, steps = 24, around = 10): BufferGeometry {
  const curve = new CatmullRomCurve3(points.map((point) => new Vector3(...point)), false, 'centripetal');
  return new TubeGeometry(curve, steps, radius, around, false).toNonIndexed();
}

interface CushionOptions {
  /** 2 is an ellipsoid; the higher, the more it is a box with soft edges */
  square?: number;
  /** How deep its folds are, in metres */
  folds?: number;
  seed?: number;
  covers?: number;
  /** Cuts along its longer sides */
  cuts?: number;
}

/** A cushion around the origin: a soft box, a little uneven */
export function cushion([w, h, d]: Triple, { square = 5, folds = 0.006, seed = 1, covers = 0.25, cuts = 14 }: CushionOptions = {}): BufferGeometry {
  const longest = Math.max(w, d);
  const cutsOf = (side: number): number => Math.max(5, Math.round((side / longest) * cuts));
  const raw = new BoxGeometry(2, 2, 2, cutsOf(w), Math.max(5, Math.round(cuts / 2)), cutsOf(d));
  raw.deleteAttribute('uv');
  raw.deleteAttribute('normal');
  const geometry = mergeVertices(raw);
  const position = numbers(geometry, 'position');
  const uneven = noise(seed, 16);
  for (let i = 0; i < position.count; i++) {
    // Closer together where it bends: at the edges
    const [x, y, z] = [0, 1, 2].map((k) => Math.sin((position.getComponent(i, k) * Math.PI) / 2) * 0.55 + position.getComponent(i, k) * 0.45);
    const [px = 0, py = 0, pz = 0] = [x, y, z];
    const reach = (Math.abs(px) ** square + Math.abs(py) ** square + Math.abs(pz) ** square) ** (1 / square) || 1;
    const [sx, sy, sz] = [px / reach, py / reach, pz / reach];
    const wave = (uneven(sx * 3 + 8, sz * 3 + sy * 2 + 8) - 0.5) * 2 + (uneven(sx * 7 + 5, sz * 7 - sy * 3 + 3) - 0.5) * 0.6;
    position.setXYZ(i, (sx * w) / 2 + wave * folds * sx, (sy * h) / 2 + wave * folds * Math.sign(sy) * (1 - Math.abs(sx * sz)), (sz * d) / 2 + wave * folds * sz);
  }
  geometry.computeVertexNormals();
  return laid(geometry, { covers });
}

/** A pillow standing on its side: square, thick in the middle, its corners drawn out; it faces z */
export function pillow(side: number, thick: number, seed: number): BufferGeometry {
  const cuts = 14;
  const raw = new BoxGeometry(2, 2, 2, cuts, cuts, 2);
  raw.deleteAttribute('uv');
  raw.deleteAttribute('normal');
  const geometry = mergeVertices(raw);
  const position = numbers(geometry, 'position');
  const uneven = noise(seed, 16);
  for (let i = 0; i < position.count; i++) {
    const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
    const full = Math.sqrt(Math.max(0, (1 - x ** 4) * (1 - y ** 4)));
    // The seams between the corners are drawn in by the filling
    const drawn = 1 - 0.09 * (1 - Math.max(Math.abs(x), Math.abs(y)) ** 2 * Math.min(Math.abs(x), Math.abs(y)) ** 2) * Math.max(Math.abs(x), Math.abs(y)) ** 6;
    const wave = (uneven(x * 2.6 + 6, y * 2.6 + 6) - 0.5) * 0.35 + (uneven(x * 6 + 7, y * 6 + 2) - 0.5) * 0.13;
    position.setXYZ(i, ((x * side) / 2) * drawn, ((y * side) / 2) * drawn, z * (thick / 2) * (full * (1 + wave) + 0.03));
  }
  geometry.computeVertexNormals();
  return laid(geometry, { covers: 0.25 });
}

/** A surface from a grid of points: u and v from 0 to 1 */
export function sheet(at: (u: number, v: number) => Triple, across: number, along: number, covers: [number, number] = [1, 1]): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  for (let j = 0; j <= along; j++)
    for (let i = 0; i <= across; i++) {
      positions.push(...at(i / across, j / along));
      uvs.push((i / across) * covers[0], (j / along) * covers[1]);
      if (i === across || j === along) continue;
      const a = j * (across + 1) + i;
      index.push(a, a + 1, a + across + 1, a + 1, a + across + 2, a + across + 1);
    }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry.toNonIndexed();
}

/** A leaf from its foot at the origin along +z, its face up: bent down along its length and folded a little at the middle */
export function leaf(length: number, width: number, { bend = 0.5, fold = 0.25, wave = 0, across = 4, along = 8, seed = 1 } = {}): BufferGeometry {
  const random = seeded(seed);
  const [phase, lean] = [random(0, 6), random(-0.15, 0.15)];
  return sheet(
    (u, v) => {
      const side = 1 - u * 2;
      const half = (width / 2) * Math.sin(Math.PI * clamp(v * 0.93 + 0.05) ** 0.8) ** 0.75 * (1 - 0.35 * v);
      const angle = bend * v;
      const [y, z] = [-length * v * Math.sin(angle) * 0.7, length * v * Math.cos(angle * 0.8)];
      return [side * half + lean * v * v * length, y + Math.abs(side) * half * fold + wave * half * Math.sin(v * 14 + phase) * Math.abs(side), z];
    },
    across,
    along
  );
}

/** Gives every vertex of a shape one colour (linear), which multiplies its material's */
export function dyed(geometry: BufferGeometry, colour: Triple): BufferGeometry {
  const { count } = numbers(geometry, 'position');
  const data = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) data.set(colour, i * 3);
  geometry.setAttribute('color', new Float32BufferAttribute(data, 3));
  return geometry;
}

