// The surface's scattering, in the frame where the shading normal is +z. wo points away from the surface towards
// where the path came from (z > 0), wi towards where it goes: z > 0 where the surface reflects, z < 0 where glass
// lets the light through. gpu/shader.ts holds the same formulas in WGSL.
import { dielectric } from '../albedo.ts';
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
  /** The share of the dielectric that is glass: light goes through it where it would be scattered back (0: none) */
  transmission: number;
  /** Glass: the index of refraction on the far side over the one on wo's side */
  eta: number;
  /** Glass: a thin wall, which light crosses without bending */
  thin: boolean;
  /**
   * Glass: of the light from wo, the share its facets reflect or let through at the first one they meet; for a thin
   * wall, `once` of the facets that let through (thinAlpha) (albedo.ts)
   */
  through: number;
}

/**
 * The α of the facets with which a thin wall of glass lets light through: the two refractions nearly undo each
 * other, so it blurs less than it does in reflection (Kulla & Conty 2017, as Cycles and three-gpu-pathtracer have it)
 */
export const thinAlpha = (alpha: number, ior: number): number => Math.min(Math.max(alpha * Math.sqrt((3.4 * (ior - 1) * (ior - 0.5) * (ior - 0.5)) / (ior * ior * ior)), 1e-3), 1);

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
 * The chances with which sampleBsdf takes a part: `facets` the mirror direction of a microfacet (the metal part
 * always, the dielectric's layer by how much it reflects of the light from wo against what its diffuse part gives
 * back), `glass` a microfacet of the glass, which reflects or lets through; a diffuse direction otherwise
 */
export function chances(s: Surface): { facets: number; glass: number } {
  const opaque = (1 - s.metallic) * (1 - s.transmission);
  if (!(s.specular > 0)) return { facets: s.metallic, glass: (1 - s.metallic) * s.transmission };
  const layer = layerAlbedo(s);
  return { facets: s.metallic + opaque * (layer / (layer + (1 - layer) * luminance(s.baseColor))), glass: (1 - s.metallic) * s.transmission };
}

/** f(wo, wi)·cos(wi) and the density with which sampleBsdf picks wi (per solid angle) */
export function evalBsdf(s: Surface, wo: Vec3, wi: Vec3): { value: Vec3; pdf: number } {
  const none: { value: Vec3; pdf: number } = { value: [0, 0, 0], pdf: 0 };
  if (!(wo[2] > 0) || wi[2] === 0) return none;
  const a2 = s.alpha * s.alpha;
  const lo = lambda(s.alpha, wo);
  const li = lambda(s.alpha, wi);
  const g1 = 1 / (1 + lo);
  const g2 = s.mitsuba ? g1 / (1 + li) : 1 / (1 + lo + li);
  const density = (h: Vec3): number => {
    const k = h[2] * h[2] * (a2 - 1) + 1;
    return a2 / (Math.PI * k * k);
  };
  const chance = chances(s);
  const glass = (1 - s.metallic) * s.transmission;
  // The glass gives back the light its facets lose, on both sides alike
  const kept = s.mitsuba ? 1 : 1 / s.through;

  if (wi[2] < 0) {
    if (!(glass > 0)) return none;
    if (s.thin) {
      // A thin wall lets through what a smooth one would, into the mirror direction of a facet carried to the other
      // side, tinted once
      const alpha = thinAlpha(s.alpha, s.eta);
      const h = normalize(add(wo, [wi[0], wi[1], -wi[2]]));
      const k = h[2] * h[2] * (alpha * alpha - 1) + 1;
      const d = (alpha * alpha) / (Math.PI * k * k);
      const from = 1 + lambda(alpha, wo);
      const shadowed = s.mitsuba ? 1 / (from * (1 + lambda(alpha, wi))) : 1 / (from + lambda(alpha, wi));
      const through = glass * (1 - dielectric(wo[2], s.eta));
      return { value: scale(s.baseColor, (through * d * shadowed * kept) / (4 * wo[2])), pdf: (chance.glass * (1 - dielectric(wo[2], s.eta)) * d) / (from * 4 * wo[2]) };
    }
    // Refraction at a facet (Walter et al. 2007). Radiance is carried against the light, so it scales by the
    // square of the indices' ratio, which cancels the η² of the formula.
    const sum = add(wo, scale(wi, s.eta));
    const h = normalize(sum[2] < 0 ? scale(sum, -1) : sum);
    const oh = dot(wo, h);
    const ih = dot(wi, h);
    if (!(oh > 0 && ih < 0)) return none;
    const through = 1 - dielectric(oh, s.eta);
    const bend = oh + s.eta * ih;
    const facets = (oh * -ih * density(h)) / (wo[2] * bend * bend);
    // Solid glass is entered and left: each crossing tints by the root of the colour
    const weight = glass * through * facets * g2 * kept;
    return { value: [Math.sqrt(s.baseColor[0]) * weight, Math.sqrt(s.baseColor[1]) * weight, Math.sqrt(s.baseColor[2]) * weight], pdf: chance.glass * through * facets * g1 * s.eta * s.eta };
  }

  const diffuse = wi[2] / Math.PI;
  const h = normalize(add(wo, wi));
  const d = density(h);
  const fresnel = Math.pow(Math.max(1 - dot(wo, h), 0), 5);
  const specular = (d * g2) / (4 * wo[2]);
  // The dielectric's layer reflects `layer` of the light that meets a facet. The diffuse part under it gets what the
  // layer does not reflect of all the light from wo, so the two together give back no more and no less than they
  // get. (Mitsuba's surface: glTF's mix as written, the rest by the facet the light meets.)
  const layer = s.specular * (F0 + (1 - F0) * fresnel);
  const under = s.mitsuba ? 1 - layer : 1 - layerAlbedo(s);
  const shiny = layer * specular * regain(s, F0 * s.specular);
  const opaque = (1 - s.metallic) * (1 - s.transmission);
  // Glass reflects by the facet the light meets, a thin wall of it as a smooth one would
  const mirrored = glass > 0 ? dielectric(s.thin ? wo[2] : dot(wo, h), s.eta) : 0;
  const glossy = glass * mirrored * specular * (s.mitsuba ? 1 : 1 / (s.thin ? s.once : s.through));
  const channel = (base: number): number =>
    opaque * (base * diffuse * under + shiny) + s.metallic * (base + (1 - base) * fresnel) * specular * regain(s, base) + glossy;
  const value: Vec3 = [channel(s.baseColor[0]), channel(s.baseColor[1]), channel(s.baseColor[2])];
  return { value, pdf: (1 - chance.facets - chance.glass) * diffuse + ((chance.facets + chance.glass * mirrored) * g1 * d) / (4 * wo[2]) };
}

/** A facet as wo sees them: a visible normal of the GGX distribution (Dupuy & Benyoub 2023, spherical caps) */
function facet(alpha: number, wo: Vec3, u1: number, u2: number): Vec3 {
  const std = normalize([wo[0] * alpha, wo[1] * alpha, wo[2]]);
  const phi = 2 * Math.PI * u1;
  const z = (1 - u2) * (1 + std[2]) - std[2];
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return normalize([(r * Math.cos(phi) + std[0]) * alpha, (r * Math.sin(phi) + std[1]) * alpha, z + std[2]]);
}

/** A direction to go on in, chosen by uLobe (which part) and u1, u2 (where); null when there is none */
export function sampleBsdf(s: Surface, wo: Vec3, uLobe: number, u1: number, u2: number): Vec3 | null {
  const chance = chances(s);
  if (uLobe < chance.facets + chance.glass) {
    // Glass reflects with Fresnel's chance and lets through otherwise: a thin wall as a smooth one would, with its
    // own facets for what it lets through; solid glass by the facet
    const pick = uLobe < chance.facets ? -1 : (uLobe - chance.facets) / chance.glass;
    const crosses = s.thin && pick >= dielectric(wo[2], s.eta);
    const m = facet(crosses ? thinAlpha(s.alpha, s.eta) : s.alpha, wo, u1, u2);
    const cos = dot(wo, m);
    const mirror = add(scale(m, 2 * cos), scale(wo, -1));
    if (crosses) return mirror[2] > 0 ? [mirror[0], mirror[1], -mirror[2]] : null;
    if (s.thin || pick < dielectric(cos, s.eta)) return mirror[2] > 0 ? mirror : null;
    const wi = add(scale(wo, -1 / s.eta), scale(m, cos / s.eta - Math.sqrt(Math.max(0, 1 - (1 - cos * cos) / (s.eta * s.eta)))));
    return wi[2] < 0 ? wi : null;
  }
  // Cosine-weighted
  const r = Math.sqrt(u1);
  const phi = 2 * Math.PI * u2;
  return [r * Math.cos(phi), r * Math.sin(phi), Math.sqrt(Math.max(0, 1 - u1))];
}
