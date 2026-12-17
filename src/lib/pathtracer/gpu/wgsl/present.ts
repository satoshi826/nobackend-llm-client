/** Shows the accumulated image on a canvas: the mean of each pixel's samples, as sRGB */
export const PRESENT = /* wgsl */ `
// perUnit: what a unit of the light's kernel's sums adds to a pixel (0: the render has none)
struct Size { width: u32, height: u32, perUnit: f32 }
@group(0) @binding(0) var<uniform> size: Size;
@group(0) @binding(1) var<storage, read> accum: array<vec4f>;
@group(0) @binding(2) var<storage, read> sums: array<u32>;

@vertex
fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i32(i & 1u) * 4 - 1), f32(i32(i >> 1u) * 4 - 1), 0.0, 1.0);
}

@fragment
fn show(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let pixel = u32(at.y) * size.width + u32(at.x);
  let sum = accum[pixel];
  var mean = sum.xyz / max(sum.w, 1.0);
  if (size.perUnit > 0.0) {
    let s = pixel * 8u;
    mean += (vec3f(f32(sums[s]), f32(sums[s + 1u]), f32(sums[s + 2u])) + vec3f(f32(sums[s + 4u]), f32(sums[s + 5u]), f32(sums[s + 6u])) * 4294967296.0) * size.perUnit;
  }
  let c = clamp(mean, vec3f(0.0), vec3f(1.0));
  return vec4f(select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308)), 1.0);
}
`;
