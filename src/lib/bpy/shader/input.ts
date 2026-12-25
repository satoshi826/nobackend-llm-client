// The nodes that say what is at a point: where it is, its UVs, colors and images, and the normals that bend it
import { attributesOf, SIZES } from '../attributes';
import { toLinear } from '../colors';
import { pixelsOf } from '../image-file';
import { add, at, cross, dot, length, normalize, normalMatrix, scale, sub, transformDir, transformPoint, type Vec3 } from '../math';
import { Image, unsupported, type ShaderNode } from '../scene';
import { facing, normalOf } from './bsdf';
import type { NodeCall, NodeFn } from './node';
import { columns, filled, grouping, vecAt, type Column, type Columns, type Points, type Surface } from './points';
import { tangents } from './tangent';

/** Always the same number between 0 and 1 for a text */
function chance(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 2 ** 32;
}

/** A name a node's setting has: none is '' */
const named = (node: ShaderNode, setting: string): string => {
  const v = node.props.get(setting);
  return typeof v === 'string' ? v : '';
};
/** The UVs a node names, or those renders show */
export function uvLayer({ me }: Surface, name: string): { name: string; uv: ArrayLike<number> } | undefined {
  return name ? me.uvLayers.find((l) => l.name === name) : me.uvLayers[me.renderUv];
}
export function uvAt(p: Points, name: string): Columns {
  const layer = uvLayer(p.on, name);
  if (!layer) return columns(p.n, () => [0, 0, 0]);
  const [u, v] = p.mix(p.on.once(`uv ${layer.name}`, () => Float32Array.from(layer.uv)), 2);
  return [u ?? filled(p.n, 0), v ?? filled(p.n, 0), filled(p.n, 0)];
}

/** An attribute of the mesh by its name, or the active color for no name: its color, its mean and its alpha */
function attribute({ points: p }: NodeCall, name: string): { color: Columns; mean: Column; alpha: Column } {
  const { me } = p.on;
  const held = name ? me.colors.find((c) => c.name === name) : (me.colors[me.renderColor] ?? me.colors[0]);
  const { n } = p;
  const given = (v: ArrayLike<number | boolean>, size: number, domain: string): Column[] => {
    const wide = p.on.once(`attribute ${name}`, () => {
      const faces = me.loopFaces();
      const out = new Float32Array(me.loopCount * size);
      for (let l = 0; l < me.loopCount; l++) {
        const i = domain === 'POINT' ? at(me.loopVert, l) : domain === 'FACE' ? at(faces, l) : l;
        for (let k = 0; k < size; k++) out[l * size + k] = Number(v[i * size + k] ?? 0);
      }
      return out;
    });
    return p.mix(wide, size);
  };
  const made = (x: Column, y: Column, z: Column, alpha = filled(n, 1)) => ({ color: [x, y, z] satisfies Columns, mean: x.map((v, i) => (v + (y[i] ?? 0) + (z[i] ?? 0)) / 3), alpha });
  const none = filled(n, 0);
  if (held) {
    const [r = none, g = none, b = none, a] = given(held.v, 4, held.domain);
    return made(r, g, b, a);
  }
  const uv = me.uvLayers.find((l) => l.name === name);
  if (uv) {
    const [u, v, w] = uvAt(p, name);
    return made(u, v, w);
  }
  const own = attributesOf(me).find((a) => a.name === name);
  if (!own) return { ...made(none, none, none), alpha: filled(n, 0) };
  if (own.domain === 'EDGE') throw unsupported(`Baking the attribute "${name}" of the edges`, 'Keep it on the vertices, faces or corners.');
  const [x = none, y, z] = given(own.v, SIZES[own.type], own.domain);
  return y ? made(x, y, z ?? none) : made(x, x, x);
}

/** The parts of a mesh whose faces share vertices: a number for each vertex */
function islands(on: Surface): Float32Array {
  return on.once('island', () => {
    const { me } = on;
    const parts = grouping(me.vertCount);
    for (let i = 0; i < me.edges.length; i += 2) parts.join(at(me.edges, i), at(me.edges, i + 1));
    return Float32Array.from({ length: me.loopCount }, (_, l) => chance(`${on.object.name} ${parts.of(at(me.loopVert, l))}`));
  });
}

/** A direction in the object's space at each point, turned as normals are and laid on the surface */
function onSurface(p: Points, f: (i: number) => Vec3): Columns {
  const n = p.normals();
  const turn = normalMatrix(p.on.world);
  return columns(p.n, (i) => {
    const [way, up] = [transformDir(turn, f(i)), vecAt(n, i)];
    return normalize(sub(way, scale(up, dot(way, up))));
  });
}
/** Round an axis: the way a surface turned on a lathe runs */
function round(p: Points, axis: string): Columns {
  const g = p.generated();
  return onSurface(p, (i) => {
    const [x, y, z] = sub(vecAt(g, i), [0.5, 0.5, 0.5]);
    return axis === 'X' ? [0, -z, y] : axis === 'Y' ? [-z, 0, x] : [-y, x, 0];
  });
}
/** The tangent of the UVs in the object's space, and the side the other one lies on */
function alongUv(p: Points, name: string): { way: Columns; side: Column } | undefined {
  const layer = uvLayer(p.on, name);
  if (!layer) return undefined;
  const [x, y, z, side] = p.mix(tangents(p.on, layer.uv, layer.name), 4);
  return x && y && z && side && { way: [x, y, z], side };
}
/** A direction in the tangents' space turned to the world's, and back */
export function tangentSpace(p: Points, name: string): { out(i: number, v: Vec3): Vec3; into(i: number, v: Vec3): Vec3 } | undefined {
  const along = alongUv(p, name);
  if (!along) return undefined;
  const n = p.mix3(p.on.localNormals());
  const turn = normalMatrix(p.on.world);
  const axes = (i: number, unit: (v: Vec3) => Vec3): [Vec3, Vec3, Vec3] => {
    const [t, up] = [unit(vecAt(along.way, i)), unit(vecAt(n, i))];
    return [t, scale(cross(up, t), (along.side[i] ?? 1) < 0 ? -1 : 1), up];
  };
  return {
    out: (i, v) => {
      const [t, b, up] = axes(i, normalize);
      return transformDir(turn, add(add(scale(t, v[0]), scale(b, v[1])), scale(up, v[2])));
    },
    // The axes as they come out of the mixing, neither of one length nor square to each other, as Blender bakes and
    // what shows normal maps by MikkTSpace reads them
    into: (i, v) => {
      const [own, [t, b, up]] = [p.on.localNormal(v), axes(i, (x) => x)];
      const [x, y, z] = [cross(b, up), cross(up, t), cross(t, b)];
      return normalize(scale([dot(own, x), dot(own, y), dot(own, z)], dot(t, x) < 0 ? -1 : 1));
    }
  };
}

function normalMap(c: NodeCall): Columns {
  const { points: p, node } = c;
  const space = String(node.props.get('space'));
  const flip = node.props.get('convention') === 'DIRECTX' ? -1 : 1;
  const [color, strength, n] = [c.vector('Color'), c.number('Strength'), p.normals()];
  const raw = (i: number): Vec3 => {
    const [r, g, b] = vecAt(color, i);
    return [r * 2 - 1, (g * 2 - 1) * flip, b * 2 - 1];
  };
  if (space === 'TANGENT') {
    const name = named(node, 'uv_map');
    const t = tangentSpace(p, name);
    return columns(c.n, (i) => {
      const s = Math.max(0, strength[i] ?? 1);
      const [x, y, z] = raw(i);
      const out = t ? t.out(i, [x * s, y * s, 1 + (z - 1) * s]) : vecAt(n, i);
      return length(out) ? normalize(out) : vecAt(n, i);
    });
  }
  const turn = normalMatrix(p.on.world);
  return columns(c.n, (i) => {
    const v = raw(i);
    const up = vecAt(n, i);
    if (space.startsWith('BLENDER')) [v[1], v[2]] = [-v[1], -v[2]];
    const way = normalize(space.endsWith('OBJECT') ? transformDir(turn, v) : v);
    const s = Math.max(0, strength[i] ?? 1);
    const out = add(up, scale(sub(way, up), s));
    return length(out) ? normalize(out) : up;
  });
}

/** Turns the normal by how a height changes to the next pixels (Mikkelsen, "Bump Mapping Unparametrized Surfaces on the GPU") */
function bump(c: NodeCall): Columns {
  const n = normalOf(c);
  if (!c.linked('Height')) return n;
  const wide = Math.max(1e-6, at(c.number('Filter Width'), 0));
  const [dx, dy] = [c.moved(wide, 0), c.moved(0, wide)];
  const [here, right, above] = [c.number('Height'), dx.number('Height'), dy.number('Height')];
  const [p, px, py] = [c.points.worldPlaces(), dx.points.worldPlaces(), dy.points.worldPlaces()];
  const [strength, distance] = [c.number('Strength'), c.number('Distance')];
  const sign = c.node.props.get('invert') === true ? -1 : 1;
  return columns(c.n, (i) => {
    const up = vecAt(n, i);
    const at0 = vecAt(p, i);
    const [sx, sy] = [sub(vecAt(px, i), at0), sub(vecAt(py, i), at0)];
    const [rx, ry] = [cross(sy, up), cross(up, sx)];
    const det = dot(sx, rx);
    const h = here[i] ?? 0;
    const slope = add(scale(rx, (right[i] ?? 0) - h), scale(ry, (above[i] ?? 0) - h));
    const bent = sub(scale(up, Math.abs(det)), scale(slope, (distance[i] ?? 0) * sign * Math.sign(det)));
    if (!length(bent)) return up;
    const s = Math.max(0, strength[i] ?? 1);
    return normalize(add(scale(normalize(bent), s), scale(up, 1 - s)));
  });
}

/** The eye is straight above the surface; a normal linked to the node is seen from its side */
const seen = (c: NodeCall): Column => {
  const [eye, n] = [c.points.normals(), normalOf(c)];
  return filled(c.n, 0).map((_, i) => Math.abs(dot(vecAt(eye, i), vecAt(n, i))));
};
/** How much light a surface gives back at an angle (Fresnel's equations) */
function fresnel(cos: number, ior: number): number {
  if (cos >= 1) return facing(ior);
  const g2 = ior * ior - 1 + cos * cos;
  if (g2 <= 0) return 1;
  const g = Math.sqrt(g2);
  const a = (g - cos) / (g + cos);
  const b = ((g + cos) * cos - 1) / ((g - cos) * cos + 1);
  return 0.5 * a * a * (1 + b * b);
}

/** An image's pixels from 0 to 1, four numbers each */
function light(image: Image): Float32Array {
  const pixels = image.pixels.length ? image.pixels : pixelsOf(image);
  return image.float ? Float32Array.from(pixels) : Float32Array.from(pixels, (x) => x / 255);
}

function texture(c: NodeCall): Record<string, Column | Columns> {
  const { props, name } = c.node;
  const image = props.get('image');
  // Blender's color for a texture without an image
  if (!(image instanceof Image)) return { Color: columns(c.n, () => [1, 0, 1]), Alpha: filled(c.n, 1) };
  const projection = String(props.get('projection'));
  if (projection !== 'FLAT') throw unsupported(`Baking the image texture "${name}" with projection = '${projection}'`, "Use 'FLAT' with the UVs or a Mapping node.");
  const { width: w, height: h } = image;
  const pixels = c.points.on.once(`image ${image.name}`, () => light(image));
  const extension = String(props.get('extension'));
  const [u, v] = c.linked('Vector') ? c.vector('Vector') : uvAt(c.points, '');
  const wrap = (i: number, size: number): number => {
    if (extension === 'REPEAT') return ((i % size) + size) % size;
    if (extension === 'EXTEND') return Math.min(size - 1, Math.max(0, i));
    if (extension === 'CLIP') return i < 0 || i >= size ? -1 : i;
    const m = ((i % (2 * size)) + 2 * size) % (2 * size);
    return m < size ? m : 2 * size - 1 - m;
  };
  const out = [new Float32Array(c.n), new Float32Array(c.n), new Float32Array(c.n), new Float32Array(c.n)] as const;
  const add1 = (i: number, x: number, y: number, share: number): void => {
    const [px, py] = [wrap(x, w), wrap(y, h)];
    if (px < 0 || py < 0) return;
    const from = (py * w + px) * 4;
    for (let k = 0; k < 4; k++) (out[k] ?? out[0])[i] = (out[k]?.[i] ?? 0) + (pixels[from + k] ?? 0) * share;
  };
  const interpolation = String(props.get('interpolation'));
  const cubic = (t: number): number[] => [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t * t + 4) / 6, (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6, t ** 3 / 6];
  for (let i = 0; i < c.n; i++) {
    const [x, y] = [(u[i] ?? 0) * w, (v[i] ?? 0) * h];
    if (interpolation === 'Closest') {
      add1(i, Math.floor(x), Math.floor(y), 1);
      continue;
    }
    const [x0, y0] = [Math.floor(x - 0.5), Math.floor(y - 0.5)];
    const [fx, fy] = [x - 0.5 - x0, y - 0.5 - y0];
    if (interpolation === 'Cubic') {
      const [ax, ay] = [cubic(fx), cubic(fy)];
      for (let j = 0; j < 16; j++) add1(i, x0 - 1 + (j % 4), y0 - 1 + (j >> 2), at(ax, j % 4) * at(ay, j >> 2));
      continue;
    }
    add1(i, x0, y0, (1 - fx) * (1 - fy));
    add1(i, x0 + 1, y0, fx * (1 - fy));
    add1(i, x0, y0 + 1, (1 - fx) * fy);
    add1(i, x0 + 1, y0 + 1, fx * fy);
  }
  // Pixels are mixed as the file has them, and made linear then
  if (image.colorspace === 'sRGB') for (const c of out.slice(0, 3)) for (let i = 0; i < c.length; i++) c[i] = toLinear(c[i] ?? 0);
  return { Color: [out[0], out[1], out[2]], Alpha: out[3] };
}

const noCamera = (): never => {
  throw unsupported('Baking the Camera and Window outputs of a Texture Coordinate node', 'A bake has no camera: use Generated, Object or UV.');
};

export const INPUT_NODES: Record<string, NodeFn> = {
  ShaderNodeTexCoord: (c) => {
    const p = c.points;
    return {
      Generated: () => p.generated(),
      Normal: () => {
        const n = p.normals();
        return columns(p.n, (i) => p.on.localNormal(vecAt(n, i)));
      },
      UV: () => uvAt(p, ''),
      Object: () => p.places(),
      Reflection: () => p.normals(),
      Camera: noCamera,
      Window: noCamera
    };
  },
  ShaderNodeNewGeometry: ({ points: p }) => ({
    Position: () => p.worldPlaces(),
    Normal: () => p.normals(),
    'True Normal': () => p.faceNormals(),
    Incoming: () => p.normals(),
    Tangent: () => round(p, 'Z'),
    Parametric: () => [p.b, p.c, filled(p.n, 0)],
    Backfacing: () => filled(p.n, 0),
    'Random Per Island': () => p.mix(islands(p.on), 1)[0] ?? filled(p.n, 0)
  }),
  ShaderNodeUVMap: ({ points, node }) => ({ UV: uvAt(points, named(node, 'uv_map')) }),
  ShaderNodeAttribute: (c) => {
    const type = String(c.node.props.get('attribute_type'));
    if (type !== 'GEOMETRY') throw unsupported(`Baking an attribute node with attribute_type = '${type}'`, "Use 'GEOMETRY', an attribute of the mesh.");
    const { color, mean, alpha } = attribute(c, named(c.node, 'attribute_name'));
    return { Color: color, Vector: color, Fac: mean, Alpha: alpha };
  },
  ShaderNodeVertexColor: (c) => {
    const { color, alpha } = attribute(c, named(c.node, 'layer_name'));
    return { Color: color, Alpha: alpha };
  },
  ShaderNodeObjectInfo: ({ points: p, n }) => {
    const { object } = p.on;
    const [r = 1, g = 1, b = 1, a = 1] = object.color;
    return {
      Location: () => columns(n, () => transformPoint(p.on.world, [0, 0, 0])),
      Color: () => columns(n, () => [r, g, b]),
      Alpha: () => filled(n, a),
      'Object Index': () => filled(n, object.passIndex),
      'Material Index': () => filled(n, 0),
      Random: () => filled(n, chance(object.name))
    };
  },
  ShaderNodeTangent: ({ points: p, node }) => {
    if (node.props.get('direction_type') !== 'UV_MAP') return { Tangent: round(p, String(node.props.get('axis'))) };
    const along = alongUv(p, named(node, 'uv_map'));
    return { Tangent: along ? onSurface(p, (i) => vecAt(along.way, i)) : columns(p.n, () => [0, 0, 0]) };
  },
  ShaderNodeNormalMap: (c) => ({ Normal: normalMap(c) }),
  ShaderNodeBump: (c) => ({ Normal: bump(c) }),
  ShaderNodeFresnel: (c) => {
    const [cos, ior] = [seen(c), c.number('IOR')];
    return { Fac: cos.map((x, i) => fresnel(x, Math.max(1e-5, ior[i] ?? 1.5))) };
  },
  ShaderNodeLayerWeight: (c) => {
    const [cos, blend] = [seen(c), c.number('Blend')];
    return {
      Fresnel: cos.map((x, i) => fresnel(x, 1 / Math.max(1e-5, 1 - (blend[i] ?? 0.5)))),
      Facing: cos.map((x, i) => {
        const b = Math.min(0.99999, Math.max(0, blend[i] ?? 0.5));
        return 1 - x ** (b < 0.5 ? 2 * b : 0.5 / (1 - b));
      })
    };
  },
  // What Blender's bake gives: a ray of the camera's
  ShaderNodeLightPath: (c) => Object.fromEntries(c.node.kind.outputs.map((o) => [o.id, filled(c.n, o.id === 'Is Camera Ray' || o.id === 'Ray Length' ? 1 : 0)])),
  ShaderNodeTexImage: texture
};
