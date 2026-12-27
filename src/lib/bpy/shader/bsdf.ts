// What the shader nodes do with light, as far as a bake asks: the light they give, the color their matte part gives
// back, how rough they are and which way they face. The shares of the glossy and the sheen layer are those measured of
// Blender's, seen from straight above as it bakes
import { add, dot, length, normalize, scale, sub } from '../math';
import { unsupported } from '../scene';
import type { NodeCall } from './node';
import { columns, filled, vecAt, type Column, type Columns } from './points';

/** Each is worked out when it is asked for; one that is left out is nothing */
export interface Shading {
  emission?: () => Columns;
  diffuse?: () => Columns;
  /** How rough it is, weighed by how much light each layer gives back: the sum and the weights */
  rough?: () => { sum: Column; weight: Column };
  /** The way it faces, weighed the same way */
  normal?: () => Columns;
  /** How much of what is behind it shows */
  clear?: () => Column;
}
type BsdfFn = (c: NodeCall, shader: (id: string) => Shading | undefined) => Shading;

/** A number for every 0.05 of roughness */
type Curve = readonly number[];
/** How much of its light a glossy layer gives back at a roughness, of what a mirror would */
const GLOSS: Curve = [1, 1, 1, 0.99975, 0.999, 0.99725, 0.99375, 0.9875, 0.97675, 0.96, 0.93475, 0.9005, 0.85525, 0.801, 0.73825, 0.67025, 0.59975, 0.53, 0.463, 0.40125, 0.34475];
const SHEEN: Curve = [0, 0, 0, 0.00002, 0.00007, 0.00026, 0.0008, 0.00209, 0.00489, 0.00986, 0.01864, 0.03155, 0.05043, 0.07453, 0.10413, 0.13803, 0.17589, 0.21629, 0.25771, 0.30009, 0.34187];
const along = (curve: Curve, x: number): number => {
  const p = clamp(x) * 20;
  const i = Math.min(19, Math.floor(p));
  const a = curve[i] ?? 0;
  return a + ((curve[i + 1] ?? 0) - a) * (p - i);
};
const clamp = (x: number): number => Math.min(1, Math.max(0, x));
/** The share of light a surface gives back seen from straight above */
export const facing = (ior: number): number => ((ior - 1) / (ior + 1)) ** 2;
/** A rough matte layer counts this much of a glossy one for the roughness */
const MATTE = 0.04;

/** Columns a and b mixed; what is left out is nothing */
function mixed(n: number, a: Column | undefined, b: Column | undefined, share: (i: number) => [number, number]): Column {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [x, y] = share(i);
    out[i] = (a?.[i] ?? 0) * x + (b?.[i] ?? 0) * y;
  }
  return out;
}

function join(n: number, a: Shading | undefined, b: Shading | undefined, share: (i: number) => [number, number]): Shading {
  const three = (k: 'emission' | 'diffuse' | 'normal'): Pick<Shading, typeof k> =>
    a?.[k] || b?.[k] ? { [k]: (): Columns => {
      const [x, y] = [a?.[k]?.(), b?.[k]?.()];
      return [mixed(n, x?.[0], y?.[0], share), mixed(n, x?.[1], y?.[1], share), mixed(n, x?.[2], y?.[2], share)];
    } } : {};
  return {
    ...three('emission'),
    ...three('diffuse'),
    ...three('normal'),
    ...((a?.rough ?? b?.rough) && {
      rough: () => {
        const [x, y] = [a?.rough?.(), b?.rough?.()];
        return { sum: mixed(n, x?.sum, y?.sum, share), weight: mixed(n, x?.weight, y?.weight, share) };
      }
    }),
    ...((a?.clear ?? b?.clear) && { clear: () => mixed(n, a?.clear?.(), b?.clear?.(), share) })
  };
}

const mean = ([x, y, z]: Columns, i: number): number => ((x[i] ?? 0) + (y[i] ?? 0) + (z[i] ?? 0)) / 3;
const scaled = (n: number, v: Columns, by: (i: number) => number): Columns => columns(n, (i) => {
  const [x, y, z] = vecAt(v, i);
  const s = by(i);
  return [x * s, y * s, z * s];
});
export const normalOf = (c: NodeCall, id = 'Normal'): Columns => (c.linked(id) ? c.vector(id) : c.points.normals());
/** The normal of a layer that mirrors: one that nodes turned so far from the way the face lies that light from straight above would be sent into the surface is turned back until it is not */
const LOWEST = 0.01;
const TURNED = Math.sqrt((1 + LOWEST) / 2);
function mirroring(c: NodeCall, normals: Columns): Columns {
  if (!c.linked('Normal')) return normals;
  const [eye, face] = [c.points.normals(), c.points.faceNormals()];
  return columns(c.n, (i) => {
    const [n, from, out] = [vecAt(normals, i), vecAt(eye, i), vecAt(face, i)];
    if (dot(sub(scale(n, 2 * dot(n, from)), from), out) >= LOWEST) return n;
    const side = sub(n, scale(out, dot(n, out)));
    return length(side) < 1e-9 ? n : add(scale(out, TURNED), scale(normalize(side), Math.sqrt(1 - TURNED ** 2)));
  });
}

const emission: BsdfFn = (c) => ({
  emission: () => {
    const s = c.number('Strength');
    return scaled(c.n, c.vector('Color'), (i) => s[i] ?? 0);
  }
});
/** A matte layer of a color */
const matte: BsdfFn = (c) => ({
  diffuse: () => c.vector('Color'),
  rough: () => {
    const [color, r] = [c.vector('Color'), c.number('Roughness')];
    const weight = filled(c.n, 0).map((_, i) => ((r[i] ?? 0) > 0 ? mean(color, i) * MATTE : 0));
    return { weight, sum: weight.map((w, i) => w * clamp(r[i] ?? 0)) };
  },
  normal: () => {
    const color = c.vector('Color');
    return scaled(c.n, normalOf(c), (i) => mean(color, i));
  }
});
/** A layer that gives back or lets through light of a color, and has no matte part */
const glossy = (color: string): BsdfFn => (c) => ({
  rough: () => {
    const [v, r] = [c.vector(color), c.number('Roughness')];
    const weight = filled(c.n, 0).map((_, i) => mean(v, i));
    return { weight, sum: weight.map((w, i) => w * clamp(r[i] ?? 0)) };
  },
  normal: () => {
    const v = c.vector(color);
    return scaled(c.n, mirroring(c, normalOf(c)), (i) => mean(v, i));
  }
});

function principled(c: NodeCall): Shading {
  const { n } = c;
  /** How much of what is under the coat and the sheen shows, in each color, and the share each of the two gives back */
  const layers = (): { under: Columns; sheen: Columns; coat: Column } => {
    const [alpha, coat, coatRough, coatIor, tint, sheen, sheenRough, sheenTint] = [c.number('Alpha'), c.number('Coat Weight'), c.number('Coat Roughness'), c.number('Coat IOR'), c.vector('Coat Tint'), c.number('Sheen Weight'), c.number('Sheen Roughness'), c.vector('Sheen Tint')];
    const gives = coat.map((w, i) => Math.max(0, w) * facing(coatIor[i] ?? 1.5) * along(GLOSS, coatRough[i] ?? 0));
    const soft = sheen.map((w, i) => clamp(w) * along(SHEEN, sheenRough[i] ?? 0));
    const through = columns(n, (i) => {
      const w = clamp(coat[i] ?? 0);
      const [r, g, b] = vecAt(tint, i);
      const show = (t: number): number => clamp(alpha[i] ?? 0) * (1 - w + (w - (gives[i] ?? 0)) * t);
      return [show(r), show(g), show(b)];
    });
    const fuzz = columns(n, (i) => {
      const [t, s] = [vecAt(through, i), vecAt(sheenTint, i)];
      return [t[0] * s[0] * (soft[i] ?? 0), t[1] * s[1] * (soft[i] ?? 0), t[2] * s[2] * (soft[i] ?? 0)];
    });
    return {
      under: columns(n, (i) => {
        const t = vecAt(through, i);
        const s = vecAt(sheenTint, i);
        const under = 1 - (soft[i] ?? 0) * Math.max(...s);
        return [t[0] * under, t[1] * under, t[2] * under];
      }),
      sheen: fuzz,
      coat: gives.map((g, i) => g * clamp(alpha[i] ?? 0))
    };
  };
  /** The share the glossy layer over the matte one gives back */
  const gloss = (): Column => {
    const [ior, level, rough] = [c.number('IOR'), c.number('Specular IOR Level'), c.number('Roughness')];
    return ior.map((x, i) => Math.min(1, facing(x) * 2 * Math.max(0, level[i] ?? 0)) * along(GLOSS, rough[i] ?? 0));
  };
  const diffuse = (): Columns => {
    const { under, sheen } = layers();
    const [base, metal, clear, top] = [c.vector('Base Color'), c.number('Metallic'), c.number('Transmission Weight'), gloss()];
    return columns(n, (i) => {
      const s = (1 - clamp(metal[i] ?? 0)) * (1 - clamp(clear[i] ?? 0)) * (1 - (top[i] ?? 0));
      const [b, u, f] = [vecAt(base, i), vecAt(under, i), vecAt(sheen, i)];
      return [Math.max(0, b[0]) * s * u[0] + f[0], Math.max(0, b[1]) * s * u[1] + f[1], Math.max(0, b[2]) * s * u[2] + f[2]];
    });
  };
  /** How much light the coat, and the glossy and the clear layer under it, give back or let through */
  const shiny = (): { coat: Column; under: Column } => {
    const { under, coat } = layers();
    const [base, metal, clear, top] = [c.vector('Base Color'), c.number('Metallic'), c.number('Transmission Weight'), gloss()];
    return {
      coat,
      under: top.map((g, i) => {
        const m = clamp(metal[i] ?? 0);
        // A black metal still has a roughness
        const metallic = m * Math.max(1e-6, mean(base, i));
        return mean(under, i) * (metallic + (1 - m) * (g + clamp(clear[i] ?? 0) * mean(base, i)));
      })
    };
  };
  return {
    clear: () => c.number('Alpha').map((x) => 1 - clamp(x)),
    emission: () => {
      const s = c.number('Emission Strength');
      const { under } = layers();
      const e = c.vector('Emission Color');
      return columns(n, (i) => {
        const [x, u] = [vecAt(e, i), vecAt(under, i)];
        const k = s[i] ?? 0;
        return [x[0] * u[0] * k, x[1] * u[1] * k, x[2] * u[2] * k];
      });
    },
    diffuse,
    rough: () => {
      const { coat, under } = shiny();
      const [r, onCoat] = [c.number('Roughness'), c.number('Coat Roughness')];
      return { weight: coat.map((w, i) => w + (under[i] ?? 0)), sum: coat.map((w, i) => w * clamp(onCoat[i] ?? 0) + (under[i] ?? 0) * clamp(r[i] ?? 0)) };
    },
    normal: () => {
      const [matte, way, rough] = [diffuse(), normalOf(c), c.number('Roughness')];
      const mirror = mirroring(c, way);
      return columns(n, (i) => add(scale(vecAt(way, i), mean(matte, i)), scale(vecAt(mirror, i), along(GLOSS, rough[i] ?? 0))));
    }
  };
}

const MIX: BsdfFn = (c, shader) => {
  const f = c.number('Fac');
  return join(c.n, shader('Shader'), shader('Shader_001'), (i) => {
    const t = clamp(f[i] ?? 0);
    return [1 - t, t];
  });
};

export const BSDFS: Record<string, BsdfFn | undefined> = {
  ShaderNodeBsdfPrincipled: principled,
  ShaderNodeEmission: emission,
  ShaderNodeBackground: emission,
  ShaderNodeBsdfDiffuse: matte,
  ShaderNodeBsdfTranslucent: (c) => ({ ...matte(c, () => undefined), rough: () => ({ sum: filled(c.n, 0), weight: filled(c.n, 0) }) }),
  ShaderNodeSubsurfaceScattering: (c) => ({ diffuse: () => scaled(c.n, c.vector('Color'), () => 1), normal: () => scaled(c.n, normalOf(c), () => 1) }),
  ShaderNodeBsdfAnisotropic: glossy('Color'),
  ShaderNodeBsdfGlass: glossy('Color'),
  ShaderNodeBsdfRefraction: glossy('Color'),
  ShaderNodeBsdfMetallic: glossy('Base Color'),
  ShaderNodeBsdfTransparent: (c) => ({ clear: () => filled(c.n, 0).map((_, i) => mean(c.vector('Color'), i)) }),
  ShaderNodeHoldout: () => ({}),
  ShaderNodeMixShader: MIX,
  ShaderNodeAddShader: (c, shader) => join(c.n, shader('Shader'), shader('Shader_001'), () => [1, 1]),
  ShaderNodeShaderToRGB: () => {
    throw unsupported('Baking the node Shader to RGB (ShaderNodeShaderToRGB)', 'Blender bakes with Cycles, which has no such node: link the color itself.');
  }
};
