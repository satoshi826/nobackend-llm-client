// The path tracer in WGSL. The same steps as the CPU reference (cpu/render.ts, cpu/trace.ts, cpu/bsdf.ts, rng.ts),
// function for function: a change to one is made to the other, and scripts/pathtracer compares them.
//
// Storage buffers: the four of prepare.ts, the paths and the accumulated image — six, under the 8 a device gives a
// shader stage by default.
import { MAX_DEPTH } from '../bvh.ts';
import { ATTRIBUTE_WORDS, INSTANCE_WORDS, LIGHT_WORDS, MATERIAL_WORDS, TRIANGLE_WORDS } from '../prepare.ts';
import * as rng from '../rng.ts';

/** The most nodes a ray visits before it is given up (and counted): a broken tree must not hang the GPU */
export const MAX_STEPS = 16384;
/** Bytes of a path's state */
export const PATH_BYTES = 64;
/** Bytes before the paths in their buffer: the counters */
export const PATH_HEADER_BYTES = 16;
/** Bytes of the uniform block */
export const PARAMS_BYTES = 112;

/** Declarations and functions: everything but the entry point, so that a test can call the functions one by one */
export const FUNCTIONS = /* wgsl */ `
struct Params {
  camPos: vec3f, width: u32,
  camRight: vec3f, height: u32,
  camUp: vec3f, samples: u32,
  camForward: vec3f, maxBounces: u32,
  rrStart: u32, seed: u32, frame: u32, separable: u32,
  // The tile: the pixels whose paths the path buffer holds now, slot 0 being pixel tileStart
  tileStart: u32, tileCount: u32,
  // The slots this dispatch advances, each by at most 'segments' segments
  sliceStart: u32, sliceCount: u32,
  segments: u32,
}

struct Node { lo: vec3f, link: u32, hi: vec3f, count: u32 }

// One path for each pixel of the tile. bounce 0: the next sample of the pixel has not started.
struct Path {
  origin: vec3f, bounce: u32,
  direction: vec3f, lastPdf: f32,
  throughput: vec3f, instance: u32,
  radiance: vec3f, triangle: u32,
}

struct PathBuffer {
  // Pixels of the tile that still have samples to do after this pass
  busy: atomic<u32>,
  // Samples left out because they were not finite
  dropped: atomic<u32>,
  // Rays given up after MAX_STEPS nodes
  cutoff: atomic<u32>,
  unused: u32,
  paths: array<Path>,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> nodes: array<Node>;
@group(0) @binding(2) var<storage, read> triangles: array<vec4f>;
@group(0) @binding(3) var<storage, read> attributes: array<vec4f>;
@group(0) @binding(4) var<storage, read> tables: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> state: PathBuffer;
// r, g, b summed over the samples done, and their number
@group(0) @binding(6) var<storage, read_write> accum: array<vec4f>;

const NONE = 0xffffffffu;
const INF = 3.0e38;
const PI = 3.14159265358979;

var<private> steps: u32;
var<private> cutoffs: u32;

// ---- random numbers (rng.ts)

fn hash32(value: u32) -> u32 {
  var x = value;
  x ^= x >> 16u;
  x *= 0x21f0aaadu;
  x ^= x >> 15u;
  x *= 0x735a2d97u;
  x ^= x >> 15u;
  return x;
}

fn pixelKey(seed: u32, frame: u32, pixel: u32) -> u32 {
  var h = hash32(seed + 0x9e3779b9u);
  h = hash32(h ^ frame);
  return hash32(h ^ pixel);
}

fn random(key: u32, index: u32, dimension: u32) -> f32 {
  let h = hash32(key ^ ((index + 1u) * 0x9e3779b9u));
  return f32(hash32(h ^ ((dimension + 1u) * 0x85ebca6bu)) >> 8u) * (1.0 / 16777216.0);
}

// ---- the tables (prepare.ts)

fn tableWord(at: u32) -> u32 { return bitcast<u32>(tables[at >> 2u][at & 3u]); }
fn instanceAt(instance: u32) -> u32 { return (tableWord(0u) + instance * ${INSTANCE_WORDS}u) >> 2u; }

// ---- traversal (cpu/trace.ts)

struct Hit { t: f32, u: f32, v: f32, instance: u32, triangle: u32 }

fn inverse(d: vec3f) -> vec3f { return select(vec3f(1e30), 1.0 / d, abs(d) > vec3f(1e-30)); }

// Where the ray enters the node's box, or INF when it misses it or enters past tBest
fn enter(node: u32, o: vec3f, inv: vec3f, tBest: f32) -> f32 {
  let a = (nodes[node].lo - o) * inv;
  let b = (nodes[node].hi - o) * inv;
  let lo = min(a, b);
  let hi = max(a, b);
  let tNear = max(max(lo.x, lo.y), lo.z);
  let tFar = min(min(hi.x, hi.y), hi.z) * 1.0000003;
  if (tFar >= max(tNear, 0.0) && tNear < tBest) { return tNear; }
  return INF;
}

fn traverseMesh(instance: u32, o: vec3f, d: vec3f, hit: ptr<function, Hit>, skipTriangle: u32, anyHit: bool) {
  let ib = instanceAt(instance);
  // The ray in the mesh's space; the direction keeps its length there, so t means the same in both spaces
  let om = vec3f(dot(tables[ib].xyz, o) + tables[ib].w, dot(tables[ib + 1u].xyz, o) + tables[ib + 1u].w, dot(tables[ib + 2u].xyz, o) + tables[ib + 2u].w);
  let dm = vec3f(dot(tables[ib].xyz, d), dot(tables[ib + 1u].xyz, d), dot(tables[ib + 2u].xyz, d));
  let inv = inverse(dm);
  let epsilon = tables[1].y;
  var stack: array<u32, ${MAX_DEPTH}>;
  var top = 0u;
  var node = bitcast<u32>(tables[ib + 6u].x);
  loop {
    steps += 1u;
    if (steps > ${MAX_STEPS}u) { return; }
    let count = nodes[node].count;
    let link = nodes[node].link;
    var descend = false;
    if (count > 0u) {
      for (var triangle = link; triangle < link + count; triangle++) {
        if (triangle == skipTriangle) { continue; }
        // Möller–Trumbore
        let p = triangle * ${TRIANGLE_WORDS / 4}u;
        let a = triangles[p].xyz;
        let e1 = triangles[p + 1u].xyz - a;
        let e2 = triangles[p + 2u].xyz - a;
        let pv = cross(dm, e2);
        let det = dot(e1, pv);
        if (det == 0.0) { continue; }
        let invDet = 1.0 / det;
        let s = om - a;
        let u = dot(s, pv) * invDet;
        if (!(u >= 0.0 && u <= 1.0)) { continue; }
        let q = cross(s, e1);
        let v = dot(dm, q) * invDet;
        if (!(v >= 0.0 && u + v <= 1.0)) { continue; }
        let t = dot(e2, q) * invDet;
        if (!(t > epsilon && t < (*hit).t)) { continue; }
        (*hit).t = t;
        (*hit).u = u;
        (*hit).v = v;
        (*hit).instance = instance;
        (*hit).triangle = triangle;
        if (anyHit) { return; }
      }
    } else {
      var first = link;
      var second = link + 1u;
      var tFirst = enter(first, om, inv, (*hit).t);
      var tSecond = enter(second, om, inv, (*hit).t);
      if (tSecond < tFirst) {
        let n = first; first = second; second = n;
        let t = tFirst; tFirst = tSecond; tSecond = t;
      }
      if (tFirst != INF) {
        node = first;
        if (tSecond != INF) { stack[top] = second; top++; }
        descend = true;
      }
    }
    if (!descend) {
      if (top == 0u) { return; }
      top--;
      node = stack[top];
    }
  }
}

fn traverse(o: vec3f, d: vec3f, hit: ptr<function, Hit>, skipInstance: u32, skipTriangle: u32, anyHit: bool) {
  let inv = inverse(d);
  var stack: array<u32, ${MAX_DEPTH}>;
  var top = 0u;
  var node = 0u;
  steps = 0u;
  loop {
    steps += 1u;
    if (steps > ${MAX_STEPS}u) { cutoffs += 1u; return; }
    let count = nodes[node].count;
    let link = nodes[node].link;
    var descend = false;
    if (count > 0u) {
      for (var instance = link; instance < link + count; instance++) {
        traverseMesh(instance, o, d, hit, select(NONE, skipTriangle, instance == skipInstance), anyHit);
        if (anyHit && (*hit).instance != NONE) { return; }
      }
    } else {
      var first = link;
      var second = link + 1u;
      var tFirst = enter(first, o, inv, (*hit).t);
      var tSecond = enter(second, o, inv, (*hit).t);
      if (tSecond < tFirst) {
        let n = first; first = second; second = n;
        let t = tFirst; tFirst = tSecond; tSecond = t;
      }
      if (tFirst != INF) {
        node = first;
        if (tSecond != INF) { stack[top] = second; top++; }
        descend = true;
      }
    }
    if (!descend) {
      if (top == 0u) { return; }
      top--;
      node = stack[top];
    }
  }
}

// The nearest hit before tMax, not counting the triangle the ray starts on. instance is NONE when there is none.
fn closest(o: vec3f, d: vec3f, tMax: f32, skipInstance: u32, skipTriangle: u32) -> Hit {
  var hit = Hit(tMax, 0.0, 0.0, NONE, NONE);
  traverse(o, d, &hit, skipInstance, skipTriangle, false);
  return hit;
}

// Whether anything lies before tMax
fn occluded(o: vec3f, d: vec3f, tMax: f32, skipInstance: u32, skipTriangle: u32) -> bool {
  var hit = Hit(tMax, 0.0, 0.0, NONE, NONE);
  traverse(o, d, &hit, skipInstance, skipTriangle, true);
  return hit.instance != NONE;
}

// ---- the surface (cpu/bsdf.ts)

struct Bsdf { value: vec3f, pdf: f32 }

fn lambda(alpha: f32, v: vec3f) -> f32 {
  let z2 = v.z * v.z;
  return (sqrt(1.0 + alpha * alpha * (1.0 - z2) / z2) - 1.0) / 2.0;
}

// f(wo, wi)·cos(wi) and the density with which sampleBsdf picks wi
fn evalBsdf(base: vec3f, metallic: f32, alpha: f32, separable: bool, wo: vec3f, wi: vec3f) -> Bsdf {
  if (!(wo.z > 0.0 && wi.z > 0.0)) { return Bsdf(vec3f(0.0), 0.0); }
  let diffuse = wi.z / PI;
  let h = normalize(wo + wi);
  let a2 = alpha * alpha;
  let k = h.z * h.z * (a2 - 1.0) + 1.0;
  let d = a2 / (PI * k * k);
  let lo = lambda(alpha, wo);
  let li = lambda(alpha, wi);
  let g1 = 1.0 / (1.0 + lo);
  let g2 = select(1.0 / (1.0 + lo + li), g1 / (1.0 + li), separable);
  let fresnel = pow(max(1.0 - dot(wo, h), 0.0), 5.0);
  let specular = d * g2 / (4.0 * wo.z);
  let value = (1.0 - metallic) * base * diffuse + metallic * (base + (vec3f(1.0) - base) * fresnel) * specular;
  return Bsdf(value, (1.0 - metallic) * diffuse + metallic * g1 * d / (4.0 * wo.z));
}

// A direction to go on in; z is not above 0 when there is none
fn sampleBsdf(metallic: f32, alpha: f32, wo: vec3f, uLobe: f32, u1: f32, u2: f32) -> vec3f {
  if (uLobe < metallic) {
    // A visible normal of the GGX distribution (spherical caps), then the mirror direction
    let stretched = normalize(vec3f(wo.x * alpha, wo.y * alpha, wo.z));
    let phi = 2.0 * PI * u1;
    let z = (1.0 - u2) * (1.0 + stretched.z) - stretched.z;
    let r = sqrt(max(0.0, 1.0 - z * z));
    let m = normalize(vec3f((r * cos(phi) + stretched.x) * alpha, (r * sin(phi) + stretched.y) * alpha, z + stretched.z));
    return m * (2.0 * dot(wo, m)) - wo;
  }
  let r = sqrt(u1);
  let phi = 2.0 * PI * u2;
  return vec3f(r * cos(phi), r * sin(phi), sqrt(max(0.0, 1.0 - u1)));
}

// ---- a path (cpu/render.ts)

fn luminance(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn powerHeuristic(a: f32, b: f32) -> f32 { return a * a / (a * a + b * b); }

fn cameraRay(pixel: u32, key: u32, index: u32) -> vec3f {
  let x = (f32(pixel % params.width) + random(key, index, ${rng.DIM_PIXEL_X}u)) / f32(params.width);
  let y = (f32(pixel / params.width) + random(key, index, ${rng.DIM_PIXEL_Y}u)) / f32(params.height);
  return normalize(params.camForward + params.camRight * (2.0 * x - 1.0) + params.camUp * (1.0 - 2.0 * y));
}

// What shading knows of the point a ray hit. Only this function knows how the buffers hold it.
struct SurfacePoint {
  ng: vec3f,
  ns: vec3f,
  front: bool,
  // Where the material's record starts in the tables, in vec4s
  material: u32,
}

fn surfaceAt(hit: Hit, direction: vec3f) -> SurfacePoint {
  let ib = instanceAt(hit.instance);
  let tb = hit.triangle * ${TRIANGLE_WORDS / 4}u;
  let ab = hit.triangle * ${ATTRIBUTE_WORDS / 4}u;
  let r0 = tables[ib + 3u];
  let r1 = tables[ib + 4u];
  let r2 = tables[ib + 5u];
  let a = triangles[tb].xyz;
  let b = triangles[tb + 1u].xyz;
  let c = triangles[tb + 2u].xyz;
  let p0 = vec3f(dot(r0.xyz, a) + r0.w, dot(r1.xyz, a) + r1.w, dot(r2.xyz, a) + r2.w);
  let e1 = vec3f(dot(r0.xyz, b) + r0.w, dot(r1.xyz, b) + r1.w, dot(r2.xyz, b) + r2.w) - p0;
  let e2 = vec3f(dot(r0.xyz, c) + r0.w, dot(r1.xyz, c) + r1.w, dot(r2.xyz, c) + r2.w) - p0;
  let face = cross(e1, e2);
  let front = dot(face, direction) < 0.0;
  let ng = normalize(face) * select(-1.0, 1.0, front);
  let nLocal = attributes[ab].xyz * (1.0 - hit.u - hit.v) + attributes[ab + 1u].xyz * hit.u + attributes[ab + 2u].xyz * hit.v;
  // To world space by the transpose of world-to-object
  var ns = normalize(tables[ib].xyz * nLocal.x + tables[ib + 1u].xyz * nLocal.y + tables[ib + 2u].xyz * nLocal.z);
  if (dot(ns, ng) < 0.0) { ns = -ns; }
  let material = (tableWord(1u) + bitcast<u32>(tables[ib + 6u].y) * ${MATERIAL_WORDS}u) >> 2u;
  return SurfacePoint(ng, ns, front, material);
}

// Takes the path one segment further. False when the path has ended (its radiance is then final).
fn advance(path: ptr<function, Path>, key: u32, index: u32) -> bool {
  let origin = (*path).origin;
  let direction = (*path).direction;
  let hit = closest(origin, direction, INF, (*path).instance, (*path).triangle);
  if (hit.instance == NONE) {
    (*path).radiance += (*path).throughput * tables[2].xyz;
    return false;
  }
  let sp = surfaceAt(hit, direction);
  let ng = sp.ng;
  let ns = sp.ns;
  let emission = tables[sp.material + 1u].xyz;
  let totalPower = tables[1].x;

  if (sp.front && luminance(emission) > 0.0) {
    var weight = 1.0;
    if ((*path).lastPdf >= 0.0) {
      let lightPdf = luminance(emission) * hit.t * hit.t / (totalPower * -dot(ng, direction));
      weight = powerHeuristic((*path).lastPdf, lightPdf);
    }
    (*path).radiance += (*path).throughput * emission * weight;
  }
  if ((*path).bounce >= params.maxBounces) { return false; }

  // Two unit vectors that make a right-handed frame with ns (Duff et al. 2017)
  let sgn = select(-1.0, 1.0, ns.z >= 0.0);
  let fa = -1.0 / (sgn + ns.z);
  let fb = ns.x * ns.y * fa;
  let tangent = vec3f(1.0 + sgn * ns.x * ns.x * fa, sgn * fb, -sgn * ns.x);
  let bitangent = vec3f(fb, sgn + ns.y * ns.y * fa, -ns.y);
  let wo = vec3f(dot(-direction, tangent), dot(-direction, bitangent), dot(-direction, ns));
  if (!(wo.z > 0.0)) { return false; }
  let base = tables[sp.material].xyz;
  let metallic = tables[sp.material].w;
  let roughness = tables[sp.material + 1u].w;
  let alpha = max(roughness * roughness, 1e-3);
  let separable = params.separable != 0u;
  let pos = origin + direction * hit.t;
  let dim = ${rng.DIM_BOUNCE}u + (*path).bounce * ${rng.DIMS_PER_BOUNCE}u;

  // A point on a light
  let lightCount = tableWord(3u);
  if (lightCount > 0u) {
    let u = random(key, index, dim + ${rng.DIM_LIGHT}u);
    let lights = tableWord(2u) >> 2u;
    var lo = 0u;
    var hi = lightCount - 1u;
    while (lo < hi) {
      let mid = (lo + hi) >> 1u;
      if (u < tables[lights + mid * ${LIGHT_WORDS / 4}u].w) { hi = mid; } else { lo = mid + 1u; }
    }
    let lb = lights + lo * ${LIGHT_WORDS / 4}u;
    let le1 = tables[lb + 1u].xyz;
    let le2 = tables[lb + 2u].xyz;
    let radiance = tables[lb + 3u].xyz;
    let su = sqrt(random(key, index, dim + ${rng.DIM_LIGHT_U}u));
    let sv = random(key, index, dim + ${rng.DIM_LIGHT_V}u);
    let toLight = tables[lb].xyz + le1 * (su * (1.0 - sv)) + le2 * (su * sv) - pos;
    let dist = length(toLight);
    let wi = toLight / dist;
    let cosLight = -dot(normalize(cross(le1, le2)), wi);
    if (cosLight > 0.0 && dot(wi, ng) > 0.0) {
      let bsdf = evalBsdf(base, metallic, alpha, separable, wo, vec3f(dot(wi, tangent), dot(wi, bitangent), dot(wi, ns)));
      let lightPdf = luminance(radiance) * dist * dist / (totalPower * cosLight);
      if (bsdf.pdf > 0.0 && !occluded(pos, wi, dist * (1.0 - 1e-4), hit.instance, hit.triangle)) {
        (*path).radiance += (*path).throughput * bsdf.value * radiance * (powerHeuristic(lightPdf, bsdf.pdf) / lightPdf);
      }
    }
  }

  // The direction to go on in
  let wiLocal = sampleBsdf(metallic, alpha, wo, random(key, index, dim + ${rng.DIM_LOBE}u), random(key, index, dim + ${rng.DIM_BSDF_U}u), random(key, index, dim + ${rng.DIM_BSDF_V}u));
  if (!(wiLocal.z > 0.0)) { return false; }
  let wi = tangent * wiLocal.x + bitangent * wiLocal.y + ns * wiLocal.z;
  if (!(dot(wi, ng) > 0.0)) { return false; }
  let bsdf = evalBsdf(base, metallic, alpha, separable, wo, wiLocal);
  if (!(bsdf.pdf > 0.0)) { return false; }
  (*path).throughput *= bsdf.value / bsdf.pdf;
  (*path).bounce += 1u;
  if ((*path).bounce >= params.rrStart) {
    let t = (*path).throughput;
    let survive = min(max(max(t.x, t.y), t.z), 0.95);
    if (!(random(key, index, dim + ${rng.DIM_ROULETTE}u) < survive)) { return false; }
    (*path).throughput = t / survive;
  }
  (*path).origin = pos;
  (*path).direction = wi;
  (*path).lastPdf = bsdf.pdf;
  (*path).instance = hit.instance;
  (*path).triangle = hit.triangle;
  return true;
}

fn finite(v: vec3f) -> bool {
  return all((bitcast<vec3u>(v) & vec3u(0x7f800000u)) != vec3u(0x7f800000u));
}
`;

/**
 * The kernel: each invocation owns one pixel of the tile and takes its path up to 'segments' segments further. A
 * path that ends is added to the pixel's sum and the pixel's next sample starts in the same slot, so a pixel's
 * samples are added in their order whatever the tile, the slice or the number of segments: the image does not
 * depend on how the work is cut up.
 */
export const KERNEL = /* wgsl */ `
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  let slot = params.sliceStart + id.x;
  let pixel = params.tileStart + slot;
  var sum = accum[pixel];
  var index = u32(sum.w);
  if (index >= params.samples) { return; }
  var path = state.paths[slot];
  let key = pixelKey(params.seed, params.frame, pixel);
  cutoffs = 0u;
  var dropped = 0u;
  for (var segment = 0u; segment < params.segments; segment++) {
    if (path.bounce == 0u) {
      path = Path(params.camPos, 0u, cameraRay(pixel, key, index), -1.0, vec3f(1.0), NONE, vec3f(0.0), NONE);
    }
    if (advance(&path, key, index)) { continue; }
    if (finite(path.radiance)) { sum = vec4f(sum.xyz + path.radiance, sum.w); } else { dropped++; }
    sum.w += 1.0;
    index++;
    path.bounce = 0u;
    if (index >= params.samples) { break; }
  }
  state.paths[slot] = path;
  accum[pixel] = sum;
  if (index < params.samples) { atomicAdd(&state.busy, 1u); }
  if (dropped > 0u) { atomicAdd(&state.dropped, dropped); }
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}
`;

/** Shows the accumulated image on a canvas: the mean of each pixel's samples, as sRGB */
export const PRESENT = /* wgsl */ `
struct Size { width: u32, height: u32 }
@group(0) @binding(0) var<uniform> size: Size;
@group(0) @binding(1) var<storage, read> accum: array<vec4f>;

@vertex
fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i32(i & 1u) * 4 - 1), f32(i32(i >> 1u) * 4 - 1), 0.0, 1.0);
}

@fragment
fn show(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let sum = accum[u32(at.y) * size.width + u32(at.x)];
  let c = clamp(sum.xyz / max(sum.w, 1.0), vec3f(0.0), vec3f(1.0));
  return vec4f(select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308)), 1.0);
}
`;
