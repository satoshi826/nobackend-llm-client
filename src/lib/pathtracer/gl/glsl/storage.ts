// What every module of the WebGL2 shader starts with (GLSL ES 3.00): the scene's buffers as textures, the
// parameters of a render, and what the functions pass each other behind their arguments. The modules beside this
// one hold the WebGPU shader's functions (gpu/wgsl, module for module, name for name) in GLSL: a change to one is
// made to the other.
//
// A fragment shader has no storage buffers, so each of the scene's buffers (prepare.ts) is a texture of 32-bit
// integers, four words a texel, DATA_WIDTH texels a row, read with texelFetch: W gives a texel's four integers, F
// the same bits as floats. An integer is read as an integer, never as a float turned back (a GPU may change the
// bits of a float that is no number or very small).
import { FEATURE_AIMS, FEATURE_CAUSTICS, FEATURE_CAUSTIC_LAMPS, FEATURE_DISPERSION } from '../../prepare.ts';

/** The texels in a row of a texture that holds one of the scene's buffers (a power of two: any device has rows this long) */
export const DATA_WIDTH = 2048;

/**
 * What of a scene this renderer leaves out (the FEATURE_ bits): the light's own paths (what mirrors and glass throw
 * is found by the eye's paths alone, so a small lamp's is noise or missing), and the colours glass bends apart
 * (it bends them all by its middle index)
 */
export const LEFT_OUT = FEATURE_CAUSTICS | FEATURE_CAUSTIC_LAMPS | FEATURE_AIMS | FEATURE_DISPERSION;

// A feature a scene may not use stands behind this test. FEATURES is a constant of the shader built for the scene,
// so what the test guards costs a scene without the feature nothing but the time to compile it.
export const has = (feature: number): string => `((FEATURES & ${feature >>> 0}u) != 0u)`;

/**
 * The bits of RENDER: what a render adds to its scene's features. lens: the camera has one (Camera.lensRadius).
 * clear: this renderer's own, in place of the light that clear things gather (the paths from the lights, which it
 * leaves out). The way from a surface to a sun, a point or a spot light goes straight on through smooth glass and
 * the like, and what arrives is what their surfaces let through and their insides leave: a lighter shadow in their
 * colour. A sun's disc that a path finds through such a thing after a rough surface is then not counted again.
 */
export const RENDER = { lens: 1, clear: 2 } as const;
export const renders = (bit: number): string => `((RENDER & ${bit}u) != 0u)`;

/** The samples' numbers are independent ones, not the Sobol sequence's (GlOptions.sampler) */
export const INDEPENDENT = 'INDEPENDENT';
/** Mitsuba's surface, to compare with it: this renderer has its own only */
export const MITSUBA = 'false';

/** The texture a buffer is read from, by the name the WebGPU shader has for the buffer */
const TEXTURE_OF: Record<string, string> = { tables: 'uTables', triangles: 'uTriangles', attributes: 'uAttributes', nodes: 'uNodes' };

/** `base + offset` as the shader has it: the base alone where the offset is 0 */
export const plus = (base: string, offset: number): string => (offset === 0 ? base : `${base} + ${offset}u`);

/** The read of `count` numbers from a word on: components of the word's texel, or all of it */
const read =
  (macro: 'F' | 'W', count: number) =>
  (base: string, word: number, buffer = 'tables'): string => {
    const first = word & 3;
    if (first + count > 4) throw new Error(`${count} numbers from word ${word} on are not in one texel`);
    const texture = TEXTURE_OF[buffer];
    if (!texture) throw new Error(`No buffer "${buffer}"`);
    return `${macro}(${texture}, ${base === '' ? `${word >> 2}u` : plus(base, word >> 2)})${count === 4 ? '' : `.${'xyzw'.slice(first, first + count)}`}`;
  };
// A field of a record, from where the record starts (an expression of the shader, in texels; '' for the buffer's
// own start) and the word the field starts at (layout.ts): floats
export const f32 = read('F', 1);
export const vec2f = read('F', 2);
export const vec3f = read('F', 3);
export const vec4f = read('F', 4);
// ... and integers
export const u32 = read('W', 1);
export const vec2u = read('W', 2);
export const vec4u = read('W', 4);

/** The first lines of every shader */
export const HEAD = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp sampler2D;
precision highp sampler2DArray;
`;

/** The declarations: with the scene's features, what the render adds, and whether the samples' numbers are independent */
export const storage = (features: number, render: number, independent: boolean): string => /* glsl */ `
// The FEATURE_ bits (prepare.ts) the shader is built with, and what the render adds to them (the RENDER bits)
const uint FEATURES = ${(features & ~LEFT_OUT) >>> 0}u;
const uint RENDER = ${render}u;
const bool INDEPENDENT = ${independent};

struct Params {
  vec3 camPos;
  vec3 camRight;
  vec3 camUp;
  vec3 camForward;
  uint width;
  uint height;
  uint maxBounces;
  uint rrStart;
  uint seed;
  uint frame;
  // The number of the first sample this draw takes, and how many it takes
  uint first;
  uint count;
  // The lens' radius and the distance of the plane it keeps sharp (RENDER.lens)
  float lens;
  float focus;
  // Whether the camera may be within a solid (FEATURE_WITHIN): then each path looks for the one it starts in
  uint submerged;
  // With RENDER.clear: the most light a path brings that came upon it by itself after a rough surface (0: any)
  float most;
};
uniform Params params;

uniform usampler2D uNodes;
uniform usampler2D uTriangles;
uniform usampler2D uAttributes;
uniform usampler2D uTables;
// The textures' pixels, a layer each
uniform sampler2DArray uPixels;
// How many times the sides of the textures' pixels were halved for this device (gl/scene.ts): a texture's record has its size before
uniform int uShrink;

ivec2 texelAt(uint texel) { return ivec2(int(texel & ${DATA_WIDTH - 1}u), int(texel >> ${Math.log2(DATA_WIDTH)}u)); }
#define W(from, texel) texelFetch(from, texelAt(texel), 0)
#define F(from, texel) uintBitsToFloat(texelFetch(from, texelAt(texel), 0))

// A way from the end of a path's segment to a light, and what it brings where nothing is in the way. key: the
// ray's own number for what is drawn by chance along it; 0, there is no such way
struct Shadow {
  vec3 wi;
  float dist;
  vec3 brings;
  uint key;
};

// A path. status: in one word,
//   bits 0 to 6    the surfaces the path has scattered at (scatterings)
//   bit 15         whether it has only gone through glass since the camera (seesBackground; FEATURE_BACKGROUND)
//   bits 16, 17    with RENDER.clear: whether it has scattered at a rough surface or in a medium (ROUGH), and
//                  whether it left the last surface through it, a clear one (THROUGH)
// instance, triangle: the triangle the path is leaving (NONE: none; PANE: the triangle then holds, as a float's
// bits, how far along its ray the pane it crossed is). With FEATURE_WITHIN the instance has 24 bits (leaving), and above them is the solid the path
// is within (media.ts within).
// lastPdf: the density with which the direction was picked, which a lamp's light found along it is weighed against.
// Below 0 nothing is weighed against it: -1 a camera's ray, -2 - n after n scatterings in a row inside a solid.
struct Path {
  vec3 origin;
  uint status;
  vec3 direction;
  float lastPdf;
  vec3 throughput;
  uint instance;
  vec3 radiance;
  uint triangle;
};
uint scatterings(uint status) { return status & 0x7fu; }
bool seesBackground(uint status) { return (status & 0x8000u) != 0u; }
uint pathStatus(uint scatterings, bool seesBackground) { return scatterings | (uint(seesBackground) << 15u); }
uint seeingBackground(uint status) { return status | 0x8000u; }
const uint ROUGH = 0x10000u;
const uint THROUGH = 0x20000u;

const uint NONE = 0xffffffffu;
const float INF = 3.0e38;
const float PI = 3.14159265358979;
// A path's instance after it crossed a pane (FEATURE_PANES)
const uint PANE = 0xfffffffeu;

// The nodes a ray has looked at, and the rays given up after MAX_STEPS of them
uint steps;
uint cutoffs;
// What tells a ray's random numbers from another's, for surfaces that are there for a share of the rays
uint rayKey;
// Whether a ray meets those surfaces every time
bool allThere;
// Panes (FEATURE_PANES): how far along the ray a hit must be at least (a path that crossed one goes on beyond it),
// and, on a way to a light, whether a pane lets the way go on, and what the panes passed let through
float rayStart;
bool passPanes;
vec3 passed;
// RENDER.clear: whether a way to a light goes on through clear things, and the sum over those of what their
// insides take for each unit of length times the way's length inside (a surface it leaves by counts its distance,
// one it enters by takes it off)
bool passClear;
vec3 passedDepth;
// Whether the ray meets the hit the walk through the trees has kept from the front (SAME_PLACE)
bool hitFront;
`;
