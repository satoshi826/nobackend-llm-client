// The path tracer in WGSL. The same steps as the CPU reference (cpu/render.ts, cpu/trace.ts, cpu/bsdf.ts, rng.ts),
// function for function: a change to one is made to the other, and scripts/pathtracer compares them.
//
// Storage buffers: the four of prepare.ts, the paths and the accumulated image — six, and the light's kernel's sums
// a seventh, under the 8 a device gives a shader stage by default. The textures' pixels are one array texture, read pixel by pixel (textureLoad), so no
// sampler and no optional feature is needed and the CPU reference can do exactly the same (texture.ts).
import { ALBEDO_SIZE, GLASS_IOR_STEP, GLASS_IORS, GLASS_SIZE } from '../albedo.ts';
import { MAX_DEPTH } from '../bvh.ts';
import { ENVIRONMENT_HEADER } from '../environment.ts';
import { ATTRIBUTE_WORDS, CAUSTIC_BALLS, CAUSTIC_ROUGHNESS, EXTRA_WORDS, FEATURE_ANISOTROPY, FEATURE_AREA, FEATURE_BACKGROUND, FEATURE_CACHE, FEATURE_CAUSTIC_LAMPS, FEATURE_CAUSTICS, FEATURE_BLEND, FEATURE_COAT, FEATURE_COAT_NORMAL, FEATURE_COLORS, FEATURE_DIFFUSE_TRANSMISSION, FEATURE_DISPERSION, FEATURE_FOG, FEATURE_PANES, FEATURE_UV2, FEATURE_IRIDESCENCE, FEATURE_LAYER_MAPS, FEATURE_LENS, FEATURE_LIGHT_HOLES, FEATURE_UV_TRANSFORM, FEATURE_SHEEN, FEATURE_ENVIRONMENT, FEATURE_MAPS, FEATURE_METAL, FEATURE_NORMALS, FEATURE_PUNCTUAL, FEATURE_SIDES, FEATURE_SCATTER, FEATURE_SKY_TURN, FEATURE_SPECULAR, FEATURE_TINT, FEATURE_TRANSMISSION, INSTANCE_WORDS, LIGHT_WORDS, MATERIAL_WORDS, TEXTURE_WORDS, TRIANGLE_WORDS } from '../prepare.ts';
import * as rng from '../rng.ts';
import { WAVELENGTHS } from '../spectrum.ts';

/** The most nodes a ray visits before it is given up (and counted): a broken tree must not hang the GPU */
export const MAX_STEPS = 16384;
/**
 * A ray this near an edge, as a share of the two products whose difference tells the side, has the side told by a
 * difference that is the same for both triangles at the edge; the plain one is off by less than a fifth of this
 */
const NEAR_EDGE = 1e-6;
/**
 * The side, in pixels, of the square blocks the kernels keep their paths by, and the threads of a group: one
 * block. 64 is a whole number of the units every GPU runs threads in (16, 32 or 64 at a time); a GPU that runs
 * 128 at a time may do better with another size, so the two numbers are here and nowhere else.
 */
export const BLOCK = 8;
export const GROUP = BLOCK * BLOCK;
/** Bytes of a path's state */
export const PATH_BYTES = 64;
/** Bytes of what the kernels leave for each other, for a path */
export const WORK_BYTES = 96;
/** Bytes of a cell of the cache of light (FEATURE_CACHE) */
export const CELL_BYTES = 48;
/** Cells of the cache of light (RenderOptions.cache); after them in the buffer, what each path keeps for its sample */
export const CACHE_CELLS = 1 << 20;
/** The side of a cell over its distance from the camera, before it is rounded down to a power of two */
const CACHE_CELL = 1 / 32;
/** Samples a cell has before a path ends in it */
const CACHE_MIN = 32;
/** A path ends in a cell after a ray at least this many cell sides long */
const CACHE_REACH = 2;
/** ... and after a scattering no narrower than this (the density of the direction taken, per steradian) */
const CACHE_WIDE = 1;
/** Rougher than this, and not a metal or glass, a surface's light is kept and used */
const CACHE_ROUGHNESS = 0.3;
/** What is kept of one sample: radiance up to CACHE_MOST, in steps of 1 / CACHE_UNIT */
const CACHE_UNIT = 1024;
const CACHE_MOST = 64;
/**
 * One sample in this many leaves light in the cells and ends in none: the last but one of each four, so that none
 * is the last before the cells take in (renderer.ts CACHE_STRETCH)
 */
export const CACHE_LEAVES = 4;
/**
 * The samples of each pixel over which the cache of light is judged (renderer.ts): how far each is from the pixel's
 * mean so far and how many segments its path took, summed apart for the samples that end in no cell and for the
 * others, in the buffer's last cell. Whole numbers, so the sums are the same run to run.
 */
export const CACHE_JUDGED = [8, 16] as const;
/** What 1 is in the sums of how far the samples are from the mean, and the most one sample adds */
export const CACHE_JUDGE_UNIT = 4;
const CACHE_JUDGE_MOST = 128;
/** At most this many pixels are in those sums (every second, third... of a larger image): a sum stays under 2^32 */
export const CACHE_JUDGE_PIXELS = 1 << 19;
/** The most groups of threads a render keeps paths for (the pool of paths: this many times GROUP at most) */
export const MAX_GROUPS = 16384;
/** Bytes of the counters at the start of the paths' buffer, and of all that is before the paths: the groups' blocks too */
export const COUNTER_BYTES = 32;
export const PATH_HEADER_BYTES = COUNTER_BYTES + MAX_GROUPS * 4;
/** Where among the counters a step's own start: the blocks handed out, its passes, and the idle ones at its end */
export const STEP_OFFSET = 16;
/** Bytes of the uniform block */
export const PARAMS_BYTES = 128;
/**
 * The photons of the light's kernel (FEATURE_CAUSTICS), in the cells' buffer: first the grid's slots, three to a cell,
 * then a cell for each path of a stretch of rounds. A slot keeps one of the photons that fell in it, each as likely as
 * another, and their count, in words of a cell that are not atomic (sum, owner, unused). A block of 3 × 3 × 3 cubes
 * has 27 slots side by side (gatherSlot): the cubes about a point are in different slots, and near each other. Cubes
 * of different places share a slot by chance, and the photon one of them keeps is of no use to the others: there are
 * about four slots for each photon of a stretch at 1280 × 720, so that a close view, whose cubes are small and whose
 * photons fall mostly outside it, keeps most of its own.
 */
export const GATHER_CELLS = 9 * 65536;
/**
 * The photons the grid holds at once, for each pixel: the rounds of the light's kernel that make them (a stretch) go
 * before the samples with their numbers, and the render waits for each stretch's samples to be done everywhere
 */
export const GATHER_PHOTONS = 0.5;
/** A photon is gathered only at a surface that faces as the one it was left on: their normals at least this near */
const GATHER_FACING = 0.9;
/**
 * The bounce word's share (above the largest eyeBits gives) of a path that has met only links since the camera, and of
 * one that has gathered at a rough surface after them
 */
const GATHERING = 32766;
const GATHERED = 32765;
/**
 * The most scatterings in a row inside a solid (FEATURE_SCATTER) between two surfaces: they do not count against
 * maxBounces, roulette ends almost every path well before this, and a path that gets here ends
 */
export const MEDIUM_EVENTS = 1024;
/** The most surfaces a path scatters at (RenderOptions.maxBounces): its count has 7 bits of the path's state */
export const MAX_BOUNCES = 127;

/** Declarations and functions: everything but the entry point, so that a test can call the functions one by one */
// A feature a scene may not use stands behind this test. FEATURES is set when the pipeline is made, so what the test
// guards is not in the compiled shader of a scene without the feature: unused code was measured to cost up to 3%.
// FEATURES comes from the scene alone (prepare.ts), so one scene always has one shader and the same bits. A feature's
// code runs only for a material that uses it, but the compiler rounds the rest differently once it is there: built
// with more features a scene's image differs in the last bits (measure.ts determinism says by how much).
const has = (feature: number): string => `(FEATURES & ${feature}u) != 0u`;

/**
 * From a point a ray hit (sp, with its normals ns and ng, and its glass: glass, ior, thin) and the ray's direction:
 * the surface as the lobes take it (surface), its frame (tangent, bitangent, ns) and the direction back along the ray
 * in that frame (wo). Text, not a function: the path's kernel has it in place, and the light's kernel (LIGHT) in a
 * function of its own. `fail` is what to do where the ray came from under the surface.
 */
const SHADING = (fail: string): string => /* wgsl */ `
  // Where the shading normal is not the triangle's own it may face away from where the path came, or send the path
  // under the true surface. Ending the path there darkens bumpy and smooth surfaces. Instead the normal that faces
  // away is mirrored in the true surface, and so is a direction that goes under it: no light is lost.
  let mitsuba = params.mitsuba != 0u;
  let bent = ${has(FEATURE_NORMALS)} && !mitsuba;
  if (bent && !(dot(-direction, ns) > 0.0)) { ns = ng * (2.0 * dot(ns, ng)) - ns; }
  // Two unit vectors that make a right-handed frame with ns (Duff et al. 2017)
  let sgn = select(-1.0, 1.0, ns.z >= 0.0);
  let fa = -1.0 / (sgn + ns.z);
  let fb = ns.x * ns.y * fa;
  var tangent = vec3f(1.0 + sgn * ns.x * ns.x * fa, sgn * fb, -sgn * ns.x);
  var bitangent = vec3f(fb, sgn + ns.y * ns.y * fa, -ns.y);
  let alpha = max(sp.roughness * sp.roughness, 1e-3);
  var alphaX = alpha;
  // The roughness the tables are read at: with two alphas, the one whose alpha squared is the mean of their squares
  var rough = sqrt(alpha);
  if (${has(FEATURE_ANISOTROPY)}) {
    var strength = tables[sp.material + 9u].y;
    var angle = tables[sp.material + 9u].z;
    if (${has(FEATURE_LAYER_MAPS)}) {
      let texture = bitcast<u32>(tables[sp.material + 12u].y);
      if (texture != 0u) {
        let sampled = layerAt(texture, sp, true).rgb;
        strength *= sampled.b;
        angle += atan2(sampled.g * 2.0 - 1.0, sampled.r * 2.0 - 1.0);
      }
    }
    let t = sp.along - ns * dot(sp.along, ns);
    if (strength > 0.0 && dot(t, t) > 0.0) {
      // The frame's x along the direction the facets are rougher in: the texture's u turned by the material's angle
      let u = normalize(t);
      tangent = u * cos(angle) + cross(ns, u) * sin(angle);
      bitangent = cross(ns, tangent);
      alphaX = mix(alpha, 1.0, strength * strength);
      rough = sqrt(sqrt(0.5 * (alphaX * alphaX + alpha * alpha)));
    }
  }
  let wo = vec3f(dot(-direction, tangent), dot(-direction, bitangent), dot(-direction, ns));
  if (!(wo.z > 0.0)) { ${fail} }
  // once, edge and mean
  var albedo = vec3f(1.0, 0.0, 1.0);
  if (${has(FEATURE_SPECULAR | FEATURE_METAL | FEATURE_TRANSMISSION)}) { albedo = entriesAt(wo.z, rough).xyw; }
  let inside = !thin && !sp.front;
  var through = albedo.x;
  if (${has(FEATURE_TRANSMISSION)} && glass.w > 0.0) {
    if (thin) { through = albedoAt(wo.z, sqrt(thinAlpha(alpha, ior))).x; } else { through = glassAt(wo.z, rough, ior, inside); }
  }
  var specular = tables[sp.material + 2u].w;
  var tint = vec3f(1.0);
  // The numbers + 1 of the layers' textures
  var coatMaps = vec4u(0u);
  var layerMaps = vec4u(0u);
  if (${has(FEATURE_LAYER_MAPS)}) {
    coatMaps = bitcast<vec4u>(tables[sp.material + 10u]);
    layerMaps = bitcast<vec4u>(tables[sp.material + 11u]);
    if (layerMaps.x != 0u) { specular *= layerAt(layerMaps.x, sp, true).a; }
    if (layerMaps.y != 0u) { tint = layerAt(layerMaps.y, sp, false).rgb; }
  }
  var f0 = vec3f(0.04 * specular);
  if (${has(FEATURE_TINT)}) {
    let head = (tables[sp.material + 5u].x - 1.0) / (tables[sp.material + 5u].x + 1.0);
    f0 = min(tables[sp.material + 6u].xyz * tint * (head * head), vec3f(1.0)) * specular;
  }
  var coat = vec4f(0.0, 1.0, 1.0, 0.0);
  var coatNormal = vec3f(0.0, 0.0, 1.0);
  if (${has(FEATURE_COAT)}) {
    var strength = tables[sp.material + 6u].w;
    var rough = tables[sp.material + 7u].x;
    if (coatMaps.x != 0u) { strength *= layerAt(coatMaps.x, sp, true).r; }
    if (coatMaps.y != 0u) { rough *= layerAt(coatMaps.y, sp, true).g; }
    let coatAlpha = max(rough * rough, 1e-3);
    var coatCos = wo.z;
    if (${has(FEATURE_COAT_NORMAL)}) {
      // The coat's own normal in the frame, mirrored in the true surface as ns is where it faces away; no coat
      // where it still does
      var n = sp.coatNormal;
      if (!mitsuba && !(dot(-direction, n) > 0.0)) { n = ng * (2.0 * dot(n, ng)) - n; }
      coatNormal = vec3f(dot(n, tangent), dot(n, bitangent), dot(n, ns));
      coatCos = dot(wo, coatNormal);
      if (!(coatCos > 0.0)) {
        strength = 0.0;
        coatCos = 1.0;
      }
    }
    coat = vec4f(strength, coatAlpha, albedoAt(coatCos, sqrt(coatAlpha)));
  }
  var mirror = sp.base;
  var glassFilm = vec4f(0.0);
  if (${has(FEATURE_IRIDESCENCE)}) {
    var film = tables[sp.material + 8u].zw;
    if (layerMaps.w != 0u) { film.x *= layerAt(layerMaps.w, sp, true).r; }
    if (film.x > 0.0) {
      var thickness = tables[sp.material + 9u].x;
      if (${has(FEATURE_LAYER_MAPS)}) {
        let texture = bitcast<u32>(tables[sp.material + 12u].x);
        if (texture != 0u) { thickness = mix(tables[sp.material + 12u].z, thickness, layerAt(texture, sp, true).g); }
      }
      if (sp.metallic < 1.0) { f0 = mix(f0, filmF0(wo.z, f0, film.y, thickness), film.x); }
      if (sp.metallic > 0.0) { mirror = mix(mirror, filmF0(wo.z, mirror, film.y, thickness), film.x); }
      // Over glass, seen from outside: what the glass reflects head-on, made over by the film
      if (${has(FEATURE_TRANSMISSION)} && glass.w > 0.0 && sp.metallic < 1.0 && !inside) {
        let head = (ior - 1.0) / (ior + 1.0);
        glassFilm = vec4f(filmF0(wo.z, vec3f(head * head), film.y, thickness), film.x);
      }
    }
  }
  var sheen = vec4f(0.0);
  var sheenAlbedo = 0.0;
  if (${has(FEATURE_SHEEN)}) {
    sheen = vec4f(tables[sp.material + 7u].yzw, tables[sp.material + 8u].x);
    if (coatMaps.z != 0u) { sheen = vec4f(sheen.rgb * layerAt(coatMaps.z, sp, false).rgb, sheen.w); }
    if (coatMaps.w != 0u) { sheen.w *= layerAt(coatMaps.w, sp, true).a; }
    sheenAlbedo = entriesAt(wo.z, max(sheen.w, 0.07)).z;
  }
  var reflects = sp.base;
  var crosses = vec3f(0.0);
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) {
    // The share of the diffuse part that leaves on the far side, and its colour
    var share = tables[sp.material + 14u].w;
    var colour = tables[sp.material + 14u].xyz;
    let maps = bitcast<vec4u>(tables[sp.material + 15u]);
    if (maps.x != 0u) { share *= layerAt(maps.x, sp, true).a; }
    if (maps.y != 0u) { colour *= layerAt(maps.y, sp, false).rgb; }
    reflects = sp.base * (1.0 - share);
    crosses = colour * share;
  }
  var transmission = glass.w;
  if (${has(FEATURE_SCATTER)}) {
    let medium = tables[sp.material + 16u];
    if (thin && glass.w > 0.0 && medium.w > 0.0) {
      // A thin wall that scatters: the share 'strength' of its glass sends light on as the diffuse part does, in the
      // colour after many scatterings, the share (1 + g) / 2 of it to the far side
      var strength = medium.w;
      var colour = medium.xyz;
      let maps = bitcast<vec4u>(tables[sp.material + 15u]);
      if (maps.z != 0u) { colour *= layerAt(maps.z, sp, false).rgb; }
      if (maps.w != 0u) { strength *= layerAt(maps.w, sp, true).a; }
      let g = tables[sp.material + 9u].w;
      let moved = glass.w * strength;
      transmission = glass.w - moved;
      // What the diffuse part had, and what it gets, over all it has now
      let opaque = 1.0 - transmission;
      if (opaque > 0.0) {
        reflects = (reflects * (1.0 - glass.w) + colour * (moved * 0.5 * (1.0 - g))) / opaque;
        crosses = (crosses * (1.0 - glass.w) + colour * (moved * 0.5 * (1.0 + g))) / opaque;
      }
    }
  }
  let surface = Surface(sp.base, sp.metallic, alpha, specular, f0, albedo.x, albedo.y, mitsuba, transmission, select(ior, 1.0 / ior, inside), thin, through, coat.x, coat.y, coat.z, coat.w, coatNormal, sheen, sheenAlbedo, mirror, glassFilm, alphaX, albedo.z, reflects, crosses);
`;

export const FUNCTIONS = /* wgsl */ `
// The FEATURE_ bits (prepare.ts) the shader is built with
override FEATURES: u32 = 0u;

struct Params {
  camPos: vec3f, width: u32,
  camRight: vec3f, height: u32,
  camUp: vec3f, samples: u32,
  camForward: vec3f, maxBounces: u32,
  rrStart: u32, seed: u32, frame: u32, mitsuba: u32,
  // The light's kernel's: the first round of its stretch (LIGHT)
  firstRound: u32, unused: u32,
  // What this dispatch advances: slots of the pool of paths (KERNEL), pixels (GUIDES), paths of the stretch (LIGHT)
  sliceStart: u32, sliceCount: u32,
  // bit 0: independent random numbers (not the Sobol sequence). Bits 8 to 15: how many rows of the wavelengths' table
  // away a photon's wavelength may be from that of the path that gathers it (FEATURE_CAUSTICS)
  flags: u32,
  // The lens' radius and the distance of the plane it keeps sharp (FEATURE_LENS)
  lens: f32, focus: f32,
  // The paths the light's kernel sends for each pixel and sample (FEATURE_CAUSTICS)
  lightPaths: f32,
  // The photons of the sample's stretch of rounds (FEATURE_CAUSTICS): the radius they are gathered in, the cell of
  // the cells' buffer their grid starts at, and what a photon's light is worth there, 1 / (π radius² × the stretch's
  // paths)
  radius: f32, gridBase: u32, gatherScale: f32,
}

struct Node { lo: vec3f, link: u32, hi: vec3f, count: u32 }

// A way from the end of a path's segment to a light, and what it brings where nothing is in the way. key: the
// ray's own number for what is drawn by chance along it; 0, there is no such way
struct Shadow {
  wi: vec3f,
  dist: f32,
  brings: vec3f,
  key: u32,
}

// One path for each slot of the pool. bounce 0: the next sample of the slot's pixel has not started.
struct Path {
  origin: vec3f, bounce: u32,
  direction: vec3f, lastPdf: f32,
  throughput: vec3f, instance: u32,
  radiance: vec3f, triangle: u32,
}

// The pool of paths: a fixed number of slots, a group of ${GROUP} for each group of threads. A group works on one
// block of ${BLOCK}×${BLOCK} pixels until all of them have their samples, then takes the next block (plan): the
// memory does not grow with the image.
struct PathBuffer {
  // Groups that hold a block with samples still to do, counted by plan in each pass
  busy: atomic<u32>,
  // Paths with a way to a light to follow in this dispatch
  queued: atomic<u32>,
  // Samples left out because they were not finite
  dropped: atomic<u32>,
  // Rays given up after MAX_STEPS nodes
  cutoff: atomic<u32>,
  // Of the step (every block once, to params.samples): the blocks handed out, the passes done, and how many passes
  // at its end found no group with work
  next: atomic<u32>,
  passes: u32,
  idle: u32,
  unused: u32,
  // The block each group holds, plus one (0: none)
  blocks: array<u32, ${MAX_GROUPS}>,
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
// One layer for each texture, 8 bits a channel, colour sRGB-encoded
@group(0) @binding(7) var textures: texture_2d_array<f32>;

const NONE = 0xffffffffu;
const INF = 3.0e38;
const PI = 3.14159265358979;
// A path's instance after it crossed a pane (FEATURE_PANES): its triangle then holds how far along its ray the pane is
const PANE = 0xfffffffeu;

var<private> steps: u32;
var<private> cutoffs: u32;
// What tells a ray's random numbers from another's, for surfaces that are there for a share of the rays
var<private> rayKey: u32;
// Panes (FEATURE_PANES): how far along the ray a hit must be at least (a path that crossed one goes on beyond it),
// and, on a way to a light, whether a pane lets the way go on, and what the panes passed let through
var<private> rayStart: f32;
var<private> passPanes: bool;
var<private> passed: vec3f;
// The light's kernel: the row of WAVELENGTHS + 1 its path carries since it met glass that bends colours apart (0: all
// colours; FEATURE_DISPERSION), by which shadeFor bends it
var<private> lightWave: u32;
// Surfaces with one side (FEATURE_SIDES) are not there for a ray that meets them from the other, and a ray back the
// same way meets that side: the picture is what the path's kernel sees, so a path of the light's kernel that passed
// one is not in it, and one of the path's kernel is its own alone (FEATURE_CAUSTICS). sideAt: how far along the last
// walk through the trees the nearest such surface lies (INF: none). lampOwns: the path's kernel's shares of the light
// its two ways to a light bring (lit), where a way that passes such a surface brings all of it.
var<private> sideAt: f32;
var<private> lampOwns: vec2f;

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

fn independent(key: u32, index: u32, dimension: u32) -> f32 {
  let h = hash32(key ^ ((index + 1u) * 0x9e3779b9u));
  return f32(hash32(h ^ ((dimension + 1u) * 0x85ebca6bu)) >> 8u) * (1.0 / 16777216.0);
}

// The wavelengths of glass that bends colours apart (spectrum.ts): weight r, g, b and where the index is
const WAVELENGTHS = array<vec4f, ${WAVELENGTHS.length}>(${WAVELENGTHS.map((row) => `vec4f(${row.join(', ')})`).join(', ')});

const SOBOL_DIRECTIONS = array<u32, 128>(${Array.from(rng.SOBOL_DIRECTIONS, (v) => `${v}u`).join(', ')});

fn scramble(value: u32, seed: u32) -> u32 {
  var x = reverseBits(value) + seed;
  x ^= x * 0x6c50b47cu;
  x ^= x * 0xb82f1e52u;
  x ^= x * 0xc7afe638u;
  x ^= x * 0x8d22f6e6u;
  return reverseBits(x);
}

fn sobol(key: u32, sample: u32, dimension: u32) -> f32 {
  let index = scramble(sample, hash32(key ^ (((dimension >> 2u) + 1u) * 0x9e3779b9u)));
  let directions = (dimension & 3u) * 32u;
  var x = 0u;
  for (var bit = 0u; bit < 32u; bit++) {
    if (((index >> bit) & 1u) != 0u) { x ^= SOBOL_DIRECTIONS[directions + bit]; }
  }
  return f32(scramble(x, hash32(key ^ ((dimension + 1u) * 0x85ebca6bu))) >> 8u) * (1.0 / 16777216.0);
}

fn random(key: u32, index: u32, dimension: u32) -> f32 {
  if ((params.flags & 1u) != 0u) { return independent(key, index, dimension); }
  return sobol(key, index, dimension);
}

// ---- the tables (prepare.ts)

fn tableWord(at: u32) -> u32 { return bitcast<u32>(tables[at >> 2u][at & 3u]); }
fn instanceAt(instance: u32) -> u32 { return (tableWord(0u) + instance * ${INSTANCE_WORDS}u) >> 2u; }

// Where a triangle's material starts in the tables, in vec4s: its own, or else its instance's
fn materialAt(ib: u32, triangle: u32) -> u32 {
  let own = bitcast<u32>(triangles[triangle * ${TRIANGLE_WORDS / 4}u + 1u].w);
  return (tableWord(1u) + select(bitcast<u32>(tables[ib + 6u].y), own - 1u, own > 0u) * ${MATERIAL_WORDS}u) >> 2u;
}

// ---- textures (texture.ts)

fn wrapPixel(i: i32, n: i32, mode: u32) -> i32 {
  if (mode == 1u) { return clamp(i, 0, n - 1); }
  if (mode == 2u) {
    let m = ((i % (2 * n)) + 2 * n) % (2 * n);
    return select(m, 2 * n - 1 - m, m >= n);
  }
  return ((i % n) + n) % n;
}

fn pixelAt(texture: u32, x: i32, y: i32, numbers: bool) -> vec4f {
  let p = textureLoad(textures, vec2i(x, y), texture, 0);
  if (numbers) { return p; }
  return vec4f(select(pow((p.rgb + 0.055) / 1.055, vec3f(2.4)), p.rgb / 12.92, p.rgb <= vec3f(0.04045)), p.a);
}

// r, g, b and alpha of a texture at uv: linear colour, or with 'numbers' the stored values as they are
fn sampleTexture(texture: u32, uv: vec2f, numbers: bool) -> vec4f {
  let rb = (tableWord(12u) + texture * ${TEXTURE_WORDS}u) >> 2u;
  let record = bitcast<vec4u>(tables[rb]);
  let size = vec2i(record.xy);
  var placed = uv;
  if (${has(FEATURE_UV_TRANSFORM)}) {
    let m = tables[rb + 1u];
    placed = vec2f(m.x * uv.x + m.y * uv.y + m.z, m.w * uv.x + tables[rb + 2u].x * uv.y + tables[rb + 2u].y);
  }
  let at = placed * vec2f(size) - 0.5;
  let corner = floor(at);
  let f = at - corner;
  let x0 = wrapPixel(i32(corner.x), size.x, record.z);
  let x1 = wrapPixel(i32(corner.x) + 1, size.x, record.z);
  let y0 = wrapPixel(i32(corner.y), size.y, record.w);
  let y1 = wrapPixel(i32(corner.y) + 1, size.y, record.w);
  return pixelAt(texture, x0, y0, numbers) * ((1.0 - f.x) * (1.0 - f.y)) + pixelAt(texture, x1, y0, numbers) * (f.x * (1.0 - f.y))
    + pixelAt(texture, x0, y1, numbers) * ((1.0 - f.x) * f.y) + pixelAt(texture, x1, y1, numbers) * (f.x * f.y);
}

// Where a point of a triangle is in the textures (u, v: the weights of its second and third corners)
fn uvAt(triangle: u32, u: f32, v: f32) -> vec2f {
  let ab = triangle * ${ATTRIBUTE_WORDS / 4}u;
  let last = attributes[ab + 3u];
  return vec2f(attributes[ab].w, attributes[ab + 1u].w) * (1.0 - u - v) + vec2f(attributes[ab + 2u].w, last.x) * u + last.yz * v;
}

// The places in a texture of a triangle's three corners: by the set of uvs the texture is read with
struct Corners { a: vec2f, b: vec2f, c: vec2f }
fn cornersFor(texture: u32, triangle: u32) -> Corners {
  if (${has(FEATURE_UV2)}) {
    if (bitcast<u32>(tables[((tableWord(12u) + texture * ${TEXTURE_WORDS}u) >> 2u) + 2u].z) != 0u) {
      let eb = (tableWord(16u) >> 2u) + triangle * ${EXTRA_WORDS / 4}u;
      return Corners(tables[eb].xy, tables[eb].zw, tables[eb + 1u].xy);
    }
  }
  let ab = triangle * ${ATTRIBUTE_WORDS / 4}u;
  let last = attributes[ab + 3u];
  return Corners(vec2f(attributes[ab].w, attributes[ab + 1u].w), vec2f(attributes[ab + 2u].w, last.x), last.yz);
}

// Where a point of a triangle is in a texture
fn uvFor(texture: u32, triangle: u32, u: f32, v: f32) -> vec2f {
  if (${has(FEATURE_UV2)}) {
    let corners = cornersFor(texture, triangle);
    return corners.a * (1.0 - u - v) + corners.b * u + corners.c * v;
  }
  return uvAt(triangle, u, v);
}

// What a material emits at a point of a triangle
fn emissionAt(material: u32, triangle: u32, u: f32, v: f32) -> vec3f {
  let emission = tables[material + 1u].xyz;
  if (${has(FEATURE_MAPS)}) {
    let texture = bitcast<u32>(tables[material + 3u].z);
    if (texture != 0u) { return emission * sampleTexture(texture - 1u, uvFor(texture - 1u, triangle, u, v), false).rgb; }
  }
  return emission;
}

// What a point picked on a light's triangle sends: nothing where the material is not there
fn lampAt(material: u32, triangle: u32, u: f32, v: f32) -> vec3f {
  let emission = emissionAt(material, triangle, u, v);
  if (${has(FEATURE_LIGHT_HOLES)}) {
    let cutoff = tables[material + 2u].y;
    let partly = bitcast<u32>(tables[material + 8u].y) != 0u;
    if (cutoff > 0.0 || partly) {
      let alpha = baseColorAt(material, triangle, u, v).a;
      if (alpha < cutoff) { return vec3f(0.0); }
      if (partly) { return emission * alpha; }
    }
  }
  return emission;
}

// A material's base color and alpha at a point of a triangle (u, v: the weights of its second and third corners)
fn baseColorAt(material: u32, triangle: u32, u: f32, v: f32) -> vec4f {
  var color = vec4f(tables[material].xyz, tables[material + 2u].z);
  if (${has(FEATURE_COLORS)}) {
    // The colours of the triangle's corners (no extras: the shader was built with every feature for a scene without)
    let extras = tableWord(16u) >> 2u;
    if (extras != 0u) {
      let eb = extras + triangle * ${EXTRA_WORDS / 4}u;
      color *= tables[eb + 2u] * (1.0 - u - v) + tables[eb + 3u] * u + tables[eb + 4u] * v;
    }
  }
  let texture = bitcast<u32>(tables[material + 2u].x);
  if (texture == 0u) { return color; }
  return color * sampleTexture(texture - 1u, uvFor(texture - 1u, triangle, u, v), false);
}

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

// On which side of the line from p to q the origin lies, seen along the ray: the same number with the other sign
// for the line from q to p, to the last bit (the two points are put in one order before anything is multiplied)
fn side(p: vec2f, q: vec2f) -> f32 {
  let turned = p.x > q.x || (p.x == q.x && p.y > q.y);
  let first = select(p, q, turned);
  let second = select(q, p, turned);
  let area = first.x * second.y - first.y * second.x;
  return select(area, -area, turned);
}

fn traverseMesh(instance: u32, o: vec3f, d: vec3f, hit: ptr<function, Hit>, skipTriangle: u32, anyHit: bool) {
  let ib = instanceAt(instance);
  // The ray in the mesh's space; the direction keeps its length there, so t means the same in both spaces
  let om = vec3f(dot(tables[ib].xyz, o) + tables[ib].w, dot(tables[ib + 1u].xyz, o) + tables[ib + 1u].w, dot(tables[ib + 2u].xyz, o) + tables[ib + 2u].w);
  let dm = vec3f(dot(tables[ib].xyz, d), dot(tables[ib + 1u].xyz, d), dot(tables[ib + 2u].xyz, d));
  let inv = inverse(dm);
  var epsilon = tables[1].y;
  if (${has(FEATURE_PANES)}) { epsilon = max(epsilon, rayStart); }
  // Two directions across the ray, for the triangles' test: each has a 1 and a 0, and what makes it lie across the
  // ray on the axis the ray runs along most. With the ray they turn the way x, y, z do.
  let size = abs(dm);
  var across = vec3f(1.0, 0.0, -dm.x / dm.z);
  var up = vec3f(0.0, 1.0, -dm.y / dm.z);
  var most = dm.z;
  if (size.x >= size.y && size.x >= size.z) {
    across = vec3f(-dm.y / dm.x, 1.0, 0.0);
    up = vec3f(-dm.z / dm.x, 0.0, 1.0);
    most = dm.x;
  } else if (size.y >= size.z) {
    across = vec3f(0.0, -dm.z / dm.y, 1.0);
    up = vec3f(1.0, -dm.x / dm.y, 0.0);
    most = dm.y;
  }
  if (most < 0.0) { let other = across; across = up; up = other; }
  let along = dm / dot(dm, dm);
  var stack: array<u32, ${MAX_DEPTH}>;
  var top = 0u;
  var node = bitcast<u32>(tables[ib + 6u].x);
  // A loop with a constant bound, here and in the other hot loops: to one the compiler cannot prove finite, the
  // browser adds a counter of its own, which some GPUs' compilers handle badly. The bound is never what ends it.
  for (var step = 0u; step < ${MAX_STEPS}u; step++) {
    steps += 1u;
    if (steps > ${MAX_STEPS}u) { return; }
    let count = nodes[node].count;
    let link = nodes[node].link;
    var descend = false;
    if (count > 0u) {
      // A leaf holds one triangle (count 1: link) or two (link and count - 2)
      var triangle = link;
      for (var item = 0u; item < 2u; item++) {
        if (item == 1u) {
          if (count == 1u) { break; }
          triangle = count - 2u;
        }
        if (triangle == skipTriangle) { continue; }
        // The corners seen along the ray, and on which side of each edge the ray passes (Woop et al. 2013). An
        // edge's number is made from its two corners alone, so the two triangles that share an edge get the same
        // number with the other sign: no ray passes between them.
        let p = triangle * ${TRIANGLE_WORDS / 4}u;
        let a = triangles[p].xyz - om;
        let b = triangles[p + 1u].xyz - om;
        let c = triangles[p + 2u].xyz - om;
        let a2 = vec2f(dot(across, a), dot(up, a));
        let b2 = vec2f(dot(across, b), dot(up, b));
        let c2 = vec2f(dot(across, c), dot(up, c));
        let one = vec3f(c2.x, a2.x, b2.x) * vec3f(b2.y, c2.y, a2.y);
        let other = vec3f(c2.y, a2.y, b2.y) * vec3f(b2.x, c2.x, a2.x);
        var w = one - other;
        // Too near an edge for the plain difference to tell the side
        if (any(abs(w) <= ${NEAR_EDGE} * (abs(one) + abs(other)))) { w = vec3f(side(c2, b2), side(a2, c2), side(b2, a2)); }
        if (min(w.x, min(w.y, w.z)) < 0.0 && max(w.x, max(w.y, w.z)) > 0.0) { continue; }
        let det = w.x + w.y + w.z;
        if (det == 0.0) { continue; }
        let invDet = 1.0 / det;
        let t = dot(w, vec3f(dot(along, a), dot(along, b), dot(along, c))) * invDet;
        if (!(t > epsilon && t < (*hit).t)) { continue; }
        let u = w.y * invDet;
        let v = w.z * invDet;
        // Where the material's alpha is below its cutoff the surface is not there
        let material = materialAt(ib, triangle);
        if (${has(FEATURE_SIDES)}) {
          // A material with one side is not there for a ray that meets the other; the ray meets the front where
          // det > 0. (One product compared: telling the sides apart as integers cost 8% to 13% of a render.)
          if (det * tables[material + 5u].z < 0.0) {
            sideAt = min(sideAt, t);
            continue;
          }
        }
        let cutoff = tables[material + 2u].y;
        if (cutoff > 0.0 && baseColorAt(material, triangle, u, v).a < cutoff) { continue; }
        if (${has(FEATURE_BLEND)}) {
          // A surface that is there for the share alpha of the rays: a random number of this ray and this triangle
          if (bitcast<u32>(tables[material + 8u].y) != 0u) {
            let chance = f32(hash32(rayKey ^ hash32(triangle + instance * 0x9e3779b9u)) >> 8u) * ${1 / 16777216};
            if (chance >= baseColorAt(material, triangle, u, v).a) { continue; }
          }
        }
        if (${has(FEATURE_PANES)} && passPanes && bitcast<u32>(tables[material + 5u].y) == 2u) {
          passed *= paneThrough(material, baseColorAt(material, triangle, u, v).rgb, abs(dot(normalize(cross(b - a, c - a)), normalize(dm))));
          continue;
        }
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
  sideAt = INF;
  for (var step = 0u; step < ${MAX_STEPS}u; step++) {
    steps += 1u;
    if (steps > ${MAX_STEPS}u) { cutoffs += 1u; return; }
    let count = nodes[node].count;
    let link = nodes[node].link;
    var descend = false;
    if (count > 0u) {
      var instance = link;
      for (var item = 0u; item < 2u; item++) {
        if (item == 1u) {
          if (count == 1u) { break; }
          instance = count - 2u;
        }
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

// What reaches tMax (FEATURE_PANES): nothing where a surface lies before, else what the panes on the way let through
fn through(o: vec3f, d: vec3f, tMax: f32, skipInstance: u32, skipTriangle: u32) -> vec3f {
  passPanes = true;
  passed = vec3f(1.0);
  let blocked = occluded(o, d, tMax, skipInstance, skipTriangle);
  passPanes = false;
  return select(passed, vec3f(0.0), blocked);
}

// What a pane lets through of the light that meets it at 'cosine', of the colour 'base': what its glass lets through
// (slab), all of it, since a smooth thin wall gives back what its facets lose (the surface's 'through')
fn paneThrough(material: u32, base: vec3f, cosine: f32) -> vec3f {
  let ior = tables[material + 5u].x;
  return slab(vec3f(dielectric(cosine, ior)), base, cosine, ior).through * ((1.0 - tables[material].w) * tables[material + 4u].w);
}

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
  let side = select(0u, 1u, inside);
  var sum = 0.0;
  for (var n = 0u; n < 2u; n++) {
    let p = (tableWord(14u) >> 2u) + ((u32(level) + n) * ${GLASS_SIZE}u + u32(corner.y)) * ${GLASS_SIZE}u + u32(corner.x);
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
  let p = (tableWord(13u) >> 2u) + u32(corner.y) * ${ALBEDO_SIZE}u + u32(corner.x);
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

// ---- caustics: the light that leaves a lamp, meets a mirror or clear glass first (a link) and reaches the eye
// Two kernels find it: the path's, which must find the lamp from the link, and the light's (LIGHT), which follows it
// from the lamp and joins every rough surface after the link to the eye. Each such path is shared by the densities
// with which the two would make it, both worked out from the same numbers, so none is counted twice or lost: the
// eye's, with which it saw the first surface and left it (eyeBits), and the lamp's, with which the light's kernel
// picked the point on the lamp and the direction to the first link (lampDensity; sizedSunDensity for a sun with a
// size, punctualDensity for a light without one). A path whose first surface is a link is the path's kernel's alone: joined there the light's kernel would
// weigh a surface that sends light almost one way only. So is one that passed a surface with one side (sideAt).
// But one more kind of path belongs to the light's kernel whole: camera, one or more links, rough surfaces (links
// between them or not), one or more links, a lamp it covers. The light's kernel leaves a photon at the first rough
// surface after its links; a path from the camera that met only links before a rough surface gathers there, and at
// every rough surface after it, the photons of its sample's stretch of rounds within a radius (gathered), and leaves
// to them what it finds from each through links only to such a lamp: no join reaches such a path's surfaces, and its
// own chance of meeting a small lamp through links from them is a rare, very bright sample.

// A surface is a link when its material is smooth and a metal or glass, by the material's own numbers and not its
// textures: prepare.ts (causticLink) says the same, and tells the light's kernel where the links are
fn causticLink(material: u32) -> bool {
  var clear = false;
  if (${has(FEATURE_TRANSMISSION)}) { clear = tables[material + 4u].w > 0.5; }
  // Glass that scatters inside is not one: the light's kernel has no medium
  if (${has(FEATURE_SCATTER)}) { clear = clear && !(tables[material + 16u].w > 0.0 && bitcast<u32>(tables[material + 5u].y) == 0u); }
  return tables[material + 1u].w < ${CAUSTIC_ROUGHNESS} && (tables[material].w > 0.5 || clear);
}

// The balls around the links (prepare.ts): how many there are, and where the first is in the tables. Before them:
// the power the light's kernel picks its lamps by.
fn linkBalls() -> vec2u {
  let at = tableWord(19u) >> 2u;
  return vec2u(bitcast<u32>(tables[at].x), at + 1u);
}

// The cone of directions from a point to a ball: its axis, and 1 − the cosine of its half angle (2 from inside the
// ball: every direction)
fn coneTo(start: vec3f, ball: vec4f) -> vec4f {
  let to = ball.xyz - start;
  let d2 = dot(to, to);
  let r2 = ball.w * ball.w;
  if (!(d2 > r2)) { return vec4f(0.0, 0.0, 1.0, 2.0); }
  // (without the loss of 1 − sqrt(1 − x) for a small ball)
  let x = r2 / d2;
  return vec4f(to / sqrt(d2), x / (1.0 + sqrt(1.0 - x)));
}

// Whether a direction is in a cone: by the sine, which keeps its digits in a narrow one
fn inCone(direction: vec3f, cone: vec4f) -> bool {
  let across = cross(direction, cone.xyz);
  return cone.w >= 2.0 || (dot(direction, cone.xyz) > 0.0 && dot(across, across) <= cone.w * (2.0 - cone.w));
}

// The density over solid angle with which the light's kernel aims from a point in a direction (LIGHT, aimFrom): the
// number of the balls' cones it is in over the sum of their solid angles
fn aimDensity(start: vec3f, direction: vec3f) -> f32 {
  let balls = linkBalls();
  var sum = 0.0;
  var count = 0u;
  for (var i = 0u; i < balls.x; i++) {
    let cone = coneTo(start, tables[balls.y + i]);
    sum += cone.w;
    count += u32(inCone(direction, cone));
  }
  return f32(count) / (2.0 * PI * sum);
}

// The density with which the light's kernel leaves an emitting triangle at a point, towards a direction at 'cosine'
// to its normal: the point's over the area (by the luminance its material emits), the direction's over solid angle,
// turned into one over the area across the direction
fn lampDensity(at: vec3f, toward: vec3f, cosine: f32, emitted: f32) -> f32 {
  return PI * emitted / tables[(tableWord(19u) >> 2u)].y * aimDensity(at, toward) / abs(cosine);
}

// The density with which the light's kernel reaches a point on a link from a light without a size (but for its
// density of leaving the link, which the path's kernel's of looking for the light from there stands for): from a
// point or spot light at 'dist' the direction's over the area across it, from the sun (dist INF) the point's over
// the plane across the sun
fn punctualDensity(at: vec3f, wi: vec3f, dist: f32) -> f32 {
  if (dist == INF) { return sunDensity(at, -wi); }
  return aimDensity(at + wi * dist, -wi) / (dist * dist);
}

// The density over the plane across the sun ('along': its direction) with which the light's kernel starts a path on
// the line through a point (LIGHT): the number of the balls' discs the line passes through over their areas
fn sunDensity(at: vec3f, along: vec3f) -> f32 {
  let balls = linkBalls();
  var area = 0.0;
  var count = 0u;
  for (var i = 0u; i < balls.x; i++) {
    let ball = tables[balls.y + i];
    let off = at - ball.xyz;
    let across = off - along * dot(off, along);
    area += ball.w * ball.w;
    count += u32(dot(across, across) <= ball.w * ball.w);
  }
  return f32(count) / (PI * area);
}

// The density with which the light's kernel starts a path from the environment map's picture (SKY_LAMP_PEAK) on
// the line through a point, going 'along': the picture's chance among the lamps, the direction's over solid angle,
// and the point's over the plane across it (sunDensity)
fn skyLampDensity(sky: u32, at: vec3f, along: vec3f) -> f32 {
  let header = tables[tableWord(19u) >> 2u];
  return header.z / header.y * skyPdf(sky, skyward(-along)) * sunDensity(at, along);
}

// The vector with the coordinates 'local' in a frame around n
fn around(n: vec3f, local: vec3f) -> vec3f {
  let sgn = select(-1.0, 1.0, n.z >= 0.0);
  let fa = -1.0 / (sgn + n.z);
  let fb = n.x * n.y * fa;
  return vec3f(1.0 + sgn * n.x * n.x * fa, sgn * fb, -sgn * n.x) * local.x + vec3f(fb, sgn + n.y * n.y * fa, -n.y) * local.y + n * local.z;
}

// What a lamp is chosen by: about the light it sends out. The sun's by the disc the scene shows it.
fn lampPower(lb: u32, extent: f32) -> f32 {
  let color = luminance(tables[lb + 3u].xyz);
  if (bitcast<u32>(tables[lb + 2u].w) == 2u) { return color * PI * extent * extent / 4.0; }
  return color * 4.0 * PI;
}

// A direction to a sun with a size, every one in its disc alike: 'towards' its middle, w 1 − the cosine of its half
// angle. Its density over solid angle is 1 / (2π w).
fn sunPoint(towards: vec3f, w: f32, u1: f32, u2: f32) -> vec3f {
  let t = u1 * w;
  let sine = sqrt(t * (2.0 - t));
  let phi = 2.0 * PI * u2;
  return normalize(around(towards, vec3f(sine * cos(phi), sine * sin(phi), 1.0 - t)));
}

// The density with which the light's kernel starts a path from a sun with a size (its record at lb) on the line
// through a point, going 'along': the sun's chance among the lamps, the direction's over solid angle, and the point's
// over the plane across it (sunDensity)
fn sizedSunDensity(lb: u32, at: vec3f, along: vec3f) -> f32 {
  return lampPower(lb, tables[1].y * 1.0e5) / tables[tableWord(19u) >> 2u].y * 0.5 / (PI * tables[lb + 2u].x) * sunDensity(at, along);
}

// The path's kernel's share of a sun with a size (its record at lb) that its own ray finds from a point, from the
// path's bounce word, as causticOwn has it for an emitting triangle
fn sunOwn(word: u32, lb: u32, at: vec3f, toward: vec3f) -> f32 {
  if ((word >> 31u) == 0u || (word & 0x7fu) < 2u) { return 1.0; }
  let share = (word >> 16u) & 0x7fffu;
  if (share == ${GATHERED}u) { return 0.0; }
  return 1.0 - causticWeight(share, sizedSunDensity(lb, at, -toward));
}

// What the suns with a size send along a ray that leaves 'origin' going 'direction' and meets nothing. Each is weighed
// against looking for it from there in its disc as though it were the light always picked: the two weights still add
// up to 1, since a disc that rises above a surface is always among the lights picked there (the chance itself counts
// in that way's light only). After a link the light's kernel has a share (sunOwn).
fn sunsSeen(word: u32, lastPdf: f32, origin: vec3f, direction: vec3f) -> vec3f {
  let first = (tableWord(2u) >> 2u) + tableWord(3u) * ${LIGHT_WORDS / 4}u;
  var sum = vec3f(0.0);
  for (var i = 0u; i < tableWord(7u); i++) {
    let lb = first + i * ${LIGHT_WORDS / 4}u;
    let w = tables[lb + 2u].x;
    if (bitcast<u32>(tables[lb + 2u].w) != 2u || !(w > 0.0) || !inCone(direction, vec4f(-tables[lb + 1u].xyz, w))) { continue; }
    var weight = 1.0;
    if (lastPdf >= 0.0) { weight = powerHeuristic(lastPdf, 0.5 / (PI * w)); }
    if (${has(FEATURE_CAUSTICS)}) { weight *= sunOwn(word, lb, origin, direction); }
    // Its radiance: what arrives on a surface that faces it over π sin² of the half angle
    sum += tables[lb + 3u].xyz * (weight / (PI * w * (2.0 - w)));
  }
  return sum;
}

// The photons' share of the sky's picture in a direction the table picks with the density pdf (gathered): all of
// it where the picture is far brighter than its mean, none where the table never picks it. The rest is the path's
// kernel's, and a photon carries no more than 4π times the radiance over its chance.
fn gatherSkyShare(pdf: f32) -> f32 {
  return pdf / (pdf + ${1 / (4 * Math.PI)});
}

// The path's kernel's share of the sky's picture its own ray finds after leaving a point, from the path's bounce
// word, as causticOwn has it for an emitting triangle
fn causticSkyOwn(word: u32, sky: u32, at: vec3f, toward: vec3f) -> f32 {
  if ((word >> 31u) == 0u || (word & 0x7fu) < 2u || !(tables[tableWord(19u) >> 2u].z > 0.0)) { return 1.0; }
  let share = (word >> 16u) & 0x7fffu;
  if (share == ${GATHERED}u) { return 1.0 - gatherSkyShare(skyPdf(sky, skyward(toward))); }
  return 1.0 - causticWeight(share, skyLampDensity(sky, at, -toward));
}

// The density with which the path's kernel sees a point first and leaves it towards the light (pdf: the direction's),
// over the area across its way to the camera and for the whole film (causticWeight counts the light's paths for each
// pixel): as a number of 15 bits, of its logarithm, so that it fits in the bounce word. From the camera's centre, also
// with a lens.
fn eyeBits(at: vec3f, pdf: f32) -> u32 {
  let to = at - params.camPos;
  let d2 = dot(to, to);
  let cosine = dot(to, params.camForward) / sqrt(d2);
  let film = 4.0 * length(params.camRight) * length(params.camUp);
  let density = pdf / (film * cosine * cosine * cosine * d2);
  return u32(clamp((log2(density) + 64.0) * 256.0, 0.0, ${GATHERED - 1}.0));
}

// The light's kernel's share of a path, from the two densities (power heuristic), its paths for each of the path's
// kernel's counted
fn causticWeight(bits: u32, lamp: f32) -> f32 {
  let ratio = params.lightPaths * lamp / exp2(f32(bits) * ${1 / 256} - 64.0);
  return select(1.0 / (1.0 + 1.0 / (ratio * ratio)), 0.0, !(ratio > 0.0));
}

// The path's kernel's share of an emitting triangle its own ray finds at a point, from a path's bounce word: its
// scatterings so far, above them the eye's density (eyeBits), and in the top bit whether the surface it left is a
// link. All of it, but where the light's kernel finds the path too: after a link, two scatterings or more from the
// eye; none after links that follow a rough surface the path gathered at.
fn causticOwn(word: u32, at: vec3f, toward: vec3f, cosine: f32, emitted: f32) -> f32 {
  if (!(${has(FEATURE_CAUSTIC_LAMPS)}) || (word >> 31u) == 0u || (word & 0x7fu) < 2u) { return 1.0; }
  let share = (word >> 16u) & 0x7fffu;
  if (share == ${GATHERED}u) { return 0.0; }
  return 1.0 - causticWeight(share, lampDensity(at, toward, cosine, emitted));
}

// ---- fog (FEATURE_FOG)

// The lights as a point in the fog looks for them: advance looks for them from a surface by the same steps, written
// out there (as functions of their own those steps would not give a surface's light to the same bits).
// A point on an emitting triangle, the triangle picked by u (by power) and the point by su and sv, as seen from pos:
// the way to it, how far, its radiance, and the density of picking it over directions (0 where it does not shine
// towards pos)
struct LampPoint { wi: vec3f, dist: f32, radiance: vec3f, pdf: f32 }
fn lampPoint(u: f32, su0: f32, sv: f32, pos: vec3f) -> LampPoint {
  let lights = tableWord(2u) >> 2u;
  var lo = 0u;
  var hi = tableWord(3u) - 1u;
  for (var halving = 0u; halving < 32u && lo < hi; halving++) {
    let mid = (lo + hi) >> 1u;
    if (u < tables[lights + mid * ${LIGHT_WORDS / 4}u].w) { hi = mid; } else { lo = mid + 1u; }
  }
  let lb = lights + lo * ${LIGHT_WORDS / 4}u;
  let le1 = tables[lb + 1u].xyz;
  let le2 = tables[lb + 2u].xyz;
  let su = sqrt(su0);
  let radiance = lampAt(bitcast<u32>(tables[lb + 3u].w) >> 2u, bitcast<u32>(tables[lb + 2u].w), su * (1.0 - sv), su * sv);
  let toLight = tables[lb].xyz + le1 * (su * (1.0 - sv)) + le2 * (su * sv) - pos;
  let dist = length(toLight);
  let wi = toLight / dist;
  var cosLight = -dot(normalize(cross(le1, le2)), wi);
  if (${has(FEATURE_SIDES)}) {
    // Seen from behind, a light that emits both ways is as bright; one that does not emit on the side seen is dark
    let sides = bitcast<u32>(tables[(bitcast<u32>(tables[lb + 3u].w) >> 2u) + 5u].w);
    if (cosLight < 0.0) { cosLight = select(0.0, -cosLight, (sides & 2u) != 0u); } else if ((sides & 1u) == 0u) { cosLight = 0.0; }
  }
  var out = LampPoint(wi, dist, radiance, 0.0);
  if (cosLight > 0.0) { out.pdf = luminance(tables[lb + 3u].xyz) * dist * dist / (tables[1].x * cosLight); }
  return out;
}

// A point, spot or directional light, picked by what each sends to pos: the light, 1 over the chance of picking it (0:
// none), and for a sun with a size 1 − the cosine of its half angle (0: none)
struct PunctualPick { light: Arriving, scale: f32, disc: f32 }
fn punctualPick(pos: vec3f, pick0: f32) -> PunctualPick {
  let first = (tableWord(2u) >> 2u) + tableWord(3u) * ${LIGHT_WORDS / 4}u;
  var pick = pick0;
  var total = 0.0;
  var chosen = 0.0;
  var light: Arriving;
  var disc = 0.0;
  for (var i = 0u; i < tableWord(7u); i++) {
    let lb = first + i * ${LIGHT_WORDS / 4}u;
    let one = punctualAt(lb, pos);
    let weight = luminance(one.irradiance);
    if (!(weight > 0.0)) { continue; }
    total += weight;
    let share = weight / total;
    if (pick < share) {
      light = one;
      chosen = weight;
      disc = select(0.0, tables[lb + 2u].x, one.dist == INF);
      pick /= share;
    } else {
      pick = (pick - share) / (1.0 - share);
    }
  }
  var out = PunctualPick(light, 0.0, disc);
  if (chosen > 0.0) { out.scale = total / chosen; }
  return out;
}

// Where a way from o along d is inside the fog's box (the fog's words start at f): from x to y, empty where x >= y
fn fogSpan(f: u32, o: vec3f, d: vec3f) -> vec2f {
  let inv = 1.0 / d;
  let ta = (tables[f].xyz - o) * inv;
  let tb = (tables[f + 1u].xyz - o) * inv;
  let near = min(ta, tb);
  let far = max(ta, tb);
  return vec2f(max(max(near.x, near.y), max(near.z, 0.0)), min(far.x, min(far.y, far.z)));
}

// What the fog lets through of light that goes from o along d for dist
fn fogThrough(o: vec3f, d: vec3f, dist: f32) -> f32 {
  let f = tableWord(18u) >> 2u;
  let span = fogSpan(f, o, d);
  return exp(-tables[f].w * max(min(span.y, dist) - span.x, 0.0));
}

// Whether a ray's hit is on the inside of solid glass: the way to it ran inside the glass, where there is no fog
fn insideGlass(hit: Hit, direction: vec3f) -> bool {
  if (!(${has(FEATURE_TRANSMISSION)}) || hit.instance == NONE) { return false; }
  let ib = instanceAt(hit.instance);
  let tb = hit.triangle * ${TRIANGLE_WORDS / 4}u;
  // To world space by object-to-world's rows, as surfaceAt does
  let toWorld = transpose(mat3x3f(tables[ib + 3u].xyz, tables[ib + 4u].xyz, tables[ib + 5u].xyz));
  let a = triangles[tb].xyz;
  let face = cross(toWorld * (triangles[tb + 1u].xyz - a), toWorld * (triangles[tb + 2u].xyz - a));
  let material = materialAt(ib, hit.triangle);
  return tables[material + 4u].w > 0.0 && bitcast<u32>(tables[material + 5u].y) == 0u && dot(face, direction) > 0.0;
}

// ---- inside solids that scatter (FEATURE_SCATTER)

// The share of the light one scattering passes on, from the share the solid shows after many and the anisotropy
// (prepare.ts singleScatterAlbedo); none for none
fn singleScatter(albedo: vec3f, g: f32) -> vec3f {
  let s = clamp(4.09712 + 4.20863 * albedo - sqrt(9.59217 + 41.6808 * albedo + 17.7126 * albedo * albedo), vec3f(0.0), vec3f(1.0));
  let s2 = select(s * s, vec3f(1.0), albedo <= vec3f(0.0));
  return (vec3f(1.0) - s2) / (vec3f(1.0) - g * s2);
}

// A direction scattered from 'direction' by the Henyey-Greenstein phase function of anisotropy g (above 0: onwards)
fn phaseSample(direction: vec3f, g: f32, u1: f32, u2: f32) -> vec3f {
  var cosine = 1.0 - 2.0 * u1;
  if (abs(g) > 1e-3) {
    let k = (1.0 - g * g) / (1.0 - g + 2.0 * g * u1);
    cosine = clamp((1.0 + g * g - k * k) / (2.0 * g), -1.0, 1.0);
  }
  let sine = sqrt(max(0.0, 1.0 - cosine * cosine));
  let phi = 2.0 * PI * u2;
  let n = direction;
  let sgn = select(-1.0, 1.0, n.z >= 0.0);
  let fa = -1.0 / (sgn + n.z);
  let fb = n.x * n.y * fa;
  return vec3f(1.0 + sgn * n.x * n.x * fa, sgn * fb, -sgn * n.x) * (sine * cos(phi)) + vec3f(fb, sgn + n.y * n.y * fa, -n.y) * (sine * sin(phi)) + n * cosine;
}

// ---- a path (cpu/render.ts)

fn powerHeuristic(a: f32, b: f32) -> f32 { return a * a / (a * a + b * b); }

// ---- the environment map (environment.ts); sky: where its table starts, in words

fn skyTexel(texels: u32, size: vec2u, x: i32, y: u32) -> vec3f {
  let column = u32((x + i32(size.x)) % i32(size.x));
  let word = tableWord(texels + y * size.x + column);
  return vec3f(vec3u(word, word >> 9u, word >> 18u) & vec3u(0x1ffu)) * ldexp(1.0, i32(word >> 27u) - 24);
}

// Where a direction falls in the picture: both numbers 0 to 1
fn skyPlace(d: vec3f) -> vec2f {
  // Straight up and straight down have no angle around: atan2(0, 0) is not a number on every GPU
  var around = 0.0;
  if (d.x != 0.0 || d.z != 0.0) { around = atan2(d.z, d.x); }
  return vec2f(around / (2.0 * PI) + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);
}

// The environment map's radiance from a direction (in the picture's frame: skyward)
fn skyRadiance(sky: u32, d: vec3f) -> vec3f {
  let size = vec2u(tableWord(sky), tableWord(sky + 1u));
  return pictureAt(size, sky + ${ENVIRONMENT_HEADER}u + size.y + size.x * size.y, d);
}

// A picture's radiance from a direction, weighed from the four texels around: its size, and where its texels start
fn pictureAt(size: vec2u, texels: u32, d: vec3f) -> vec3f {
  let at = skyPlace(d) * vec2f(size) - 0.5;
  let y = clamp(at.y, 0.0, f32(size.y - 1u));
  let x0 = floor(at.x);
  let y0 = min(floor(y), f32(size.y - 2u));
  let fx = at.x - x0;
  let fy = y - y0;
  let top = skyTexel(texels, size, i32(x0), u32(y0)) * (1.0 - fx) + skyTexel(texels, size, i32(x0) + 1, u32(y0)) * fx;
  let bottom = skyTexel(texels, size, i32(x0), u32(y0) + 1u) * (1.0 - fx) + skyTexel(texels, size, i32(x0) + 1, u32(y0) + 1u) * fx;
  return top * (1.0 - fy) + bottom * fy;
}

// A direction in the scene as the environment map's picture has it, and back (FEATURE_SKY_TURN; prepare.ts
// BACKDROP_WORDS)
fn skyward(d: vec3f) -> vec3f {
  if (!(${has(FEATURE_SKY_TURN)})) { return d; }
  let r = tableWord(17u) >> 2u;
  if (r == 0u) { return d; }
  return vec3f(dot(tables[r].xyz, d), dot(tables[r + 1u].xyz, d), dot(tables[r + 2u].xyz, d));
}
fn fromSky(p: vec3f) -> vec3f {
  if (!(${has(FEATURE_SKY_TURN)})) { return p; }
  let r = tableWord(17u) >> 2u;
  if (r == 0u) { return p; }
  return tables[r].xyz * p.x + tables[r + 1u].xyz * p.y + tables[r + 2u].xyz * p.z;
}

// What the camera's rays see where they leave the scene (FEATURE_BACKGROUND): the background's colour, times its
// picture, turned, where it has one
fn backgroundAt(d: vec3f) -> vec3f {
  let r = tableWord(17u) >> 2u;
  let colour = tables[r + 6u];
  let picture = bitcast<u32>(colour.w);
  if (picture == 0u) { return colour.xyz; }
  let p = vec3f(dot(tables[r + 3u].xyz, d), dot(tables[r + 4u].xyz, d), dot(tables[r + 5u].xyz, d));
  return colour.xyz * pictureAt(vec2u(tableWord(picture), tableWord(picture + 1u)), picture + ${ENVIRONMENT_HEADER}u, p);
}

fn tableFloat(at: u32) -> f32 { return tables[at >> 2u][at & 3u]; }

// The chance of the entry 'index' of the running sums that start at 'first'
fn skyChance(first: u32, index: u32) -> f32 {
  var before = 0.0;
  if (index > 0u) { before = tableFloat(first + index - 1u); }
  return tableFloat(first + index) - before;
}

// The density (per solid angle) with which skySample picks a direction
fn skyPdf(sky: u32, d: vec3f) -> f32 {
  let size = vec2u(tableWord(sky), tableWord(sky + 1u));
  let rows = sky + ${ENVIRONMENT_HEADER}u;
  let at = skyPlace(d) * vec2f(size);
  let x = min(u32(at.x), size.x - 1u);
  let y = min(u32(at.y), size.y - 1u);
  let sine = sqrt(max(0.0, 1.0 - d.y * d.y));
  if (!(sine > 0.0)) { return 0.0; }
  return skyChance(rows, y) * skyChance(rows + size.y + y * size.x, x) * f32(size.x) * f32(size.y) / (2.0 * PI * PI * sine);
}

// The first entry of 'count' running sums from 'first' on that is above u (x), its chance (y), and how far u is into
// it, 0 to 1 (z)
fn skyFind(first: u32, count: u32, u: f32) -> vec3f {
  var lo = 0u;
  var hi = count - 1u;
  for (var halving = 0u; halving < 32u && lo < hi; halving++) {
    let mid = (lo + hi) >> 1u;
    if (u < tableFloat(first + mid)) { hi = mid; } else { lo = mid + 1u; }
  }
  var before = 0.0;
  if (lo > 0u) { before = tableFloat(first + lo - 1u); }
  let share = tableFloat(first + lo) - before;
  var into = 0.0;
  if (share > 0.0) { into = min((u - before) / share, 0.999999); }
  return vec3f(f32(lo), share, into);
}

// A direction picked by two random numbers (xyz) and its density (w); density 0 when there is none
fn skySample(sky: u32, u1: f32, u2: f32) -> vec4f {
  let size = vec2u(tableWord(sky), tableWord(sky + 1u));
  let rows = sky + ${ENVIRONMENT_HEADER}u;
  let row = skyFind(rows, size.y, u1);
  let column = skyFind(rows + size.y + u32(row.x) * size.x, size.x, u2);
  let theta = PI * (row.x + row.z) / f32(size.y);
  let phi = 2.0 * PI * ((column.x + column.z) / f32(size.x) - 0.5);
  let sine = sin(theta);
  if (!(sine > 0.0 && row.y > 0.0 && column.y > 0.0)) { return vec4f(0.0, 1.0, 0.0, 0.0); }
  return vec4f(sine * cos(phi), cos(theta), sine * sin(phi), row.y * column.y * f32(size.x) * f32(size.y) / (2.0 * PI * PI * sine));
}

// ---- lights without a size (punctual.ts)

struct Arriving {
  // Towards the light, and how far it is
  wi: vec3f,
  dist: f32,
  // What arrives on a surface that faces the light
  irradiance: vec3f,
}

// What the light whose record starts at lb (in vec4s) sends to a point
fn punctualAt(lb: u32, pos: vec3f) -> Arriving {
  let axis = tables[lb + 1u];
  let cone = tables[lb + 2u];
  let color = tables[lb + 3u].xyz;
  if (bitcast<u32>(cone.w) == 2u) { return Arriving(-axis.xyz, INF, color); }
  let to = tables[lb].xyz - pos;
  let dist = length(to);
  let wi = to / dist;
  var share = 1.0 / max(dist * dist, 0.01);
  if (axis.w > 0.0) {
    let fade = clamp(1.0 - pow(dist / axis.w, 4.0), 0.0, 1.0);
    share *= fade * fade;
  }
  let cosine = -dot(wi, axis.xyz);
  if (cone.y > cone.x) { share *= smoothstep(cone.x, cone.y, cosine); } else if (!(cosine > cone.x)) { share = 0.0; }
  return Arriving(wi, dist, color * share);
}

// Where a camera's ray starts, and its direction
struct Ray { origin: vec3f, direction: vec3f }

// A point of the lens, from its centre (FEATURE_LENS): even over the disc for two random numbers
fn lensPoint(u1: f32, u2: f32) -> vec3f {
  let r = params.lens * sqrt(u1);
  let phi = 2.0 * PI * u2;
  return normalize(params.camRight) * (r * cos(phi)) + normalize(params.camUp) * (r * sin(phi));
}

fn cameraRay(pixel: u32, key: u32, index: u32) -> Ray {
  let x = (f32(pixel % params.width) + random(key, index, ${rng.DIM_PIXEL_X}u)) / f32(params.width);
  let y = (f32(pixel / params.width) + random(key, index, ${rng.DIM_PIXEL_Y}u)) / f32(params.height);
  let film = params.camForward + params.camRight * (2.0 * x - 1.0) + params.camUp * (1.0 - 2.0 * y);
  if (${has(FEATURE_LENS)}) {
    // A thin lens: from a point of it through the point the pinhole's ray meets in the plane kept sharp
    let offset = lensPoint(random(key, index, ${rng.DIM_LENS_U}u), random(key, index, ${rng.DIM_LENS_V}u));
    return Ray(params.camPos + offset, normalize(film * params.focus - offset));
  }
  return Ray(params.camPos, normalize(film));
}

// What shading knows of the point a ray hit. Only this function knows how the buffers hold it.
struct SurfacePoint {
  ng: vec3f,
  ns: vec3f,
  front: bool,
  // Where the material's record starts in the tables, in vec4s
  material: u32,
  base: vec3f,
  metallic: f32,
  roughness: f32,
  // Radiance the point emits
  emission: vec3f,
  // Along the texture's u on the surface (not of length 1; all zero where the material has no anisotropy)
  along: vec3f,
  // The clear coat's normal (FEATURE_COAT_NORMAL; else all zero)
  coatNormal: vec3f,
  // The triangle, and where the point is on it (the weights of its second and third corners)
  triangle: u32,
  on: vec2f,
}

// One of the textures of a material's layers (its number + 1) at a surface point
fn layerAt(texture: u32, sp: SurfacePoint, numbers: bool) -> vec4f {
  return sampleTexture(texture - 1u, uvFor(texture - 1u, sp.triangle, sp.on.x, sp.on.y), numbers);
}

// What a point's material has of glass: what it takes from light for each unit of length, and its transmission
fn glassOf(sp: SurfacePoint) -> vec4f {
  var glass = tables[sp.material + 4u];
  if (${has(FEATURE_LAYER_MAPS)}) {
    let texture = bitcast<u32>(tables[sp.material + 11u].z);
    if (texture != 0u) { glass.w *= layerAt(texture, sp, true).r; }
  }
  return glass;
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
  let unbent = ns;
  let material = materialAt(ib, hit.triangle);
  var metallic = tables[material].w;
  var roughness = tables[material + 1u].w;
  if (${has(FEATURE_MAPS)}) {
    // The numbers + 1 of the normal and the metallic-roughness texture
    let maps = bitcast<vec4u>(tables[material + 3u]).xy;
    if (maps.x != 0u || maps.y != 0u) {
      if (maps.y != 0u) {
        let sampled = sampleTexture(maps.y - 1u, uvFor(maps.y - 1u, hit.triangle, hit.u, hit.v), true);
        roughness *= sampled.g;
        // (but for a texture of roughness alone)
        var alone = false;
        if (${has(FEATURE_LAYER_MAPS)}) { alone = bitcast<u32>(tables[material + 13u].x) != 0u; }
        if (!alone) { metallic *= sampled.b; }
      }
      if (maps.x != 0u) { ns = normalMapped(maps.x - 1u, tables[material + 3u].w, ns, e1, e2, hit); }
    }
  }
  var coatNormal = vec3f(0.0);
  if (${has(FEATURE_COAT_NORMAL)}) {
    coatNormal = unbent;
    let coatMap = bitcast<u32>(tables[material + 13u].y);
    if (coatMap != 0u) { coatNormal = normalMapped(coatMap - 1u, tables[material + 13u].z, unbent, e1, e2, hit); }
  }
  if (${has(FEATURE_LAYER_MAPS)}) {
    let own = bitcast<u32>(tables[material + 12u].w);
    if (own != 0u) { metallic *= sampleTexture(own - 1u, uvFor(own - 1u, hit.triangle, hit.u, hit.v), true).b; }
  }
  var along = vec3f(0.0);
  if (${has(FEATURE_ANISOTROPY)}) {
    if (tables[material + 9u].y > 0.0) {
      let last = attributes[ab + 3u];
      let uv0 = vec2f(attributes[ab].w, attributes[ab + 1u].w);
      along = e1 * (last.z - uv0.y) - e2 * (last.x - uv0.y);
    }
  }
  return SurfacePoint(ng, ns, front, material, baseColorAt(material, hit.triangle, hit.u, hit.v).rgb, metallic, roughness, emissionAt(material, hit.triangle, hit.u, hit.v), along, coatNormal, hit.triangle, vec2f(hit.u, hit.v));
}

// A normal texture's normal at a hit, the texture's x and y scaled: in the frame of the texture on the triangle
// (edges e1, e2), along u and up the image (against v), both made square to n; n where the triangle has no such frame
fn normalMapped(texture: u32, scale: f32, n: vec3f, e1: vec3f, e2: vec3f, hit: Hit) -> vec3f {
  var d1: vec2f;
  var d2: vec2f;
  if (${has(FEATURE_UV2)}) {
    let corners = cornersFor(texture, hit.triangle);
    d1 = corners.b - corners.a;
    d2 = corners.c - corners.a;
  } else {
    let ab = hit.triangle * ${ATTRIBUTE_WORDS / 4}u;
    let last = attributes[ab + 3u];
    let uv0 = vec2f(attributes[ab].w, attributes[ab + 1u].w);
    d1 = vec2f(attributes[ab + 2u].w, last.x) - uv0;
    d2 = last.yz - uv0;
  }
  if (${has(FEATURE_UV_TRANSFORM)}) {
    // In the texture's own u and v: its transform turns and stretches the triangle's
    let rb = (tableWord(12u) + texture * ${TEXTURE_WORDS}u) >> 2u;
    let m = tables[rb + 1u];
    let e = tables[rb + 2u].x;
    d1 = vec2f(m.x * d1.x + m.y * d1.y, m.w * d1.x + e * d1.y);
    d2 = vec2f(m.x * d2.x + m.y * d2.y, m.w * d2.x + e * d2.y);
  }
  let alongU = e1 * d2.y - e2 * d1.y;
  let alongV = e2 * d1.x - e1 * d2.x;
  let side = select(1.0, -1.0, d1.x * d2.y - d2.x * d1.y < 0.0);
  let t = alongU - n * dot(alongU, n);
  if (!(dot(t, t) > 0.0)) { return n; }
  let tangent = normalize(t) * side;
  let across = cross(n, tangent);
  let bitangent = across * select(1.0, -1.0, dot(across, alongV) * side > 0.0);
  let sampled = sampleTexture(texture, uvFor(texture, hit.triangle, hit.u, hit.v), true).xyz * 2.0 - 1.0;
  return normalize(tangent * (sampled.x * scale) + bitangent * (sampled.y * scale) + n * sampled.z);
}

// Takes the path one segment further. False when the path has ended (its radiance is then final).
// The nearest hit of the path's ray
fn nearest(path: Path, key: u32, index: u32) -> Hit {
  rayKey = hash32(key ^ hash32(index + (path.bounce & 0x7fu) * 0x9e3779b9u)) & 0xfffffffcu;
  // A path that crossed a pane goes on beyond it, from where it came
  if (${has(FEATURE_PANES)} && path.instance == PANE) { rayStart = bitcast<f32>(path.triangle) + tables[1].y; }
  let hit = closest(path.origin, path.direction, INF, path.instance, path.triangle);
  rayStart = 0.0;
  return hit;
}

// Takes the path over the surface its ray has hit. lamps: the ways to a light from there (lit() looks along them):
// to a point on a light, in the sky or on an emitting triangle, and to a light without a size.
// A cell of the cache of light: what the samples have left in it since the cells last took in (whole numbers, added
// in any order: the same bits run to run), and what they had left before (sum: the light and, in w, the samples).
// A cell belongs to one place in space; where two places fall on one cell (high is not the reverse of low) it is
// not used (owner).
struct Cell {
  high: atomic<u32>,
  low: atomic<u32>,
  count: atomic<u32>,
  owner: u32,
  red: atomic<u32>,
  green: atomic<u32>,
  blue: atomic<u32>,
  // A path's (keptOf)
  unused: u32,
  sum: vec4f,
}
@group(1) @binding(2) var<storage, read_write> cache: array<Cell>;
const MIXED = 0xffffffffu;

// The slot of the photons' grid (GATHER_CELLS) for a cube of space, its side the radius: its block of 3 × 3 × 3 cubes
// by chance, and its place in the block
fn gatherSlot(cube: vec3i) -> u32 {
  let place = ((cube % 3) + 3) % 3;
  let block = bitcast<vec3u>((cube - place) / 3);
  return (hash32(block.x ^ hash32(block.y ^ hash32(block.z))) % ${GATHER_CELLS / 9}u) * 27u + u32(place.x + 3 * place.y + 9 * place.z);
}

// A slot's largest key and count of photons
fn slotAt(slot: u32) -> vec2u {
  let cell = params.gridBase + slot / 3u;
  switch (slot % 3u) {
    case 0u: { return bitcast<vec2u>(cache[cell].sum.xy); }
    case 1u: { return bitcast<vec2u>(cache[cell].sum.zw); }
    default: { return vec2u(cache[cell].owner, cache[cell].unused); }
  }
}

// The number hash32 made this from
fn unhash32(value: u32) -> u32 {
  var x = value;
  x ^= (x >> 15u) ^ (x >> 30u);
  x *= 0x97132227u;
  x ^= (x >> 15u) ^ (x >> 30u);
  x *= 0x333c4925u;
  x ^= x >> 16u;
  return x;
}

// A direction from its octahedral coordinates, two 16-bit numbers
fn fromOct(packed: u32) -> vec3f {
  let e = unpack2x16snorm(packed);
  var v = vec3f(e, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) { v = vec3f((1.0 - abs(v.yx)) * select(vec2f(-1.0), vec2f(1.0), v.xy >= vec2f(0.0)), v.z); }
  return normalize(v);
}

// The light the photons of the sample's stretch (the light's kernel's rounds with the numbers of its samples) bring
// to a rough surface at pos, sent towards wo: those within the radius, on a surface that faces as this one, each
// slot's photon for all of its slot's. A path carrying a wavelength (wave) takes only photons of the same one, or of
// none; a path that has scattered 'bounce' times only photons whose links leave the whole path within maxBounces, as
// the path's kernel would find it.
fn gathered(pos: vec3f, ng: vec3f, surface: Surface, tangent: vec3f, bitangent: vec3f, ns: vec3f, bent: bool, wo: vec3f, wave: u32, bounce: u32) -> vec3f {
  let r = params.radius;
  let here = vec3i(floor(pos / r));
  var sum = vec3f(0.0);
  for (var i = 0u; i < 27u; i++) {
    let cube = here + vec3i(i32(i % 3u) - 1, i32((i / 3u) % 3u) - 1, i32(i / 9u) - 1);
    let low = vec3f(cube) * r;
    let near = clamp(pos, low, low + vec3f(r)) - pos;
    if (dot(near, near) > r * r) { continue; }
    let kept = slotAt(gatherSlot(cube));
    if (kept.y == 0u) { continue; }
    let at = params.gridBase + ${GATHER_CELLS}u + unhash32(kept.x);
    let photon = cache[at].sum;
    let off = photon.xyz - pos;
    if (!(dot(off, off) < r * r) || abs(dot(fromOct(cache[at].unused), ng)) < ${GATHER_FACING}) { continue; }
    let carried = bitcast<u32>(photon.w) & 0xffu;
    if (bounce + 1u + (bitcast<u32>(photon.w) >> 8u) > params.maxBounces) { continue; }
    var flux = bitcast<vec3f>(vec3u(atomicLoad(&cache[at].red), atomicLoad(&cache[at].green), atomicLoad(&cache[at].blue)));
    if (${has(FEATURE_DISPERSION)} && wave != 0u && carried != 0u) {
      // Both carry one, and the path has its weight already: a photon whose wavelength is within the span of the
      // path's (as many rows of the table either way, shrinking with the radius) stands for the path's own, without
      // its own weight. It is one of the span's with the chance span / ${WAVELENGTHS.length}.
      let reach = i32((params.flags >> 8u) & 0xffu);
      if (abs(i32(carried) - i32(wave)) > reach) { continue; }
      let span = min(i32(wave) + reach, ${WAVELENGTHS.length}) - max(i32(wave) - reach, 1) + 1;
      let weight = WAVELENGTHS[carried - 1u].xyz;
      flux = select(vec3f(0.0), flux * (${WAVELENGTHS.length}.0 / f32(span)) / weight, weight > vec3f(0.0));
    }
    let wi = fromOct(cache[at].owner);
    let bsdf = scatter(surface, tangent, bitangent, ns, ng, bent, wo, wi);
    sum += flux * bsdf.value * (f32(kept.y) / max(abs(dot(wi, ng)), 1e-4));
  }
  return sum * params.gatherScale;
}

// The cell of a point on a surface that faces n: its number, the place's own mark, and the cell's side
struct CellAt { cell: u32, mark: u32, side: f32 }
fn cellAt(pos: vec3f, n: vec3f) -> CellAt {
  let level = floor(log2(max(distance(pos, params.camPos), 1e-6) * ${CACHE_CELL}));
  let side = exp2(level);
  let at = bitcast<vec3u>(vec3i(floor(pos / side)));
  let size = abs(n);
  var face = select(4u, 5u, n.z < 0.0);
  if (size.x >= size.y && size.x >= size.z) { face = select(0u, 1u, n.x < 0.0); } else if (size.y >= size.z) { face = select(2u, 3u, n.y < 0.0); }
  let tag = bitcast<u32>(i32(level)) * 8u + face;
  let cell = hash32(at.x ^ hash32(at.y ^ hash32(at.z ^ hash32(tag))));
  let mark = hash32(at.z + 0x9e3779b9u * hash32(at.x + 0x85ebca6bu * hash32(tag + 0xc2b2ae35u * hash32(at.y))));
  return CellAt(cell % ${CACHE_CELLS}u, (mark >> 1u) | 1u, side);
}

// The two surfaces a sample leaves light for in the cache: the first the camera's ray met, and the one after it.
// For each its cell and the place's mark (0: none); for the second, what the path had gathered when it left it and
// what its light was worth to the pixel there.
struct Kept {
  gathered: vec3f,
  first: u32,
  worth: vec3f,
  firstMark: u32,
  second: vec2u,
}

// A path's Kept from one kernel to the next: in the cache's buffer after the cells, in a cell's fields (so the
// renders without the cache carry nothing for it)
fn keptOf(slot: u32) -> Kept {
  let at = ${CACHE_CELLS}u + slot;
  let worth = bitcast<vec3f>(vec3u(atomicLoad(&cache[at].red), atomicLoad(&cache[at].green), atomicLoad(&cache[at].blue)));
  return Kept(cache[at].sum.xyz, cache[at].owner, worth, cache[at].unused, vec2u(atomicLoad(&cache[at].high), atomicLoad(&cache[at].low)));
}
fn keepFor(slot: u32, kept: Kept) {
  let at = ${CACHE_CELLS}u + slot;
  let worth = bitcast<vec3u>(kept.worth);
  cache[at].sum = vec4f(kept.gathered, 0.0);
  cache[at].owner = kept.first;
  cache[at].unused = kept.firstMark;
  atomicStore(&cache[at].red, worth.x);
  atomicStore(&cache[at].green, worth.y);
  atomicStore(&cache[at].blue, worth.z);
  atomicStore(&cache[at].high, kept.second.x);
  atomicStore(&cache[at].low, kept.second.y);
}

// Adds a sample of the light that leaves a place to its cell, as whole numbers rounded up or down by chance
fn keep(cell: u32, mark: u32, light: vec3f, chance: u32) {
  let steps = clamp(light, vec3f(0.0), vec3f(${CACHE_MOST}.0)) * ${CACHE_UNIT}.0 + vec3f(vec3u(chance, hash32(chance), hash32(chance + 1u)) >> vec3u(8u)) * ${1 / 16777216};
  atomicMax(&cache[cell].high, mark);
  atomicMax(&cache[cell].low, ~mark);
  atomicAdd(&cache[cell].count, 1u);
  atomicAdd(&cache[cell].red, u32(steps.x));
  atomicAdd(&cache[cell].green, u32(steps.y));
  atomicAdd(&cache[cell].blue, u32(steps.z));
}

fn advance(path: ptr<function, Path>, key: u32, index: u32, hit: Hit, lamps: ptr<function, array<Shadow, 2>>, kept: ptr<function, Kept>) -> bool {
  let origin = (*path).origin;
  let direction = (*path).direction;
  // This segment's ray, and after it (+ 1, 2, 3) the shadow rays from its end
  // The scatterings so far (7 bits, MAX_BOUNCES); above them the wavelength the path carries (bits 7 to 14: its row
  // of WAVELENGTHS + 1; 0 all; FEATURE_DISPERSION), and whether the path has only gone through glass since the camera
  // (bit 15, FEATURE_BACKGROUND). Above those, where the light's kernel works too (FEATURE_CAUSTICS): the density with which
  // the path saw its first surface and left it (eyeBits), and in the top bit whether the surface the path is leaving
  // is a link
  let bounce = (*path).bounce & 0x7fu;
  var share = ((*path).bounce >> 16u) & 0x7fffu;
  var link = false;
  let segmentKey = hash32(key ^ hash32(index + bounce * 0x9e3779b9u)) & 0xfffffffcu;
  // Fog: inside its box, and not inside solid glass, the path may scatter on the way at 'reach' instead of meeting
  // what it hit. It is free to go every way alike; what arrives there is looked for as at a surface.
  var reach = hit.t;
  var fogged = false;
  if (${has(FEATURE_FOG)}) {
    let f = tableWord(18u) >> 2u;
    let span = fogSpan(f, origin, direction);
    if (span.x < min(span.y, hit.t) && !insideGlass(hit, direction)) {
      let meet = span.x - log(1.0 - independent(hash32(key ^ 0x666f6721u), index, bounce)) / tables[f].w;
      if (meet < min(span.y, hit.t)) {
        reach = meet;
        fogged = true;
      }
    }
  }
  // The rectangles of light the ray crosses before its hit, from the side they shine to: no surface, so the ray goes
  // on, and the camera's own ray does not see them. Weighed against finding the same point from the path's last
  // point, as a hit on an emitting triangle is.
  if (${has(FEATURE_AREA)} && (*path).lastPdf >= 0.0) {
    // Beyond a pane the path crossed: those before it were found then
    var start = 0.0;
    if (${has(FEATURE_PANES)} && (*path).instance == PANE) { start = bitcast<f32>((*path).triangle); }
    let first = (tableWord(2u) >> 2u) + (tableWord(3u) - 2u * tableWord(11u)) * ${LIGHT_WORDS / 4}u;
    for (var i = 0u; i < 2u * tableWord(11u); i++) {
      let lb = first + i * ${LIGHT_WORDS / 4}u;
      let e1 = tables[lb + 1u].xyz;
      let e2 = tables[lb + 2u].xyz;
      let pv = cross(direction, e2);
      let det = dot(e1, pv);
      if (!(det > 0.0)) { continue; }
      let s = origin - tables[lb].xyz;
      let u = dot(s, pv) / det;
      let q = cross(s, e1);
      let v = dot(direction, q) / det;
      let t = dot(e2, q) / det;
      if (!(u >= 0.0 && v >= 0.0 && u + v <= 1.0 && t > start && t < reach)) { continue; }
      let emission = tables[lb + 3u].xyz;
      let lightPdf = luminance(emission) * t * t / (tables[1].x * -dot(normalize(cross(e1, e2)), direction));
      var word = (*path).bounce;
      if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)} && sideAt < t) { word |= 0x7fff0000u; }
      let own = causticOwn(word, origin + direction * t, -direction, dot(normalize(cross(e1, e2)), direction), luminance(emission));
      (*path).radiance += (*path).throughput * emission * (own * powerHeuristic((*path).lastPdf, lightPdf));
    }
  }
  // A segment that passed a surface with one side: what the path finds from here on is its own alone
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)} && sideAt < reach) {
    (*path).bounce |= 0x7fff0000u;
    share = 0x7fffu;
  }
  lampOwns = vec2f(1.0);
  // The environment map, where the scene has one: a point on a light is looked for there with the chance skyShare
  var sky = 0u;
  var skyShare = 0.0;
  if (${has(FEATURE_ENVIRONMENT)}) {
    sky = tableWord(15u);
    skyShare = tables[1].z;
  }
  if (${has(FEATURE_FOG)} && fogged) {
    // The fog passes on its colour; it sends light every way alike (1 / 4π for each unit of solid angle), and it
    // takes this bounce's numbers, since no surface is met at it
    if (bounce >= params.maxBounces) { return false; }
    let pos = origin + direction * reach;
    let f = tableWord(18u) >> 2u;
    (*path).throughput *= tables[f + 2u].xyz;
    let phase = 0.25 / PI;
    let dim = ${rng.DIM_BOUNCE}u + bounce * ${rng.DIMS_PER_BOUNCE}u;
    (*path).origin = pos;
    (*path).instance = NONE;
    (*path).triangle = NONE;
    var u = random(key, index, dim + ${rng.DIM_LIGHT}u);
    if (${has(FEATURE_ENVIRONMENT)} && u < skyShare) {
      let picked = skySample(sky, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u));
      let lightPdf = picked.w * skyShare;
      if (picked.w > 0.0) {
        (*lamps)[0] = Shadow(fromSky(picked.xyz), INF, (*path).throughput * phase * tables[2].xyz * skyRadiance(sky, picked.xyz) * (powerHeuristic(lightPdf, phase) / lightPdf), segmentKey + 1u);
      }
    } else if (tableWord(3u) > 0u) {
      if (${has(FEATURE_ENVIRONMENT)}) { u = (u - skyShare) / (1.0 - skyShare); }
      let lamp = lampPoint(u, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u), pos);
      if (lamp.pdf > 0.0) {
        (*lamps)[0] = Shadow(lamp.wi, lamp.dist * (1.0 - 1e-4), (*path).throughput * phase * lamp.radiance * (powerHeuristic(lamp.pdf, phase) / lamp.pdf), segmentKey + 2u);
      }
    }
    if (${has(FEATURE_PUNCTUAL)}) {
      let picked = punctualPick(pos, random(key, index, dim + ${rng.DIM_LIGHT_V}u));
      if (picked.scale > 0.0) {
        var wi = picked.light.wi;
        var amount = picked.scale;
        if (picked.disc > 0.0) {
          // A sun with a size: a direction in its disc, weighed against finding it by the next direction (sunsSeen)
          wi = sunPoint(wi, picked.disc, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u));
          amount *= 2.0 / (2.0 - picked.disc) * powerHeuristic(0.5 / (PI * picked.disc), phase);
        }
        (*lamps)[1] = Shadow(wi, picked.light.dist * (1.0 - 1e-4), (*path).throughput * phase * picked.light.irradiance * amount, segmentKey + 3u);
      }
    }
    let z = 1.0 - 2.0 * random(key, index, dim + ${rng.DIM_BSDF_U}u);
    let r = sqrt(max(0.0, 1.0 - z * z));
    let phi = 2.0 * PI * random(key, index, dim + ${rng.DIM_BSDF_V}u);
    (*path).direction = vec3f(r * cos(phi), r * sin(phi), z);
    (*path).lastPdf = phase;
    // A scattering: it counts against maxBounces; not a link, and no longer seeing the background. To the light's
    // kernel it is a rough surface: the camera's first sets the density its share is weighed against. The fog gathers
    // no photons, so a path that gathers them is from here on the eye's alone.
    var word = (bounce + 1u) | ((*path).bounce & 0x7f80u);
    if (${has(FEATURE_CAUSTICS)}) {
      if (share == ${GATHERING}u || share == ${GATHERED}u) { share = 0x7fffu; } else if (bounce == 0u && share != 0x7fffu) { share = eyeBits(pos, phase); }
      word |= share << 16u;
    }
    (*path).bounce = word;
    if (bounce + 1u >= params.rrStart) {
      let t = (*path).throughput;
      let survive = min(sqrt(max(max(t.x, t.y), t.z)), 0.95);
      if (!(random(key, index, dim + ${rng.DIM_ROULETTE}u) < survive)) { return false; }
      (*path).throughput = t / survive;
    }
    return true;
  }
  if (hit.instance == NONE) {
    var arriving = tables[2].xyz;
    // The camera's rays, and those that have only gone through glass since, see the background where there is one
    var backdrop = false;
    if (${has(FEATURE_BACKGROUND)}) { backdrop = tableWord(17u) != 0u && (bounce == 0u || ((*path).bounce & 0x8000u) != 0u); }
    if (backdrop) { arriving = backgroundAt(direction); }
    if (${has(FEATURE_ENVIRONMENT)} && sky != 0u) {
      let toSky = skyward(direction);
      if (!backdrop) { arriving *= skyRadiance(sky, toSky); }
      if ((*path).lastPdf >= 0.0) { arriving *= powerHeuristic((*path).lastPdf, skyPdf(sky, toSky) * skyShare); }
      if (${has(FEATURE_CAUSTICS)}) { arriving *= causticSkyOwn((*path).bounce, sky, origin, direction); }
    }
    (*path).radiance += (*path).throughput * arriving;
    if (${has(FEATURE_PUNCTUAL)}) { (*path).radiance += (*path).throughput * sunsSeen((*path).bounce, (*path).lastPdf, origin, direction); }
    return false;
  }
  let sp = surfaceAt(hit, direction);
  let ng = sp.ng;
  var ns = sp.ns;
  // A segment that ends on the back of a solid that scatters inside ran inside it (FEATURE_SCATTER): the path may
  // scatter on the way instead of meeting the surface. Light is not looked for where it scatters (the solid's own
  // surface would hide it); the surface finds it where the path meets it from inside.
  var scattering = false;
  if (${has(FEATURE_SCATTER)} && !sp.front) {
    let medium = tables[sp.material + 16u];
    // What the solid takes from light for each unit of length, scattered or not (the volume's attenuation)
    let sigma = tables[sp.material + 4u].xyz;
    scattering = medium.w > 0.0 && tables[sp.material + 4u].w > 0.0 && bitcast<u32>(tables[sp.material + 5u].y) == 0u && max(sigma.x, max(sigma.y, sigma.z)) > 0.0;
    if (scattering) {
      var albedo = medium.xyz * medium.w;
      let maps = bitcast<vec4u>(tables[sp.material + 15u]);
      if (maps.z != 0u) { albedo *= layerAt(maps.z, sp, false).rgb; }
      if (maps.w != 0u) { albedo *= layerAt(maps.w, sp, true).a; }
      let g = tables[sp.material + 9u].w;
      // The scatterings in a row so far: lastPdf is -2 - their number after one (a choice no lamp's light is weighed
      // against, as a camera's ray is). Each draws numbers of its own.
      var events = 0u;
      if ((*path).lastPdf < -1.5) { events = u32(-(*path).lastPdf - 1.5); }
      let mkey = hash32(key ^ 0x6d656469u);
      let first = ((bounce << 12u) | events) * 8u;
      // A distance by one channel's density, the channel picked by the weight: weighed by the density of the three
      let t = (*path).throughput;
      if (!(t.x + t.y + t.z > 0.0)) { return false; }
      let chance = t / (t.x + t.y + t.z);
      let u = independent(mkey, index, first);
      var c = 2u;
      if (u < chance.x) { c = 0u; } else if (u < chance.x + chance.y) { c = 1u; }
      let far = -log(1.0 - independent(mkey, index, first + 1u)) / sigma[c];
      if (far < hit.t) {
        let fall = exp(-sigma * far);
        let weight = t * singleScatter(albedo, g) * sigma * fall / dot(chance, sigma * fall);
        // Roulette by the weight as it will be outside again (radiance inside is larger by the index squared), with no
        // limit below 1: a path in a dense solid scatters hundreds of times
        let ior = tables[sp.material + 5u].x;
        let survive = min(max(weight.x, max(weight.y, weight.z)) * ior * ior, 1.0);
        if (events + 1u >= ${MEDIUM_EVENTS}u || !(independent(mkey, index, first + 4u) < survive)) { return false; }
        (*path).throughput = weight / survive;
        (*path).origin = origin + direction * far;
        (*path).direction = phaseSample(direction, g, independent(mkey, index, first + 2u), independent(mkey, index, first + 3u));
        (*path).instance = NONE;
        (*path).triangle = NONE;
        (*path).lastPdf = -3.0 - f32(events);
        // Not a surface: the count of those stays (at least 1, since 0 is a path not started); not a link, and no
        // longer seeing the background
        (*path).bounce = ((*path).bounce & 0x7fff7f80u) | max(bounce, 1u);
        return true;
      }
      let fall = exp(-sigma * hit.t);
      (*path).throughput = t * fall / dot(chance, fall);
    }
  }
  // A light is chosen by what its material emits without the texture, so that is what its density is made of
  let power = luminance(tables[sp.material + 1u].xyz);
  let totalPower = tables[1].x;

  var emits = sp.front;
  if (${has(FEATURE_SIDES)}) { emits = (bitcast<u32>(tables[sp.material + 5u].w) & select(2u, 1u, sp.front)) != 0u; }
  if (emits && power > 0.0) {
    var weight = 1.0;
    if ((*path).lastPdf >= 0.0) {
      let lightPdf = power * hit.t * hit.t / (totalPower * -dot(ng, direction));
      weight = powerHeuristic((*path).lastPdf, lightPdf);
    }
    (*path).radiance += (*path).throughput * sp.emission * (weight * causticOwn((*path).bounce, origin + direction * hit.t, -direction, dot(ng, direction), power));
  }
  // Solid glass takes from the light that crosses it, by the length of the way inside (Beer's law). A ray that meets
  // the glass from behind has come that way.
  var glass = vec4f(0.0);
  var ior = 1.5;
  var thin = true;
  if (${has(FEATURE_TRANSMISSION)}) {
    glass = glassOf(sp);
    ior = tables[sp.material + 5u].x;
    thin = bitcast<u32>(tables[sp.material + 5u].y) != 0u;
    if (glass.w > 0.0 && !thin && !sp.front && !scattering) { (*path).throughput *= exp(-glass.xyz * hit.t); }
  }
  // A pane (FEATURE_PANES): the path crosses it as though it were not there, with the chance it lets light through,
  // and goes on from where it came, beyond it (nearest); else it meets only what the pane reflects. A word of 0 would
  // start the path again: at the first segment it says the path has only gone through glass.
  var pane = false;
  if (${has(FEATURE_PANES)} && bitcast<u32>(tables[sp.material + 5u].y) == 2u) {
    let cosine = abs(dot(direction, ng));
    let chance = paneThrough(sp.material, vec3f(1.0), cosine).x;
    if (independent(hash32(key ^ hash32(hit.triangle + hit.instance * 0x9e3779b9u)), index, bounce) < chance) {
      (*path).throughput *= paneThrough(sp.material, sp.base, cosine) / chance;
      (*path).instance = PANE;
      (*path).triangle = bitcast<u32>(hit.t);
      if (bounce == 0u) { (*path).bounce |= 0x8000u; }
      return true;
    }
    (*path).throughput /= 1.0 - chance;
    pane = true;
  }
  if (${has(FEATURE_DISPERSION)}) {
    // Glass that bends colours apart: from the first such glass on, the path carries one wavelength, a row of
    // WAVELENGTHS picked alike, and takes its weight; each such glass bends it by its index there
    let spread = tables[sp.material + 13u].w;
    if (glass.w > 0.0 && !thin && spread > 0.0) {
      var wave = ((*path).bounce >> 7u) & 0xffu;
      if (wave == 0u) {
        wave = 1u + min(u32(random(key, index, ${rng.DIM_BOUNCE}u + bounce * ${rng.DIMS_PER_BOUNCE}u + ${rng.DIM_CHANNEL}u) * ${WAVELENGTHS.length}.0), ${WAVELENGTHS.length - 1}u);
        (*path).throughput *= WAVELENGTHS[wave - 1u].xyz;
        (*path).bounce |= wave << 7u;
      }
      ior = max(ior + 2.0 * spread * WAVELENGTHS[wave - 1u].w, 1.0001);
    }
  }
  if (${has(FEATURE_CACHE)}) {
    if (bounce == 0u) { (*kept) = Kept(); }
    // One sample in ${CACHE_LEAVES} leaves light in the cells and ends in none (what the cells hold is then no cell's
    // light passed on, which adds up what a cell is off by); the others end in a cell and leave nothing
    let training = index % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 2}u;
    var wanted = training;
    if (bounce > 0u) { wanted = select((*path).lastPdf >= 0.0 && (*path).lastPdf < ${CACHE_WIDE}.0, (*kept).second.y == 0u && all((*path).throughput > vec3f(0.0)), training); }
    if (wanted && sp.roughness >= ${CACHE_ROUGHNESS} && sp.metallic < 0.5 && glass.w == 0.0 && !(emits && power > 0.0)) {
      let found = cellAt(origin + direction * hit.t, ng);
      if (bounce == 0u) {
        (*kept).first = found.cell;
        (*kept).firstMark = found.mark;
      } else if (training) {
        (*kept).second = vec2u(found.cell, found.mark);
        (*kept).gathered = (*path).radiance;
        (*kept).worth = (*path).throughput;
      } else if (hit.t >= ${CACHE_REACH}.0 * found.side) {
        // The path ends here with the cell's light where the cell has enough of it, the path has scattered widely
        // and come far enough for the cell's size not to show
        let light = cache[found.cell].sum;
        if (cache[found.cell].owner == found.mark && light.w >= ${CACHE_MIN}.0) {
          (*path).radiance += (*path).throughput * light.xyz / light.w;
          return false;
        }
      }
    }
  }
  if (bounce >= params.maxBounces) { return false; }
  if (${has(FEATURE_CAUSTICS)} && bounce >= 1u) {
    link = causticLink(sp.material);
  }

${SHADING('return false;')}  let pos = origin + direction * hit.t;
  let dim = ${rng.DIM_BOUNCE}u + bounce * ${rng.DIMS_PER_BOUNCE}u;
  // Where the path is now, whether it goes on or not: the ways to a light start here too
  (*path).origin = pos;
  (*path).instance = hit.instance;
  (*path).triangle = hit.triangle;
  // Whether light from the far side of the surface counts: glass lets it through, and so may the diffuse part
  var farSide = ${has(FEATURE_TRANSMISSION)} && glass.w > 0.0;
  if (${has(FEATURE_DIFFUSE_TRANSMISSION)}) { farSide = farSide || luminance(surface.crosses) > 0.0; }
  if (${has(FEATURE_PANES)} && pane) { farSide = false; }

  // A rough surface the path saw through links only, and every rough surface after it: the light that came to it from
  // a lamp through links is the photons' (gathered), and so is what the path finds from here through links only to a
  // lamp they cover.
  if (${has(FEATURE_CAUSTICS)} && !link && (share == ${GATHERING}u || share == ${GATHERED}u)) {
    (*path).radiance += (*path).throughput * gathered(pos, ng, surface, tangent, bitangent, ns, bent, wo, ((*path).bounce >> 7u) & 0xffu, bounce);
    share = ${GATHERED}u;
  }

  // A point on a light: in the sky or on an emitting triangle
  let lightCount = tableWord(3u);
  var u = random(key, index, dim + ${rng.DIM_LIGHT}u);
  if (${has(FEATURE_ENVIRONMENT)} && u < skyShare) {
    let picked = skySample(sky, random(key, index, dim + ${rng.DIM_LIGHT_U}u), random(key, index, dim + ${rng.DIM_LIGHT_V}u));
    let wi = fromSky(picked.xyz);
    if (picked.w > 0.0 && (dot(wi, ng) > 0.0 || farSide)) {
      let bsdf = scatter(surface, tangent, bitangent, ns, ng, bent, wo, wi);
      let lightPdf = picked.w * skyShare;
      // After a link the light's kernel has a share of it, where it covers the sky
      var own = 1.0;
      if (${has(FEATURE_CAUSTICS)} && link && tables[tableWord(19u) >> 2u].z > 0.0) { own = select(1.0 - causticWeight(share, skyLampDensity(sky, pos, -wi)), 1.0 - gatherSkyShare(picked.w), share == ${GATHERED}u); }
      if (bsdf.pdf > 0.0) {
        if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) {
          lampOwns.x = own;
          own = 1.0;
        }
        (*lamps)[0] = Shadow(wi, INF, (*path).throughput * bsdf.value * tables[2].xyz * skyRadiance(sky, picked.xyz) * (powerHeuristic(lightPdf, bsdf.pdf) * own / lightPdf), segmentKey + 1u);
      }
    }
  } else if (lightCount > 0u) {
    if (${has(FEATURE_ENVIRONMENT)}) { u = (u - skyShare) / (1.0 - skyShare); }
    let lights = tableWord(2u) >> 2u;
    var lo = 0u;
    var hi = lightCount - 1u;
    for (var halving = 0u; halving < 32u && lo < hi; halving++) {
      let mid = (lo + hi) >> 1u;
      if (u < tables[lights + mid * ${LIGHT_WORDS / 4}u].w) { hi = mid; } else { lo = mid + 1u; }
    }
    let lb = lights + lo * ${LIGHT_WORDS / 4}u;
    let le1 = tables[lb + 1u].xyz;
    let le2 = tables[lb + 2u].xyz;
    let su = sqrt(random(key, index, dim + ${rng.DIM_LIGHT_U}u));
    let sv = random(key, index, dim + ${rng.DIM_LIGHT_V}u);
    let radiance = lampAt(bitcast<u32>(tables[lb + 3u].w) >> 2u, bitcast<u32>(tables[lb + 2u].w), su * (1.0 - sv), su * sv);
    let toLight = tables[lb].xyz + le1 * (su * (1.0 - sv)) + le2 * (su * sv) - pos;
    let dist = length(toLight);
    let wi = toLight / dist;
    var cosLight = -dot(normalize(cross(le1, le2)), wi);
    if (${has(FEATURE_SIDES)}) {
      // Seen from behind, a light that emits both ways is as bright; one that does not emit on the side seen is dark
      let sides = bitcast<u32>(tables[(bitcast<u32>(tables[lb + 3u].w) >> 2u) + 5u].w);
      if (cosLight < 0.0) { cosLight = select(0.0, -cosLight, (sides & 2u) != 0u); } else if ((sides & 1u) == 0u) { cosLight = 0.0; }
    }
    if (cosLight > 0.0 && (dot(wi, ng) > 0.0 || farSide)) {
      let bsdf = scatter(surface, tangent, bitangent, ns, ng, bent, wo, wi);
      let lightPdf = luminance(tables[lb + 3u].xyz) * dist * dist / (totalPower * cosLight);
      // After a link the light's kernel has a share of an emitting triangle, where it covers those
      var ownSurface = 1.0;
      if (${has(FEATURE_CAUSTIC_LAMPS)} && link) { ownSurface = select(1.0 - causticWeight(share, lampDensity(pos + toLight, -wi, cosLight, luminance(tables[lb + 3u].xyz))), 0.0, share == ${GATHERED}u); }
      if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) {
        lampOwns.x = ownSurface;
        ownSurface = 1.0;
      }
      if (bsdf.pdf > 0.0 && ownSurface > 0.0) {
        (*lamps)[0] = Shadow(wi, dist * (1.0 - 1e-4), (*path).throughput * bsdf.value * radiance * (ownSurface * powerHeuristic(lightPdf, bsdf.pdf) / lightPdf), segmentKey + 2u);
      }
    }
  }

  // A point, spot or directional light. One is picked by what each sends to this point (a chance by its power alone
  // would seldom pick the lamp that lights the point most). Nothing scatters into a light without a size, so the whole
  // weight is here; a sun with a size shares it with the path's next direction (sunsSeen).
  if (${has(FEATURE_PUNCTUAL)}) {
    let first = (tableWord(2u) >> 2u) + lightCount * ${LIGHT_WORDS / 4}u;
    var pick = random(key, index, dim + ${rng.DIM_LIGHT_V}u);
    var total = 0.0;
    var chosen = 0.0;
    var light: Arriving;
    var at = 0u;
    var disc = 0.0;
    for (var i = 0u; i < tableWord(7u); i++) {
      let lb = first + i * ${LIGHT_WORDS / 4}u;
      let one = punctualAt(lb, pos);
      // A sun's disc that rises above the surface counts, though its middle may not
      let w = select(0.0, tables[lb + 2u].x, one.dist == INF);
      var weight = luminance(one.irradiance);
      if (!farSide) { weight *= max(dot(one.wi, ng) + sqrt(w * (2.0 - w)), 0.0); }
      if (!(weight > 0.0)) { continue; }
      total += weight;
      let share = weight / total;
      if (pick < share) {
        light = one;
        chosen = weight;
        at = lb;
        disc = w;
        pick /= share;
      } else {
        pick = (pick - share) / (1.0 - share);
      }
    }
    if (disc > 0.0) {
      light.wi = sunPoint(light.wi, disc, random(key, index, dim + ${rng.DIM_LIGHT}u), random(key, index, dim + ${rng.DIM_LIGHT_U}u));
      if (!farSide && !(dot(light.wi, ng) > 0.0)) { chosen = 0.0; }
    }
    if (chosen > 0.0) {
      let bsdf = scatter(surface, tangent, bitangent, ns, ng, bent, wo, light.wi);
      var amount = total / chosen;
      if (disc > 0.0) { amount *= 2.0 / (2.0 - disc) * powerHeuristic(0.5 / (PI * disc), bsdf.pdf); }
      // After a link the light's kernel has a share of it
      var own = 1.0;
      if (link) {
        var lamp = bsdf.pdf * punctualDensity(pos, light.wi, light.dist);
        if (disc > 0.0) { lamp = sizedSunDensity(at, pos, -light.wi); }
        own = select(1.0 - causticWeight(share, lamp), 0.0, share == ${GATHERED}u);
      }
      if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) {
        lampOwns.y = own;
        own = 1.0;
      }
      if (bsdf.pdf > 0.0 && own > 0.0) {
        (*lamps)[1] = Shadow(light.wi, light.dist * (1.0 - 1e-4), (*path).throughput * bsdf.value * light.irradiance * (amount * own), segmentKey + 3u);
      }
    }
  }

  // The direction to go on in
  let wiLocal = sampleBsdf(surface, wo, random(key, index, dim + ${rng.DIM_LOBE}u), random(key, index, dim + ${rng.DIM_BSDF_U}u), random(key, index, dim + ${rng.DIM_BSDF_V}u));
  if (wiLocal.z == 0.0 || (${has(FEATURE_PANES)} && pane && wiLocal.z < 0.0)) { return false; }
  var wi = tangent * wiLocal.x + bitangent * wiLocal.y + ns * wiLocal.z;
  // A reflected direction leaves above the true surface, one through glass below it
  let above = dot(wi, ng);
  if (!(above * wiLocal.z > 0.0)) {
    if (!(bent && above != 0.0)) { return false; }
    wi -= ng * (2.0 * above);
  }
  let bsdf = scatter(surface, tangent, bitangent, ns, ng, bent, wo, wi);
  if (!(bsdf.pdf > 0.0)) { return false; }
  (*path).throughput *= bsdf.value / bsdf.pdf;
  // The density the light's kernel's share of what is found after a link is weighed against; after a link, that the
  // path has met only links
  if (${has(FEATURE_CAUSTICS)} && bounce == 0u && share != 0x7fffu) { share = select(eyeBits(pos, bsdf.pdf), ${GATHERING}u, causticLink(sp.material)); }
  // A path that goes on through glass from the camera, or from glass it reached so, still sees the background
  var seen = 0u;
  if (${has(FEATURE_BACKGROUND)} && wiLocal.z < 0.0 && (bounce == 0u || ((*path).bounce & 0x8000u) != 0u)) { seen = 0x8000u; }
  var colour = 0u;
  if (${has(FEATURE_DISPERSION)}) { colour = (*path).bounce & 0x7f80u; }
  (*path).bounce = (bounce + 1u) | colour | seen | (share << 16u) | (u32(link) << 31u);
  if (bounce + 1u >= params.rrStart) {
    let t = (*path).throughput;
    // Inside solid glass radiance is larger by the square of the index and the weight smaller: the roulette judges
    // the weight as it will be outside again
    var outside = 1.0;
    if (${has(FEATURE_TRANSMISSION)} && glass.w > 0.0 && !thin && (sp.front == (wiLocal.z < 0.0))) { outside = ior * ior; }
    let survive = min(sqrt(max(max(t.x, t.y), t.z) * outside), 0.95);
    if (!(random(key, index, dim + ${rng.DIM_ROULETTE}u) < survive)) { return false; }
    (*path).throughput = t / survive;
  }
  (*path).direction = wi;
  (*path).lastPdf = bsdf.pdf;
  return true;
}

// Adds what the ways to a light bring where nothing is in the way, from where advance() has left the path
fn lit(path: ptr<function, Path>, lamps: array<Shadow, 2>) {
  var ways = 1u;
  if (${has(FEATURE_PUNCTUAL)}) { ways = 2u; }
  for (var way = 0u; way < ways; way++) {
    let lamp = lamps[way];
    if (lamp.key == 0u) { continue; }
    rayKey = lamp.key;
    var brings = lamp.brings;
    if (${has(FEATURE_FOG)}) { brings *= fogThrough((*path).origin, lamp.wi, lamp.dist); }
    var open = vec3f(1.0);
    if (${has(FEATURE_PANES)}) {
      open = through((*path).origin, lamp.wi, lamp.dist, (*path).instance, (*path).triangle);
    } else if (occluded((*path).origin, lamp.wi, lamp.dist, (*path).instance, (*path).triangle)) {
      open = vec3f(0.0);
    }
    if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)} && !(sideAt < lamp.dist)) { brings *= lampOwns[way]; }
    if (${has(FEATURE_PANES)}) { (*path).radiance += brings * open; } else if (open.x > 0.0) { (*path).radiance += brings; }
  }
}

fn finite(v: vec3f) -> bool {
  return all((bitcast<vec3u>(v) & vec3u(0x7f800000u)) != vec3u(0x7f800000u));
}
`;

/**
 * The kernels: three, each over the paths of a slice of the pool, take every path one segment further: the walk
 * through the trees for the paths' rays (trace), the surfaces (shade), the walk for the ways to a light (shadow).
 * Before them in a pass, plan gives each group of threads without work its next block of pixels. Each invocation
 * owns one pixel of its group's block. A path that ends is added to the pixel's sum and the pixel's next sample
 * starts in the same slot, so a pixel's samples are added in their order whichever group has its block and however
 * large the pool or the slice is: the image does not depend on how the work is cut up.
 */
export const KERNEL = /* wgsl */ `
// What one kernel leaves for the next, for a path
struct Work {
  hit: Hit,
  // Not this path's: the path that is this far along the line of those with a way to a light to follow
  queued: u32,
  // From the first kernel to the second: the hit's sideAt; from the second to the third: lampOwns
  between: vec2f,
  lamps: array<Shadow, 2>,
}
@group(1) @binding(0) var<storage, read_write> work: array<Work>;

// The places are the pixels block by block, so that the threads of a group work on neighbours: rays that meet much
// the same boxes and triangles keep the group's threads from waiting for each other. A block at the right or lower
// edge has places outside the image.
// The pixel of a place, or NONE outside the image
fn placePixel(place: u32) -> u32 {
  let across = (params.width + ${BLOCK - 1}u) / ${BLOCK}u;
  let x = ((place / ${GROUP}u) % across) * ${BLOCK}u + place % ${BLOCK}u;
  let y = ((place / ${GROUP}u) / across) * ${BLOCK}u + (place / ${BLOCK}u) % ${BLOCK}u;
  if (x >= params.width || y >= params.height) { return NONE; }
  return y * params.width + x;
}

// The pixel a slot of the pool works on: its place in its group's block, or NONE
fn slotPixel(slot: u32) -> u32 {
  let held = state.blocks[slot / ${GROUP}u];
  if (held == 0u) { return NONE; }
  return placePixel((held - 1u) * ${GROUP}u + slot % ${GROUP}u);
}

// One thread for each group of the pool, once a pass: a group whose block has all its samples takes the next block
// of the step, or none when all are handed out. Which group gets which block is not the same run to run; a pixel's
// samples do not depend on it.
@compute @workgroup_size(${GROUP})
fn plan(@builtin(global_invocation_id) id: vec3u) {
  let group = id.x;
  if (group >= arrayLength(&state.paths) / ${GROUP}u) { return; }
  let held = state.blocks[group];
  if (held != 0u) {
    let first = (held - 1u) * ${GROUP}u;
    for (var i = 0u; i < ${GROUP}u; i++) {
      let pixel = placePixel(first + i);
      if (pixel != NONE && u32(accum[pixel].w) < params.samples) {
        atomicAdd(&state.busy, 1u);
        return;
      }
    }
    if (${has(FEATURE_CACHE)} && params.samples % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 1}u) {
      // The block's last samples left light for the cells that no next sample is there to put in them: this does,
      // before another block's paths take their slots
      for (var i = 0u; i < ${GROUP}u; i++) {
        let pixel = placePixel(first + i);
        if (pixel == NONE) { continue; }
        let slot = group * ${GROUP}u + i;
        leave(slot, pixelKey(params.seed, params.frame, pixel), u32(accum[pixel].w), keptOf(slot));
        keepFor(slot, Kept());
      }
    }
  }
  let blocks = ((params.width + ${BLOCK - 1}u) / ${BLOCK}u) * ((params.height + ${BLOCK - 1}u) / ${BLOCK}u);
  var taken = 0u;
  if (atomicLoad(&state.next) < blocks) {
    let next = atomicAdd(&state.next, 1u);
    if (next < blocks) { taken = next + 1u; }
  }
  state.blocks[group] = taken;
  if (taken != 0u) { atomicAdd(&state.busy, 1u); }
}

@compute @workgroup_size(${GROUP})
fn trace(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  let slot = params.sliceStart + id.x;
  // The line of paths for the third kernel starts each dispatch empty
  if (id.x == 0u) { atomicStore(&state.queued, 0u); }
  // The pass, counted once, by the pool's first thread: plan has counted the groups with work, and counts them anew
  // in the next pass
  if (slot == 0u) {
    state.passes += 1u;
    state.idle = select(0u, state.idle + 1u, atomicExchange(&state.busy, 0u) == 0u);
  }
  let pixel = slotPixel(slot);
  if (pixel == NONE) { return; }
  let index = u32(accum[pixel].w);
  if (index >= params.samples) { return; }
  var path = state.paths[slot];
  let key = pixelKey(params.seed, params.frame, pixel);
  if (path.bounce == 0u) {
    let ray = cameraRay(pixel, key, index);
    path = Path(ray.origin, 0u, ray.direction, -1.0, vec3f(1.0), NONE, vec3f(0.0), NONE);
    state.paths[slot] = path;
  }
  cutoffs = 0u;
  work[slot].hit = nearest(path, key, index);
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) { work[slot].between.x = sideAt; }
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}

// The end of a path's segment: a path that ended (bounce 0) goes into its pixel's sum
fn settle(slot: u32, pixel: u32, path: Path) {
  var sum = accum[pixel];
  let index = u32(sum.w);
  if (path.bounce == 0u) {
    if (finite(path.radiance)) {
      sum = vec4f(sum.xyz + path.radiance, sum.w);
    } else {
      atomicAdd(&state.dropped, 1u);
    }
    if (${has(FEATURE_CACHE)} && index >= ${CACHE_JUDGED[0]}u && index < ${CACHE_JUDGED[1]}u && pixel % ((params.width * params.height + ${CACHE_JUDGE_PIXELS - 1}u) / ${CACHE_JUDGE_PIXELS}u) == 0u && finite(path.radiance)) {
      // How far the sample is from the mean of those before it, as relMSE counts it; rounded up or down by chance
      // to a whole number of steps
      let mean = sum.xyz / sum.w;
      let off = path.radiance - mean;
      let far = min(dot(off * off / (mean * mean + vec3f(0.01)), vec3f(${1 / 3})), ${CACHE_JUDGE_MOST}.0);
      let steps = u32(far * ${CACHE_JUDGE_UNIT}.0 + f32(hash32(pixel ^ hash32(index + 0x2545f491u)) >> 8u) * ${1 / 16777216});
      let last = arrayLength(&cache) - 1u;
      if (index % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 2}u) { atomicAdd(&cache[last].red, steps); } else { atomicAdd(&cache[last].green, steps); }
    }
    // The sample, for the cache of light: where the ways to a light were, which are done with (shade leaves it in
    // the cells when the pixel's next sample starts: this kernel may be the one that walks the trees)
    if (${has(FEATURE_CACHE)}) { work[slot].lamps[0].brings = path.radiance; }
    sum.w += 1.0;
    accum[pixel] = sum;
  } else {
    state.paths[slot].radiance = path.radiance;
  }
}

// Only the paths with a way to a light to follow are left for the third kernel, in a line: its groups of threads
// are full of work or have none
// The sample before the one with this index goes into the cells: it is the light that left its first surface towards
// the camera; what its path gathered after the second, over what light was worth there, is the light that left the
// second
fn leave(slot: u32, key: u32, index: u32, kept: Kept) {
  if (kept.firstMark == 0u && kept.second.y == 0u) { return; }
  let sample = work[slot].lamps[0].brings;
  if (!finite(sample)) { return; }
  let chance = hash32(key ^ hash32(index + 0x68bc21ebu));
  if (kept.firstMark != 0u) { keep(kept.first, kept.firstMark, sample, chance); }
  if (kept.second.y != 0u) { keep(kept.second.x, kept.second.y, (sample - kept.gathered) / kept.worth, hash32(chance + 2u)); }
}

@compute @workgroup_size(${GROUP})
fn shade(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  let slot = params.sliceStart + id.x;
  let pixel = slotPixel(slot);
  if (pixel == NONE) { return; }
  let index = u32(accum[pixel].w);
  if (index >= params.samples) { return; }
  var path = state.paths[slot];
  let key = pixelKey(params.seed, params.frame, pixel);
  var lamps = array<Shadow, 2>();
  var kept = Kept();
  // Only the samples that leave light in the cells (advance) have a Kept to carry
  let leaves = index % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 2}u;
  if (${has(FEATURE_CACHE)} && ((leaves && path.bounce != 0u) || (path.bounce == 0u && index % ${CACHE_LEAVES}u == ${CACHE_LEAVES - 1}u))) {
    kept = keptOf(slot);
    if (path.bounce == 0u) {
      // A Kept is used once: the slot is another block's paths' too
      leave(slot, key, index, kept);
      keepFor(slot, Kept());
    }
  }
  let segments = (path.bounce & 0x7fu) + 1u;
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) { sideAt = work[slot].between.x; }
  if (!advance(&path, key, index, work[slot].hit, &lamps, &kept)) {
    path.bounce = 0u;
    if (${has(FEATURE_CACHE)} && index >= ${CACHE_JUDGED[0]}u && index < ${CACHE_JUDGED[1]}u) {
      let last = arrayLength(&cache) - 1u;
      if (leaves) { atomicAdd(&cache[last].blue, segments); } else { atomicAdd(&cache[last].count, segments); }
    }
  }
  if (${has(FEATURE_CACHE)} && leaves) { keepFor(slot, kept); }
  state.paths[slot] = path;
  if (lamps[0].key == 0u && lamps[1].key == 0u) {
    settle(slot, pixel, path);
    return;
  }
  work[slot].lamps = lamps;
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) { work[slot].between = lampOwns; }
  work[atomicAdd(&state.queued, 1u)].queued = slot;
}

@compute @workgroup_size(${GROUP})
fn shadow(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= atomicLoad(&state.queued)) { return; }
  let slot = work[id.x].queued;
  var path = state.paths[slot];
  cutoffs = 0u;
  if (${has(FEATURE_CAUSTICS)} && ${has(FEATURE_SIDES)}) { lampOwns = work[slot].between; }
  lit(&path, work[slot].lamps);
  settle(slot, slotPixel(slot), path);
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}

// What the samples left in the cells since the last time goes to what a path may end with
@compute @workgroup_size(${GROUP})
fn merge(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= ${CACHE_CELLS}u) { return; }
  let count = atomicLoad(&cache[id.x].count);
  if (count == 0u) { return; }
  let mark = atomicLoad(&cache[id.x].high);
  let owner = cache[id.x].owner;
  if (mark != ~atomicLoad(&cache[id.x].low) || (owner != 0u && owner != mark)) {
    cache[id.x].owner = MIXED;
  } else {
    cache[id.x].owner = mark;
    cache[id.x].sum += vec4f(vec3f(f32(atomicLoad(&cache[id.x].red)), f32(atomicLoad(&cache[id.x].green)), f32(atomicLoad(&cache[id.x].blue))) * ${1 / CACHE_UNIT}, f32(count));
  }
  atomicStore(&cache[id.x].high, 0u);
  atomicStore(&cache[id.x].low, 0u);
  atomicStore(&cache[id.x].count, 0u);
  atomicStore(&cache[id.x].red, 0u);
  atomicStore(&cache[id.x].green, 0u);
  atomicStore(&cache[id.x].blue, 0u);
}
`;

/**
 * What a denoiser is given beside the image: for each pixel the colour and the normal of the first surface that is
 * not a mirror or clear glass, found through those (their colour tints it), the mean of params.samples rays. An entry
 * point of its own, so a render that is not denoised runs none of it. It writes where the kernel keeps the image's
 * sums: the colours of every pixel, then the normals.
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
  var albedo = vec3f(0.0);
  var normal = vec3f(0.0);
  for (var index = 0u; index < params.samples; index++) {
    let ray = cameraRay(pixel, key, index);
    var origin = ray.origin;
    var direction = ray.direction;
    var tint = vec3f(1.0);
    var skipInstance = NONE;
    var skipTriangle = NONE;
    var found = false;
    // Whether the ray has only gone through glass since the camera: it sees the background, where there is one
    var seen = true;
    for (var bounce = 0u; bounce < 8u; bounce++) {
      rayKey = hash32(key ^ hash32(index + bounce * 0x9e3779b9u)) & 0xfffffffcu;
      let hit = closest(origin, direction, INF, skipInstance, skipTriangle);
      if (hit.instance == NONE) {
        var arriving = tables[2].xyz;
        if (${has(FEATURE_ENVIRONMENT)} && tableWord(15u) != 0u) { arriving *= skyRadiance(tableWord(15u), skyward(direction)); }
        if (${has(FEATURE_BACKGROUND)} && seen && tableWord(17u) != 0u) { arriving = backgroundAt(direction); }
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
        ior = tables[sp.material + 5u].x;
        thin = bitcast<u32>(tables[sp.material + 5u].y) != 0u;
      }
      let mirror = sp.metallic > 0.5;
      if (sp.roughness < GUIDE_ROUGHNESS && (mirror || transmission > 0.5)) {
        var ns = sp.ns;
        if (!(dot(-direction, ns) > 0.0)) { ns = sp.ng; }
        var next = reflect(direction, ns);
        let through = seen;
        seen = false;
        if (mirror) {
          tint *= sp.base;
        } else {
          let eta = select(1.0 / ior, ior, sp.front || thin);
          // Reflected or let through, by the share the boundary reflects (a thin wall: slab, without its colour):
          // over the samples, both in that measure
          var reflected = dielectric(dot(-direction, ns), eta);
          if (thin) { reflected = 2.0 * reflected / (1.0 + reflected); }
          if (f32(hash32(rayKey ^ 0x5bd1e995u) >> 8u) / 16777216.0 >= reflected) {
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
      albedo += tint * min(sp.base + sp.emission, vec3f(1.0));
      normal += sp.ns;
      found = true;
      break;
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

/**
 * The light's kernel: a path from a lamp towards the links (mirrors and clear glass); every surface it meets after
 * the first link is joined to the eye and added to the pixel it shows in. The sums are whole numbers (SPLAT_UNIT to a
 * unit of radiance, rounded up or down by chance so that nothing is lost, 64 bits for each colour), added atomically:
 * the order paths arrive in does not change them, so the image is the same bits every time.
 *
 * At the first rough surface after links it leaves a photon (leavePhoton), which the paths of the eye gather. A round
 * is aim.paths paths; a stretch of rounds (GATHER_PHOTONS) goes before the samples with their numbers, which gather
 * its photons, and the photons' grid is emptied for each.
 *
 * Of the uniform block, firstRound is the stretch's first round and sliceStart the dispatch's first path, counted
 * from the stretch's.
 */
/** Units of the light's kernel's sums to a unit of radiance */
export const SPLAT_UNIT = 1024;

export const LIGHT = /* wgsl */ `
struct Aim {
  paths: u32,
}
@group(1) @binding(0) var<storage, read_write> splats: array<atomic<u32>>;
@group(1) @binding(1) var<uniform> aim: Aim;
const SPLAT_UNIT = ${SPLAT_UNIT}.0;

// A direction as octahedral coordinates, two 16-bit numbers
fn octOf(direction: vec3f) -> u32 {
  var e = direction.xy / (abs(direction.x) + abs(direction.y) + abs(direction.z));
  if (direction.z < 0.0) { e = (1.0 - abs(e.yx)) * select(vec2f(-1.0), vec2f(1.0), e >= vec2f(0.0)); }
  return pack2x16snorm(e);
}

// The cells' buffer word by word, for the photons (GATHER_CELLS): the words of a cell are high, low, count, owner, red,
// green, blue, unused, sum
@group(1) @binding(2) var<storage, read_write> cellWords: array<atomic<u32>>;

// Leaves the photon of the stretch's path 'nth' at a rough surface (gathered), after 'links' links: in the slot of its
// cube, with a key that is the same for none of the stretch's others, and in its own cell. Where a path lands has
// nothing to do with its number, so each photon in a slot is as likely as another to have the largest key.
fn leavePhoton(nth: u32, pos: vec3f, toLight: vec3f, ng: vec3f, flux: vec3f, links: u32) {
  let slot = gatherSlot(vec3i(floor(pos / params.radius)));
  let cell = (params.gridBase + slot / 3u) * 12u;
  // The slot's two words: sum.xy, sum.zw, or owner and unused
  var pair = vec2u(8u, 9u);
  if (slot % 3u == 1u) { pair = vec2u(10u, 11u); } else if (slot % 3u == 2u) { pair = vec2u(3u, 7u); }
  atomicMax(&cellWords[cell + pair.x], hash32(nth));
  atomicAdd(&cellWords[cell + pair.y], 1u);
  let at = (params.gridBase + ${GATHER_CELLS}u + nth) * 12u;
  atomicStore(&cellWords[at + 3u], octOf(toLight));
  atomicStore(&cellWords[at + 4u], bitcast<u32>(flux.x));
  atomicStore(&cellWords[at + 5u], bitcast<u32>(flux.y));
  atomicStore(&cellWords[at + 6u], bitcast<u32>(flux.z));
  atomicStore(&cellWords[at + 7u], octOf(ng));
  atomicStore(&cellWords[at + 8u], bitcast<u32>(pos.x));
  atomicStore(&cellWords[at + 9u], bitcast<u32>(pos.y));
  atomicStore(&cellWords[at + 10u], bitcast<u32>(pos.z));
  atomicStore(&cellWords[at + 11u], lightWave | (links << 8u));
}

// A direction from a point towards the links: a ball picked by the solid angle it fills and a direction in its cone,
// each as likely as another. The direction's density is the number of cones it is in over the sum of their solid
// angles; solid is 1 over that.
struct Aimed {
  direction: vec3f,
  solid: f32,
}
fn aimFrom(start: vec3f, pick: f32, u1: f32, u2: f32) -> Aimed {
  let balls = linkBalls();
  var cones: array<vec4f, ${CAUSTIC_BALLS}>;
  var sum = 0.0;
  for (var i = 0u; i < balls.x; i++) {
    cones[i] = coneTo(start, tables[balls.y + i]);
    sum += cones[i].w;
  }
  var left = pick * sum;
  var picked = 0u;
  for (; picked + 1u < balls.x; picked++) {
    if (left < cones[picked].w) { break; }
    left -= cones[picked].w;
  }
  let cone = cones[picked];
  let z = 1.0 - u1 * cone.w;
  let ring = sqrt(max(0.0, 1.0 - z * z));
  let direction = around(cone.xyz, vec3f(ring * cos(2.0 * PI * u2), ring * sin(2.0 * PI * u2), z));
  var count = 0u;
  for (var i = 0u; i < balls.x; i++) { count += u32(i == picked || inCone(direction, cones[i])); }
  return Aimed(direction, 2.0 * PI * sum / f32(count));
}

// A surface as the path's kernel would have it for a ray that arrived along 'direction'
struct Shaded {
  ok: bool,
  surface: Surface,
  tangent: vec3f,
  bitangent: vec3f,
  ns: vec3f,
  ng: vec3f,
  wo: vec3f,
  bent: bool,
  link: bool,
  glass: vec4f,
  thin: bool,
  front: bool,
}

fn shadeFor(hit: Hit, direction: vec3f) -> Shaded {
  var out: Shaded;
  out.ok = false;
  let sp = surfaceAt(hit, direction);
  let ng = sp.ng;
  var ns = sp.ns;
  var glass = vec4f(0.0);
  var ior = 1.5;
  var thin = true;
  if (${has(FEATURE_TRANSMISSION)}) {
    glass = glassOf(sp);
    ior = tables[sp.material + 5u].x;
    thin = bitcast<u32>(tables[sp.material + 5u].y) != 0u;
  }
  if (${has(FEATURE_DISPERSION)} && lightWave > 0u) {
    let spread = tables[sp.material + 13u].w;
    if (spread > 0.0) { ior = max(ior + 2.0 * spread * WAVELENGTHS[lightWave - 1u].w, 1.0001); }
  }
  out.ng = ng;
  out.glass = glass;
  out.thin = thin;
  out.front = sp.front;
  out.link = causticLink(sp.material);
${SHADING('return out;')}
  out.ok = true;
  out.surface = surface;
  out.tangent = tangent;
  out.bitangent = bitangent;
  out.ns = ns;
  out.wo = wo;
  out.bent = bent;
  return out;
}

fn splat(pixel: u32, value: vec3f, noise: u32) {
  for (var c = 0u; c < 3u; c++) {
    let v = u32(min(value[c] * SPLAT_UNIT, 4.0e9) + f32(hash32(noise + c) >> 8u) / 16777216.0);
    let before = atomicAdd(&splats[pixel * 8u + c], v);
    if (before + v < before) { atomicAdd(&splats[pixel * 8u + 4u + c], 1u); }
  }
}

// A line from outside the scene going 'direction' through the disc a links' ball shows it, the ball picked by its
// area: where it starts (xyz), and the area over the number of the discs it passes through (w; 1 / sunDensity)
fn acrossBalls(direction: vec3f, pick: f32, u1: f32, u2: f32) -> vec4f {
  let balls = linkBalls();
  var area = 0.0;
  for (var i = 0u; i < balls.x; i++) { area += tables[balls.y + i].w * tables[balls.y + i].w; }
  var left = pick * area;
  var picked = 0u;
  for (; picked + 1u < balls.x; picked++) {
    let r = tables[balls.y + picked].w;
    if (left < r * r) { break; }
    left -= r * r;
  }
  let ball = tables[balls.y + picked];
  let r = ball.w * sqrt(u1);
  let on = ball.xyz + around(direction, vec3f(r * cos(2.0 * PI * u2), r * sin(2.0 * PI * u2), 0.0));
  var count = 0u;
  for (var i = 0u; i < balls.x; i++) {
    let off = on - tables[balls.y + i].xyz;
    let across = off - direction * dot(off, direction);
    count += u32(i == picked || dot(across, across) <= tables[balls.y + i].w * tables[balls.y + i].w);
  }
  return vec4f(on - direction * (tables[1].y * 1.0e5 + ball.w), PI * area / f32(count));
}

@compute @workgroup_size(${GROUP})
fn light(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.sliceCount) { return; }
  let nth = params.sliceStart + id.x;
  let round = params.firstRound + nth / aim.paths;
  let key = pixelKey(params.seed ^ 0x6c696768u, params.frame, nth % aim.paths);
  // What the path is made of is drawn from one sequence (random) for all the paths of all rounds, the path's number
  // in it its index: the paths of a round, and the rounds, fill the lamps and the directions evenly. By dimension:
  // the point on the lamp or the direction from a point (0, 1), the lamp (2), the ball (3; from an emitting
  // triangle 6), the direction from an emitting triangle (4, 5); then at each link a direction (+ 0, 1), the lobe
  // (+ 2), whether the path goes on (+ 3), a point on the lens (+ 4, 5), the wavelength (+ 6) and where the fog
  // scatters the path before it (+ 7; from there a direction + 0, 1). The numbers are
  // 32 bits: each block of rounds that fills them draws from a sequence of its own.
  let block = 0xffffffffu / aim.paths;
  let sequence = pixelKey(params.seed ^ 0x6c696768u, params.frame, NONE - round / block);
  let sample = round % block * aim.paths + nth % aim.paths;
  cutoffs = 0u;

  // A lamp: a light without a size, the environment map's picture where it is one (SKY_LAMP_PEAK), or where those
  // are covered an emitting triangle (a rectangle of light is two)
  let lightCount = tableWord(3u);
  let lights = tableWord(2u) >> 2u;
  let extent = tables[1].y * 1.0e5;
  let triangleShare = tables[1].x * (1.0 - tables[1].z);
  let trianglePower = select(0.0, PI * triangleShare, lightCount > 0u && ${has(FEATURE_CAUSTIC_LAMPS)});
  var pointPower = 0.0;
  if (${has(FEATURE_PUNCTUAL)}) {
    for (var i = 0u; i < tableWord(7u); i++) { pointPower += lampPower(lights + (lightCount + i) * ${LIGHT_WORDS / 4}u, extent); }
  }
  var sky = 0u;
  var skyPower = 0.0;
  if (${has(FEATURE_ENVIRONMENT)}) {
    sky = tableWord(15u);
    if (sky != 0u) { skyPower = tables[tableWord(19u) >> 2u].z; }
  }
  let total = trianglePower + pointPower + skyPower;
  if (!(total > 0.0)) { return; }
  let u = random(sequence, sample, 2u) * total;
  let u1 = random(sequence, sample, 0u);
  let u2 = random(sequence, sample, 1u);
  var origin: vec3f;
  var direction: vec3f;
  var beta: vec3f;
  // A point or spot light's range (0: none), whether the lamp is one, and whether it is a light without a size
  var range = 0.0;
  var point = false;
  var punctual = false;
  // The density with which the path is made (lampDensity; from a light without a size, punctualDensity times the
  // density of looking for the light from the first link)
  var density = 0.0;
  // The share of the lamp's light the photons carry (gatherSkyShare)
  var gather = 1.0;
  if (u < pointPower) {
    punctual = true;
    var left = u;
    var lb = 0u;
    var power = 0.0;
    for (var i = 0u; i < tableWord(7u); i++) {
      lb = lights + (lightCount + i) * ${LIGHT_WORDS / 4}u;
      power = lampPower(lb, extent);
      if (left < power) { break; }
      left -= power;
    }
    let axis = tables[lb + 1u];
    let cone = tables[lb + 2u];
    let color = tables[lb + 3u].xyz * (total / power);
    if (bitcast<u32>(cone.w) == 2u) {
      // The sun: from outside the scene, through the disc a links' ball shows it; one with a size from a direction in
      // its own disc (4, 5), its paths weighed by the density they are made with, as an emitting triangle's
      direction = axis.xyz;
      if (cone.x > 0.0) { direction = -sunPoint(-axis.xyz, cone.x, random(sequence, sample, 4u), random(sequence, sample, 5u)); }
      let line = acrossBalls(direction, random(sequence, sample, 3u), u1, u2);
      origin = line.xyz;
      beta = color * line.w;
      if (cone.x > 0.0) {
        beta *= 2.0 / (2.0 - cone.x);
        density = sizedSunDensity(lb, origin, direction);
        punctual = false;
      }
    } else {
      origin = tables[lb].xyz;
      let aimed = aimFrom(origin, random(sequence, sample, 3u), u1, u2);
      direction = aimed.direction;
      let cosine = dot(direction, axis.xyz);
      var share = aimed.solid;
      if (cone.y > cone.x) { share *= smoothstep(cone.x, cone.y, cosine); } else if (!(cosine > cone.x)) { share = 0.0; }
      beta = color * share;
      range = axis.w;
      point = true;
    }
  } else if (${has(FEATURE_ENVIRONMENT)} && u < pointPower + skyPower) {
    // The sky's picture: a direction by its table (4, 5), then as the sun
    let picked = skySample(sky, random(sequence, sample, 4u), random(sequence, sample, 5u));
    if (!(picked.w > 0.0)) { return; }
    direction = -fromSky(picked.xyz);
    let line = acrossBalls(direction, random(sequence, sample, 3u), u1, u2);
    origin = line.xyz;
    let chance = picked.w * skyPower / total;
    density = chance / line.w;
    beta = tables[2].xyz * skyRadiance(sky, picked.xyz) * (line.w / chance);
    gather = gatherSkyShare(picked.w);
  } else {
    let chance = (u - pointPower - skyPower) / trianglePower;
    var lo = 0u;
    var hi = lightCount - 1u;
    for (var halving = 0u; halving < 32u && lo < hi; halving++) {
      let mid = (lo + hi) >> 1u;
      if (chance < tables[lights + mid * ${LIGHT_WORDS / 4}u].w) { hi = mid; } else { lo = mid + 1u; }
    }
    let lb = lights + lo * ${LIGHT_WORDS / 4}u;
    let le1 = tables[lb + 1u].xyz;
    let le2 = tables[lb + 2u].xyz;
    let su = sqrt(u1);
    let material = bitcast<u32>(tables[lb + 3u].w) >> 2u;
    let radiance = lampAt(material, bitcast<u32>(tables[lb + 2u].w), su * (1.0 - u2), su * u2);
    let on = tables[lb].xyz + le1 * (su * (1.0 - u2)) + le2 * (su * u2);
    let aimed = aimFrom(on, random(sequence, sample, 6u), random(sequence, sample, 4u), random(sequence, sample, 5u));
    direction = aimed.direction;
    let n = normalize(cross(le1, le2));
    let cosine = dot(n, direction);
    density = lampDensity(on, direction, cosine, luminance(tables[lb + 3u].xyz));
    var sides = 1u;
    if (${has(FEATURE_SIDES)}) { sides = bitcast<u32>(tables[material + 5u].w); }
    if ((sides & select(2u, 1u, cosine > 0.0)) == 0u) { return; }
    origin = on + n * (sign(cosine) * tables[1].y);
    beta = radiance * (abs(cosine) * aimed.solid * triangleShare / luminance(tables[lb + 3u].xyz) * (total / trianglePower));
  }
  if (!(max(beta.x, max(beta.y, beta.z)) > 0.0)) { return; }

  var skipInstance = NONE;
  var skipTriangle = NONE;
  let film = 4.0 * length(params.camRight) * length(params.camUp);
  let start = origin;
  // Whether a ray of the path passed a surface with one side (sideAt): then the path is not in the picture
  var sided = false;
  // Whether the path has met only links so far
  var straight = true;
  // links: the surfaces passed so far
  for (var links = 0u; links < params.maxBounces; links++) {
    rayKey = hash32(key ^ hash32(round + (links + 1u) * 0x9e3779b9u)) & 0xfffffffcu;
    var hit = closest(origin, direction, INF, skipInstance, skipTriangle);
    if (${has(FEATURE_SIDES)}) { sided = sideAt < hit.t; }
    // Fog (FEATURE_FOG), as the path's kernel takes it: the path may scatter at 'meet' along the ray instead of meeting
    // what it hit. gone: how far along the ray the last pane crossed is; earlier: whether a surface with one side was
    // passed before that pane.
    var meet = INF;
    var gone = 0.0;
    var earlier = false;
    if (${has(FEATURE_FOG)}) {
      let f = tableWord(18u) >> 2u;
      let span = fogSpan(f, origin, direction);
      if (span.x < span.y) {
        let at = span.x - log(1.0 - random(sequence, sample, 15u + links * 8u)) / tables[f].w;
        if (at < span.y) { meet = at; }
      }
    }
    // Panes (FEATURE_PANES), as the path's kernel takes them: crossed as though they were not there, with the chance
    // each lets light through; one not crossed only reflects
    var pane = false;
    if (${has(FEATURE_PANES)}) {
      for (var crossed = 0u; crossed < 16u && hit.instance != NONE; crossed++) {
        if (${has(FEATURE_FOG)} && meet < gone + hit.t) { break; }
        let sp = surfaceAt(hit, direction);
        if (bitcast<u32>(tables[sp.material + 5u].y) != 2u) { break; }
        let cosine = abs(dot(direction, sp.ng));
        let chance = paneThrough(sp.material, vec3f(1.0), cosine).x;
        if (!(independent(hash32(key ^ hash32(hit.triangle + hit.instance * 0x9e3779b9u)), sample, links) < chance)) {
          beta /= 1.0 - chance;
          pane = true;
          break;
        }
        beta *= paneThrough(sp.material, sp.base, cosine) / chance;
        if (${has(FEATURE_FOG)}) {
          gone += hit.t;
          earlier = sided;
        }
        origin += direction * hit.t;
        hit = closest(origin, direction, INF, hit.instance, hit.triangle);
        if (${has(FEATURE_SIDES)}) { sided = sided || sideAt < hit.t; }
      }
    }
    if (${has(FEATURE_FOG)} && meet < gone + hit.t && !insideGlass(hit, direction)) {
      // A scattering in the fog: a rough surface that sends light every way alike (1 / 4π for each unit of solid
      // angle) and passes on the fog's colour. Not where a surface with one side was passed before it, and a lamp's
      // light that scatters before any link is the path's kernel's alone.
      if (${has(FEATURE_SIDES)} && (earlier || sideAt < meet - gone)) { break; }
      if (links == 0u) { break; }
      let f = tableWord(18u) >> 2u;
      let pos = origin + direction * (meet - gone);
      let before = max(beta.x, max(beta.y, beta.z));
      beta *= tables[f + 2u].xyz;
      let phase = 0.25 / PI;
      // Joined to the eye, as at a surface below: the light shafts
      var eye = params.camPos;
      var offset = vec3f(0.0);
      if (${has(FEATURE_LENS)}) {
        offset = lensPoint(random(sequence, sample, 12u + links * 8u), random(sequence, sample, 13u + links * 8u));
        eye += offset;
      }
      let toEye = eye - pos;
      let dist = length(toEye);
      let we = toEye / dist;
      let depth = -dot(toEye, params.camForward);
      if (depth > 0.0) {
        var across = -dot(toEye, params.camRight) / (dot(params.camRight, params.camRight) * depth);
        var down = dot(toEye, params.camUp) / (dot(params.camUp, params.camUp) * depth);
        if (${has(FEATURE_LENS)}) {
          across += dot(offset, params.camRight) / (dot(params.camRight, params.camRight) * params.focus);
          down -= dot(offset, params.camUp) / (dot(params.camUp, params.camUp) * params.focus);
        }
        let px = (across + 1.0) * 0.5;
        let py = (1.0 + down) * 0.5;
        if (px >= 0.0 && px < 1.0 && py >= 0.0 && py < 1.0) {
          rayKey += 1u;
          var open = false;
          var panes = vec3f(1.0);
          if (${has(FEATURE_PANES)}) {
            panes = through(pos, we, dist * (1.0 - 1e-4), NONE, NONE);
            open = any(panes > vec3f(0.0));
          } else {
            open = !occluded(pos, we, dist * (1.0 - 1e-4), NONE, NONE);
          }
          if (${has(FEATURE_SIDES)} && sideAt < dist * (1.0 - 1e-4)) { open = false; }
          if (open) {
            let cosEye = depth / dist;
            let weight = causticWeight(eyeBits(pos, phase), density);
            let value = beta * panes * (phase * weight * fogThrough(pos, we, dist) / (dist * dist * cosEye * cosEye * cosEye * film));
            let pixel = min(u32(py * f32(params.height)), params.height - 1u) * params.width + min(u32(px * f32(params.width)), params.width - 1u);
            if (finite(value)) { splat(pixel, value, rayKey ^ 0x51ed27u); }
          }
        }
      }
      straight = false;
      // It goes on with the chance its light is kept at, every way alike
      let dim = 8u + links * 8u;
      let keep = clamp(max(beta.x, max(beta.y, beta.z)) / before, 0.05, 1.0);
      if (!(random(sequence, sample, dim + 3u) < keep)) { break; }
      beta /= keep;
      let z = 1.0 - 2.0 * random(sequence, sample, dim);
      let r = sqrt(max(0.0, 1.0 - z * z));
      let phi = 2.0 * PI * random(sequence, sample, dim + 1u);
      origin = pos;
      direction = vec3f(r * cos(phi), r * sin(phi), z);
      skipInstance = NONE;
      skipTriangle = NONE;
      continue;
    }
    if (hit.instance == NONE || sided) { break; }
    if (${has(FEATURE_DISPERSION)} && lightWave == 0u && tables[materialAt(instanceAt(hit.instance), hit.triangle) + 13u].w > 0.0) {
      // Glass that bends colours apart: from here on the path carries one wavelength, picked as the path's kernel
      // picks it, and its weight
      lightWave = 1u + min(u32(random(sequence, sample, 14u + links * 8u) * ${WAVELENGTHS.length}.0), ${WAVELENGTHS.length - 1}u);
      beta *= WAVELENGTHS[lightWave - 1u].xyz;
    }
    let pos = origin + direction * hit.t;
    let toLight = -direction;
    let a = shadeFor(hit, direction);
    if (a.glass.w > 0.0 && !a.thin && !a.front) { beta *= exp(-a.glass.xyz * hit.t); }
    let cosIn = max(abs(dot(toLight, a.ng)), 1e-4);
    if (links == 0u && point) {
      // As punctualAt has a point's light: none past its range, and no brighter than at 10 cm
      let far = distance(start, pos);
      if (range > 0.0) {
        let fade = clamp(1.0 - pow(far / range, 4.0), 0.0, 1.0);
        beta *= fade * fade;
      }
      beta *= min(1.0, far * far / 0.01);
    }
    if (links >= 1u && !a.link) {
      // Joined to the eye: the pixel the point shows in, and what the path's kernel would make of this light there.
      // With a lens, to a point of it: the pixel is where the ray from there through the point meets the plane kept
      // sharp, as the pinhole sees that place.
      var eye = params.camPos;
      var offset = vec3f(0.0);
      if (${has(FEATURE_LENS)}) {
        offset = lensPoint(random(sequence, sample, 12u + links * 8u), random(sequence, sample, 13u + links * 8u));
        eye += offset;
      }
      let toEye = eye - pos;
      let dist = length(toEye);
      let we = toEye / dist;
      let depth = -dot(toEye, params.camForward);
      if (depth > 0.0) {
        var across = -dot(toEye, params.camRight) / (dot(params.camRight, params.camRight) * depth);
        var down = dot(toEye, params.camUp) / (dot(params.camUp, params.camUp) * depth);
        if (${has(FEATURE_LENS)}) {
          across += dot(offset, params.camRight) / (dot(params.camRight, params.camRight) * params.focus);
          down -= dot(offset, params.camUp) / (dot(params.camUp, params.camUp) * params.focus);
        }
        let px = (across + 1.0) * 0.5;
        let py = (1.0 + down) * 0.5;
        if (px >= 0.0 && px < 1.0 && py >= 0.0 && py < 1.0) {
          let c = shadeFor(hit, -we);
          if (c.ok) {
            let bsdf = scatter(c.surface, c.tangent, c.bitangent, c.ns, c.ng, c.bent, c.wo, toLight);
            rayKey += 1u;
            var open = false;
            var panes = vec3f(1.0);
            if (bsdf.pdf > 0.0) {
              if (${has(FEATURE_PANES)}) {
                panes = through(pos, we, dist * (1.0 - 1e-4), hit.instance, hit.triangle);
                open = any(panes > vec3f(0.0));
              } else {
                open = !occluded(pos, we, dist * (1.0 - 1e-4), hit.instance, hit.triangle);
              }
            }
            // The way to the eye passed a surface with one side: as a ray of the path that did
            if (${has(FEATURE_SIDES)} && sideAt < dist * (1.0 - 1e-4)) { open = false; }
            if (open) {
              let cosEye = depth / dist;
              let weight = causticWeight(eyeBits(pos, bsdf.pdf), density);
              var value = beta * bsdf.value * (abs(dot(we, c.ng)) * weight / (cosIn * dist * dist * cosEye * cosEye * cosEye * film));
              if (${has(FEATURE_PANES)}) { value *= panes; }
              if (${has(FEATURE_FOG)}) { value *= fogThrough(pos, we, dist); }
              let pixel = min(u32(py * f32(params.height)), params.height - 1u) * params.width + min(u32(px * f32(params.width)), params.width - 1u);
              if (finite(value)) { splat(pixel, value, rayKey ^ 0x51ed27u); }
            }
          }
        }
      }
    }
    if (!a.link) {
      // The first rough surface after links: the photon is left here for the paths that see it through links
      if (straight && links >= 1u && a.ok) { leavePhoton(nth, pos, toLight, a.ng, beta * gather, links); }
      straight = false;
    }
    // A lamp's light that meets a rough surface first is the path's kernel's alone
    if (!a.ok || (links == 0u && !a.link)) { break; }
    let dim = 8u + links * 8u;
    let wiLocal = sampleBsdf(a.surface, a.wo, random(sequence, sample, dim + 2u), random(sequence, sample, dim), random(sequence, sample, dim + 1u));
    if (wiLocal.z == 0.0 || (${has(FEATURE_PANES)} && pane && wiLocal.z < 0.0)) { break; }
    var wi = a.tangent * wiLocal.x + a.bitangent * wiLocal.y + a.ns * wiLocal.z;
    let above = dot(wi, a.ng);
    if (!(above * wiLocal.z > 0.0)) {
      if (!(a.bent && above != 0.0)) { break; }
      wi -= a.ng * (2.0 * above);
    }
    let sampled = scatter(a.surface, a.tangent, a.bitangent, a.ns, a.ng, a.bent, a.wo, wi);
    if (!(sampled.pdf > 0.0)) { break; }
    // What the path's kernel makes of light from toLight for a ray that arrived against wi: its own surface there
    let b = shadeFor(hit, -wi);
    if (!b.ok) { break; }
    let back = scatter(b.surface, b.tangent, b.bitangent, b.ns, b.ng, b.bent, b.wo, toLight);
    // From a light without a size: what the path's kernel's density of looking for it from this first link is
    // weighed against (punctualDensity)
    if (links == 0u && punctual) { density = back.pdf * select(sunDensity(pos, direction), aimDensity(start, direction) / dot(pos - start, pos - start), point); }
    let before = max(beta.x, max(beta.y, beta.z));
    beta *= back.value * (abs(dot(wi, b.ng)) / (cosIn * sampled.pdf));
    // Past the first link a path goes on with the chance its light is kept at
    if (links >= 1u) {
      let keep = clamp(max(beta.x, max(beta.y, beta.z)) / before, 0.05, 1.0);
      if (!(random(sequence, sample, dim + 3u) < keep)) { break; }
      beta /= keep;
    }
    origin = pos;
    direction = wi;
    skipInstance = hit.instance;
    skipTriangle = hit.triangle;
  }
  if (cutoffs > 0u) { atomicAdd(&state.cutoff, cutoffs); }
}
`;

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
