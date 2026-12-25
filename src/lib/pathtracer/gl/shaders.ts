// The WebGL2 renderer's shaders (GLSL ES 3.00). A fragment shader has no storage buffers and no compute stage, so:
//   - the scene's buffers (prepare.ts) are textures of 32-bit integers, four words a texel, DATA_WIDTH texels a row,
//     read with texelFetch; a float is the same bits (uintBitsToFloat). Records are read by the names of layout.ts;
//   - a path is followed from the camera to its end within one fragment (PATH), and what it gives is added to the
//     sums the frames before left (three targets: the light, the first surface's colour, its normal and reach);
//   - the noise is taken out by a filter over the pixels around (MOMENTS, FILTER), which a fragment shader can do.
// The steps are those of the CPU reference (cpu/trace.ts, cpu/render.ts, cpu/bsdf.ts), which the renders are held
// against (scripts/pathtracer/webgl2/check.ts).
import { ALBEDO_SIZE } from '../albedo.ts';
import { MAX_DEPTH, NODE, NODE_WORDS } from '../bvh.ts';
import { ATTRIBUTE_WORDS, EMITTER, EXTRA_WORDS, INSTANCE, INSTANCE_WORDS, LIGHT_WORDS, MATERIAL, MATERIAL_WORDS, TEXTURE, TEXTURE_WORDS, TRIANGLE, TRIANGLE_WORDS } from '../layout.ts';
import { LEAST_ALPHA, ON_PLANE, ON_PLANE_NEAR, SMOOTH_TAIL } from '../prepare.ts';
import * as rng from '../rng.ts';

/** The texels in a row of a texture that holds one of the scene's buffers (a power of two: any device has rows this long) */
export const DATA_WIDTH = 2048;
const SHIFT = Math.log2(DATA_WIDTH);

/** The texel a field's word is in, counted from its record's first texel, and which of the texel's four it is */
const texel = (word: number): string => `${word >> 2}u`;
const part = (word: number): string => 'xyzw'.charAt(word & 3);
/** A float as GLSL writes it */
const float = (value: number): string => (Number.isInteger(value) ? `${value}.0` : `${value}`);

// What the reads below take for granted of the layouts
if (NODE_WORDS !== 8 || NODE.lo !== 0 || NODE.link !== 3 || NODE.hi !== 4 || NODE.count !== 7) throw new Error("The shader reads a node as two texels: its lower corner and link, its upper corner and count");
if (TRIANGLE_WORDS !== 12 || ATTRIBUTE_WORDS !== 16 || EXTRA_WORDS !== 20) throw new Error('The shader reads a triangle as three texels, its attributes as four and its extras as five');

const HEAD = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp sampler2D;
precision highp sampler2DArray;
`;

/** A triangle that covers the target */
export const CORNER = /* glsl */ `${HEAD}
void main() {
  gl_Position = vec4(float((gl_VertexID << 1) & 2) * 2.0 - 1.0, float(gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0);
}
`;

const RANDOM = /* glsl */ `
// ---- random numbers (rng.ts)

uint hash32(uint value) {
  uint x = value;
  x ^= x >> 16u;
  x *= 0x21f0aaadu;
  x ^= x >> 15u;
  x *= 0x735a2d97u;
  x ^= x >> 15u;
  return x;
}

uint pixelKey(uint seed, uint frame, uint pixel) {
  uint h = hash32(seed + 0x9e3779b9u);
  h = hash32(h ^ frame);
  return hash32(h ^ pixel);
}

float independent(uint key, uint index, uint dimension) {
  uint h = hash32(key ^ ((index + 1u) * 0x9e3779b9u));
  return float(hash32(h ^ ((dimension + 1u) * 0x85ebca6bu)) >> 8u) * (1.0 / 16777216.0);
}

#ifdef SOBOL
const uint SOBOL_DIRECTIONS[128] = uint[128](${Array.from(rng.SOBOL_DIRECTIONS, (v) => `${v}u`).join(', ')});

uint reverseBits(uint value) {
  uint x = value;
  x = ((x >> 1u) & 0x55555555u) | ((x & 0x55555555u) << 1u);
  x = ((x >> 2u) & 0x33333333u) | ((x & 0x33333333u) << 2u);
  x = ((x >> 4u) & 0x0f0f0f0fu) | ((x & 0x0f0f0f0fu) << 4u);
  x = ((x >> 8u) & 0x00ff00ffu) | ((x & 0x00ff00ffu) << 8u);
  return (x >> 16u) | (x << 16u);
}

uint scramble(uint value, uint seed) {
  uint x = reverseBits(value) + seed;
  x ^= x * 0x6c50b47cu;
  x ^= x * 0xb82f1e52u;
  x ^= x * 0xc7afe638u;
  x ^= x * 0x8d22f6e6u;
  return reverseBits(x);
}

float random(uint key, uint index, uint dimension) {
  uint scrambled = scramble(index, hash32(key ^ (((dimension >> 2u) + 1u) * 0x9e3779b9u)));
  uint directions = (dimension & 3u) * 32u;
  uint x = 0u;
  for (uint bit = 0u; bit < 32u; bit++) {
    if (((scrambled >> bit) & 1u) != 0u) x ^= SOBOL_DIRECTIONS[directions + bit];
  }
  return float(scramble(x, hash32(key ^ ((dimension + 1u) * 0x85ebca6bu))) >> 8u) * (1.0 / 16777216.0);
}
#else
float random(uint key, uint index, uint dimension) { return independent(key, index, dimension); }
#endif
`;

const SCENE = /* glsl */ `
// ---- the scene's buffers (prepare.ts), four words a texel

uniform usampler2D uNodes;
uniform usampler2D uTriangles;
uniform usampler2D uAttributes;
uniform usampler2D uTables;
uniform sampler2DArray uPixels;
// Where the tables start, in texels: the instances, the materials, the lights, the textures
uniform uvec4 uTablesAt;
// The microfacets' table and the triangles' extras (0: none), in texels; the number of lights; 1 where shading
// normals are not the triangles' own (FEATURE_NORMALS)
uniform uvec4 uMore;
// The environment's radiance, and the lights' power
uniform vec4 uEnvironment;

const uint NONE = 0xffffffffu;
const float PI = 3.141592653589793;
// A reach no ray goes: a box that is missed, a ray without an end
const float MISS = 3.0e38;
const float FAR = 1.0e30;

ivec2 at(uint texel) { return ivec2(int(texel & ${DATA_WIDTH - 1}u), int(texel >> ${SHIFT}u)); }
#define W(from, texel) texelFetch(from, at(texel), 0)
#define F(from, texel) uintBitsToFloat(texelFetch(from, at(texel), 0))

float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// ---- textures (texture.ts)

// i within 0..n - 1 as it goes round (a float's division may be off by its last bit: put right after)
int around(int i, int n) {
  int r = i - n * int(floor(float(i) / float(n)));
  return r < 0 ? r + n : (r >= n ? r - n : r);
}

int wrap(int i, int n, uint mode) {
  if (mode == 1u) return clamp(i, 0, n - 1);
  if (mode == 2u) {
    int m = around(i, 2 * n);
    return m >= n ? 2 * n - 1 - m : m;
  }
  return around(i, n);
}

vec3 decode(vec3 c) { return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, lessThanEqual(c, vec3(0.04045))); }

// r, g, b and alpha of a texture at (u, v): linear colour, or with numbers the stored values as they are
vec4 sampleTexture(uint map, vec2 uv, bool numbers) {
  uint record = uTablesAt.w + map * ${TEXTURE_WORDS >> 2}u;
  uvec4 head = W(uTables, record + ${texel(TEXTURE.width)});
  vec4 m0 = F(uTables, record + ${texel(TEXTURE.transform)});
  vec4 m1 = F(uTables, record + ${texel(TEXTURE.transform + 4)});
  ivec2 size = ivec2(head.xy);
  vec2 turned = vec2(m0.x * uv.x + m0.y * uv.y + m0.z, m0.w * uv.x + m1.x * uv.y + m1.y);
  vec2 p = turned * vec2(size) - 0.5;
  ivec2 p0 = ivec2(floor(p));
  vec2 f = p - floor(p);
  vec4 sum = vec4(0.0);
  for (int corner = 0; corner < 4; corner++) {
    ivec2 offset = ivec2(corner & 1, corner >> 1);
    ivec2 q = ivec2(wrap(p0.x + offset.x, size.x, head.z), wrap(p0.y + offset.y, size.y, head.w));
    vec4 stored = texelFetch(uPixels, ivec3(q, int(map)), 0);
    float weight = (offset.x == 1 ? f.x : 1.0 - f.x) * (offset.y == 1 ? f.y : 1.0 - f.y);
    sum += weight * vec4(numbers ? stored.rgb : decode(stored.rgb), stored.a);
  }
  return sum;
}

// Where a point of a triangle is in a texture, by the set of uvs the texture is read with (b: the weights of the
// triangle's second and third corners)
vec2 uvFor(uint map, uint triangle, vec2 b) {
  float w = 1.0 - b.x - b.y;
  if (uMore.y != 0u && W(uTables, uTablesAt.w + map * ${TEXTURE_WORDS >> 2}u + ${texel(TEXTURE.set)}).${part(TEXTURE.set)} != 0u) {
    vec4 e0 = F(uTables, uMore.y + triangle * ${EXTRA_WORDS >> 2}u);
    vec4 e1 = F(uTables, uMore.y + triangle * ${EXTRA_WORDS >> 2}u + 1u);
    return e0.xy * w + e0.zw * b.x + e1.xy * b.y;
  }
  float u0 = F(uAttributes, triangle * 4u).w;
  float v0 = F(uAttributes, triangle * 4u + 1u).w;
  float u1 = F(uAttributes, triangle * 4u + 2u).w;
  vec4 rest = F(uAttributes, triangle * 4u + 3u);
  return vec2(u0, v0) * w + vec2(u1, rest.x) * b.x + rest.yz * b.y;
}

// The six uvs of a triangle's corners in the set a texture is read with: u0, v0, u1, v1 and u2, v2
void cornerUvs(uint map, uint triangle, out vec4 first, out vec2 last) {
  if (uMore.y != 0u && W(uTables, uTablesAt.w + map * ${TEXTURE_WORDS >> 2}u + ${texel(TEXTURE.set)}).${part(TEXTURE.set)} != 0u) {
    first = F(uTables, uMore.y + triangle * ${EXTRA_WORDS >> 2}u);
    last = F(uTables, uMore.y + triangle * ${EXTRA_WORDS >> 2}u + 1u).xy;
    return;
  }
  vec4 rest = F(uAttributes, triangle * 4u + 3u);
  first = vec4(F(uAttributes, triangle * 4u).w, F(uAttributes, triangle * 4u + 1u).w, F(uAttributes, triangle * 4u + 2u).w, rest.x);
  last = rest.yz;
}

// Where a triangle's material starts in the tables, in texels: its own, or else its instance's
uint materialAt(uint instanceAt, uint triangle) {
  uint own = W(uTriangles, triangle * 3u + ${texel(TRIANGLE.material)}).${part(TRIANGLE.material)};
  uint material = own > 0u ? own - 1u : W(uTables, instanceAt + ${texel(INSTANCE.material)}).${part(INSTANCE.material)};
  return uTablesAt.y + material * ${MATERIAL_WORDS >> 2}u;
}

// A material's base colour and alpha at a point of a triangle
vec4 baseColorAt(uint material, uint triangle, vec2 b) {
  vec4 color = vec4(F(uTables, material + ${texel(MATERIAL.baseColor)}).xyz, F(uTables, material + ${texel(MATERIAL.alpha)}).${part(MATERIAL.alpha)});
  if (uMore.y != 0u) {
    uint e = uMore.y + triangle * ${EXTRA_WORDS >> 2}u;
    color *= F(uTables, e + 2u) * (1.0 - b.x - b.y) + F(uTables, e + 3u) * b.x + F(uTables, e + 4u) * b.y;
  }
  uint map = W(uTables, material + ${texel(MATERIAL.baseColorTexture)}).${part(MATERIAL.baseColorTexture)};
  if (map == 0u) return color;
  return color * sampleTexture(map - 1u, uvFor(map - 1u, triangle, b), false);
}
`;

const TRAVERSE = /* glsl */ `
// ---- rays (cpu/trace.ts)

struct Hit {
  float t;
  // The weights of the second and third corners
  vec2 b;
  uint instance;
  uint triangle;
};

float oneOver(float x) { return abs(x) > 1e-30 ? 1.0 / x : 1e30; }

// On which side of the line from p to q the origin lies, seen along the ray
float side(vec2 p, vec2 q) {
  return (p.x > q.x || (p.x == q.x && p.y > q.y)) ? -(q.x * p.y - q.y * p.x) : p.x * q.y - p.y * q.x;
}

// Where the ray enters a box, or MISS when it misses it or enters past the hit kept
float enter(vec3 lo, vec3 hi, vec3 o, vec3 inv, float best) {
  vec3 a = (lo - o) * inv;
  vec3 c = (hi - o) * inv;
  vec3 least = min(a, c);
  vec3 most = max(a, c);
  float near = max(least.x, max(least.y, least.z));
  float far = min(most.x, min(most.y, most.z)) * 1.0000003;
  return far >= max(near, 0.0) && near < best ? near : MISS;
}

// A mesh's triangles against the ray (the nearest hit; with any, the first one found)
void traverseMesh(uint instance, vec3 origin, vec3 direction, inout Hit hit, uint skipTriangle, bool anyHit) {
  uint ib = uTablesAt.x + instance * ${INSTANCE_WORDS >> 2}u;
  vec4 r0 = F(uTables, ib + ${texel(INSTANCE.toObject[0])});
  vec4 r1 = F(uTables, ib + ${texel(INSTANCE.toObject[1])});
  vec4 r2 = F(uTables, ib + ${texel(INSTANCE.toObject[2])});
  vec3 o = vec3(dot(r0.xyz, origin) + r0.w, dot(r1.xyz, origin) + r1.w, dot(r2.xyz, origin) + r2.w);
  vec3 d = vec3(dot(r0.xyz, direction), dot(r1.xyz, direction), dot(r2.xyz, direction));
  float onPlane = ${float(ON_PLANE)} * max(abs(o.x), max(abs(o.y), abs(o.z)));
  vec3 inv = vec3(oneOver(d.x), oneOver(d.y), oneOver(d.z));
  // Two directions across the ray, for the triangles' test
  vec3 ad = abs(d);
  vec3 across;
  vec3 up;
  float most;
  if (ad.x >= ad.y && ad.x >= ad.z) {
    across = vec3(-d.y / d.x, 1.0, 0.0);
    up = vec3(-d.z / d.x, 0.0, 1.0);
    most = d.x;
  } else if (ad.y >= ad.z) {
    across = vec3(0.0, -d.z / d.y, 1.0);
    up = vec3(1.0, -d.x / d.y, 0.0);
    most = d.y;
  } else {
    across = vec3(1.0, 0.0, -d.x / d.z);
    up = vec3(0.0, 1.0, -d.y / d.z);
    most = d.z;
  }
  if (most < 0.0) {
    vec3 swapped = across;
    across = up;
    up = swapped;
  }
  vec3 l = d / dot(d, d);
  uint stack[${MAX_DEPTH}];
  int top = 0;
  uint node = W(uTables, ib + ${texel(INSTANCE.root)}).${part(INSTANCE.root)};
  uint link = W(uNodes, node * 2u).w;
  uint count = W(uNodes, node * 2u + 1u).w;
  while (true) {
    if (count > 0u) {
      for (int k = 0; k < 2; k++) {
        if (k == 1 && count == 1u) break;
        uint triangle = k == 0 ? link : count - 2u;
        if (triangle == skipTriangle) continue;
        vec3 a = F(uTriangles, triangle * 3u).xyz - o;
        vec3 b = F(uTriangles, triangle * 3u + 1u).xyz - o;
        vec3 c = F(uTriangles, triangle * 3u + 2u).xyz - o;
        vec2 a2 = vec2(dot(across, a), dot(up, a));
        vec2 b2 = vec2(dot(across, b), dot(up, b));
        vec2 c2 = vec2(dot(across, c), dot(up, c));
        float wa = side(c2, b2);
        float wb = side(a2, c2);
        float wc = side(b2, a2);
        if (min(wa, min(wb, wc)) < 0.0 && max(wa, max(wb, wc)) > 0.0) continue;
        float det = wa + wb + wc;
        if (det == 0.0) continue;
        float t = (wa * dot(l, a) + wb * dot(l, b) + wc * dot(l, c)) / det;
        if (!(t > 0.0 && t < hit.t)) continue;
        // A ray that starts on the triangle's plane leaves its surface (ON_PLANE)
        if (t < ${float(ON_PLANE_NEAR)} * onPlane) {
          vec3 face = cross(b - a, c - a);
          float off = dot(face, a);
          if (off * off < onPlane * onPlane * dot(face, face)) continue;
        }
        vec2 weights = vec2(wb, wc) / det;
        // Where the material's alpha is below its cutoff the surface is not there
        uint material = materialAt(ib, triangle);
        float cutoff = F(uTables, material + ${texel(MATERIAL.alphaCutoff)}).${part(MATERIAL.alphaCutoff)};
        if (cutoff > 0.0 && baseColorAt(material, triangle, weights).a < cutoff) continue;
        hit.t = t;
        hit.b = weights;
        hit.instance = instance;
        hit.triangle = triangle;
        if (anyHit) return;
      }
    } else {
      uvec4 a0 = W(uNodes, link * 2u);
      uvec4 a1 = W(uNodes, link * 2u + 1u);
      uvec4 b0 = W(uNodes, link * 2u + 2u);
      uvec4 b1 = W(uNodes, link * 2u + 3u);
      float tA = enter(uintBitsToFloat(a0.xyz), uintBitsToFloat(a1.xyz), o, inv, hit.t);
      float tB = enter(uintBitsToFloat(b0.xyz), uintBitsToFloat(b1.xyz), o, inv, hit.t);
      if (min(tA, tB) != MISS) {
        bool first = tA <= tB;
        if (max(tA, tB) != MISS) stack[top++] = first ? link + 1u : link;
        node = first ? link : link + 1u;
        count = first ? a1.w : b1.w;
        link = first ? a0.w : b0.w;
        continue;
      }
    }
    if (top == 0) return;
    node = stack[--top];
    link = W(uNodes, node * 2u).w;
    count = W(uNodes, node * 2u + 1u).w;
  }
}

// The scene against the ray: the nearest hit before hit.t, not counting the triangle the ray starts on; with any,
// whether anything is in the way (hit.instance is then not NONE)
void traverse(vec3 o, vec3 d, inout Hit hit, uint skipInstance, uint skipTriangle, bool anyHit) {
  vec3 inv = vec3(oneOver(d.x), oneOver(d.y), oneOver(d.z));
  uint stack[${MAX_DEPTH}];
  int top = 0;
  uint node = 0u;
  uint link = W(uNodes, 0u).w;
  uint count = W(uNodes, 1u).w;
  while (true) {
    if (count > 0u) {
      for (int k = 0; k < 2; k++) {
        if (k == 1 && count == 1u) break;
        uint instance = k == 0 ? link : count - 2u;
        traverseMesh(instance, o, d, hit, instance == skipInstance ? skipTriangle : NONE, anyHit);
        if (anyHit && hit.instance != NONE) return;
      }
    } else {
      uvec4 a0 = W(uNodes, link * 2u);
      uvec4 a1 = W(uNodes, link * 2u + 1u);
      uvec4 b0 = W(uNodes, link * 2u + 2u);
      uvec4 b1 = W(uNodes, link * 2u + 3u);
      float tA = enter(uintBitsToFloat(a0.xyz), uintBitsToFloat(a1.xyz), o, inv, hit.t);
      float tB = enter(uintBitsToFloat(b0.xyz), uintBitsToFloat(b1.xyz), o, inv, hit.t);
      if (min(tA, tB) != MISS) {
        bool first = tA <= tB;
        if (max(tA, tB) != MISS) stack[top++] = first ? link + 1u : link;
        node = first ? link : link + 1u;
        count = first ? a1.w : b1.w;
        link = first ? a0.w : b0.w;
        continue;
      }
    }
    if (top == 0) return;
    node = stack[--top];
    link = W(uNodes, node * 2u).w;
    count = W(uNodes, node * 2u + 1u).w;
  }
}
`;

const BSDF = /* glsl */ `
// ---- the surface's scattering (cpu/bsdf.ts), in the frame where the shading normal is +z: the metal, the
// dielectric's shiny layer and the diffuse part under it

struct Surface {
  vec3 baseColor;
  float metallic;
  float alpha;
  float specular;
  vec3 f0;
  float once;
  float edge;
  float mean;
};

// once, edge and mean for a cosine and a roughness (albedo.ts)
vec3 albedoAt(float cosine, float roughness) {
  float x = max(cosine * ${float(ALBEDO_SIZE)} - 0.5, 0.0);
  float y = max(roughness * ${float(ALBEDO_SIZE)} - 0.5, 0.0);
  float x0 = min(floor(x), ${float(ALBEDO_SIZE - 2)});
  float y0 = min(floor(y), ${float(ALBEDO_SIZE - 2)});
  float fx = x - x0;
  float fy = y - y0;
  uint first = uMore.x + uint(y0) * ${ALBEDO_SIZE}u + uint(x0);
  vec4 low = F(uTables, first) * (1.0 - fx) + F(uTables, first + 1u) * fx;
  vec4 high = F(uTables, first + ${ALBEDO_SIZE}u) * (1.0 - fx) + F(uTables, first + ${ALBEDO_SIZE + 1}u) * fx;
  vec4 entry = low * (1.0 - fy) + high * fy;
  return vec3(entry.x, entry.y, entry.w);
}

float smoothFacets(float alpha, float cosine) {
  if (alpha > ${float(Math.fround(LEAST_ALPHA))}) return 1.0;
  float z2 = cosine * cosine;
  return 1.0 - z2 > ${float(SMOOTH_TAIL * SMOOTH_TAIL)} * alpha * alpha * z2 ? 0.0 : ${float(1 + 1 / (SMOOTH_TAIL * SMOOTH_TAIL))};
}

// What gives back the light that meets a second facet
float regain(Surface s, float f0) {
  float each = f0 + (1.0 - f0) / 21.0;
  float again = (each * s.mean) / (1.0 - each * (1.0 - s.mean));
  return 1.0 + (again * (1.0 - s.once)) / s.once;
}

vec3 layerAlbedo(Surface s) {
  return vec3(
    (s.f0.x * (s.once - s.edge) + s.specular * s.edge) * regain(s, s.f0.x),
    (s.f0.y * (s.once - s.edge) + s.specular * s.edge) * regain(s, s.f0.y),
    (s.f0.z * (s.once - s.edge) + s.specular * s.edge) * regain(s, s.f0.z));
}

float lambda(float alpha, vec3 v) {
  float z2 = v.z * v.z;
  return (sqrt(1.0 + (alpha * alpha * (1.0 - z2)) / z2) - 1.0) / 2.0;
}

// The chance with which a direction is the mirror direction of a facet
float facetsChance(Surface s) {
  if (!(s.specular > 0.0)) return s.metallic;
  vec3 layer = layerAlbedo(s);
  float shiny = luminance(layer);
  float under = luminance((1.0 - layer) * s.baseColor);
  return s.metallic + (1.0 - s.metallic) * (shiny / (shiny + under));
}

// f(wo, wi) cos(wi) in rgb, and in a the density with which sampleBsdf picks wi
vec4 evalBsdf(Surface s, vec3 wo, vec3 wi) {
  if (!(wo.z > 0.0) || !(wi.z > 0.0)) return vec4(0.0);
  float a2 = s.alpha * s.alpha;
  float lo = lambda(s.alpha, wo);
  float li = lambda(s.alpha, wi);
  float g1 = 1.0 / (1.0 + lo);
  float g2 = 1.0 / (1.0 + lo + li);
  float diffuse = wi.z / PI;
  vec3 h = normalize(wo + wi);
  float k = h.z * h.z * (a2 - 1.0) + 1.0;
  float d = a2 / (PI * k * k);
  float fresnel = pow(max(1.0 - dot(wo, h), 0.0), 5.0);
  float specular = (d * smoothFacets(s.alpha, h.z) * g2) / (4.0 * wo.z);
  vec3 whole = layerAlbedo(s);
  float opaque = 1.0 - s.metallic;
  vec3 layer = s.f0 + (s.specular - s.f0) * fresnel;
  vec3 again = vec3(regain(s, s.f0.x), regain(s, s.f0.y), regain(s, s.f0.z));
  vec3 metalAgain = vec3(regain(s, s.baseColor.x), regain(s, s.baseColor.y), regain(s, s.baseColor.z));
  vec3 value = opaque * (s.baseColor * diffuse * (1.0 - whole) + layer * specular * again) + s.metallic * (s.baseColor + (1.0 - s.baseColor) * fresnel) * specular * metalAgain;
  float chance = facetsChance(s);
  return vec4(value, (1.0 - chance) * diffuse + (chance * g1 * d) / (4.0 * wo.z));
}

// A facet as wo sees them: a visible normal of the GGX distribution
vec3 facet(float alpha, vec3 wo, float u1, float u2) {
  vec3 std = normalize(vec3(wo.xy * alpha, wo.z));
  float phi = 2.0 * PI * u1;
  float z = (1.0 - u2) * (1.0 + std.z) - std.z;
  float r = sqrt(max(0.0, 1.0 - z * z));
  return normalize(vec3((r * cos(phi) + std.x) * alpha, (r * sin(phi) + std.y) * alpha, z + std.z));
}

// A direction to go on in; z is 0 when there is none
vec3 sampleBsdf(Surface s, vec3 wo, float uLobe, float u1, float u2) {
  if (uLobe < facetsChance(s)) {
    vec3 m = facet(s.alpha, wo, u1, u2);
    vec3 mirror = 2.0 * dot(wo, m) * m - wo;
    return mirror.z > 0.0 ? mirror : vec3(0.0);
  }
  float r = sqrt(u1);
  float phi = 2.0 * PI * u2;
  return vec3(r * cos(phi), r * sin(phi), sqrt(max(0.0, 1.0 - u1)));
}
`;

const PATH_MAIN = /* glsl */ `
// ---- a path, from the camera to its end (cpu/render.ts)

// The sums the samples before left: the light (a: its luminance squared), the first surface's colour (a: 1 where
// it is a lamp), its normal (a: its reach)
uniform sampler2D uLight;
uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
uniform vec3 uPosition;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
// The lens' radius (0: none) and the reach of the plane it keeps sharp
uniform vec2 uLens;
uniform ivec2 uSize;
// The seed, the frame, the number of the first sample to take and how many to take
uniform uvec4 uRun;
// The most surfaces a path scatters at, and the bounce from which it may be ended at random
uniform ivec2 uBounces;

layout(location = 0) out vec4 oLight;
layout(location = 1) out vec4 oAlbedo;
layout(location = 2) out vec4 oNormal;

vec3 point(vec4 r0, vec4 r1, vec4 r2, vec3 p) { return vec3(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w); }

float powerHeuristic(float a, float b) { return (a * a) / (a * a + b * b); }

// What a light's triangle emits at a point of it
vec3 emissionAt(uint material, uint triangle, vec2 b) {
  vec3 emission = F(uTables, material + ${texel(MATERIAL.emission)}).xyz;
  uint map = W(uTables, material + ${texel(MATERIAL.emissiveTexture)}).${part(MATERIAL.emissiveTexture)};
  if (map == 0u) return emission;
  return emission * sampleTexture(map - 1u, uvFor(map - 1u, triangle, b), false).rgb;
}

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  // Pixels are numbered row by row from the top left
  ivec2 from = ivec2(here.x, uSize.y - 1 - here.y);
  uint key = pixelKey(uRun.x, uRun.y, uint(from.y * uSize.x + from.x));
  vec4 light = vec4(0.0);
  vec4 firstColor = vec4(0.0);
  vec4 firstNormal = vec4(0.0);
  bool bent = uMore.w != 0u;

  for (uint taken = 0u; taken < uRun.w; taken++) {
    uint index = uRun.z + taken;
    vec2 film = (vec2(from) + vec2(random(key, index, ${rng.DIM_PIXEL_X}u), random(key, index, ${rng.DIM_PIXEL_Y}u))) / vec2(uSize);
    vec3 through = uForward + uRight * (2.0 * film.x - 1.0) + uUp * (1.0 - 2.0 * film.y);
    vec3 origin = uPosition;
    vec3 direction = normalize(through);
    if (uLens.x > 0.0) {
      float r = uLens.x * sqrt(random(key, index, ${rng.DIM_LENS_U}u));
      float phi = 2.0 * PI * random(key, index, ${rng.DIM_LENS_V}u);
      vec3 offset = normalize(uRight) * (r * cos(phi)) + normalize(uUp) * (r * sin(phi));
      origin = uPosition + offset;
      direction = normalize(through * uLens.y - offset);
    }
    vec3 throughput = vec3(1.0);
    vec3 radiance = vec3(0.0);
    float lastPdf = -1.0;
    uint fromInstance = NONE;
    uint fromTriangle = NONE;
    // What the camera's ray met, for the filter: nothing is the sky's own
    vec4 seenColor = vec4(1.0, 1.0, 1.0, 0.0);
    vec4 seenNormal = vec4(0.0, 0.0, 0.0, FAR);

    for (int bounce = 0; bounce <= uBounces.x; bounce++) {
      Hit hit = Hit(FAR, vec2(0.0), NONE, NONE);
      traverse(origin, direction, hit, fromInstance, fromTriangle, false);
      if (hit.instance == NONE) {
        radiance += throughput * uEnvironment.rgb;
        break;
      }
      // The point the ray hit
      uint ib = uTablesAt.x + hit.instance * ${INSTANCE_WORDS >> 2}u;
      vec4 w0 = F(uTables, ib + ${texel(INSTANCE.toWorld[0])});
      vec4 w1 = F(uTables, ib + ${texel(INSTANCE.toWorld[1])});
      vec4 w2 = F(uTables, ib + ${texel(INSTANCE.toWorld[2])});
      vec3 p0 = point(w0, w1, w2, F(uTriangles, hit.triangle * 3u).xyz);
      vec3 e1 = point(w0, w1, w2, F(uTriangles, hit.triangle * 3u + 1u).xyz) - p0;
      vec3 e2 = point(w0, w1, w2, F(uTriangles, hit.triangle * 3u + 2u).xyz) - p0;
      vec3 face = cross(e1, e2);
      bool front = dot(face, direction) < 0.0;
      vec3 ng = normalize(face) * (front ? 1.0 : -1.0);
      // The corners' normals weighed, then taken to world space (by the transpose of world-to-object)
      vec3 local = F(uAttributes, hit.triangle * 4u).xyz * (1.0 - hit.b.x - hit.b.y) + F(uAttributes, hit.triangle * 4u + 1u).xyz * hit.b.x + F(uAttributes, hit.triangle * 4u + 2u).xyz * hit.b.y;
      vec3 ns = normalize(F(uTables, ib + ${texel(INSTANCE.toObject[0])}).xyz * local.x + F(uTables, ib + ${texel(INSTANCE.toObject[1])}).xyz * local.y + F(uTables, ib + ${texel(INSTANCE.toObject[2])}).xyz * local.z);
      if (dot(ns, ng) < 0.0) ns = -ns;
      uint material = materialAt(ib, hit.triangle);
      vec4 m0 = F(uTables, material + ${texel(MATERIAL.baseColor)});
      vec4 m1 = F(uTables, material + ${texel(MATERIAL.emission)});
      uvec4 maps = W(uTables, material + ${texel(MATERIAL.normalTexture)});
      vec3 baseColor = baseColorAt(material, hit.triangle, hit.b).rgb;
      float metallic = m0.${part(MATERIAL.metallic)};
      float roughness = m1.${part(MATERIAL.roughness)};
      float specularLayer = F(uTables, material + ${texel(MATERIAL.specular)}).${part(MATERIAL.specular)};
      uint roughnessTexture = maps.${part(MATERIAL.metallicRoughnessTexture)};
      if (roughnessTexture > 0u) {
        vec4 sampled = sampleTexture(roughnessTexture - 1u, uvFor(roughnessTexture - 1u, hit.triangle, hit.b), true);
        roughness *= sampled.g;
        metallic *= sampled.b;
      }
      uint normalTexture = maps.${part(MATERIAL.normalTexture)};
      if (normalTexture > 0u) {
        // The frame of the texture on this triangle: along u, and up the image (against v), both made square to ns
        vec4 uv01;
        vec2 uv2;
        cornerUvs(normalTexture - 1u, hit.triangle, uv01, uv2);
        uint record = uTablesAt.w + (normalTexture - 1u) * ${TEXTURE_WORDS >> 2}u;
        vec4 t0 = F(uTables, record + ${texel(TEXTURE.transform)});
        vec4 t1 = F(uTables, record + ${texel(TEXTURE.transform + 4)});
        vec2 d1 = uv01.zw - uv01.xy;
        vec2 d2 = uv2 - uv01.xy;
        float du1 = t0.x * d1.x + t0.y * d1.y;
        float dv1 = t0.w * d1.x + t1.x * d1.y;
        float du2 = t0.x * d2.x + t0.y * d2.y;
        float dv2 = t0.w * d2.x + t1.x * d2.y;
        vec3 alongU = e1 * dv2 - e2 * dv1;
        vec3 alongV = e2 * du1 - e1 * du2;
        float turn = du1 * dv2 - du2 * dv1 < 0.0 ? -1.0 : 1.0;
        vec3 t = alongU - ns * dot(alongU, ns);
        if (dot(t, t) > 0.0) {
          vec3 tangent = normalize(t) * turn;
          vec3 acrossIt = cross(ns, tangent);
          vec3 bitangent = acrossIt * (dot(acrossIt, alongV) * turn > 0.0 ? -1.0 : 1.0);
          vec4 sampled = sampleTexture(normalTexture - 1u, uvFor(normalTexture - 1u, hit.triangle, hit.b), true);
          float strength = F(uTables, material + ${texel(MATERIAL.normalScale)}).${part(MATERIAL.normalScale)};
          ns = normalize(tangent * ((sampled.x * 2.0 - 1.0) * strength) + bitangent * ((sampled.y * 2.0 - 1.0) * strength) + ns * (sampled.z * 2.0 - 1.0));
        }
      }
      // A light is chosen by what its material emits without the texture, so that is what its density is made of
      float power = luminance(m1.xyz);
      if (bounce == 0) {
        seenColor = power > 0.0 && front ? vec4(1.0) : vec4(baseColor, 0.0);
        seenNormal = vec4(ns, hit.t);
      }
      if (front && power > 0.0) {
        float weight = 1.0;
        if (lastPdf >= 0.0) weight = powerHeuristic(lastPdf, (power * hit.t * hit.t) / (uEnvironment.w * -dot(ng, direction)));
        radiance += throughput * emissionAt(material, hit.triangle, hit.b) * weight;
      }
      if (bounce >= uBounces.x) break;

      // A shading normal that faces away is mirrored in the true surface, and so is a direction that goes under it
      vec3 back = -direction;
      if (bent && !(dot(back, ns) > 0.0)) ns = 2.0 * dot(ns, ng) * ng - ns;
      float sg = ns.z >= 0.0 ? 1.0 : -1.0;
      float fa = -1.0 / (sg + ns.z);
      float fb = ns.x * ns.y * fa;
      vec3 tangent = vec3(1.0 + sg * ns.x * ns.x * fa, sg * fb, -sg * ns.x);
      vec3 bitangent = vec3(fb, sg + ns.y * ns.y * fa, -ns.y);
      vec3 wo = vec3(dot(back, tangent), dot(back, bitangent), dot(back, ns));
      if (!(wo.z > 0.0)) break;
      float alpha = max(roughness * roughness, ${float(LEAST_ALPHA)});
      vec3 table = albedoAt(wo.z, sqrt(alpha));
      Surface surface = Surface(baseColor, metallic, alpha, specularLayer, vec3(0.04 * specularLayer), table.x, table.y, table.z);
      vec3 position = origin + direction * hit.t;
      uint dim = ${rng.DIM_BOUNCE}u + uint(bounce) * ${rng.DIMS_PER_BOUNCE}u;

      // A point on a light
      if (uMore.z > 0u) {
        float u = random(key, index, dim + ${rng.DIM_LIGHT}u);
        uint lo = 0u;
        uint hi = uMore.z - 1u;
        while (lo < hi) {
          uint mid = (lo + hi) >> 1u;
          if (u < F(uTables, uTablesAt.z + mid * ${LIGHT_WORDS >> 2}u + ${texel(EMITTER.cdf)}).${part(EMITTER.cdf)}) hi = mid;
          else lo = mid + 1u;
        }
        uint lb = uTablesAt.z + lo * ${LIGHT_WORDS >> 2}u;
        vec4 l0 = F(uTables, lb + ${texel(EMITTER.corner)});
        vec3 le1 = F(uTables, lb + ${texel(EMITTER.edge1)}).xyz;
        uvec4 l2 = W(uTables, lb + ${texel(EMITTER.edge2)});
        vec3 le2 = uintBitsToFloat(l2.xyz);
        uvec4 l3 = W(uTables, lb + ${texel(EMITTER.emission)});
        float su = sqrt(random(key, index, dim + ${rng.DIM_LIGHT_U}u));
        float sv = random(key, index, dim + ${rng.DIM_LIGHT_V}u);
        vec2 on = vec2(su * (1.0 - sv), su * sv);
        uint lamp = l3.${part(EMITTER.material)} >> 2u;
        uint lampTriangle = l2.${part(EMITTER.triangle)};
        vec3 toLight = l0.xyz + le1 * on.x + le2 * on.y - position;
        float reach = length(toLight);
        vec3 wi = toLight / reach;
        float cosLight = -dot(normalize(cross(le1, le2)), wi);
        if (cosLight > 0.0 && dot(wi, ng) > 0.0) {
          vec3 wiLocal = vec3(dot(wi, tangent), dot(wi, bitangent), dot(wi, ns));
          vec4 bsdf = evalBsdf(surface, wo, wiLocal);
          if (bent) {
            vec3 mirrored = wi - 2.0 * dot(wi, ng) * ng;
            vec3 under = vec3(dot(mirrored, tangent), dot(mirrored, bitangent), dot(mirrored, ns));
            if (under.z > 0.0) bsdf += evalBsdf(surface, wo, under);
          }
          float lightPdf = (luminance(uintBitsToFloat(l3.xyz)) * reach * reach) / (uEnvironment.w * cosLight);
          if (bsdf.a > 0.0) {
            // Where the lamp's material is below its alpha cutoff it is not there, and sends nothing
            float cutoff = F(uTables, lamp + ${texel(MATERIAL.alphaCutoff)}).${part(MATERIAL.alphaCutoff)};
            bool there = !(cutoff > 0.0 && baseColorAt(lamp, lampTriangle, on).a < cutoff);
            Hit shadow = Hit(reach * (1.0 - 1e-4), vec2(0.0), NONE, NONE);
            if (there) traverse(position, wi, shadow, hit.instance, hit.triangle, true);
            if (there && shadow.instance == NONE) radiance += throughput * bsdf.rgb * emissionAt(lamp, lampTriangle, on) * (powerHeuristic(lightPdf, bsdf.a) / lightPdf);
          }
        }
      }

      // The direction to go on in
      vec3 next = sampleBsdf(surface, wo, random(key, index, dim + ${rng.DIM_LOBE}u), random(key, index, dim + ${rng.DIM_BSDF_U}u), random(key, index, dim + ${rng.DIM_BSDF_V}u));
      if (next.z == 0.0) break;
      vec3 sampled = tangent * next.x + bitangent * next.y + ns * next.z;
      float above = dot(sampled, ng);
      if (!(above > 0.0) && !(bent && above < 0.0)) break;
      vec3 wi = above > 0.0 ? sampled : sampled - 2.0 * above * ng;
      vec4 bsdf = evalBsdf(surface, wo, vec3(dot(wi, tangent), dot(wi, bitangent), dot(wi, ns)));
      if (bent) {
        vec3 mirrored = wi - 2.0 * dot(wi, ng) * ng;
        vec3 under = vec3(dot(mirrored, tangent), dot(mirrored, bitangent), dot(mirrored, ns));
        if (under.z > 0.0) bsdf += evalBsdf(surface, wo, under);
      }
      if (!(bsdf.a > 0.0)) break;
      throughput *= bsdf.rgb / bsdf.a;
      if (bounce + 1 >= uBounces.y) {
        float survive = min(sqrt(max(throughput.r, max(throughput.g, throughput.b))), 0.95);
        if (!(random(key, index, dim + ${rng.DIM_ROULETTE}u) < survive)) break;
        throughput /= survive;
      }
      origin = position;
      direction = wi;
      lastPdf = bsdf.a;
      fromInstance = hit.instance;
      fromTriangle = hit.triangle;
    }
    // (a sample that is not a number is left out)
    if (!any(isnan(radiance)) && !any(isinf(radiance))) light += vec4(radiance, luminance(radiance) * luminance(radiance));
    firstColor += seenColor;
    firstNormal += seenNormal;
  }
  oLight = texelFetch(uLight, here, 0) + light;
  oAlbedo = texelFetch(uAlbedo, here, 0) + firstColor;
  oNormal = texelFetch(uNormal, here, 0) + firstNormal;
}
`;

/** The samples' kernel: with sobol, the numbers of the Sobol sequence (rng.ts); without, independent ones */
export const path = (sobol: boolean): string => `${HEAD}${sobol ? '#define SOBOL\n' : ''}${RANDOM}${SCENE}${TRAVERSE}${BSDF}${PATH_MAIN}`;

// ---- The noise taken out: an edge-avoiding wavelet filter over the light without the first surface's colour, wide
// where the samples vary and narrow where they agree (after Dammertz et al. 2010 and Schied et al. 2017, SVGF's
// filter without its history). The variance of a pixel's mean falls as its samples add up, so the filter fades and
// the picture ends as the samples' own mean.

const GUIDES = /* glsl */ `
uniform sampler2D uLight;
uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
// The samples the sums hold
uniform float uSamples;
// The part of the targets that is drawn
uniform ivec2 uSize;

// The first surface's colour, as what the light is divided by: never nothing
vec3 colourAt(ivec2 p) { return max(texelFetch(uAlbedo, p, 0).rgb / uSamples, vec3(0.02)); }
`;

/** The light over the first surface's colour (rgb), and how far the pixel's mean may be from the truth (a: its luminance's variance) */
export const MOMENTS = /* glsl */ `${HEAD}${GUIDES}
out vec4 oLight;

float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  // The samples of the pixels around count as this pixel's: one pixel's few samples say little of how they vary
  float first = 0.0;
  float second = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec4 sum = texelFetch(uLight, clamp(here + ivec2(x, y), ivec2(0), uSize - 1), 0);
      first += luminance(sum.rgb);
      second += sum.a;
    }
  }
  float count = 9.0 * uSamples;
  float variance = max(second / count - (first / count) * (first / count), 0.0) / uSamples;
  vec3 colour = colourAt(here);
  float scale = luminance(colour);
  oLight = vec4(texelFetch(uLight, here, 0).rgb / uSamples / colour, variance / (scale * scale));
}
`;

/** One pass of the filter: the pixels uStep apart, each by how like this pixel's its surface and its light are */
export const FILTER = /* glsl */ `${HEAD}${GUIDES}
uniform sampler2D uFrom;
uniform int uStep;
out vec4 oLight;

float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  ivec2 here = ivec2(gl_FragCoord.xy);
  vec4 centre = texelFetch(uFrom, here, 0);
  vec4 normal = texelFetch(uNormal, here, 0) / uSamples;
  float lamp = texelFetch(uAlbedo, here, 0).a / uSamples;
  float bright = luminance(centre.rgb);
  // How much the reach changes from pixel to pixel on this surface
  float slope = max(abs(dFdx(normal.a)), abs(dFdy(normal.a)));
  float spread = 4.0 * sqrt(max(centre.a, 0.0)) + 1e-4;
  vec4 sum = vec4(0.0);
  float weights = 0.0;
  float squares = 0.0;
  const float KERNEL[3] = float[3](0.375, 0.25, 0.0625);
  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      ivec2 p = here + ivec2(x, y) * uStep;
      if (p.x < 0 || p.y < 0 || p.x >= uSize.x || p.y >= uSize.y) continue;
      vec4 other = texelFetch(uFrom, p, 0);
      vec4 otherNormal = texelFetch(uNormal, p, 0) / uSamples;
      float otherLamp = texelFetch(uAlbedo, p, 0).a / uSamples;
      float byNormal = pow(max(dot(normalize(normal.xyz + 1e-6), normalize(otherNormal.xyz + 1e-6)), 0.0), 64.0);
      float byDistance = exp(-abs(normal.a - otherNormal.a) / (slope * length(vec2(x, y)) * float(uStep) + 1e-3 * normal.a));
      float byLight = exp(-abs(bright - luminance(other.rgb)) / spread);
      float byLamp = exp(-40.0 * abs(lamp - otherLamp));
      float weight = KERNEL[abs(x)] * KERNEL[abs(y)] * byNormal * byDistance * byLight * byLamp;
      sum.rgb += weight * other.rgb;
      squares += weight * weight * other.a;
      weights += weight;
    }
  }
  oLight = vec4(sum.rgb / weights, squares / (weights * weights));
}
`;

/**
 * The picture on the canvas: the filtered light (uFrom; with uPlain the samples' own mean) times the first surface's
 * colour, by the look (exposure, Khronos PBR Neutral), as sRGB. The part drawn is stretched over the canvas.
 */
export const SHOW = /* glsl */ `${HEAD}${GUIDES}
uniform sampler2D uFrom;
uniform bool uPlain;
uniform vec2 uCanvas;
uniform vec2 uLook;
out vec4 oColor;

vec3 neutral(vec3 light) {
  float start = 0.76;
  float least = min(light.r, min(light.g, light.b));
  vec3 c = light - (least < 0.08 ? least - 6.25 * least * least : 0.04);
  float peak = max(c.r, max(c.g, c.b));
  if (peak < start) return c;
  float d = 1.0 - start;
  float to = 1.0 - d * d / (peak + d - start);
  c *= to / peak;
  return mix(c, vec3(to), 1.0 - 1.0 / (0.15 * (peak - to) + 1.0));
}

// The filtered light at a point between pixels, and the first surface's colour of the pixel it is in
vec3 lightAt(vec2 p) {
  vec2 q = clamp(p - 0.5, vec2(0.0), vec2(uSize - 1));
  ivec2 p0 = ivec2(floor(q));
  ivec2 p1 = min(p0 + 1, uSize - 1);
  vec2 f = q - floor(q);
  vec3 low = mix(texelFetch(uFrom, p0, 0).rgb, texelFetch(uFrom, ivec2(p1.x, p0.y), 0).rgb, f.x);
  vec3 high = mix(texelFetch(uFrom, ivec2(p0.x, p1.y), 0).rgb, texelFetch(uFrom, p1, 0).rgb, f.x);
  return mix(low, high, f.y);
}

void main() {
  vec2 p = gl_FragCoord.xy / uCanvas * vec2(uSize);
  ivec2 here = min(ivec2(p), uSize - 1);
  vec3 c = uPlain ? texelFetch(uLight, here, 0).rgb / uSamples : lightAt(p) * colourAt(here);
  c = max(c * uLook.x, vec3(0.0));
  if (uLook.y != 0.0) c = neutral(c);
  c = clamp(c, 0.0, 1.0);
  oColor = vec4(mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, 12.92 * c, lessThanEqual(c, vec3(0.0031308))), 1.0);
}
`;
