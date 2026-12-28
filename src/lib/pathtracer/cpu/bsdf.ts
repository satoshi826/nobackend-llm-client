// The surface's scattering, in the frame where the shading normal is +z. wo points away from the surface towards
// where the path came from (z > 0), wi towards where it goes: z > 0 where the surface reflects, z < 0 where glass
// lets the light through. gpu/wgsl/bsdf.ts holds the same formulas in WGSL.
import { dielectric, sheenLobe } from '../albedo.ts';
import { LEAST_ALPHA, luminance, SMOOTH_TAIL } from '../prepare.ts';
import { add, at, dot, normalize, scale, type Vec3 } from '../vec.ts';

export interface Surface {
  baseColor: Vec3;
  metallic: number;
  /** GGX α = roughness² */
  alpha: number;
  /**
   * The dielectric's shiny layer: it reflects f0 + (specular − f0) (1 − cos)⁵ of the light that meets a facet, f0
   * head-on (layerF0) and `specular` at grazing angles
   */
  specular: number;
  f0: Vec3;
  /**
   * Of the light from wo, the share that facets of this roughness send back after one reflection, and that share
   * weighed by (1 − cos)⁵ at the facet (albedo.ts)
   */
  once: number;
  edge: number;
  /** 'once' over all the directions light may come from, for this roughness (albedo.ts) */
  mean: number;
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
  /**
   * A clear coat over all of it: its strength, its facets' α, and `once` and `edge` for those facets. Without it:
   * none.
   */
  coat?: { strength: number; alpha: number; once: number; edge: number };
  /**
   * The facets' α along the surface's x where it is not `alpha` (anisotropy): `alpha` is then the α along y. Not
   * for a thin wall's way through.
   */
  alphaX?: number;
  /** What the metal reflects head-on, where a thin film makes it another colour than baseColor (iridescence.ts) */
  mirror?: Vec3;
  /**
   * Sheen over the surface and under the coat: its colour, its roughness, and `albedo`, the table's sheen for wo and
   * that roughness (albedo.ts). Without it: none.
   */
  sheen?: { color: Vec3; roughness: number; albedo: number };
}

/**
 * The α of the facets with which a thin wall of glass lets light through: the two refractions nearly undo each
 * other, so it blurs less than it does in reflection. Kulla & Conty 2017 give the fit for a thin wall (their
 * slides, page 40, where 3.7 is a misprint for 3.4, as three-gpu-pathtracer notes); it is taken on α here, as
 * Cycles has it (its kernel's thin glass was read before this was written: NOTICE.txt)
 */
export const thinAlpha = (alpha: number, ior: number): number => Math.min(Math.max((alpha * 3.4 * (ior - 1) * (ior - 0.5) * (ior - 0.5)) / (ior * ior * ior), LEAST_ALPHA), 1);

/**
 * What facets of this alpha reflect and let through, over what GGX's density gives them, for a facet whose normal
 * has this cosine with the surface's. At the least alpha none leans further than SMOOTH_TAIL alphas from the
 * surface, and those that do not carry what GGX gives the ones beyond. Directions are still drawn by GGX's density,
 * which is what a surface reports: a path sent beyond carries nothing on.
 */
export function smoothFacets(alpha: number, cosine: number): number {
  // (The shader's alpha is in single precision: the least one is this)
  if (alpha > Math.fround(LEAST_ALPHA)) return 1;
  const z2 = cosine * cosine;
  return 1 - z2 > SMOOTH_TAIL * SMOOTH_TAIL * alpha * alpha * z2 ? 0 : 1 + 1 / (SMOOTH_TAIL * SMOOTH_TAIL);
}

/**
 * A thin wall of glass: a slab of two boundaries, with all the bounces between them summed (the series of a plate:
 * with f reflected at a boundary and t left by a way through, f + f·t²·(1-f)² / (1 - f²·t²) comes back and
 * t·(1-f)² / (1 - f²·t²) goes through; Cycles' thin wall, read before this was written: NOTICE.txt). Of the light
 * that meets it at `cosine`, each boundary reflecting Fresnel's share and each way through the inside leaving
 * baseColor at its slant there: what it reflects and what it lets through, for r, g and b, and the chance with which
 * a path is reflected, what the slab reflects without a colour.
 */
export function thinWall(baseColor: Vec3, cosine: number, eta: number): { reflected: Vec3; through: Vec3; chance: number } {
  const f = dielectric(cosine, eta);
  const inside = Math.sqrt(Math.max(1 - (1 - cosine * cosine) / (eta * eta), 1e-4));
  // What one colour of the light that meets it is reflected and let through
  const channel = (c: number): [number, number] => {
    const tint = Math.pow(c, 1 / inside);
    const through = (tint * (1 - f) * (1 - f)) / Math.max(1 - f * f * tint * tint, 1e-6);
    return [f + through * f * tint, through];
  };
  const [r, g, b] = [channel(baseColor[0]), channel(baseColor[1]), channel(baseColor[2])];
  return { reflected: [r[0], g[0], b[0]], through: [r[1], g[1], b[1]], chance: (2 * f) / (1 + f) };
}

/** What the dielectric's layer reflects head-on: Fresnel's share for its index of refraction, tinted, of its strength */
export function layerF0(specular: number, ior = 1.5, color: Vec3 = [1, 1, 1]): Vec3 {
  const r = ((ior - 1) / (ior + 1)) ** 2;
  return [Math.min(r * color[0], 1) * specular, Math.min(r * color[1], 1) * specular, Math.min(r * color[2], 1) * specular];
}

/**
 * What gives back the light that meets a second facet: the single reflection times this, for facets that reflect f0
 * head-on. Each further facet the light meets takes its share again (Kulla & Conty 2017: with F the facets' mean
 * reflection, f0 + (1 - f0) / 21, and E the mean of what leaves after one facet, F·E / (1 - F·(1 - E)), as
 * Cycles has it: NOTICE.txt): of the light that did not leave after one facet, `again` does in the end. Facets that
 * reflect everything send back everything.
 */
const regain = (s: Surface, f0: number): number => {
  if (s.mitsuba) return 1;
  // What a facet reflects over all the angles light meets it at (Schlick's Fresnel)
  const each = f0 + (1 - f0) / 21;
  const again = (each * s.mean) / (1 - each * (1 - s.mean));
  return 1 + (again * (1 - s.once)) / s.once;
};

/** The share of the light from wo that the dielectric's shiny layer reflects, over all directions, for r, g and b */
function layerAlbedo(s: Surface): Vec3 {
  const channel = (f0: number): number => (f0 * (s.once - s.edge) + s.specular * s.edge) * regain(s, f0);
  return [channel(s.f0[0]), channel(s.f0[1]), channel(s.f0[2])];
}

export const surfaceAlpha = (roughness: number): number => Math.max(roughness * roughness, LEAST_ALPHA);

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
  const shiny = luminance(layer);
  const under = luminance([(1 - layer[0]) * s.baseColor[0], (1 - layer[1]) * s.baseColor[1], (1 - layer[2]) * s.baseColor[2]]);
  return { facets: s.metallic + opaque * (shiny / (shiny + under)), glass: (1 - s.metallic) * s.transmission };
}

/** What a clear coat reflects head-on, of its strength */
const COAT_F0 = 0.04;

type Coat = NonNullable<Surface['coat']>;

/** What gives back the light that meets a second facet of the coat */
const coatRegain = (s: Surface, coat: Coat): number => (s.mitsuba ? 1 : 1 + (COAT_F0 * coat.strength * (1 - coat.once)) / coat.once);

/** The share of the light from wo that the clear coat reflects, over all directions: the rest reaches what is under it */
const coatAlbedo = (s: Surface, coat: Coat): number => coat.strength * (COAT_F0 * (coat.once - coat.edge) + coat.edge) * coatRegain(s, coat);

/**
 * The chance with which sampleBsdf takes the coat: what it reflects against what the surface under it gives back
 * of the rest, which is put at its colour's brightness (glass: all of it), and at 5% where it is darker
 */
function coatChance(s: Surface, coat: Coat): number {
  const albedo = coatAlbedo(s, coat);
  return albedo / (albedo + (1 - albedo) * brightness(s));
}

/** What a surface gives back of the light, roughly: its colour's brightness (glass: all of it), 5% at least */
function brightness(s: Surface): number {
  const colour = luminance(s.baseColor);
  return Math.max(colour + (1 - colour) * (1 - s.metallic) * s.transmission, 0.05);
}

type Sheen = NonNullable<Surface['sheen']>;

/**
 * Of the light from wo: the share the sheen reflects for a colour of 1, and what the lobe is multiplied by so
 * that this is never more than all of it (the lobe alone gives more at grazing angles when it is smooth)
 */
const sheenShare = (sheen: Sheen): { albedo: number; fit: number } => ({ albedo: Math.min(sheen.albedo, 1), fit: 1 / Math.max(sheen.albedo, 1) });

/** The chance with which sampleBsdf takes the sheen: what it reflects against what the surface under it gives back of the rest */
function sheenChance(s: Surface, sheen: Sheen): number {
  const { albedo } = sheenShare(sheen);
  const reflected = luminance(sheen.color) * albedo;
  return reflected / (reflected + (1 - Math.max(...sheen.color) * albedo) * brightness(s));
}

/** f(wo, wi)·cos(wi) and the density with which sampleBsdf picks wi (per solid angle) */
export function evalBsdf(s: Surface, wo: Vec3, wi: Vec3): { value: Vec3; pdf: number } {
  const under = evalUnderCoat(s, wo, wi);
  const coat = s.coat;
  if (!coat || !(coat.strength > 0) || !(wo[2] > 0) || wi[2] === 0) return under;
  const chance = coatChance(s, coat);
  let shine = 0;
  let pdf = 0;
  if (wi[2] > 0) {
    const h = normalize(add(wo, wi));
    const k = h[2] * h[2] * (coat.alpha * coat.alpha - 1) + 1;
    const d = (coat.alpha * coat.alpha) / (Math.PI * k * k);
    const lo = lambda(coat.alpha, wo);
    const li = lambda(coat.alpha, wi);
    const g2 = s.mitsuba ? 1 / ((1 + lo) * (1 + li)) : 1 / (1 + lo + li);
    const fresnel = Math.pow(Math.max(1 - dot(wo, h), 0), 5);
    shine = (coat.strength * (COAT_F0 + (1 - COAT_F0) * fresnel) * d * smoothFacets(coat.alpha, h[2]) * g2 * coatRegain(s, coat)) / (4 * wo[2]);
    pdf = d / ((1 + lo) * 4 * wo[2]);
  }
  const rest = 1 - coatAlbedo(s, coat);
  return { value: [under.value[0] * rest + shine, under.value[1] * rest + shine, under.value[2] * rest + shine], pdf: chance * pdf + (1 - chance) * under.pdf };
}

/**
 * The surface without its clear coat: the sheen over the rest. The rest gets what the sheen does not reflect of the
 * light from wo, by the brightest of the sheen colour's three (three.js's rule, with the lobe's own albedo).
 */
function evalUnderCoat(s: Surface, wo: Vec3, wi: Vec3): { value: Vec3; pdf: number } {
  const under = evalUnder(s, wo, wi);
  const sheen = s.sheen;
  if (!sheen || !(Math.max(...sheen.color) > 0) || !(wo[2] > 0) || wi[2] === 0) return under;
  const { albedo, fit } = sheenShare(sheen);
  const chance = sheenChance(s, sheen);
  const lobe = wi[2] > 0 ? sheenLobe(sheen.roughness, wo[2], wi[2], normalize(add(wo, wi))[2]) * fit : 0;
  const rest = 1 - Math.max(...sheen.color) * albedo;
  return {
    value: [under.value[0] * rest + sheen.color[0] * lobe, under.value[1] * rest + sheen.color[1] * lobe, under.value[2] * rest + sheen.color[2] * lobe],
    pdf: chance * (Math.max(wi[2], 0) / Math.PI) + (1 - chance) * under.pdf
  };
}

/** The surface without its clear coat and its sheen */
function evalUnder(s: Surface, wo: Vec3, wi: Vec3): { value: Vec3; pdf: number } {
  const none: { value: Vec3; pdf: number } = { value: [0, 0, 0], pdf: 0 };
  if (!(wo[2] > 0) || wi[2] === 0) return none;
  const a2 = s.alpha * s.alpha;
  const ax = s.alphaX;
  // Smith's Λ and the facets' density, for facets with one α or with two
  const shadow = (v: Vec3): number => (ax === undefined ? lambda(s.alpha, v) : (Math.sqrt(1 + (ax * ax * v[0] * v[0] + a2 * v[1] * v[1]) / (v[2] * v[2])) - 1) / 2);
  const lo = shadow(wo);
  const li = shadow(wi);
  const g1 = 1 / (1 + lo);
  const g2 = s.mitsuba ? g1 / (1 + li) : 1 / (1 + lo + li);
  const density = (h: Vec3): number => {
    if (ax !== undefined) {
      const stretched = (h[0] * h[0]) / (ax * ax) + (h[1] * h[1]) / a2 + h[2] * h[2];
      return 1 / (Math.PI * ax * s.alpha * stretched * stretched);
    }
    const k = h[2] * h[2] * (a2 - 1) + 1;
    return a2 / (Math.PI * k * k);
  };
  /** smoothFacets for the surface's own facets: two alphas (anisotropy) are not both the least */
  const smooth = (h: Vec3): number => (ax !== undefined ? 1 : smoothFacets(s.alpha, h[2]));
  const chance = chances(s);
  const glass = (1 - s.metallic) * s.transmission;
  // The glass gives back the light its facets lose, on both sides alike
  const kept = s.mitsuba ? 1 : 1 / s.through;

  if (wi[2] < 0) {
    if (!(glass > 0)) return none;
    if (s.thin) {
      // A thin wall lets through what a smooth one would (thinWall), into the mirror direction of a facet carried to
      // the other side
      const alpha = thinAlpha(s.alpha, s.eta);
      const h = normalize(add(wo, [wi[0], wi[1], -wi[2]]));
      const k = h[2] * h[2] * (alpha * alpha - 1) + 1;
      const d = (alpha * alpha) / (Math.PI * k * k);
      const from = 1 + lambda(alpha, wo);
      const shadowed = s.mitsuba ? 1 / (from * (1 + lambda(alpha, wi))) : 1 / (from + lambda(alpha, wi));
      const wall = thinWall(s.baseColor, wo[2], s.eta);
      return { value: scale(wall.through, (glass * d * smoothFacets(alpha, h[2]) * shadowed * kept) / (4 * wo[2])), pdf: (chance.glass * (1 - wall.chance) * d) / (from * 4 * wo[2]) };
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
    const weight = glass * through * facets * smooth(h) * g2 * kept;
    return { value: [Math.sqrt(s.baseColor[0]) * weight, Math.sqrt(s.baseColor[1]) * weight, Math.sqrt(s.baseColor[2]) * weight], pdf: chance.glass * through * facets * g1 * s.eta * s.eta };
  }

  const diffuse = wi[2] / Math.PI;
  const h = normalize(add(wo, wi));
  const d = density(h);
  const fresnel = Math.pow(Math.max(1 - dot(wo, h), 0), 5);
  const specular = (d * smooth(h) * g2) / (4 * wo[2]);
  // The dielectric's layer reflects `layer` of the light that meets a facet. The diffuse part under it gets what the
  // layer does not reflect of all the light from wo, so the two together give back no more and no less than they
  // get. (Mitsuba's surface: glTF's mix as written, the rest by the facet the light meets.)
  const whole = layerAlbedo(s);
  const opaque = (1 - s.metallic) * (1 - s.transmission);
  // Glass reflects by the facet the light meets, a thin wall of it as a smooth one would (thinWall)
  const wall = s.thin ? thinWall(s.baseColor, wo[2], s.eta) : undefined;
  const mirrored = glass > 0 ? (wall?.chance ?? dielectric(dot(wo, h), s.eta)) : 0;
  const glossy = glass * specular * (s.mitsuba ? 1 : 1 / (s.thin ? s.once : s.through));
  const channel = (c: number): number => {
    const base = at(s.baseColor, c);
    const f0 = at(s.f0, c);
    const layer = f0 + (s.specular - f0) * fresnel;
    const under = s.mitsuba ? 1 - layer : 1 - at(whole, c);
    const mirror = at(s.mirror ?? s.baseColor, c);
    return opaque * (base * diffuse * under + layer * specular * regain(s, f0)) + s.metallic * (mirror + (1 - mirror) * fresnel) * specular * regain(s, mirror) + glossy * (wall ? at(wall.reflected, c) : mirrored);
  };
  const value: Vec3 = [channel(0), channel(1), channel(2)];
  return { value, pdf: (1 - chance.facets - chance.glass) * diffuse + ((chance.facets + chance.glass * mirrored) * g1 * d) / (4 * wo[2]) };
}

/** A facet as wo sees them: a visible normal of the GGX distribution (Dupuy & Benyoub 2023, spherical caps) */
function facet(alpha: number, wo: Vec3, u1: number, u2: number, alphaX = alpha): Vec3 {
  const std = normalize([wo[0] * alphaX, wo[1] * alpha, wo[2]]);
  const phi = 2 * Math.PI * u1;
  const z = (1 - u2) * (1 + std[2]) - std[2];
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return normalize([(r * Math.cos(phi) + std[0]) * alphaX, (r * Math.sin(phi) + std[1]) * alpha, z + std[2]]);
}

/** A direction to go on in, chosen by uLobe (which part) and u1, u2 (where); null when there is none */
export function sampleBsdf(s: Surface, wo: Vec3, uLobe: number, u1: number, u2: number): Vec3 | null {
  const coat = s.coat;
  if (!coat || !(coat.strength > 0)) return sampleUnderCoat(s, wo, uLobe, u1, u2);
  const chance = coatChance(s, coat);
  if (uLobe >= chance) return sampleUnderCoat(s, wo, (uLobe - chance) / (1 - chance), u1, u2);
  const m = facet(coat.alpha, wo, u1, u2);
  const mirror = add(scale(m, 2 * dot(wo, m)), scale(wo, -1));
  return mirror[2] > 0 ? mirror : null;
}

function sampleUnderCoat(s: Surface, wo: Vec3, uLobe: number, u1: number, u2: number): Vec3 | null {
  const sheen = s.sheen;
  if (!sheen || !(Math.max(...sheen.color) > 0)) return sampleUnder(s, wo, uLobe, u1, u2);
  const chance = sheenChance(s, sheen);
  if (uLobe >= chance) return sampleUnder(s, wo, (uLobe - chance) / (1 - chance), u1, u2);
  return cosineWeighted(u1, u2);
}

function cosineWeighted(u1: number, u2: number): Vec3 {
  const r = Math.sqrt(u1);
  const phi = 2 * Math.PI * u2;
  return [r * Math.cos(phi), r * Math.sin(phi), Math.sqrt(Math.max(0, 1 - u1))];
}

function sampleUnder(s: Surface, wo: Vec3, uLobe: number, u1: number, u2: number): Vec3 | null {
  const chance = chances(s);
  if (uLobe < chance.facets + chance.glass) {
    // Glass reflects with Fresnel's chance and lets through otherwise: a thin wall as a smooth one would (thinWall),
    // with its own facets for what it lets through; solid glass by the facet
    const pick = uLobe < chance.facets ? -1 : (uLobe - chance.facets) / chance.glass;
    const crosses = s.thin && pick >= thinWall(s.baseColor, wo[2], s.eta).chance;
    const m = crosses ? facet(thinAlpha(s.alpha, s.eta), wo, u1, u2) : facet(s.alpha, wo, u1, u2, s.alphaX);
    const cos = dot(wo, m);
    const mirror = add(scale(m, 2 * cos), scale(wo, -1));
    if (crosses) return mirror[2] > 0 ? [mirror[0], mirror[1], -mirror[2]] : null;
    if (s.thin || pick < dielectric(cos, s.eta)) return mirror[2] > 0 ? mirror : null;
    const wi = add(scale(wo, -1 / s.eta), scale(m, cos / s.eta - Math.sqrt(Math.max(0, 1 - (1 - cos * cos) / (s.eta * s.eta)))));
    return wi[2] < 0 ? wi : null;
  }
  return cosineWeighted(u1, u2);
}
