import { INSTANCE, TRIANGLE, TRIANGLE_WORDS } from '../../layout.ts';
import { declared, REST_GROUP } from './bindings.ts';
import { LOOKING } from './guides.ts';
import { GROUP, u32, vec3f } from './storage.ts';

/**
 * Which point of which surface each pixel shows, told so that it is told again in another frame of a film: through
 * the pixel's middle, the first surface the guides do not look through (guides.ts), as where that point is at rest
 * (Mesh.rest: the same in every frame, however the surface moves or bends), and the way the ray took to it (which
 * mirrors and glasses, off or through, and which instance and material it ends at: the instance by its number in
 * the scene's list, which stays when it moves) as one number. Where the ray
 * leaves the scene, its direction far away. One vec4f a pixel where the kernel keeps the image's sums: x, y, z, and
 * the way as a float between 1 and 2 (23 bits of a hash).
 */
export const SURFACES = /* wgsl */ `
${LOOKING}
${declared(REST_GROUP, 'rest')}

@compute @workgroup_size(${GROUP})
fn surfaces(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  let pixel = params.sliceStart + id.x;
  cutoffs = 0u;
  allThere = true;
  let x = (f32(pixel % params.width) + 0.5) / f32(params.width);
  let y = (f32(pixel / params.width) + 0.5) / f32(params.height);
  var origin = params.camPos;
  var direction = normalize(params.camForward + params.camRight * (2.0 * x - 1.0) + params.camUp * (1.0 - 2.0 * y));
  var skipInstance = NONE;
  var skipTriangle = NONE;
  var way = 1u;
  // (mirrors facing mirrors: no point, and a way no other pixel has but by chance)
  var at = vec3f(0.0);
  for (var bounce = 0u; bounce < 8u; bounce++) {
    let hit = closest(origin, direction, INF, skipInstance, skipTriangle);
    if (hit.instance == NONE) {
      at = direction * 1000.0;
      way = way * 31u + 7u;
      break;
    }
    let sp = surfaceAt(hit, direction);
    let listed = ${u32('instanceAt(hit.instance)', INSTANCE.listed)};
    let share = shareThere(sp);
    var on = Beyond(false, direction, vec3f(1.0), false, 0.0, direction);
    if (share >= 1.0) { on = beyond(sp, direction); }
    // A surface that is partly there is the one seen where it is there for half the rays or more
    if (!on.goes && share >= 0.5) {
      let corners = hit.triangle * ${TRIANGLE_WORDS / 4}u;
      at = ${vec3f('corners', TRIANGLE.corners[0], 'rest')} * (1.0 - hit.u - hit.v) + ${vec3f('corners', TRIANGLE.corners[1], 'rest')} * hit.u + ${vec3f('corners', TRIANGLE.corners[2], 'rest')} * hit.v;
      way = (way * 31u + 3u + sp.material * 64u) * 31u + listed;
      break;
    }
    if (on.goes) { way = (way * 31u + select(1u, 2u, on.through) + sp.material * 64u) * 31u + listed; }
    origin += direction * hit.t;
    direction = on.direction;
    skipInstance = hit.instance;
    skipTriangle = hit.triangle;
  }
  accum[pixel] = vec4f(at, bitcast<f32>((way & 0x7fffffu) | 0x3f800000u));
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}
`;
