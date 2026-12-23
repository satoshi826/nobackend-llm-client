import { HEADER, MATERIAL } from '../../layout.ts';
import { FEATURE_BACKGROUND, FEATURE_BLEND, FEATURE_ENVIRONMENT, FEATURE_TRANSMISSION } from '../../prepare.ts';
import { GROUP, f32, has, u32, vec3f } from './storage.ts';

/**
 * What a denoiser is given beside the image: for each pixel the colour and the normal of the first surface that is
 * not a mirror or clear glass, found through those (their colour tints it), the mean of params.samples rays. A ray
 * decides nothing by chance, so the guides have no noise of their own, which the denoiser would keep as grains: at
 * glass it takes the side most of the light takes, and a surface that is partly there counts for its share and what
 * is behind it for the rest. An entry point of its own, so a render that is not denoised runs none of it. It writes
 * where the kernel keeps the image's sums: the colours of every pixel, then the normals.
 */
export const GUIDES = /* wgsl */ `
// Smoother than this, a metal or a glass is looked through: what it shows is what the denoiser must keep
const GUIDE_ROUGHNESS = 0.1;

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
    for (var bounce = 0u; bounce < 8u; bounce++) {
      let hit = closest(origin, direction, INF, skipInstance, skipTriangle);
      if (hit.instance == NONE) {
        var arriving = ${vec3f('', HEADER.environment)};
        if (${has(FEATURE_ENVIRONMENT)} && tableWord(${HEADER.sky}u) != 0u) { arriving *= skyRadiance(tableWord(${HEADER.sky}u), skyward(direction)); }
        if (${has(FEATURE_BACKGROUND)} && seen && tableWord(${HEADER.backdrop}u) != 0u) { arriving = backgroundAt(direction); }
        albedo += tint * min(arriving, vec3f(1.0));
        found = true;
        break;
      }
      let sp = surfaceAt(hit, direction);
      var transmission = 0.0;
      var ior = 1.5;
      var thin = true;
      if (${has(FEATURE_TRANSMISSION)}) {
        transmission = glassOf(sp).w;
        ior = ${f32('sp.material', MATERIAL.ior)};
        thin = ${u32('sp.material', MATERIAL.thin)} != 0u;
      }
      let mirror = sp.metallic > 0.5;
      var share = 1.0;
      if (${has(FEATURE_BLEND)} && ${u32('sp.material', MATERIAL.blend)} != 0u) { share = baseColorAt(sp.material, sp.triangle, sp.on.x, sp.on.y).a; }
      if (share >= 1.0 && sp.roughness < GUIDE_ROUGHNESS && (mirror || transmission > 0.5)) {
        var ns = sp.ns;
        if (!(dot(-direction, ns) > 0.0)) { ns = sp.ng; }
        var next = reflect(direction, ns);
        let through = seen;
        seen = false;
        if (mirror) {
          tint *= sp.base;
        } else {
          let eta = select(1.0 / ior, ior, sp.front || thin);
          // Let through unless the boundary reflects the larger share (a thin wall: slab, without its colour)
          var reflected = dielectric(dot(-direction, ns), eta);
          if (thin) { reflected = 2.0 * reflected / (1.0 + reflected); }
          if (reflected <= 0.5) {
            tint *= sp.base;
            let bent = refract(direction, ns, 1.0 / eta);
            if (thin) { next = direction; } else if (dot(bent, bent) > 0.0) { next = bent; }
            seen = through;
          }
        }
        origin += direction * hit.t;
        direction = next;
        skipInstance = hit.instance;
        skipTriangle = hit.triangle;
        continue;
      }
      albedo += tint * share * min(sp.base + sp.emission, vec3f(1.0));
      normal += rest * share * sp.ns;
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
  }
  let n = f32(max(params.samples, 1u));
  accum[pixel] = vec4f(albedo / n, 1.0);
  accum[params.width * params.height + pixel] = vec4f(normal / n, 1.0);
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}
`;
