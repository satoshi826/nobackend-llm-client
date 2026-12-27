import { HEADER, MATERIAL } from '../../layout.ts';
import { FEATURE_BACKGROUND, FEATURE_BLEND, FEATURE_ENVIRONMENT, FEATURE_TRANSMISSION } from '../../prepare.ts';
import { GROUP, f32, has, u32, vec3f } from './storage.ts';

/**
 * What a denoiser is given beside the image: for each pixel the colour and the normal of the first surface that is
 * not a mirror or clear glass, found through those (their colour tints it), the mean of params.samples rays. A ray
 * decides nothing by chance, so the guides have no noise of their own, which the denoiser would keep as grains: at
 * the first glass it meets it goes both ways, and what the two find is mixed by what each gives the mix (the share of
 * the light that goes that way, times the brightness of the colours found there), so that a window before the night
 * shows the room it reflects in the guides as plainly as in the picture, and one before the day what is behind it;
 * at glass after that it takes the side most of the light takes, and a surface that is partly there counts for its
 * share and what is behind it for the rest. An entry point of its own, so a render that is not denoised runs none of it. It writes
 * where the kernel keeps the image's sums: the colours of every pixel, then the normals.
 */
/**
 * How a guide's ray looks at a surface: on through a mirror or clear glass, at glass on the side most of the light
 * takes. For the guides and for the surfaces a film's frames are matched by (surfaces.ts), which see the same.
 */
export const LOOKING = /* wgsl */ `
// Smoother than this, a metal or a glass is looked through: what it shows is what the denoiser must keep
const GUIDE_ROUGHNESS = 0.1;

// The share of the rays a surface is there for (FEATURE_BLEND)
fn shareThere(sp: SurfacePoint) -> f32 {
  if (${has(FEATURE_BLEND)} && ${u32('sp.material', MATERIAL.blend)} != 0u) { return baseColorAt(sp.material, sp.triangle, sp.on.x, sp.on.y).a; }
  return 1.0;
}

// Where a ray goes on from a surface it looks through, what tints it there, and whether it went through (not off) it;
// at glass, the share of the light the other way takes (0: there is none), which is off it where the ray goes through
struct Beyond { goes: bool, direction: vec3f, tint: vec3f, through: bool, other: f32, off: vec3f }

fn beyond(sp: SurfacePoint, direction: vec3f) -> Beyond {
  var transmission = 0.0;
  var ior = 1.5;
  var thin = true;
  if (${has(FEATURE_TRANSMISSION)}) {
    transmission = glassOf(sp).w;
    ior = ${f32('sp.material', MATERIAL.ior)};
    thin = ${u32('sp.material', MATERIAL.thin)} != 0u;
  }
  let mirror = sp.metallic > 0.5;
  if (!(sp.roughness < GUIDE_ROUGHNESS && (mirror || transmission > 0.5))) { return Beyond(false, direction, vec3f(1.0), false, 0.0, direction); }
  var ns = sp.ns;
  if (!(dot(-direction, ns) > 0.0)) { ns = sp.ng; }
  let off = reflect(direction, ns);
  if (mirror) { return Beyond(true, off, sp.base, false, 0.0, off); }
  let eta = select(1.0 / ior, ior, sp.front || thin);
  // Let through unless the boundary reflects the larger share (a thin wall: slab, without its colour)
  var reflected = dielectric(dot(-direction, ns), eta);
  if (thin) { reflected = 2.0 * reflected / (1.0 + reflected); }
  if (reflected > 0.5) { return Beyond(true, off, vec3f(1.0), false, 0.0, off); }
  let bent = refract(direction, ns, 1.0 / eta);
  if (thin) { return Beyond(true, direction, sp.base, true, reflected, off); }
  if (!(dot(bent, bent) > 0.0)) { return Beyond(true, off, sp.base, true, 0.0, off); }
  return Beyond(true, bent, sp.base, true, reflected, off);
}
`;

export const GUIDES = /* wgsl */ `
${LOOKING}
@compute @workgroup_size(${GROUP})
fn guides(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  let pixel = params.sliceStart + id.x;
  let key = pixelKey(params.seed, params.frame, pixel);
  cutoffs = 0u;
  allThere = true;
  var albedo = vec3f(0.0);
  var normal = vec3f(0.0);
  for (var index = 0u; index < params.samples; index++) {
    let ray = cameraRay(pixel, key, index);
    // What the first glass reflects, followed after what it lets through: from where, which way, for which share
    var split = false;
    var later = Ray(ray.origin, ray.direction);
    var laterTint = vec3f(0.0);
    var laterShare = 0.0;
    // The share of the light the glass reflects there
    var other = 0.0;
    var laterInstance = NONE;
    var laterTriangle = NONE;
    // What each way found: the colour and the normal, each for its share
    var colours = array<vec3f, 2>(vec3f(0.0), vec3f(0.0));
    var normals = array<vec3f, 2>(vec3f(0.0), vec3f(0.0));
    for (var way = 0u; way < 2u; way++) {
      if (way == 1u && !split) { break; }
      var origin = ray.origin;
      var direction = ray.direction;
      var tint = vec3f(1.0);
      // The share of the ray that has not yet met a surface it ends at
      var rest = 1.0;
      var skipInstance = NONE;
      var skipTriangle = NONE;
      var found = false;
      // Whether the ray has only gone through glass since the camera: it sees the background, where there is one
      var seen = true;
      if (way == 1u) {
        origin = later.origin;
        direction = later.direction;
        tint = laterTint;
        rest = laterShare;
        skipInstance = laterInstance;
        skipTriangle = laterTriangle;
        seen = false;
      }
      for (var bounce = 0u; bounce < 8u; bounce++) {
        let hit = closest(origin, direction, INF, skipInstance, skipTriangle);
        if (hit.instance == NONE) {
          var arriving = ${vec3f('', HEADER.environment)};
          if (${has(FEATURE_ENVIRONMENT)} && tableWord(${HEADER.sky}u) != 0u) { arriving *= skyRadiance(tableWord(${HEADER.sky}u), skyward(direction)); }
          if (${has(FEATURE_BACKGROUND)} && seen && tableWord(${HEADER.backdrop}u) != 0u) { arriving = backgroundAt(direction); }
          colours[way] += tint * min(arriving, vec3f(1.0));
          found = true;
          break;
        }
        let sp = surfaceAt(hit, direction);
        let share = shareThere(sp);
        if (share >= 1.0) {
          let on = beyond(sp, direction);
          if (on.goes) {
            origin += direction * hit.t;
            if (on.other > 0.0 && way == 0u && !split) {
              split = true;
              other = on.other;
              later = Ray(origin, on.off);
              laterTint = tint * on.other;
              laterShare = rest * on.other;
              laterInstance = hit.instance;
              laterTriangle = hit.triangle;
              tint *= 1.0 - on.other;
              rest *= 1.0 - on.other;
            }
            tint *= on.tint;
            if (!on.through) { seen = false; }
            direction = on.direction;
            skipInstance = hit.instance;
            skipTriangle = hit.triangle;
            continue;
          }
        }
        colours[way] += tint * share * min(sp.base + sp.emission, vec3f(1.0));
        normals[way] += rest * share * sp.ns;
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
      if (!found) { colours[way] += tint; }
    }
    // Each way's colours and normals as they are by themselves, weighed by what the way gives the mix (given: its
    // colours times its share of the light)
    let given = vec2f(luminance(colours[0]), luminance(colours[1]));
    let all = given.x + given.y;
    if (split && all > 1e-6) {
      let own = given / vec2f(1.0 - other, other);
      albedo += (colours[0] + colours[1]) * dot(given, own) / (all * all);
      normal += (given.x * normals[0] / (1.0 - other) + given.y * normals[1] / other) / all;
    } else {
      albedo += colours[0] + colours[1];
      normal += normals[0] + normals[1];
    }
  }
  let n = f32(max(params.samples, 1u));
  accum[pixel] = vec4f(albedo / n, 1.0);
  accum[params.width * params.height + pixel] = vec4f(normal / n, 1.0);
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}
`;
