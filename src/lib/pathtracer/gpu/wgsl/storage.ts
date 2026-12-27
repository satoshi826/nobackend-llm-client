// What every module of the shader starts with: the uniform block, the buffers of the scene and of the paths, and
// what the functions pass each other behind their arguments
import { NODE_FIELDS } from '../../bvh.ts';
import { members, offsets } from '../../layout.ts';
import { CAUSTIC_BALLS } from '../../prepare.ts';
import { declared, SCENE_GROUP } from './bindings.ts';

/**
 * The side, in pixels, of the square blocks the kernels keep their paths by, and the threads of a group: one
 * block. 64 is a whole number of the units every GPU runs threads in (16, 32 or 64 at a time); a GPU that runs
 * 128 at a time may do better with another size, so the two numbers are here and nowhere else.
 */
export const BLOCK = 8;
export const GROUP = BLOCK * BLOCK;
/** Bytes of a path's state */
export const PATH_BYTES = 64;

/** The most groups of threads a render keeps paths for (the pool of paths: this many times GROUP at most) */
export const MAX_GROUPS = 16384;
/** The counters at the start of the paths' buffer: their fields, each with its type in the shader */
const COUNTER_FIELDS = {
  // Groups that hold a block with samples still to do, counted by plan in each pass
  busy: 'atomic<u32>',
  // Paths with a way to a light to follow in this dispatch
  queued: 'atomic<u32>',
  // Samples left out because they were not finite
  dropped: 'atomic<u32>',
  // Rays given up after MAX_STEPS nodes
  cutoff: 'atomic<u32>',
  // Of the step (every block once, to params.samples): the blocks handed out, the passes done, and how many passes
  // at its end found no group with work
  next: 'atomic<u32>', passes: 'u32', idle: 'u32',
  // Where a step's paths are kept in a line (params.lined): the slots in the line the pass goes along, and in the
  // one the next pass will
  line: 'atomic<u32>', lineNext: 'atomic<u32>'
} as const;
/** The word each counter is at */
export const COUNTERS = offsets(COUNTER_FIELDS);
/** The word the balls' counts start at, behind the counters (PathBuffer.aims) */
export const AIMS_WORD = COUNTERS.lineNext + 1;
/**
 * Bytes of the counters; of what lasts from one step to the next (the groups' blocks too); and of all that is before
 * the paths (a step's two lines too)
 */
export const COUNTER_BYTES = 36 + 2 * CAUSTIC_BALLS * 4;
export const KEPT_HEADER_BYTES = COUNTER_BYTES + MAX_GROUPS * 4;
export const PATH_HEADER_BYTES = Math.ceil((KEPT_HEADER_BYTES + 2 * MAX_GROUPS * GROUP * 4) / 16) * 16;
/** A step's own among the counters, where they start (in bytes) and how many: the blocks handed out, its passes, and the idle ones at its end */
export const STEP_OFFSET = COUNTERS.next * 4;
export const STEP_WORDS = COUNTERS.lineNext + 1 - COUNTERS.next;

/** The uniform block: its fields, each with its type in the shader */
const PARAMS_FIELDS = {
  camPos: 'vec3f', width: 'u32',
  camRight: 'vec3f', height: 'u32',
  camUp: 'vec3f', samples: 'u32',
  camForward: 'vec3f', maxBounces: 'u32',
  rrStart: 'u32', seed: 'u32', frame: 'u32',
  // How many rows of the wavelengths' table away a photon's wavelength may be from that of the path that gathers it
  // (FEATURE_CAUSTICS)
  span: 'u32',
  // The light's kernel's: the first round of its stretch (LIGHT). Where the triangles' attributes start in the
  // tables' buffer, in vec4s
  firstRound: 'u32', attributes: 'u32',
  // What this dispatch advances: slots of the pool of paths (KERNEL), pixels (GUIDES), paths of the stretch (LIGHT)
  sliceStart: 'u32', sliceCount: 'u32',
  // The lens' radius and the distance of the plane it keeps sharp (RENDER.lens)
  lens: 'f32', focus: 'f32',
  // The paths the light's kernel sends for each pixel and sample (FEATURE_CAUSTICS)
  lightPaths: 'f32',
  // The photons of the sample's stretch of rounds (FEATURE_CAUSTICS): the radius they are gathered in, and what a
  // photon's light is worth there, 1 / (π radius² × the stretch's paths)
  radius: 'f32', gatherScale: 'f32',
  // Whether every path is the eye's alone from the camera on (FEATURE_CAUSTICS): the light's kernel has no share of
  // what such a path finds, and it gathers no photons
  alone: 'u32',
  // Whether the step keeps its paths in a line (Pool.step): 1 or 0
  lined: 'u32',
  // Whether the camera may be within a solid (FEATURE_WITHIN): then each path looks for the one it starts in
  submerged: 'u32',
  // How many times its share of the directions each of the links' balls is aimed at, the first four and the rest,
  // and whether what the picture gets through each is still counted (FEATURE_AIMS)
  shares: 'vec4f', sharesRest: 'vec4f',
  learns: 'u32'
} as const;
/** The word each field of the uniform block starts at */
export const PARAMS = offsets(PARAMS_FIELDS);
/** Bytes of the uniform block */
export const PARAMS_BYTES = 176;

// A feature a scene may not use stands behind this test. FEATURES is set when the pipeline is made, so what the test
// guards is not in the compiled shader of a scene without the feature: unused code was measured to cost up to 3%.
// FEATURES comes from the scene alone (prepare.ts), so one scene always has one shader and the same bits. A feature's
// code runs only for a material that uses it, but the compiler rounds the rest differently once it is there: built
// with more features a scene's image differs in the last bits (measure.ts determinism says by how much).
export const has = (feature: number): string => `(FEATURES & ${feature}u) != 0u`;

/**
 * The bits of RENDER: what a render adds to its scene's features. lens: the camera has one (Camera.lensRadius).
 * cache: the render keeps the light that leaves rough surfaces, cell by cell of space, and a path that has scattered
 * widely ends at such a surface with the cell's light (RenderOptions.cache). live: its cells go on from render to
 * render. whole: the eye's paths keep all colours through glass that bends them apart (RenderOptions.dispersion).
 * twice: a sample whose path meets a pane first is two paths, one each way (RenderOptions.panes).
 */
export const RENDER = { lens: 1, cache: 2, live: 4, whole: 8, twice: 16 } as const;
/** The test of one. RENDER is set when the pipeline is made, as FEATURES is */
export const renders = (bit: number): string => `(RENDER & ${bit}u) != 0u`;

/** The bits of COMPARING: what only a comparison asks for (RenderOptions.surface and sampler) */
export const COMPARING = { mitsuba: 1, independent: 2 } as const;
// The tests of those. COMPARING is set when the pipeline is made, as FEATURES is: read from the uniform block at each
// of their twenty places instead, the two cost 1.6% of a sample's time (six scenes).
export const MITSUBA = `((COMPARING & ${COMPARING.mitsuba}u) != 0u)`;
export const INDEPENDENT = `((COMPARING & ${COMPARING.independent}u) != 0u)`;

// The tables, the triangles and their attributes are arrays of vec4f. The text that reads a field of a record there
// is made from where the record starts (an expression of the shader, in vec4s; '' for the tables' own start) and the
// word the field starts at (layout.ts), so the shader names the field and the number is in layout.ts alone.

/** `base + offset` as the shader has it: the base alone where the offset is 0 */
export const plus = (base: string, offset: number): string => (offset === 0 ? base : `${base} + ${offset}u`);
/** The read of `count` floats from a word on: components of the word's vec4, or all of it */
const read =
  (count: number) =>
  (base: string, word: number, buffer = 'tables'): string => {
    const first = word & 3;
    if (first + count > 4) throw new Error(`${count} floats from word ${word} on are not in one vec4`);
    return `${buffer}[${base === '' ? word >> 2 : plus(base, word >> 2)}]${count === 4 ? '' : `.${'xyzw'.slice(first, first + count)}`}`;
  };
export const f32 = read(1);
export const vec2f = read(2);
export const vec3f = read(3);
export const vec4f = read(4);
/** The read of a field that is an integer */
export const u32 = (base: string, word: number, buffer?: string): string => `bitcast<u32>(${f32(base, word, buffer)})`;

/** The share in a path's status of a path whose kernel has all of what it finds (above GATHERING, photons.ts) */
const ALONE = 32767;
/**
 * The share of such a path that the fog has scattered (above what eyeBits gives): a small lamp it finds through
 * links may count as wider than it is (glintBeam, caustics.ts)
 */
export const FOGGED = 32764;

export const STORAGE = /* wgsl */ `
// The FEATURE_ bits (prepare.ts) the shader is built with, and what the render adds to them (the RENDER bits)
override FEATURES: u32 = 0u;
override RENDER: u32 = 0u;
// What a comparison has in place of the renderer's own (the COMPARING bits)
override COMPARING: u32 = 0u;

struct Params {
  ${members(PARAMS_FIELDS)},
}

struct Node { ${members(NODE_FIELDS)} }

// A way from the end of a path's segment to a light, and what it brings where nothing is in the way. key: the
// ray's own number for what is drawn by chance along it; 0, there is no such way
struct Shadow {
  wi: vec3f,
  dist: f32,
  brings: vec3f,
  key: u32,
}

// One path for each slot of the pool.
// status: 0, the next sample of the slot's pixel has not started (and the camera's ray, until it meets something).
// Else, in one word:
//   bits 0 to 6    the surfaces the path has scattered at (scatterings; at most MAX_BOUNCES)
//   bits 7 to 14   the wavelength it carries (waveOf: its row of WAVELENGTHS + 1; 0, all colours; FEATURE_DISPERSION)
//   bit 15         whether it has only gone through glass since the camera (seesBackground; FEATURE_BACKGROUND)
//   bits 16 to 30  where the light's kernel works too (shareOf; FEATURE_CAUSTICS): the density with which the path saw
//                  its first surface and left it (eyeBits), which the two kernels share a path by; or GATHERING,
//                  GATHERED (photons.ts); or ALONE, what the path finds from here on is the path's kernel's alone;
//                  or FOGGED, the same of a path the fog has scattered
//   bit 31         whether the surface the path is leaving is a link (leftLink)
// instance, triangle: the triangle the path is leaving (NONE: none; PANE). With FEATURE_WITHIN the instance has 24
// bits (leaving), and above them is the solid the path is within (media.ts within).
// lastPdf: the density with which the direction was picked, which a lamp's light found along it is weighed against.
// Below 0 nothing is weighed against it: -1 a camera's ray, -2 - n after n scatterings in a row inside a solid.
struct Path {
  origin: vec3f, status: u32,
  direction: vec3f, lastPdf: f32,
  throughput: vec3f, instance: u32,
  radiance: vec3f, triangle: u32,
}
const ALONE = ${ALONE}u;
const FOGGED = ${FOGGED}u;
fn scatterings(status: u32) -> u32 { return status & 0x7fu; }
fn waveOf(status: u32) -> u32 { return (status >> 7u) & 0xffu; }
fn seesBackground(status: u32) -> bool { return (status & 0x8000u) != 0u; }
fn shareOf(status: u32) -> u32 { return (status >> 16u) & 0x7fffu; }
fn leftLink(status: u32) -> bool { return (status >> 31u) != 0u; }
fn pathStatus(scatterings: u32, wave: u32, seesBackground: bool, share: u32, leftLink: bool) -> u32 {
  return scatterings | (wave << 7u) | (u32(seesBackground) << 15u) | (share << 16u) | (u32(leftLink) << 31u);
}
// The status of a path with another share, of one that has only gone through glass since the camera, and of one
// that carries a wavelength from here on
fn sharing(status: u32, share: u32) -> u32 { return (status & 0x8000ffffu) | (share << 16u); }
fn seeingBackground(status: u32) -> u32 { return status | 0x8000u; }
fn carrying(status: u32, wave: u32) -> u32 { return status | (wave << 7u); }

// The pool of paths: a fixed number of slots, a group of ${GROUP} for each group of threads. A group works on one
// block of ${BLOCK}×${BLOCK} pixels until all of them have their samples, then takes the next block (plan): the
// memory does not grow with the image.
struct PathBuffer {
  ${members(COUNTER_FIELDS)},
  // For each of the links' balls (FEATURE_AIMS; AIMS): what the paths aimed at it brought the picture, then how many
  // of the first round were
  aims: array<atomic<u32>, ${2 * CAUSTIC_BALLS}>,
  // The block each group holds, plus one (0: none)
  blocks: array<u32, ${MAX_GROUPS}>,
  // The slots with work in a pass, in two lines of ${MAX_GROUPS * GROUP} that the passes use in turn (params.lined)
  lines: array<u32, ${2 * MAX_GROUPS * GROUP}>,
  paths: array<Path>,
}

${declared(SCENE_GROUP, 'params')}
${declared(SCENE_GROUP, 'nodes')}
${declared(SCENE_GROUP, 'triangles')}
${declared(SCENE_GROUP, 'tables')}
${declared(SCENE_GROUP, 'state')}
${declared(SCENE_GROUP, 'accum')}
${declared(SCENE_GROUP, 'textures')}

const NONE = 0xffffffffu;
const INF = 3.0e38;
const PI = 3.14159265358979;
// A path's instance after it crossed a pane (FEATURE_PANES): its triangle then holds how far along its ray the pane is
const PANE = 0xfffffffeu;

var<private> steps: u32;
var<private> cutoffs: u32;
// What tells a ray's random numbers from another's, for surfaces that are there for a share of the rays
var<private> rayKey: u32;
// Whether a ray meets those surfaces every time: the guides weigh them by their share themselves
var<private> allThere: bool;
// Panes (FEATURE_PANES): how far along the ray a hit must be at least (a path that crossed one goes on beyond it),
// and, on a way to a light, whether a pane lets the way go on, and what the panes passed let through
var<private> rayStart: f32;
var<private> passPanes: bool;
var<private> passed: vec3f;
// The light's kernel: the row of WAVELENGTHS + 1 its path carries since it met glass that bends colours apart (0: all
// colours; FEATURE_DISPERSION), by which the light's kernel bends it (surfaceMet)
var<private> lightWave: u32;
// Surfaces with one side (FEATURE_SIDES) are not there for a ray that meets them from the other, and a ray back the
// same way meets that side: the picture is what the path's kernel sees, so a path of the light's kernel that passed
// one is not in it, and one of the path's kernel is its own alone (FEATURE_CAUSTICS). sideAt: how far along the last
// walk through the trees the nearest such surface lies (INF: none). lampOwns: the path's kernel's shares of the light
// its two ways to a light bring (lit), where a way that passes such a surface brings all of it.
var<private> sideAt: f32;
// Whether the ray meets the hit the walk through the trees has kept from the front (SAME_PLACE)
var<private> hitFront: bool;
var<private> lampOwns: vec2f;
`;
