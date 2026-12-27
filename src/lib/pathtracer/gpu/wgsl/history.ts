// The kernel that carries a live picture's light from frame to frame (gpu/history.ts).
import { members, offsets } from '../../layout.ts';

/** Added to the first surface's colour where light is divided by it, so that black divides (film.ts has the same) */
export const DARKEST = 0.02;

/** The uniform block's fields, each with its type in the shader, and the word each is at */
const CARRY_FIELDS = {
  width: 'u32',
  height: 'u32',
  // Whether there is light of frames before, and whether those were seen as this one is (each pixel is its own:
  // no answers are read)
  has: 'u32',
  same: 'u32',
  // The samples the frame's own light is the mean of
  samples: 'f32',
  // The most samples what is carried counts as, and the part of it that still counts (1 to 0)
  most: 'f32',
  share: 'f32'
} as const;
export const CARRY = offsets(CARRY_FIELDS);
export const CARRY_BYTES = 32;

/**
 * A frame's light joined with what the frames before had at the same points of the same surfaces. Light is carried
 * over the first surface's colour, so that a surface's pattern is the frame's own, and from the nearest pixel, so
 * that its noise stays each pixel's own: the denoiser takes averaged noise for a pattern.
 * before, after: r, g, b of the mean and how many samples it counts as; shown: the picture to denoise.
 */
export const CARRIED = /* wgsl */ `
struct Carry { ${members(CARRY_FIELDS)} }
@group(0) @binding(0) var<uniform> carry: Carry;
@group(0) @binding(1) var<storage, read> answers: array<vec4f>;
@group(0) @binding(2) var<storage, read> before: array<vec4f>;
@group(0) @binding(3) var<storage, read> light: array<vec4f>;
@group(0) @binding(4) var<storage, read> albedo: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> after: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> shown: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> owners: array<atomic<u32>>;

// Where the frames before are looked for (not for a frame seen as the one before): whether there, and which pixel
fn sourceOf(index: u32) -> vec2u {
  let answer = answers[index];
  let q = min(vec2u(answer.xy + 0.5), vec2u(carry.width, carry.height) - 1u);
  return vec2u(u32(answer.z > 0.5), q.y * carry.width + q.x);
}

// A pixel of the frames before goes to one pixel of the frame: two with the same light have the same noise, and over
// the frames such pairs add up to a pattern the denoiser keeps (crumpled foil where the light is noisy). The one
// with the largest number has it; the others start from the frame's own light.
@compute @workgroup_size(8, 8)
fn claim(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= carry.width || id.y >= carry.height) { return; }
  let index = id.y * carry.width + id.x;
  let source = sourceOf(index);
  if (source.x != 0u) { atomicMax(&owners[source.y], index + 1u); }
}

@compute @workgroup_size(8, 8)
fn carried(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= carry.width || id.y >= carry.height) { return; }
  let index = id.y * carry.width + id.x;
  let colour = albedo[index].rgb + ${DARKEST};
  var sum = light[index].rgb / colour * carry.samples;
  var count = carry.samples;
  if (carry.has != 0u) {
    var source = index;
    var found = true;
    if (carry.same == 0u) {
      let there = sourceOf(index);
      source = there.y;
      found = there.x != 0u && atomicLoad(&owners[source]) == index + 1u;
    }
    if (found) {
      let old = before[source];
      let counts = min(old.w, carry.most) * carry.share;
      sum += old.rgb * counts;
      count += counts;
    }
  }
  let mean = sum / count;
  after[index] = vec4f(mean, count);
  shown[index] = vec4f(mean * colour, 1.0);
}
`;

/**
 * The fields of LIFTED's uniform block: the picture's size, the small picture's, the most samples its light counts
 * as, and whether the picture is taken as it is (1), not by the first surfaces
 */
const LIFT_FIELDS = { width: 'u32', height: 'u32', smallWidth: 'u32', smallHeight: 'u32', most: 'f32', plain: 'u32' } as const;
export const LIFT = offsets(LIFT_FIELDS);
/** How far apart two first colours are that count as one surface's half as much */
const LIKE_COLOUR = 0.1;
export const LIFT_BYTES = 32;

/**
 * A small picture's light at the size of the picture shown: the light over the first surface's colour is smooth
 * where the surface's pattern is not, so it is taken from the four small pixels around (those whose first surface
 * faces as the pixel's does and has its colour count: light does not cross an edge, and a small pixel that lies
 * across one, whose light over its mixed colour is neither surface's, gives way to one that does not) and counted
 * by the pixel's own colour. plain: the small picture as it is, between its pixels: where the first surfaces are
 * one point of a lens's blur each, a picture counted by them would be grain.
 * picture: the small picture with its noise taken out; counted: the samples its light counts as, each pixel's
 * fourth number. after, shown: as CARRIED leaves them, so that the frames that follow go on from here.
 */
export const LIFTED = /* wgsl */ `
struct Lift { ${members(LIFT_FIELDS)} }
@group(0) @binding(0) var<uniform> lift: Lift;
@group(0) @binding(1) var<storage, read> picture: array<vec4f>;
@group(0) @binding(2) var<storage, read> smallAlbedo: array<vec4f>;
@group(0) @binding(3) var<storage, read> smallNormal: array<vec4f>;
@group(0) @binding(4) var<storage, read> counted: array<vec4f>;
@group(0) @binding(5) var<storage, read> albedo: array<vec4f>;
@group(0) @binding(6) var<storage, read> normal: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> after: array<vec4f>;
@group(0) @binding(8) var<storage, read_write> shown: array<vec4f>;

@compute @workgroup_size(8, 8)
fn lifted(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= lift.width || id.y >= lift.height) { return; }
  let index = id.y * lift.width + id.x;
  let small = vec2f(f32(lift.smallWidth), f32(lift.smallHeight));
  let at = (vec2f(id.xy) + 0.5) * small / vec2f(f32(lift.width), f32(lift.height)) - 0.5;
  let corner = floor(at);
  let part = at - corner;
  let facing = normal[index].xyz;
  let colour = albedo[index].rgb;
  var blurred = vec3f(0.0);
  var sum = vec3f(0.0);
  var count = 0.0;
  var weights = 0.0;
  for (var i = 0u; i < 4u; i++) {
    let way = vec2f(f32(i & 1u), f32(i >> 1u));
    let q = vec2u(clamp(corner + way, vec2f(0.0), small - 1.0));
    let tap = q.y * lift.smallWidth + q.x;
    let near = mix(1.0 - part, part, way);
    let alike = max(dot(facing, smallNormal[tap].xyz), 0.0);
    let apart = (colour - smallAlbedo[tap].rgb) / ${LIKE_COLOUR};
    let weight = near.x * near.y * (alike * alike * alike * alike / (1.0 + dot(apart, apart)) + 0.001);
    blurred += near.x * near.y * picture[tap].rgb;
    sum += weight * picture[tap].rgb / (smallAlbedo[tap].rgb + ${DARKEST});
    count += weight * counted[tap].w;
    weights += weight;
  }
  let mean = select(sum / weights, blurred / (colour + ${DARKEST}), lift.plain == 1u);
  after[index] = vec4f(mean, min(count / weights, lift.most));
  shown[index] = vec4f(mean * (colour + ${DARKEST}), 1.0);
}
`;

/**
 * The first colours and normals of a smaller picture of the same view: the means of the picture's own over the
 * pixels each small pixel stands for, so that they are of the same rays and mixed at an edge as the small pixel's
 * light is. The uniform block is LIFTED's.
 */
export const SHRUNK = /* wgsl */ `
struct Lift { ${members(LIFT_FIELDS)} }
@group(0) @binding(0) var<uniform> lift: Lift;
@group(0) @binding(1) var<storage, read> albedo: array<vec4f>;
@group(0) @binding(2) var<storage, read> normal: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> smallAlbedo: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> smallNormal: array<vec4f>;

@compute @workgroup_size(8, 8)
fn shrunk(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= lift.smallWidth || id.y >= lift.smallHeight) { return; }
  let size = vec2u(lift.width, lift.height);
  let small = vec2u(lift.smallWidth, lift.smallHeight);
  let first = id.xy * size / small;
  let last = max(min((id.xy + 1u) * size / small, size), first + 1u);
  var colours = vec3f(0.0);
  var normals = vec3f(0.0);
  for (var y = first.y; y < last.y; y++) {
    for (var x = first.x; x < last.x; x++) {
      colours += albedo[y * size.x + x].rgb;
      normals += normal[y * size.x + x].xyz;
    }
  }
  let n = f32((last.x - first.x) * (last.y - first.y));
  let index = id.y * small.x + id.x;
  smallAlbedo[index] = vec4f(colours / n, 1.0);
  smallNormal[index] = vec4f(normals / n, 1.0);
}
`;
