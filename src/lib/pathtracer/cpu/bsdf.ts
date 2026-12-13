// The surface's scattering, in the frame where the shading normal is +z. wo points away from the surface towards
// where the path came from, wi towards where it goes; both have z > 0 where the surface scatters.
// gpu/shader.ts holds the same formulas in WGSL.
import { luminance } from '../prepare.ts';
import { add, dot, normalize, scale, type Vec3 } from '../vec.ts';

export interface Surface {
  baseColor: Vec3;
  metallic: number;
  /** GGX α = roughness² */
  alpha: number;
  /** The strength of the dielectric's shiny layer: it reflects specular × (0.04 + 0.96 (1 − cos)⁵) */
  specular: number;
  /**
   * Of the light from wo, the share that facets of this roughness send back after one reflection, and that share
   * weighed by (1 − cos)⁵ at the facet (albedo.ts)
   */
  once: number;
  edge: number;
  /**
   * Mitsuba's surface, to compare with it: its masking-shadowing (the product of two G1) in place of glTF's
   * height-correlated one, and the light that meets a second facet lost
   */
  mitsuba: boolean;
}

/** What the dielectric's layer reflects head-on, of its strength */
const F0 = 0.04;

/**
 * What gives back the light that meets a second facet (Turquin 2019): the single reflection times this, for facets
 * that reflect f0 head-on. Facets that reflect everything then send back everything.
 */
const regain = (s: Surface, f0: number): number => (s.mitsuba ? 1 : 1 + (f0 * (1 - s.once)) / s.once);

/** The share of the light from wo that the dielectric's shiny layer reflects, over all directions */
const layerAlbedo = (s: Surface): number => s.specular * (F0 * (s.once - s.edge) + s.edge) * regain(s, F0 * s.specular);

export const surfaceAlpha = (roughness: number): number => Math.max(roughness * roughness, 1e-3);

/** Smith's Λ for GGX */
function lambda(alpha: number, v: Vec3): number {
  const z2 = v[2] * v[2];
  return (Math.sqrt(1 + (alpha * alpha * (1 - z2)) / z2) - 1) / 2;
}

/**
 * The chance that sampleBsdf takes the mirror direction of a microfacet and not a diffuse one: the metal part always,
 * and the dielectric part by how much its shiny layer reflects of the light from wo against what its diffuse part
 * gives back
 */
export function specularChance(s: Surface): number {
  if (!(s.specular > 0)) return s.metallic;
  const layer = layerAlbedo(s);
  return s.metallic + (1 - s.metallic) * (layer / (layer + (1 - layer) * luminance(s.baseColor)));
}

/** f(wo, wi)·cos(wi) and the density with which sampleBsdf picks wi (per solid angle) */
export function evalBsdf(s: Surface, wo: Vec3, wi: Vec3): { value: Vec3; pdf: number } {
  if (!(wo[2] > 0 && wi[2] > 0)) return { value: [0, 0, 0], pdf: 0 };
  const diffuse = wi[2] / Math.PI;
  const h = normalize(add(wo, wi));
  const a2 = s.alpha * s.alpha;
  const k = h[2] * h[2] * (a2 - 1) + 1;
  const d = a2 / (Math.PI * k * k);
  const lo = lambda(s.alpha, wo);
  const li = lambda(s.alpha, wi);
  const g1 = 1 / (1 + lo);
  const g2 = s.mitsuba ? g1 / (1 + li) : 1 / (1 + lo + li);
  const fresnel = Math.pow(Math.max(1 - dot(wo, h), 0), 5);
  const specular = (d * g2) / (4 * wo[2]);
  // The dielectric's layer reflects `layer` of the light that meets a facet. The diffuse part under it gets what the
  // layer does not reflect of all the light from wo, so the two together give back no more and no less than they
  // get. (Mitsuba's surface: glTF's mix as written, the rest by the facet the light meets.)
  const layer = s.specular * (F0 + (1 - F0) * fresnel);
  const under = s.mitsuba ? 1 - layer : 1 - layerAlbedo(s);
  const shiny = layer * specular * regain(s, F0 * s.specular);
  const channel = (base: number): number => (1 - s.metallic) * (base * diffuse * under + shiny) + s.metallic * (base + (1 - base) * fresnel) * specular * regain(s, base);
  const value: Vec3 = [channel(s.baseColor[0]), channel(s.baseColor[1]), channel(s.baseColor[2])];
  const chance = specularChance(s);
  return { value, pdf: (1 - chance) * diffuse + (chance * g1 * d) / (4 * wo[2]) };
}

/** A direction to go on in, chosen by uLobe (which part) and u1, u2 (where); null when it ends below the surface */
export function sampleBsdf(s: Surface, wo: Vec3, uLobe: number, u1: number, u2: number): Vec3 | null {
  if (uLobe < specularChance(s)) {
    // A visible normal of the GGX distribution (Dupuy & Benyoub 2023, spherical caps), then the mirror direction
    const std = normalize([wo[0] * s.alpha, wo[1] * s.alpha, wo[2]]);
    const phi = 2 * Math.PI * u1;
    const z = (1 - u2) * (1 + std[2]) - std[2];
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const m = normalize([(r * Math.cos(phi) + std[0]) * s.alpha, (r * Math.sin(phi) + std[1]) * s.alpha, z + std[2]]);
    const wi = add(scale(m, 2 * dot(wo, m)), scale(wo, -1));
    return wi[2] > 0 ? wi : null;
  }
  // Cosine-weighted
  const r = Math.sqrt(u1);
  const phi = 2 * Math.PI * u2;
  return [r * Math.cos(phi), r * Math.sin(phi), Math.sqrt(Math.max(0, 1 - u1))];
}
