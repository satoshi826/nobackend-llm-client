// What the filter is given beside the light, for a frame of a picture that moves (gpu/wgsl/guides.ts): for each
// pixel the colour and the normal of the first surface that is not a mirror or clear glass, found through those,
// and how far along the ray it is. A ray decides nothing by chance and goes through the middle of its pixel, so
// the guides have no noise of their own and the same surface is found again from the next frame's camera.
// For a picture that stands, rays through other points of the pixel are added to the first (uWithin, uBefore), so
// that an edge's pixels are guided by both of its sides, as their light is of both; with a lens they leave other
// points of it (uLensAt), so that what is out of focus is guided by all it is spread over.
import { HEADER, MATERIAL } from '../../layout.ts';
import { FEATURE_BACKGROUND, FEATURE_BLEND, FEATURE_ENVIRONMENT, FEATURE_TRANSMISSION } from '../../prepare.ts';
import { BSDF } from './bsdf.ts';
import { LIGHTS } from './lights.ts';
import { MEDIA } from './media.ts';
import { RANDOM } from './random.ts';
import { SHADING } from './shading.ts';
import { SKY } from './sky.ts';
import { f32, has, HEAD, storage, u32, vec3f } from './storage.ts';
import { SURFACE } from './surface.ts';
import { TEXTURES } from './textures.ts';
import { TRAVERSE } from './traverse.ts';

const LOOKING = /* glsl */ `
// Smoother than this, a metal or a glass is looked through: what it shows is what the filter must keep
const float GUIDE_ROUGHNESS = 0.1;
// The share of a glass boundary's light that must be reflected for the ray to go that way (the first ray: a half)
uniform float uShare;

// The share of the rays a surface is there for (FEATURE_BLEND)
float shareThere(SurfacePoint sp) {
  if (${has(FEATURE_BLEND)} && ${u32('sp.material', MATERIAL.blend)} != 0u) { return baseColorAt(sp.material, sp.triangle, sp.on.x, sp.on.y).a; }
  return 1.0;
}

// Where a ray goes on from a surface it looks through, what tints it there, and whether it went through (not off) it
struct Beyond { bool goes; vec3 direction; vec3 tint; bool through; };

Beyond beyond(SurfacePoint sp, vec3 direction) {
  float transmission = 0.0;
  float ior = 1.5;
  bool thin = true;
  if (${has(FEATURE_TRANSMISSION)}) {
    transmission = glassOf(sp).w;
    ior = ${f32('sp.material', MATERIAL.ior)};
    thin = ${u32('sp.material', MATERIAL.thin)} != 0u;
  }
  bool mirror = sp.metallic > 0.5;
  if (!(sp.roughness < GUIDE_ROUGHNESS && (mirror || transmission > 0.5))) { return Beyond(false, direction, vec3(1.0), false); }
  vec3 ns = sp.ns;
  if (!(dot(-direction, ns) > 0.0)) { ns = sp.ng; }
  vec3 off = reflect(direction, ns);
  if (mirror) { return Beyond(true, off, sp.base, false); }
  float eta = (sp.front || thin) ? ior : 1.0 / ior;
  // Let through unless the boundary reflects the larger share (a thin wall: slab, without its colour). Of a
  // picture that stands, the rays after the first go each way in the boundary's own shares (uShare), the same in
  // every pixel: water over a dark bed shows what it reflects, and is guided by that too
  float reflected = dielectric(dot(-direction, ns), eta);
  if (thin) { reflected = 2.0 * reflected / (1.0 + reflected); }
  if (reflected > uShare) { return Beyond(true, off, vec3(1.0), false); }
  vec3 bent = refract(direction, ns, 1.0 / eta);
  if (thin) { return Beyond(true, direction, sp.base, true); }
  return Beyond(true, dot(bent, bent) > 0.0 ? bent : off, sp.base, true);
}
`;

const MAIN = /* glsl */ `
// The surface's colour (a: 1 where it is a lamp), and its normal (w: how far along the ray it is)
layout(location = 0) out vec4 oAlbedo;
layout(location = 1) out vec4 oNormal;
// Where in its pixel the ray goes through (the middle: 0.5, 0.5), and whether what the rays before found is added
uniform vec2 uWithin;
uniform bool uBefore;
// The point of the lens the ray leaves, in the unit disc (the middle: 0, 0)
uniform vec2 uLensAt;
uniform sampler2D uAlbedo;
uniform sampler2D uNormal;

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  // (rows from the top, as the samples' pixels are)
  vec2 film = (vec2(float(here.x), float(int(params.height) - 1 - here.y)) + uWithin) / vec2(float(params.width), float(params.height));
  steps = 0u;
  cutoffs = 0u;
  rayKey = 0u;
  allThere = true;
  rayStart = 0.0;
  passPanes = false;
  passed = vec3(1.0);
  passClear = false;
  passedDepth = vec3(0.0);
  hitFront = false;
  vec3 origin = params.camPos;
  vec3 direction = params.camForward + params.camRight * (2.0 * film.x - 1.0) + params.camUp * (1.0 - 2.0 * film.y);
  if (params.lens > 0.0) {
    // (as a path's ray: glsl/camera.ts)
    // Turned about the lens' middle by another angle in each pixel (interleaved gradient noise, Jimenez 2014):
    // with the same points in every pixel, what is out of focus shows as so many copies of itself
    float turn = 2.0 * PI * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec2 at = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * uLensAt;
    vec3 offset = params.lens * (normalize(params.camRight) * at.x + normalize(params.camUp) * at.y);
    origin += offset;
    direction = direction * params.focus - offset;
  }
  direction = normalize(direction);
  vec3 albedo = vec3(0.0);
  vec3 normal = vec3(0.0);
  float lamp = 0.0;
  // How far the ray has come, and how far the first surface it ends at (in part or whole) is
  float come = 0.0;
  float reach = -1.0;
  vec3 tint = vec3(1.0);
  // The share of the ray that has not yet met a surface it ends at
  float rest = 1.0;
  uint skipInstance = NONE;
  uint skipTriangle = NONE;
  bool found = false;
  // Whether the ray has only gone through glass since the camera: it sees the background, where there is one
  bool seen = true;
  for (uint bounce = 0u; bounce < 8u; bounce++) {
    Hit hit = closest(origin, direction, INF, skipInstance, skipTriangle);
    if (hit.instance == NONE) {
      vec3 arriving = ${vec3f('', HEADER.environment)};
      if (${has(FEATURE_ENVIRONMENT)} && tableWord(${HEADER.sky}u) != 0u) { arriving *= skyRadiance(tableWord(${HEADER.sky}u), skyward(direction)); }
      if (${has(FEATURE_BACKGROUND)} && seen && tableWord(${HEADER.backdrop}u) != 0u) { arriving = backgroundAt(direction); }
      albedo += tint * min(arriving, vec3(1.0));
      found = true;
      break;
    }
    SurfacePoint sp = surfaceAt(hit, direction);
    float share = shareThere(sp);
    come += hit.t;
    if (share >= 1.0) {
      Beyond on = beyond(sp, direction);
      if (on.goes) {
        tint *= on.tint;
        if (!on.through) { seen = false; }
        origin += direction * hit.t;
        direction = on.direction;
        skipInstance = hit.instance;
        skipTriangle = hit.triangle;
        continue;
      }
    }
    albedo += tint * share * min(sp.base + sp.emission, vec3(1.0));
    normal += rest * share * sp.ns;
    if (reach < 0.0) {
      reach = come;
      lamp = dot(sp.emission, vec3(1.0)) > 0.0 ? 1.0 : 0.0;
    }
    if (share >= 1.0) {
      found = true;
      break;
    }
    tint *= 1.0 - share;
    rest *= 1.0 - share;
    origin += direction * hit.t;
    skipInstance = hit.instance;
    skipTriangle = hit.triangle;
  }
  // Mirrors facing mirrors: what is seen there is only their tint
  if (!found) { albedo += tint; }
  oAlbedo = vec4(albedo, lamp);
  oNormal = vec4(normal, reach < 0.0 ? 1.0e30 : reach);
  if (uBefore) {
    oAlbedo += texelFetch(uAlbedo, here, 0);
    oNormal += texelFetch(uNormal, here, 0);
  }
}
`;

/** The guides' shader for a scene's features (prepare.ts) */
export const guides = (features: number): string =>
  HEAD + storage(features, 0, true) + RANDOM + TEXTURES + TRAVERSE + BSDF + MEDIA + SKY + LIGHTS + SURFACE + SHADING + LOOKING + MAIN;
