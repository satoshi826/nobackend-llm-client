// The surface: its lobes, their values, densities and samples (cpu/bsdf.ts; gpu/wgsl/bsdf.ts)
import { ALBEDO_SIZE, GLASS, GLASS_IORS, GLASS_IOR_STEP, GLASS_SIZE } from '../../albedo.ts';
import { HEADER } from '../../layout.ts';
import { LEAST_ALPHA, SMOOTH_TAIL, FEATURE_ANISOTROPY, FEATURE_COAT, FEATURE_COAT_NORMAL, FEATURE_DIFFUSE_TRANSMISSION, FEATURE_IRIDESCENCE, FEATURE_METAL, FEATURE_SHEEN, FEATURE_SPECULAR, FEATURE_TRANSMISSION } from '../../prepare.ts';
import { has } from './storage.ts';

export const BSDF = /* glsl */ `
// ---- the surface (cpu/bsdf.ts)

struct Bsdf { vec3 value; float pdf; };

struct Surface {
  vec3 base;
  float metallic;
  float alpha;
  // The dielectric's layer reflects f0 head-on and 'specular' at grazing angles
  float specular;
  vec3 f0;
  // Of the light from wo, the share that facets of this roughness send back after one reflection, and that share
  // weighed by (1 - cos)^5 at the facet (albedo.ts)
  float once;
  float edge;
  // The share of the dielectric that is glass
  float transmission;
  // Glass: the index of refraction on the far side over the one on wo's side
  float eta;
  // Glass: a thin wall, which light crosses without bending
  bool thin;
  // Glass: of the light from wo, the share its facets reflect or let through at the first one they meet; for a thin
  // wall, 'once' of the facets that let through (thinAlpha) (albedo.ts)
  float through;
  // A clear coat over all of it: its strength (0: none), its facets' alpha, and 'once' and 'edge' for those facets
  float coat;
  float coatAlpha;
  float coatOnce;
  float coatEdge;
  // The coat's normal in the surface's frame (FEATURE_COAT_NORMAL; else (0, 0, 1))
  vec3 coatNormal;
  // Sheen over the surface and under the coat: its colour and roughness, and the table's sheen for wo and that
  // roughness (albedo.ts)
  vec4 sheen;
  float sheenAlbedo;
  // What the metal reflects head-on: base, or what a thin film makes of it (iridescence.ts)
  vec3 mirror;
  // Glass under a thin film: what it reflects head-on with the film (r, g, b), and the film's strength (0: none)
  vec4 glassFilm;
  // The facets' alpha along the surface's x: 'alpha', or more with anisotropy ('alpha' is then the one along y)
  float alphaX;
  // 'once' over all the directions light may come from, for this roughness (albedo.ts)
  float mean;
  // The diffuse part: the colour it reflects, and the colour it lets through to the far side, spread as it spreads
  // what it reflects (FEATURE_DIFFUSE_TRANSMISSION; else base and black)
  vec3 reflects;
  vec3 crosses;
};

// The alpha of the facets with which a thin wall of glass lets light through (cpu/bsdf.ts)
float thinAlpha(float alpha, float ior) {
  return clamp(alpha * 3.4 * (ior - 1.0) * (ior - 0.5) * (ior - 0.5) / (ior * ior * ior), ${LEAST_ALPHA}, 1.0);
}

// A thin wall of glass: a slab of two boundaries, with all the bounces between them (Cycles' thin wall: cpu/bsdf.ts). Of the light
// that meets it at 'cosine', for r, g and b: what it reflects and what it lets through, where each boundary reflects
// 'reflected' and each way through the inside leaves 'base' at its slant there; and the chance with which a path
// is reflected, what the slab reflects without a colour
struct Slab {
  vec3 reflected;
  vec3 through;
  float chance;
};

Slab slab(vec3 reflected, vec3 base, float cosine, float eta) {
  float inside = sqrt(max(1.0 - (1.0 - cosine * cosine) / (eta * eta), 1e-4));
  vec3 tint = pow(base, vec3(1.0 / inside));
  vec3 kept = vec3(1.0) - reflected;
  vec3 through = tint * kept * kept / max(vec3(1.0) - reflected * reflected * tint * tint, vec3(1e-6));
  vec3 clear = 2.0 * reflected / (vec3(1.0) + reflected);
  return Slab(reflected + through * reflected * tint, through, (clear.x + clear.y + clear.z) / 3.0);
}

// Functions used before they are defined (around: shading.ts)
vec3 around(vec3 n, vec3 local);
vec4 entriesAt(float cosine, float roughness);
float lambda(float alpha, vec3 v);
float brightness(Surface s);
Bsdf evalUnderCoat(Surface s, vec3 wo, vec3 wi);
Bsdf evalUnder(Surface s, vec3 wo, vec3 wi);
float crossChance(Surface s);
Bsdf crossing(Surface s, vec3 wo, vec3 wi);
vec4 filmedGlass(Surface s, float cosine);
Slab thinWall(Surface s, float cosine);
vec3 sampleUnderCoat(Surface s, vec3 wo, float uLobe, float u1, float u2);
vec3 cosineWeighted(float u1, float u2);
vec3 sampleUnder(Surface s, vec3 wo, float uLobe, float u1, float u2);

// What a smooth boundary reflects of unpolarized light that meets it at 'cosine' (Fresnel); eta: the far side's index
// over the near side's
float dielectric(float cosine, float eta) {
  float k = 1.0 - (1.0 - cosine * cosine) / (eta * eta);
  if (!(k > 0.0)) return 1.0;
  float far = sqrt(k);
  float s = (cosine - eta * far) / (cosine + eta * far);
  float p = (eta * cosine - far) / (eta * cosine + far);
  return (s * s + p * p) / 2.0;
}

// The glass's share for a cosine, a roughness and an index of refraction, seen from inside it or from outside,
// weighed from the eight entries around (albedo.ts)
float glassAt(float cosine, float roughness, float ior, bool inside) {
  vec2 at = max(vec2(cosine, roughness) * ${GLASS_SIZE}.0 - 0.5, vec2(0.0));
  vec2 corner = min(floor(at), vec2(${GLASS_SIZE - 2}.0));
  vec2 f = at - corner;
  float depth = clamp((ior - 1.0) / ${GLASS_IOR_STEP}, 0.0, ${GLASS_IORS - 1}.0);
  float level = min(floor(depth), ${GLASS_IORS - 2}.0);
  float fz = depth - level;
  uint side = (inside ? ${GLASS.inside}u : ${GLASS.outside}u);
  float sum = 0.0;
  for (uint n = 0u; n < 2u; n++) {
    uint p = (tableWord(${HEADER.glass}u) >> 2u) + ((uint(level) + n) * ${GLASS_SIZE}u + uint(corner.y)) * ${GLASS_SIZE}u + uint(corner.x);
    float layer = (F(uTables, p)[side] * (1.0 - f.x) + F(uTables, p + 1u)[side] * f.x) * (1.0 - f.y) + (F(uTables, p + ${GLASS_SIZE}u)[side] * (1.0 - f.x) + F(uTables, p + ${GLASS_SIZE + 1}u)[side] * f.x) * f.y;
    sum += layer * (n == 1u ? fz : 1.0 - fz);
  }
  return sum;
}

// once and edge for a cosine and a roughness, weighed from the four entries around (albedo.ts)
vec2 albedoAt(float cosine, float roughness) { return entriesAt(cosine, roughness).xy; }

// once, edge, sheen and mean
vec4 entriesAt(float cosine, float roughness) {
  vec2 at = max(vec2(cosine, roughness) * ${ALBEDO_SIZE}.0 - 0.5, vec2(0.0));
  vec2 corner = min(floor(at), vec2(${ALBEDO_SIZE - 2}.0));
  vec2 f = at - corner;
  uint p = (tableWord(${HEADER.albedo}u) >> 2u) + uint(corner.y) * ${ALBEDO_SIZE}u + uint(corner.x);
  return (F(uTables, p) * (1.0 - f.x) + F(uTables, p + 1u) * f.x) * (1.0 - f.y) + (F(uTables, p + ${ALBEDO_SIZE}u) * (1.0 - f.x) + F(uTables, p + ${ALBEDO_SIZE + 1}u) * f.x) * f.y;
}

// The sheen's lobe (albedo.ts): the fit of its shadowing, then f·cos(wi) for a sheen colour of 1
float sheenLambda(float cosine, float alpha) {
  float t = (1.0 - alpha) * (1.0 - alpha);
  float a = mix(21.5473, 25.3245, t);
  float b = mix(3.82987, 3.32435, t);
  float c = mix(0.19823, 0.16801, t);
  float d = mix(-1.9776, -1.27393, t);
  float e = mix(-4.32054, -4.85967, t);
  if (cosine < 0.5) return exp(a / (1.0 + b * pow(cosine, c)) + d * cosine + e);
  float x = max(1.0 - cosine, 0.0);
  return exp(2.0 * (a / (1.0 + b * pow(0.5, c)) + d * 0.5 + e) - (a / (1.0 + b * pow(x, c)) + d * x + e));
}

float sheenLobe(float roughness, float cosO, float cosI, float cosH) {
  float rough = max(roughness, 0.07);
  float alpha = rough * rough;
  float d = (2.0 + 1.0 / alpha) * pow(max(1.0 - cosH * cosH, 0.001), 0.5 / alpha) / (2.0 * PI);
  return d / ((1.0 + sheenLambda(cosO, alpha) + sheenLambda(cosI, alpha)) * 4.0 * cosO);
}

// What gives back the light that meets a second facet: the single reflection times this, for facets that reflect
// f0 head-on. Each further facet takes its share again (cpu/bsdf.ts).
float regain(Surface s, float f0) {
  float each = f0 + (1.0 - f0) / 21.0;
  float again = each * s.mean / (1.0 - each * (1.0 - s.mean));
  return 1.0 + again * (1.0 - s.once) / s.once;
}

// The share of the light from wo that the dielectric's shiny layer reflects, over all directions
vec3 layerAlbedo(Surface s) {
  vec3 once = s.f0 * (s.once - s.edge) + vec3(s.specular * s.edge);
  return vec3(once.x * regain(s, s.f0.x), once.y * regain(s, s.f0.y), once.z * regain(s, s.f0.z));
}

// A thin film over the surface (iridescence.ts): how much of r, g and b a path difference with a phase shift
// leaves, then what the surface must reflect head-on for Schlick's formula to give the film's reflection
vec3 filmSensitivity(float opd, vec3 shift) {
  float phase = 2.0 * PI * opd * 1e-9;
  vec3 value = vec3(5.4856e-13, 4.4201e-13, 5.2481e-13);
  vec3 position = vec3(1.681e6, 1.7953e6, 2.2084e6);
  vec3 variance = vec3(4.3278e9, 9.3046e9, 6.6121e9);
  vec3 xyz = value * sqrt(2.0 * PI * variance) * cos(position * phase + shift) * exp(-phase * phase * variance);
  xyz.x += 9.747e-14 * sqrt(2.0 * PI * 4.5282e9) * cos(2.2399e6 * phase + shift.x) * exp(-4.5282e9 * phase * phase);
  xyz /= 1.0685e-7;
  return vec3(
    3.2404542 * xyz.x - 1.5371385 * xyz.y - 0.4985314 * xyz.z,
    -0.969266 * xyz.x + 1.8760108 * xyz.y + 0.041556 * xyz.z,
    0.0556434 * xyz.x - 0.2040259 * xyz.y + 1.0572252 * xyz.z);
}

vec3 filmF0(float cosine, vec3 base, float ior, float thickness) {
  float fade = clamp(thickness / 0.03, 0.0, 1.0);
  float film = 1.0 + (ior - 1.0) * fade * fade * (3.0 - 2.0 * fade);
  float edge = pow(max(1.0 - cosine, 0.0), 5.0);
  float cos2Squared = 1.0 - (1.0 - cosine * cosine) / (film * film);
  if (cos2Squared < 0.0) return vec3(1.0);
  float cos2 = sqrt(cos2Squared);
  float r0 = (film - 1.0) / (film + 1.0);
  float r12 = r0 * r0 + (1.0 - r0 * r0) * edge;
  float t121 = 1.0 - r12;
  float phi21 = (film < 1.0 ? 0.0 : PI);
  float opd = 2.0 * film * thickness * cos2;
  vec3 root = sqrt(clamp(base, vec3(0.0), vec3(0.9999)));
  vec3 under = (vec3(1.0) + root) / (vec3(1.0) - root);
  vec3 head = (under - vec3(film)) / (under + vec3(film));
  vec3 r23 = head * head + (vec3(1.0) - head * head) * pow(max(1.0 - cos2, 0.0), 5.0);
  vec3 r123 = clamp(r12 * r23, vec3(1e-5), vec3(0.9999));
  vec3 rs = t121 * t121 * r23 / (vec3(1.0) - r123);
  vec3 phi = vec3(phi21) + mix(vec3(0.0), vec3(PI), lessThan(under, vec3(film)));
  vec3 first = (rs - vec3(t121)) * sqrt(r123);
  vec3 reflected = vec3(r12) + rs + first * 2.0 * filmSensitivity(opd, phi) + first * sqrt(r123) * 2.0 * filmSensitivity(2.0 * opd, 2.0 * phi);
  return clamp((max(reflected, vec3(0.0)) - vec3(edge)) / max(1.0 - edge, 1e-4), vec3(0.0), vec3(1.0));
}

// Smith's lambda and the facets' density for the surface's own facets, which anisotropy gives two alphas
float lambdaOf(Surface s, vec3 v) {
  if (${has(FEATURE_ANISOTROPY)} && s.alphaX != s.alpha) {
    return (sqrt(1.0 + (s.alphaX * s.alphaX * v.x * v.x + s.alpha * s.alpha * v.y * v.y) / (v.z * v.z)) - 1.0) / 2.0;
  }
  return lambda(s.alpha, v);
}

float densityOf(Surface s, vec3 h) {
  float a2 = s.alpha * s.alpha;
  if (${has(FEATURE_ANISOTROPY)} && s.alphaX != s.alpha) {
    float stretched = h.x * h.x / (s.alphaX * s.alphaX) + h.y * h.y / a2 + h.z * h.z;
    return 1.0 / (PI * s.alphaX * s.alpha * stretched * stretched);
  }
  float k = h.z * h.z * (a2 - 1.0) + 1.0;
  return a2 / (PI * k * k);
}

// What facets of this alpha reflect and let through, over what GGX's density gives them, for a facet whose normal
// has this cosine with the surface's. At the least alpha none leans further than ${SMOOTH_TAIL} alphas from the
// surface (SMOOTH_TAIL, prepare.ts), and those that do not carry what GGX gives the ones beyond. Directions are
// still drawn by GGX's density, which is what a surface reports: a path sent beyond carries nothing on.
float smoothFacets(float alpha, float cosine) {
  if (alpha > ${LEAST_ALPHA}) return 1.0;
  float z2 = cosine * cosine;
  return (1.0 - z2 > ${SMOOTH_TAIL * SMOOTH_TAIL}.0 * alpha * alpha * z2 ? 0.0 : ${1 + 1 / (SMOOTH_TAIL * SMOOTH_TAIL)});
}

// The same for the surface's own facets: two alphas (anisotropy) are not both the least
float smoothOf(Surface s, vec3 h) {
  if (${has(FEATURE_ANISOTROPY)} && s.alphaX != s.alpha) return 1.0;
  return smoothFacets(s.alpha, h.z);
}

float lambda(float alpha, vec3 v) {
  float z2 = v.z * v.z;
  return (sqrt(1.0 + alpha * alpha * (1.0 - z2) / z2) - 1.0) / 2.0;
}

float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// The chances with which sampleBsdf takes a part: x the mirror direction of a microfacet (metal, the dielectric's
// layer), y a microfacet of the glass, which reflects or lets through; a diffuse direction otherwise
vec2 chances(Surface s) {
  float opaque = 1.0 - s.metallic;
  float glass = 0.0;
  if (${has(FEATURE_TRANSMISSION)}) {
    glass = opaque * s.transmission;
    opaque *= 1.0 - s.transmission;
  }
  if (${has(FEATURE_SPECULAR)} && s.specular > 0.0) {
    vec3 layer = layerAlbedo(s);
    float shiny = luminance(layer);
    vec3 colour = s.base;
    if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) colour = s.reflects + s.crosses;
    return vec2(s.metallic + opaque * (shiny / (shiny + luminance((vec3(1.0) - layer) * colour))), glass);
  }
  return vec2(s.metallic, glass);
}

// What gives back the light that meets a second facet of the clear coat, which reflects 4% head-on
float coatRegain(Surface s) { return 1.0 + 0.04 * s.coat * (1.0 - s.coatOnce) / s.coatOnce; }

// The share of the light from wo that the clear coat reflects, over all directions
float coatAlbedo(Surface s) { return s.coat * (0.04 * (s.coatOnce - s.coatEdge) + s.coatEdge) * coatRegain(s); }

// The chance with which sampleBsdf takes the coat: what it reflects against what the surface under it gives back
// of the rest, put at its colour's brightness (glass: all of it), and at 5% where it is darker
float coatChance(Surface s) {
  float albedo = coatAlbedo(s);
  return albedo / (albedo + (1.0 - albedo) * brightness(s));
}

// What a surface gives back of the light, roughly: its colour's brightness (glass: all of it), 5% at least
float brightness(Surface s) {
  float colour = luminance(s.base);
  return max(colour + (1.0 - colour) * (1.0 - s.metallic) * s.transmission, 0.05);
}

float sheenTop(Surface s) { return max(s.sheen.x, max(s.sheen.y, s.sheen.z)); }

// The chance with which sampleBsdf takes the sheen: what it reflects against what the surface under it gives back
// of the rest
float sheenChance(Surface s) {
  float albedo = min(s.sheenAlbedo, 1.0);
  float reflected = luminance(s.sheen.xyz) * albedo;
  return reflected / (reflected + (1.0 - sheenTop(s) * albedo) * brightness(s));
}

// f(wo, wi)·cos(wi) and the density with which sampleBsdf picks wi. wi.z < 0: through glass.
Bsdf evalBsdf(Surface s, vec3 wo, vec3 wi) {
  Bsdf under = evalUnderCoat(s, wo, wi);
  if (!(${has(FEATURE_COAT)} && s.coat > 0.0 && wo.z > 0.0 && wi.z != 0.0)) return under;
  float chance = coatChance(s);
  float shine = 0.0;
  float pdf = 0.0;
  // The cosines with the coat's normal
  float co = wo.z;
  float ci = wi.z;
  if (${has(FEATURE_COAT_NORMAL)}) {
    co = dot(wo, s.coatNormal);
    ci = dot(wi, s.coatNormal);
  }
  if (wi.z > 0.0 && ci > 0.0) {
    vec3 h = normalize(wo + wi);
    float hz = h.z;
    if (${has(FEATURE_COAT_NORMAL)}) hz = dot(h, s.coatNormal);
    float k = hz * hz * (s.coatAlpha * s.coatAlpha - 1.0) + 1.0;
    float d = s.coatAlpha * s.coatAlpha / (PI * k * k);
    float lo = lambda(s.coatAlpha, vec3(0.0, 0.0, co));
    float li = lambda(s.coatAlpha, vec3(0.0, 0.0, ci));
    float g2 = 1.0 / (1.0 + lo + li);
    float fresnel = pow(max(1.0 - dot(wo, h), 0.0), 5.0);
    shine = s.coat * (0.04 + 0.96 * fresnel) * d * smoothFacets(s.coatAlpha, hz) * g2 * coatRegain(s) / (4.0 * co);
    pdf = d / ((1.0 + lo) * 4.0 * co);
  }
  return Bsdf(under.value * (1.0 - coatAlbedo(s)) + vec3(shine), chance * pdf + (1.0 - chance) * under.pdf);
}

// The surface without its clear coat: the sheen over the rest, which gets what the sheen does not reflect of the
// light from wo. The lobe is scaled so that it never reflects more than all of it.
Bsdf evalUnderCoat(Surface s, vec3 wo, vec3 wi) {
  Bsdf under = evalUnder(s, wo, wi);
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) {
    Bsdf far = crossing(s, wo, wi);
    under = Bsdf(under.value + far.value, under.pdf + far.pdf);
  }
  if (!(${has(FEATURE_SHEEN)} && sheenTop(s) > 0.0 && wo.z > 0.0 && wi.z != 0.0)) return under;
  float chance = sheenChance(s);
  float lobe = 0.0;
  if (wi.z > 0.0) lobe = sheenLobe(s.sheen.w, wo.z, wi.z, normalize(wo + wi).z) / max(s.sheenAlbedo, 1.0);
  float rest = 1.0 - sheenTop(s) * min(s.sheenAlbedo, 1.0);
  return Bsdf(under.value * rest + s.sheen.xyz * lobe, chance * (max(wi.z, 0.0) / PI) + (1.0 - chance) * under.pdf);
}

// The surface without its clear coat and its sheen
Bsdf evalUnder(Surface s, vec3 wo, vec3 wi) {
  if (!(wo.z > 0.0) || wi.z == 0.0) return Bsdf(vec3(0.0), 0.0);
  vec3 base = s.base;
  float metallic = s.metallic;
  float lo = lambdaOf(s, wo);
  float li = lambdaOf(s, wi);
  float g1 = 1.0 / (1.0 + lo);
  float g2 = 1.0 / (1.0 + lo + li);
  vec2 chance = chances(s);
  float opaque = 1.0 - metallic;
  float glass = 0.0;
  // The glass gives back the light its facets lose, on both sides alike
  float kept = 1.0;
  if (${has(FEATURE_TRANSMISSION)}) {
    glass = opaque * s.transmission;
    opaque *= 1.0 - s.transmission;
    kept = 1.0 / s.through;
  }

  if (wi.z < 0.0) {
    if (!(${has(FEATURE_TRANSMISSION)} && glass > 0.0)) return Bsdf(vec3(0.0), 0.0);
    if (s.thin) {
      // A thin wall lets through what a smooth one would (thinWall), into the mirror direction of a facet carried to
      // the other side
      float alpha = thinAlpha(s.alpha, s.eta);
      vec3 h = normalize(wo + vec3(wi.xy, -wi.z));
      float k = h.z * h.z * (alpha * alpha - 1.0) + 1.0;
      float d = alpha * alpha / (PI * k * k);
      float seen = 1.0 + lambda(alpha, wo);
      float shadowed = 1.0 / (seen + lambda(alpha, wi));
      Slab wall = thinWall(s, wo.z);
      return Bsdf(wall.through * (glass * d * smoothFacets(alpha, h.z) * shadowed * kept / (4.0 * wo.z)), chance.y * (1.0 - wall.chance) * d / (seen * 4.0 * wo.z));
    }
    // Refraction at a facet (Walter et al. 2007). Radiance is carried against the light, so it scales by the
    // square of the indices' ratio, which cancels the eta² of the formula.
    vec3 sum = wo + wi * s.eta;
    vec3 h = normalize(sum.z < 0.0 ? -sum : sum);
    float oh = dot(wo, h);
    float ih = dot(wi, h);
    if (!(oh > 0.0 && ih < 0.0)) return Bsdf(vec3(0.0), 0.0);
    float d = densityOf(s, h);
    float bend = oh + s.eta * ih;
    float facets = oh * -ih * d / (wo.z * bend * bend);
    float within = smoothOf(s, h);
    // Solid glass is entered and left: each crossing tints by the root of the colour
    if (${has(FEATURE_IRIDESCENCE)} && s.glassFilm.w > 0.0) {
      vec4 filmed = vec4(1.0) - filmedGlass(s, oh);
      return Bsdf(sqrt(base) * (glass * filmed.xyz * facets * within * g2 * kept), chance.y * filmed.w * facets * g1 * s.eta * s.eta);
    }
    float through = 1.0 - dielectric(oh, s.eta);
    return Bsdf(sqrt(base) * (glass * through * facets * within * g2 * kept), chance.y * through * facets * g1 * s.eta * s.eta);
  }

  float diffuse = wi.z / PI;
  // The diffuse part's colour, and the density with which its reflection is picked
  vec3 colour = base;
  float picked = diffuse;
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) {
    colour = s.reflects;
    picked *= 1.0 - crossChance(s);
  }
  vec3 h = normalize(wo + wi);
  float d = densityOf(s, h);
  float fresnel = pow(max(1.0 - dot(wo, h), 0.0), 5.0);
  float facets = d * smoothOf(s, h) * g2 / (4.0 * wo.z);
  vec3 mirrors = metallic * (s.mirror + (vec3(1.0) - s.mirror) * fresnel) * facets;
  if (${has(FEATURE_METAL)}) mirrors *= vec3(regain(s, s.mirror.x), regain(s, s.mirror.y), regain(s, s.mirror.z));
  float mirrored = 0.0;
  if (${has(FEATURE_TRANSMISSION)} && glass > 0.0) {
    // Glass reflects by the facet the light meets, a thin wall of it as a smooth one would (thinWall)
    float regained = 1.0 / (s.thin ? s.once : s.through);
    float cosine = dot(wo, h);
    if (s.thin) {
      Slab wall = thinWall(s, wo.z);
      mirrored = wall.chance;
      mirrors += glass * wall.reflected * facets * regained;
    } else if (${has(FEATURE_IRIDESCENCE)} && s.glassFilm.w > 0.0) {
      vec4 filmed = filmedGlass(s, cosine);
      mirrored = filmed.w;
      mirrors += glass * filmed.xyz * facets * regained;
    } else {
      mirrored = dielectric(cosine, s.eta);
      mirrors += vec3(glass * mirrored * facets * regained);
    }
  }
  float pdf = (1.0 - chance.x - chance.y) * picked + (chance.x + chance.y * mirrored) * g1 * d / (4.0 * wo.z);
  if (${has(FEATURE_SPECULAR)} && s.specular > 0.0) {
    // The dielectric's layer reflects 'layer' of the light that meets a facet. The diffuse part under it gets what
    // the layer does not reflect of all the light from wo, so the two together give back what they get.
    vec3 layer = s.f0 + (vec3(s.specular) - s.f0) * fresnel;
    vec3 under = vec3(1.0) - layerAlbedo(s);
    vec3 regained = vec3(regain(s, s.f0.x), regain(s, s.f0.y), regain(s, s.f0.z));
    return Bsdf(opaque * (colour * under * diffuse + layer * regained * facets) + mirrors, pdf);
  }
  return Bsdf(opaque * colour * diffuse + mirrors, pdf);
}

// The chance with which the diffuse part, once picked, sends a path to the far side: by the brightness of what it
// lets through against what it reflects
float crossChance(Surface s) {
  float far = luminance(s.crosses);
  return (far > 0.0 ? far / (far + luminance(s.reflects)) : 0.0);
}

// What the diffuse part lets through to the far side (FEATURE_DIFFUSE_TRANSMISSION), for wi under the surface: f·cos
// and its density. Under the dielectric's layer, it gets what the layer does not reflect, as what it reflects does.
Bsdf crossing(Surface s, vec3 wo, vec3 wi) {
  if (!(wo.z > 0.0 && wi.z < 0.0 && luminance(s.crosses) > 0.0)) return Bsdf(vec3(0.0), 0.0);
  vec2 chance = chances(s);
  float opaque = 1.0 - s.metallic;
  if (${has(FEATURE_TRANSMISSION)}) opaque *= 1.0 - s.transmission;
  vec3 under = vec3(1.0);
  if (${has(FEATURE_SPECULAR)} && s.specular > 0.0) under = vec3(1.0) - layerAlbedo(s);
  float diffuse = -wi.z / PI;
  return Bsdf(opaque * s.crosses * under * diffuse, (1.0 - chance.x - chance.y) * crossChance(s) * diffuse);
}

// What glass under a film (Surface.glassFilm) reflects of the light that meets it at 'cosine', for r, g and b, and
// the chance with which a path is reflected there (their mean); what it does not reflect it lets through
vec4 filmedGlass(Surface s, float cosine) {
  vec3 film = s.glassFilm.xyz + (vec3(1.0) - s.glassFilm.xyz) * pow(max(1.0 - cosine, 0.0), 5.0);
  vec3 reflected = mix(vec3(dielectric(cosine, s.eta)), film, s.glassFilm.w);
  return vec4(reflected, (reflected.x + reflected.y + reflected.z) / 3.0);
}

// The chance with which a path is reflected by solid glass it meets at 'cosine' (with a film: filmedGlass)
float glassChance(Surface s, float cosine) {
  if (${has(FEATURE_IRIDESCENCE)} && s.glassFilm.w > 0.0) return filmedGlass(s, cosine).w;
  return dielectric(cosine, s.eta);
}

// What a thin wall of glass reflects and lets through of the light that meets it at 'cosine' (slab), each of its
// boundaries as a smooth one, under a film as filmedGlass says
Slab thinWall(Surface s, float cosine) {
  vec3 reflected = vec3(dielectric(cosine, s.eta));
  if (${has(FEATURE_IRIDESCENCE)} && s.glassFilm.w > 0.0) reflected = filmedGlass(s, cosine).xyz;
  return slab(reflected, s.base, cosine, s.eta);
}

// A visible normal of the GGX distribution (Dupuy & Benyoub 2023, spherical caps)
vec3 facet(float alphaX, float alpha, vec3 wo, float u1, float u2) {
  vec3 stretched = normalize(vec3(wo.x * alphaX, wo.y * alpha, wo.z));
  float phi = 2.0 * PI * u1;
  float z = (1.0 - u2) * (1.0 + stretched.z) - stretched.z;
  float r = sqrt(max(0.0, 1.0 - z * z));
  return normalize(vec3((r * cos(phi) + stretched.x) * alphaX, (r * sin(phi) + stretched.y) * alpha, z + stretched.z));
}

// A direction to go on in; all zero when there is none
vec3 sampleBsdf(Surface s, vec3 wo, float uLobe, float u1, float u2) {
  if (!(${has(FEATURE_COAT)} && s.coat > 0.0)) return sampleUnderCoat(s, wo, uLobe, u1, u2);
  float chance = coatChance(s);
  if (uLobe >= chance) return sampleUnderCoat(s, wo, (uLobe - chance) / (1.0 - chance), u1, u2);
  if (${has(FEATURE_COAT_NORMAL)}) {
    // In a frame about the coat's normal (frameOf's two directions, by around: the struct Frame is only declared in
    // shading.ts, after this module)
    vec3 n = s.coatNormal;
    vec3 tangent = around(n, vec3(1.0, 0.0, 0.0));
    vec3 bitangent = around(n, vec3(0.0, 1.0, 0.0));
    vec3 local = vec3(dot(wo, tangent), dot(wo, bitangent), dot(wo, n));
    vec3 m = facet(s.coatAlpha, s.coatAlpha, local, u1, u2);
    vec3 mirror = m * (2.0 * dot(local, m)) - local;
    vec3 back = around(n, mirror);
    return (mirror.z > 0.0 && back.z > 0.0 ? back : vec3(0.0));
  }
  vec3 m = facet(s.coatAlpha, s.coatAlpha, wo, u1, u2);
  vec3 mirror = m * (2.0 * dot(wo, m)) - wo;
  return (mirror.z > 0.0 ? mirror : vec3(0.0));
}

vec3 sampleUnderCoat(Surface s, vec3 wo, float uLobe, float u1, float u2) {
  if (!(${has(FEATURE_SHEEN)} && sheenTop(s) > 0.0)) return sampleUnder(s, wo, uLobe, u1, u2);
  float chance = sheenChance(s);
  if (uLobe >= chance) return sampleUnder(s, wo, (uLobe - chance) / (1.0 - chance), u1, u2);
  return cosineWeighted(u1, u2);
}

vec3 cosineWeighted(float u1, float u2) {
  float r = sqrt(u1);
  float phi = 2.0 * PI * u2;
  return vec3(r * cos(phi), r * sin(phi), sqrt(max(0.0, 1.0 - u1)));
}

vec3 sampleUnder(Surface s, vec3 wo, float uLobe, float u1, float u2) {
  vec2 chance = chances(s);
  if (uLobe < chance.x + chance.y) {
    // Glass reflects with Fresnel's chance and lets through otherwise: a thin wall as a smooth one would (thinWall),
    // with its own facets for what it lets through; solid glass by the facet
    float pick = -1.0;
    bool crosses = false;
    float alpha = s.alpha;
    if (${has(FEATURE_TRANSMISSION)} && uLobe >= chance.x) {
      pick = (uLobe - chance.x) / chance.y;
      crosses = s.thin && pick >= thinWall(s, wo.z).chance;
      if (crosses) alpha = thinAlpha(alpha, s.eta);
    }
    // A facet, then the mirror direction
    vec3 m = facet((crosses ? alpha : s.alphaX), alpha, wo, u1, u2);
    float cosine = dot(wo, m);
    vec3 mirror = m * (2.0 * cosine) - wo;
    if (crosses) return (mirror.z > 0.0 ? vec3(mirror.xy, -mirror.z) : vec3(0.0));
    if (${has(FEATURE_TRANSMISSION)} && !s.thin && pick >= glassChance(s, cosine)) {
      vec3 wi = wo * (-1.0 / s.eta) + m * (cosine / s.eta - sqrt(max(0.0, 1.0 - (1.0 - cosine * cosine) / (s.eta * s.eta))));
      return (wi.z < 0.0 ? wi : vec3(0.0));
    }
    return (mirror.z > 0.0 ? mirror : vec3(0.0));
  }
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) {
    // The diffuse part: to the far side, or back
    if ((uLobe - chance.x - chance.y) / (1.0 - chance.x - chance.y) < crossChance(s)) {
      vec3 far = cosineWeighted(u1, u2);
      return vec3(far.xy, -far.z);
    }
  }
  return cosineWeighted(u1, u2);
}
`;
