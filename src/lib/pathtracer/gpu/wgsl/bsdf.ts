// The surface: its lobes, their values, densities and samples (cpu/bsdf.ts)
import { ALBEDO_SIZE, GLASS, GLASS_IORS, GLASS_IOR_STEP, GLASS_SIZE } from '../../albedo.ts';
import { HEADER } from '../../layout.ts';
import { FEATURE_ANISOTROPY, FEATURE_COAT, FEATURE_COAT_NORMAL, FEATURE_DIFFUSE_TRANSMISSION, FEATURE_IRIDESCENCE, FEATURE_METAL, FEATURE_NORMALS, FEATURE_SHEEN, FEATURE_SPECULAR, FEATURE_TRANSMISSION } from '../../prepare.ts';
import { has } from './storage.ts';

export const BSDF = /* wgsl */ `
// ---- the surface (cpu/bsdf.ts)

struct Bsdf { value: vec3f, pdf: f32 }

struct Surface {
  base: vec3f,
  metallic: f32,
  alpha: f32,
  // The dielectric's layer reflects f0 head-on and 'specular' at grazing angles
  specular: f32,
  f0: vec3f,
  // Of the light from wo, the share that facets of this roughness send back after one reflection, and that share
  // weighed by (1 - cos)^5 at the facet (albedo.ts)
  once: f32,
  edge: f32,
  // Mitsuba's surface: its masking-shadowing, and the light that meets a second facet lost
  mitsuba: bool,
  // The share of the dielectric that is glass
  transmission: f32,
  // Glass: the index of refraction on the far side over the one on wo's side
  eta: f32,
  // Glass: a thin wall, which light crosses without bending
  thin: bool,
  // Glass: of the light from wo, the share its facets reflect or let through at the first one they meet; for a thin
  // wall, 'once' of the facets that let through (thinAlpha) (albedo.ts)
  through: f32,
  // A clear coat over all of it: its strength (0: none), its facets' alpha, and 'once' and 'edge' for those facets
  coat: f32,
  coatAlpha: f32,
  coatOnce: f32,
  coatEdge: f32,
  // The coat's normal in the surface's frame (FEATURE_COAT_NORMAL; else (0, 0, 1))
  coatNormal: vec3f,
  // Sheen over the surface and under the coat: its colour and roughness, and the table's sheen for wo and that
  // roughness (albedo.ts)
  sheen: vec4f,
  sheenAlbedo: f32,
  // What the metal reflects head-on: base, or what a thin film makes of it (iridescence.ts)
  mirror: vec3f,
  // Glass under a thin film: what it reflects head-on with the film (r, g, b), and the film's strength (0: none)
  glassFilm: vec4f,
  // The facets' alpha along the surface's x: 'alpha', or more with anisotropy ('alpha' is then the one along y)
  alphaX: f32,
  // 'once' over all the directions light may come from, for this roughness (albedo.ts)
  mean: f32,
  // The diffuse part: the colour it reflects, and the colour it lets through to the far side, spread as it spreads
  // what it reflects (FEATURE_DIFFUSE_TRANSMISSION; else base and black)
  reflects: vec3f,
  crosses: vec3f,
}

// The alpha of the facets with which a thin wall of glass lets light through (cpu/bsdf.ts)
fn thinAlpha(alpha: f32, ior: f32) -> f32 {
  return clamp(alpha * 3.4 * (ior - 1.0) * (ior - 0.5) * (ior - 0.5) / (ior * ior * ior), 1e-3, 1.0);
}

// A thin wall of glass: a slab of two boundaries, with all the bounces between them (Cycles' thin wall). Of the light
// that meets it at 'cosine', for r, g and b: what it reflects and what it lets through, where each boundary reflects
// 'reflected' and each way through the inside leaves 'base' at its slant there; and the chance with which a path
// is reflected, what the slab reflects without a colour
struct Slab {
  reflected: vec3f,
  through: vec3f,
  chance: f32,
}

fn slab(reflected: vec3f, base: vec3f, cosine: f32, eta: f32) -> Slab {
  let inside = sqrt(max(1.0 - (1.0 - cosine * cosine) / (eta * eta), 1e-4));
  let tint = pow(base, vec3f(1.0 / inside));
  let kept = vec3f(1.0) - reflected;
  let through = tint * kept * kept / max(vec3f(1.0) - reflected * reflected * tint * tint, vec3f(1e-6));
  let clear = 2.0 * reflected / (vec3f(1.0) + reflected);
  return Slab(reflected + through * reflected * tint, through, (clear.x + clear.y + clear.z) / 3.0);
}

// What a smooth boundary reflects of unpolarized light that meets it at 'cosine' (Fresnel); eta: the far side's index
// over the near side's
fn dielectric(cosine: f32, eta: f32) -> f32 {
  let k = 1.0 - (1.0 - cosine * cosine) / (eta * eta);
  if (!(k > 0.0)) { return 1.0; }
  let far = sqrt(k);
  let s = (cosine - eta * far) / (cosine + eta * far);
  let p = (eta * cosine - far) / (eta * cosine + far);
  return (s * s + p * p) / 2.0;
}

// The glass's share for a cosine, a roughness and an index of refraction, seen from inside it or from outside,
// weighed from the eight entries around (albedo.ts)
fn glassAt(cosine: f32, roughness: f32, ior: f32, inside: bool) -> f32 {
  let at = max(vec2f(cosine, roughness) * ${GLASS_SIZE}.0 - 0.5, vec2f(0.0));
  let corner = min(floor(at), vec2f(${GLASS_SIZE - 2}.0));
  let f = at - corner;
  let depth = clamp((ior - 1.0) / ${GLASS_IOR_STEP}, 0.0, ${GLASS_IORS - 1}.0);
  let level = min(floor(depth), ${GLASS_IORS - 2}.0);
  let fz = depth - level;
  let side = select(${GLASS.outside}u, ${GLASS.inside}u, inside);
  var sum = 0.0;
  for (var n = 0u; n < 2u; n++) {
    let p = (tableWord(${HEADER.glass}u) >> 2u) + ((u32(level) + n) * ${GLASS_SIZE}u + u32(corner.y)) * ${GLASS_SIZE}u + u32(corner.x);
    let layer = (tables[p][side] * (1.0 - f.x) + tables[p + 1u][side] * f.x) * (1.0 - f.y) + (tables[p + ${GLASS_SIZE}u][side] * (1.0 - f.x) + tables[p + ${GLASS_SIZE + 1}u][side] * f.x) * f.y;
    sum += layer * select(1.0 - fz, fz, n == 1u);
  }
  return sum;
}

// once and edge for a cosine and a roughness, weighed from the four entries around (albedo.ts)
fn albedoAt(cosine: f32, roughness: f32) -> vec2f { return entriesAt(cosine, roughness).xy; }

// once, edge, sheen and mean
fn entriesAt(cosine: f32, roughness: f32) -> vec4f {
  let at = max(vec2f(cosine, roughness) * ${ALBEDO_SIZE}.0 - 0.5, vec2f(0.0));
  let corner = min(floor(at), vec2f(${ALBEDO_SIZE - 2}.0));
  let f = at - corner;
  let p = (tableWord(${HEADER.albedo}u) >> 2u) + u32(corner.y) * ${ALBEDO_SIZE}u + u32(corner.x);
  return (tables[p] * (1.0 - f.x) + tables[p + 1u] * f.x) * (1.0 - f.y) + (tables[p + ${ALBEDO_SIZE}u] * (1.0 - f.x) + tables[p + ${ALBEDO_SIZE + 1}u] * f.x) * f.y;
}

// The sheen's lobe (albedo.ts): the fit of its shadowing, then f·cos(wi) for a sheen colour of 1
fn sheenLambda(cosine: f32, alpha: f32) -> f32 {
  let t = (1.0 - alpha) * (1.0 - alpha);
  let a = mix(21.5473, 25.3245, t);
  let b = mix(3.82987, 3.32435, t);
  let c = mix(0.19823, 0.16801, t);
  let d = mix(-1.9776, -1.27393, t);
  let e = mix(-4.32054, -4.85967, t);
  if (cosine < 0.5) { return exp(a / (1.0 + b * pow(cosine, c)) + d * cosine + e); }
  let x = max(1.0 - cosine, 0.0);
  return exp(2.0 * (a / (1.0 + b * pow(0.5, c)) + d * 0.5 + e) - (a / (1.0 + b * pow(x, c)) + d * x + e));
}

fn sheenLobe(roughness: f32, cosO: f32, cosI: f32, cosH: f32) -> f32 {
  let rough = max(roughness, 0.07);
  let alpha = rough * rough;
  let d = (2.0 + 1.0 / alpha) * pow(max(1.0 - cosH * cosH, 0.001), 0.5 / alpha) / (2.0 * PI);
  return d / ((1.0 + sheenLambda(cosO, alpha) + sheenLambda(cosI, alpha)) * 4.0 * cosO);
}

// What gives back the light that meets a second facet: the single reflection times this, for facets that reflect
// f0 head-on. Each further facet takes its share again (cpu/bsdf.ts).
fn regain(s: Surface, f0: f32) -> f32 {
  let each = f0 + (1.0 - f0) / 21.0;
  let again = each * s.mean / (1.0 - each * (1.0 - s.mean));
  return select(1.0 + again * (1.0 - s.once) / s.once, 1.0, s.mitsuba);
}

// The share of the light from wo that the dielectric's shiny layer reflects, over all directions
fn layerAlbedo(s: Surface) -> vec3f {
  let once = s.f0 * (s.once - s.edge) + vec3f(s.specular * s.edge);
  return vec3f(once.x * regain(s, s.f0.x), once.y * regain(s, s.f0.y), once.z * regain(s, s.f0.z));
}

// A thin film over the surface (iridescence.ts): how much of r, g and b a path difference with a phase shift
// leaves, then what the surface must reflect head-on for Schlick's formula to give the film's reflection
fn filmSensitivity(opd: f32, shift: vec3f) -> vec3f {
  let phase = 2.0 * PI * opd * 1e-9;
  let value = vec3f(5.4856e-13, 4.4201e-13, 5.2481e-13);
  let position = vec3f(1.681e6, 1.7953e6, 2.2084e6);
  let variance = vec3f(4.3278e9, 9.3046e9, 6.6121e9);
  var xyz = value * sqrt(2.0 * PI * variance) * cos(position * phase + shift) * exp(-phase * phase * variance);
  xyz.x += 9.747e-14 * sqrt(2.0 * PI * 4.5282e9) * cos(2.2399e6 * phase + shift.x) * exp(-4.5282e9 * phase * phase);
  xyz /= 1.0685e-7;
  return vec3f(
    3.2404542 * xyz.x - 1.5371385 * xyz.y - 0.4985314 * xyz.z,
    -0.969266 * xyz.x + 1.8760108 * xyz.y + 0.041556 * xyz.z,
    0.0556434 * xyz.x - 0.2040259 * xyz.y + 1.0572252 * xyz.z);
}

fn filmF0(cosine: f32, base: vec3f, ior: f32, thickness: f32) -> vec3f {
  let fade = clamp(thickness / 0.03, 0.0, 1.0);
  let film = 1.0 + (ior - 1.0) * fade * fade * (3.0 - 2.0 * fade);
  let edge = pow(max(1.0 - cosine, 0.0), 5.0);
  let cos2Squared = 1.0 - (1.0 - cosine * cosine) / (film * film);
  if (cos2Squared < 0.0) { return vec3f(1.0); }
  let cos2 = sqrt(cos2Squared);
  let r0 = (film - 1.0) / (film + 1.0);
  let r12 = r0 * r0 + (1.0 - r0 * r0) * edge;
  let t121 = 1.0 - r12;
  let phi21 = select(PI, 0.0, film < 1.0);
  let opd = 2.0 * film * thickness * cos2;
  let root = sqrt(clamp(base, vec3f(0.0), vec3f(0.9999)));
  let under = (vec3f(1.0) + root) / (vec3f(1.0) - root);
  let head = (under - vec3f(film)) / (under + vec3f(film));
  let r23 = head * head + (vec3f(1.0) - head * head) * pow(max(1.0 - cos2, 0.0), 5.0);
  let r123 = clamp(r12 * r23, vec3f(1e-5), vec3f(0.9999));
  let rs = t121 * t121 * r23 / (vec3f(1.0) - r123);
  let phi = vec3f(phi21) + select(vec3f(0.0), vec3f(PI), under < vec3f(film));
  let first = (rs - vec3f(t121)) * sqrt(r123);
  let reflected = vec3f(r12) + rs + first * 2.0 * filmSensitivity(opd, phi) + first * sqrt(r123) * 2.0 * filmSensitivity(2.0 * opd, 2.0 * phi);
  return clamp((max(reflected, vec3f(0.0)) - vec3f(edge)) / max(1.0 - edge, 1e-4), vec3f(0.0), vec3f(1.0));
}

// Smith's lambda and the facets' density for the surface's own facets, which anisotropy gives two alphas
fn lambdaOf(s: Surface, v: vec3f) -> f32 {
  if (${has(FEATURE_ANISOTROPY)} && s.alphaX != s.alpha) {
    return (sqrt(1.0 + (s.alphaX * s.alphaX * v.x * v.x + s.alpha * s.alpha * v.y * v.y) / (v.z * v.z)) - 1.0) / 2.0;
  }
  return lambda(s.alpha, v);
}

fn densityOf(s: Surface, h: vec3f) -> f32 {
  let a2 = s.alpha * s.alpha;
  if (${has(FEATURE_ANISOTROPY)} && s.alphaX != s.alpha) {
    let stretched = h.x * h.x / (s.alphaX * s.alphaX) + h.y * h.y / a2 + h.z * h.z;
    return 1.0 / (PI * s.alphaX * s.alpha * stretched * stretched);
  }
  let k = h.z * h.z * (a2 - 1.0) + 1.0;
  return a2 / (PI * k * k);
}

fn lambda(alpha: f32, v: vec3f) -> f32 {
  let z2 = v.z * v.z;
  return (sqrt(1.0 + alpha * alpha * (1.0 - z2) / z2) - 1.0) / 2.0;
}

fn luminance(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// The chances with which sampleBsdf takes a part: x the mirror direction of a microfacet (metal, the dielectric's
// layer), y a microfacet of the glass, which reflects or lets through; a diffuse direction otherwise
fn chances(s: Surface) -> vec2f {
  var opaque = 1.0 - s.metallic;
  var glass = 0.0;
  if (${has(FEATURE_TRANSMISSION)}) {
    glass = opaque * s.transmission;
    opaque *= 1.0 - s.transmission;
  }
  if (${has(FEATURE_SPECULAR)} && s.specular > 0.0) {
    let layer = layerAlbedo(s);
    let shiny = luminance(layer);
    var colour = s.base;
    if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) { colour = s.reflects + s.crosses; }
    return vec2f(s.metallic + opaque * (shiny / (shiny + luminance((vec3f(1.0) - layer) * colour))), glass);
  }
  return vec2f(s.metallic, glass);
}

// What gives back the light that meets a second facet of the clear coat, which reflects 4% head-on
fn coatRegain(s: Surface) -> f32 { return select(1.0 + 0.04 * s.coat * (1.0 - s.coatOnce) / s.coatOnce, 1.0, s.mitsuba); }

// The share of the light from wo that the clear coat reflects, over all directions
fn coatAlbedo(s: Surface) -> f32 { return s.coat * (0.04 * (s.coatOnce - s.coatEdge) + s.coatEdge) * coatRegain(s); }

// The chance with which sampleBsdf takes the coat: what it reflects against what the surface under it gives back
// of the rest, put at its colour's brightness (glass: all of it), and at 5% where it is darker
fn coatChance(s: Surface) -> f32 {
  let albedo = coatAlbedo(s);
  return albedo / (albedo + (1.0 - albedo) * brightness(s));
}

// What a surface gives back of the light, roughly: its colour's brightness (glass: all of it), 5% at least
fn brightness(s: Surface) -> f32 {
  let colour = luminance(s.base);
  return max(colour + (1.0 - colour) * (1.0 - s.metallic) * s.transmission, 0.05);
}

fn sheenTop(s: Surface) -> f32 { return max(s.sheen.x, max(s.sheen.y, s.sheen.z)); }

// The chance with which sampleBsdf takes the sheen: what it reflects against what the surface under it gives back
// of the rest
fn sheenChance(s: Surface) -> f32 {
  let albedo = min(s.sheenAlbedo, 1.0);
  let reflected = luminance(s.sheen.xyz) * albedo;
  return reflected / (reflected + (1.0 - sheenTop(s) * albedo) * brightness(s));
}

// f(wo, wi)·cos(wi) and the density with which sampleBsdf picks wi. wi.z < 0: through glass.
fn evalBsdf(s: Surface, wo: vec3f, wi: vec3f) -> Bsdf {
  let under = evalUnderCoat(s, wo, wi);
  if (!(${has(FEATURE_COAT)} && s.coat > 0.0 && wo.z > 0.0 && wi.z != 0.0)) { return under; }
  let chance = coatChance(s);
  var shine = 0.0;
  var pdf = 0.0;
  // The cosines with the coat's normal
  var co = wo.z;
  var ci = wi.z;
  if (${has(FEATURE_COAT_NORMAL)}) {
    co = dot(wo, s.coatNormal);
    ci = dot(wi, s.coatNormal);
  }
  if (wi.z > 0.0 && ci > 0.0) {
    let h = normalize(wo + wi);
    var hz = h.z;
    if (${has(FEATURE_COAT_NORMAL)}) { hz = dot(h, s.coatNormal); }
    let k = hz * hz * (s.coatAlpha * s.coatAlpha - 1.0) + 1.0;
    let d = s.coatAlpha * s.coatAlpha / (PI * k * k);
    let lo = lambda(s.coatAlpha, vec3f(0.0, 0.0, co));
    let li = lambda(s.coatAlpha, vec3f(0.0, 0.0, ci));
    let g2 = select(1.0 / (1.0 + lo + li), 1.0 / ((1.0 + lo) * (1.0 + li)), s.mitsuba);
    let fresnel = pow(max(1.0 - dot(wo, h), 0.0), 5.0);
    shine = s.coat * (0.04 + 0.96 * fresnel) * d * g2 * coatRegain(s) / (4.0 * co);
    pdf = d / ((1.0 + lo) * 4.0 * co);
  }
  return Bsdf(under.value * (1.0 - coatAlbedo(s)) + vec3f(shine), chance * pdf + (1.0 - chance) * under.pdf);
}

// The surface without its clear coat: the sheen over the rest, which gets what the sheen does not reflect of the
// light from wo. The lobe is scaled so that it never reflects more than all of it.
fn evalUnderCoat(s: Surface, wo: vec3f, wi: vec3f) -> Bsdf {
  var under = evalUnder(s, wo, wi);
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) {
    let far = crossing(s, wo, wi);
    under = Bsdf(under.value + far.value, under.pdf + far.pdf);
  }
  if (!(${has(FEATURE_SHEEN)} && sheenTop(s) > 0.0 && wo.z > 0.0 && wi.z != 0.0)) { return under; }
  let chance = sheenChance(s);
  var lobe = 0.0;
  if (wi.z > 0.0) { lobe = sheenLobe(s.sheen.w, wo.z, wi.z, normalize(wo + wi).z) / max(s.sheenAlbedo, 1.0); }
  let rest = 1.0 - sheenTop(s) * min(s.sheenAlbedo, 1.0);
  return Bsdf(under.value * rest + s.sheen.xyz * lobe, chance * (max(wi.z, 0.0) / PI) + (1.0 - chance) * under.pdf);
}

// The surface without its clear coat and its sheen
fn evalUnder(s: Surface, wo: vec3f, wi: vec3f) -> Bsdf {
  if (!(wo.z > 0.0) || wi.z == 0.0) { return Bsdf(vec3f(0.0), 0.0); }
  let base = s.base;
  let metallic = s.metallic;
  let lo = lambdaOf(s, wo);
  let li = lambdaOf(s, wi);
  let g1 = 1.0 / (1.0 + lo);
  let g2 = select(1.0 / (1.0 + lo + li), g1 / (1.0 + li), s.mitsuba);
  let chance = chances(s);
  var opaque = 1.0 - metallic;
  var glass = 0.0;
  // The glass gives back the light its facets lose, on both sides alike
  var kept = 1.0;
  if (${has(FEATURE_TRANSMISSION)}) {
    glass = opaque * s.transmission;
    opaque *= 1.0 - s.transmission;
    if (!s.mitsuba) { kept = 1.0 / s.through; }
  }

  if (wi.z < 0.0) {
    if (!(${has(FEATURE_TRANSMISSION)} && glass > 0.0)) { return Bsdf(vec3f(0.0), 0.0); }
    if (s.thin) {
      // A thin wall lets through what a smooth one would (thinWall), into the mirror direction of a facet carried to
      // the other side
      let alpha = thinAlpha(s.alpha, s.eta);
      let h = normalize(wo + vec3f(wi.xy, -wi.z));
      let k = h.z * h.z * (alpha * alpha - 1.0) + 1.0;
      let d = alpha * alpha / (PI * k * k);
      let seen = 1.0 + lambda(alpha, wo);
      let shadowed = select(1.0 / (seen + lambda(alpha, wi)), 1.0 / (seen * (1.0 + lambda(alpha, wi))), s.mitsuba);
      let wall = thinWall(s, wo.z);
      return Bsdf(wall.through * (glass * d * shadowed * kept / (4.0 * wo.z)), chance.y * (1.0 - wall.chance) * d / (seen * 4.0 * wo.z));
    }
    // Refraction at a facet (Walter et al. 2007). Radiance is carried against the light, so it scales by the
    // square of the indices' ratio, which cancels the eta² of the formula.
    let sum = wo + wi * s.eta;
    let h = normalize(select(sum, -sum, sum.z < 0.0));
    let oh = dot(wo, h);
    let ih = dot(wi, h);
    if (!(oh > 0.0 && ih < 0.0)) { return Bsdf(vec3f(0.0), 0.0); }
    let d = densityOf(s, h);
    let bend = oh + s.eta * ih;
    let facets = oh * -ih * d / (wo.z * bend * bend);
    // Solid glass is entered and left: each crossing tints by the root of the colour
    if (${has(FEATURE_IRIDESCENCE)} && s.glassFilm.w > 0.0) {
      let filmed = vec4f(1.0) - filmedGlass(s, oh);
      return Bsdf(sqrt(base) * (glass * filmed.xyz * facets * g2 * kept), chance.y * filmed.w * facets * g1 * s.eta * s.eta);
    }
    let through = 1.0 - dielectric(oh, s.eta);
    return Bsdf(sqrt(base) * (glass * through * facets * g2 * kept), chance.y * through * facets * g1 * s.eta * s.eta);
  }

  let diffuse = wi.z / PI;
  // The diffuse part's colour, and the density with which its reflection is picked
  var colour = base;
  var picked = diffuse;
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) {
    colour = s.reflects;
    picked *= 1.0 - crossChance(s);
  }
  let h = normalize(wo + wi);
  let d = densityOf(s, h);
  let fresnel = pow(max(1.0 - dot(wo, h), 0.0), 5.0);
  let facets = d * g2 / (4.0 * wo.z);
  var mirrors = metallic * (s.mirror + (vec3f(1.0) - s.mirror) * fresnel) * facets;
  if (${has(FEATURE_METAL)} && !s.mitsuba) { mirrors *= vec3f(regain(s, s.mirror.x), regain(s, s.mirror.y), regain(s, s.mirror.z)); }
  var mirrored = 0.0;
  if (${has(FEATURE_TRANSMISSION)} && glass > 0.0) {
    // Glass reflects by the facet the light meets, a thin wall of it as a smooth one would (thinWall)
    let regained = select(1.0 / select(s.through, s.once, s.thin), 1.0, s.mitsuba);
    let cosine = dot(wo, h);
    if (s.thin) {
      let wall = thinWall(s, wo.z);
      mirrored = wall.chance;
      mirrors += glass * wall.reflected * facets * regained;
    } else if (${has(FEATURE_IRIDESCENCE)} && s.glassFilm.w > 0.0) {
      let filmed = filmedGlass(s, cosine);
      mirrored = filmed.w;
      mirrors += glass * filmed.xyz * facets * regained;
    } else {
      mirrored = dielectric(cosine, s.eta);
      mirrors += vec3f(glass * mirrored * facets * regained);
    }
  }
  let pdf = (1.0 - chance.x - chance.y) * picked + (chance.x + chance.y * mirrored) * g1 * d / (4.0 * wo.z);
  if (${has(FEATURE_SPECULAR)} && s.specular > 0.0) {
    // The dielectric's layer reflects 'layer' of the light that meets a facet. The diffuse part under it gets what
    // the layer does not reflect of all the light from wo, so the two together give back what they get. (Mitsuba's
    // surface: glTF's mix as written, the rest by the facet the light meets.)
    let layer = s.f0 + (vec3f(s.specular) - s.f0) * fresnel;
    let under = select(vec3f(1.0) - layerAlbedo(s), vec3f(1.0) - layer, s.mitsuba);
    let regained = vec3f(regain(s, s.f0.x), regain(s, s.f0.y), regain(s, s.f0.z));
    return Bsdf(opaque * (colour * under * diffuse + layer * regained * facets) + mirrors, pdf);
  }
  return Bsdf(opaque * colour * diffuse + mirrors, pdf);
}

// The chance with which the diffuse part, once picked, sends a path to the far side: by the brightness of what it
// lets through against what it reflects
fn crossChance(s: Surface) -> f32 {
  let far = luminance(s.crosses);
  return select(0.0, far / (far + luminance(s.reflects)), far > 0.0);
}

// What the diffuse part lets through to the far side (FEATURE_DIFFUSE_TRANSMISSION), for wi under the surface: f·cos
// and its density. Under the dielectric's layer, it gets what the layer does not reflect, as what it reflects does.
fn crossing(s: Surface, wo: vec3f, wi: vec3f) -> Bsdf {
  if (!(wo.z > 0.0 && wi.z < 0.0 && luminance(s.crosses) > 0.0)) { return Bsdf(vec3f(0.0), 0.0); }
  let chance = chances(s);
  var opaque = 1.0 - s.metallic;
  if (${has(FEATURE_TRANSMISSION)}) { opaque *= 1.0 - s.transmission; }
  var under = vec3f(1.0);
  if (${has(FEATURE_SPECULAR)} && s.specular > 0.0) { under = vec3f(1.0) - layerAlbedo(s); }
  let diffuse = -wi.z / PI;
  return Bsdf(opaque * s.crosses * under * diffuse, (1.0 - chance.x - chance.y) * crossChance(s) * diffuse);
}

// What glass under a film (Surface.glassFilm) reflects of the light that meets it at 'cosine', for r, g and b, and
// the chance with which a path is reflected there (their mean); what it does not reflect it lets through
fn filmedGlass(s: Surface, cosine: f32) -> vec4f {
  let film = s.glassFilm.xyz + (vec3f(1.0) - s.glassFilm.xyz) * pow(max(1.0 - cosine, 0.0), 5.0);
  let reflected = mix(vec3f(dielectric(cosine, s.eta)), film, s.glassFilm.w);
  return vec4f(reflected, (reflected.x + reflected.y + reflected.z) / 3.0);
}

// The chance with which a path is reflected by solid glass it meets at 'cosine' (with a film: filmedGlass)
fn glassChance(s: Surface, cosine: f32) -> f32 {
  if (${has(FEATURE_IRIDESCENCE)} && s.glassFilm.w > 0.0) { return filmedGlass(s, cosine).w; }
  return dielectric(cosine, s.eta);
}

// What a thin wall of glass reflects and lets through of the light that meets it at 'cosine' (slab), each of its
// boundaries as a smooth one, under a film as filmedGlass says
fn thinWall(s: Surface, cosine: f32) -> Slab {
  var reflected = vec3f(dielectric(cosine, s.eta));
  if (${has(FEATURE_IRIDESCENCE)} && s.glassFilm.w > 0.0) { reflected = filmedGlass(s, cosine).xyz; }
  return slab(reflected, s.base, cosine, s.eta);
}

// A visible normal of the GGX distribution (Dupuy & Benyoub 2023, spherical caps)
fn facet(alphaX: f32, alpha: f32, wo: vec3f, u1: f32, u2: f32) -> vec3f {
  let stretched = normalize(vec3f(wo.x * alphaX, wo.y * alpha, wo.z));
  let phi = 2.0 * PI * u1;
  let z = (1.0 - u2) * (1.0 + stretched.z) - stretched.z;
  let r = sqrt(max(0.0, 1.0 - z * z));
  return normalize(vec3f((r * cos(phi) + stretched.x) * alphaX, (r * sin(phi) + stretched.y) * alpha, z + stretched.z));
}

// A direction to go on in; all zero when there is none
fn sampleBsdf(s: Surface, wo: vec3f, uLobe: f32, u1: f32, u2: f32) -> vec3f {
  if (!(${has(FEATURE_COAT)} && s.coat > 0.0)) { return sampleUnderCoat(s, wo, uLobe, u1, u2); }
  let chance = coatChance(s);
  if (uLobe >= chance) { return sampleUnderCoat(s, wo, (uLobe - chance) / (1.0 - chance), u1, u2); }
  if (${has(FEATURE_COAT_NORMAL)}) {
    // In a frame about the coat's normal, as SHADING makes one about ns
    let n = s.coatNormal;
    let sgn = select(-1.0, 1.0, n.z >= 0.0);
    let fa = -1.0 / (sgn + n.z);
    let fb = n.x * n.y * fa;
    let t = vec3f(1.0 + sgn * n.x * n.x * fa, sgn * fb, -sgn * n.x);
    let b = vec3f(fb, sgn + n.y * n.y * fa, -n.y);
    let local = vec3f(dot(wo, t), dot(wo, b), dot(wo, n));
    let m = facet(s.coatAlpha, s.coatAlpha, local, u1, u2);
    let mirror = m * (2.0 * dot(local, m)) - local;
    let back = t * mirror.x + b * mirror.y + n * mirror.z;
    return select(vec3f(0.0), back, mirror.z > 0.0 && back.z > 0.0);
  }
  let m = facet(s.coatAlpha, s.coatAlpha, wo, u1, u2);
  let mirror = m * (2.0 * dot(wo, m)) - wo;
  return select(vec3f(0.0), mirror, mirror.z > 0.0);
}

fn sampleUnderCoat(s: Surface, wo: vec3f, uLobe: f32, u1: f32, u2: f32) -> vec3f {
  if (!(${has(FEATURE_SHEEN)} && sheenTop(s) > 0.0)) { return sampleUnder(s, wo, uLobe, u1, u2); }
  let chance = sheenChance(s);
  if (uLobe >= chance) { return sampleUnder(s, wo, (uLobe - chance) / (1.0 - chance), u1, u2); }
  return cosineWeighted(u1, u2);
}

fn cosineWeighted(u1: f32, u2: f32) -> vec3f {
  let r = sqrt(u1);
  let phi = 2.0 * PI * u2;
  return vec3f(r * cos(phi), r * sin(phi), sqrt(max(0.0, 1.0 - u1)));
}

fn sampleUnder(s: Surface, wo: vec3f, uLobe: f32, u1: f32, u2: f32) -> vec3f {
  let chance = chances(s);
  if (uLobe < chance.x + chance.y) {
    // Glass reflects with Fresnel's chance and lets through otherwise: a thin wall as a smooth one would (thinWall),
    // with its own facets for what it lets through; solid glass by the facet
    var pick = -1.0;
    var crosses = false;
    var alpha = s.alpha;
    if (${has(FEATURE_TRANSMISSION)} && uLobe >= chance.x) {
      pick = (uLobe - chance.x) / chance.y;
      crosses = s.thin && pick >= thinWall(s, wo.z).chance;
      if (crosses) { alpha = thinAlpha(alpha, s.eta); }
    }
    // A facet, then the mirror direction
    let m = facet(select(s.alphaX, alpha, crosses), alpha, wo, u1, u2);
    let cosine = dot(wo, m);
    let mirror = m * (2.0 * cosine) - wo;
    if (crosses) { return select(vec3f(0.0), vec3f(mirror.xy, -mirror.z), mirror.z > 0.0); }
    if (${has(FEATURE_TRANSMISSION)} && !s.thin && pick >= glassChance(s, cosine)) {
      let wi = wo * (-1.0 / s.eta) + m * (cosine / s.eta - sqrt(max(0.0, 1.0 - (1.0 - cosine * cosine) / (s.eta * s.eta))));
      return select(vec3f(0.0), wi, wi.z < 0.0);
    }
    return select(vec3f(0.0), mirror, mirror.z > 0.0);
  }
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) {
    // The diffuse part: to the far side, or back
    if ((uLobe - chance.x - chance.y) / (1.0 - chance.x - chance.y) < crossChance(s)) {
      let far = cosineWeighted(u1, u2);
      return vec3f(far.xy, -far.z);
    }
  }
  return cosineWeighted(u1, u2);
}

// What the surface sends towards wo of the light from wi (in world space), and the density of wi. A direction counts
// where it leaves on wi's side of the true surface; with 'bent', the direction on the other side that is mirrored to
// wi counts too.
fn scatter(s: Surface, tangent: vec3f, bitangent: vec3f, ns: vec3f, ng: vec3f, bent: bool, wo: vec3f, wi: vec3f) -> Bsdf {
  let side = dot(wi, ng);
  let local = vec3f(dot(wi, tangent), dot(wi, bitangent), dot(wi, ns));
  var bsdf = Bsdf(vec3f(0.0), 0.0);
  if (local.z * side > 0.0) { bsdf = evalBsdf(s, wo, local); }
  if (${has(FEATURE_NORMALS)} && bent) {
    let across = wi - ng * (2.0 * side);
    let other = vec3f(dot(across, tangent), dot(across, bitangent), dot(across, ns));
    if (other.z * side > 0.0) {
      let mirrored = evalBsdf(s, wo, other);
      bsdf = Bsdf(bsdf.value + mirrored.value, bsdf.pdf + mirrored.pdf);
    }
  }
  return bsdf;
}
`;
