// The walk through the trees (cpu/trace.ts; gpu/wgsl/traverse.ts)
import { MAX_DEPTH, NODE } from '../../bvh.ts';
import { INSTANCE, MATERIAL, TRIANGLE, TRIANGLE_WORDS } from '../../layout.ts';
import { FEATURE_BLEND, FEATURE_PANES, FEATURE_SIDES, FEATURE_TRANSMISSION, ON_PLANE, ON_PLANE_NEAR, SAME_PLACE } from '../../prepare.ts';
import { f32, has, RENDER, renders, u32, vec3f, vec4f } from './storage.ts';

/** The most nodes a ray visits before it is given up (and counted): a broken tree must not hang the GPU */
export const MAX_STEPS = 16384;
/**
 * A ray this near an edge, as a share of the two products whose difference tells the side, has the side told by a
 * difference that is the same for both triangles at the edge; the plain one is off by less than a fifth of this
 */
const NEAR_EDGE = 1e-6;

export const TRAVERSE = /* glsl */ `
// ---- traversal (cpu/trace.ts)

float dielectric(float cosine, float eta);

// Whether a material is a clear thing, which a way to a light goes straight on through (RENDER.clear): smooth, and
// letting most light through
bool clearThing(uint material) {
  return ${f32('material', MATERIAL.transmission)} > 0.5 && ${f32('material', MATERIAL.roughness)} < 0.1 && ${f32('material', MATERIAL.metallic)} < 0.5;
}
vec3 paneThrough(uint material, vec3 base, float cosine);

struct Hit { float t; float u; float v; uint instance; uint triangle; };

vec3 inverseOf(vec3 d) { return mix(vec3(1e30), 1.0 / d, greaterThan(abs(d), vec3(1e-30))); }

// Where the ray enters the node's box, or INF when it misses it or enters past tBest (and not at the same place: SAME_PLACE)
float enter(uint node, vec3 o, vec3 inv, float tBest) {
  vec3 a = (${vec3f('2u * node', NODE.lo, 'nodes')} - o) * inv;
  vec3 b = (${vec3f('2u * node', NODE.hi, 'nodes')} - o) * inv;
  vec3 lo = min(a, b);
  vec3 hi = max(a, b);
  float tNear = max(max(lo.x, lo.y), lo.z);
  float tFar = min(min(hi.x, hi.y), hi.z) * 1.0000003;
  float past = tBest;
  if (${has(FEATURE_TRANSMISSION)}) { past = tBest * ${1 + SAME_PLACE}; }
  if (tFar >= max(tNear, 0.0) && tNear < past) { return tNear; }
  return INF;
}

// On which side of the line from p to q the origin lies, seen along the ray: the same number with the other sign
// for the line from q to p, to the last bit (the two points are put in one order before anything is multiplied)
float side(vec2 p, vec2 q) {
  bool turned = p.x > q.x || (p.x == q.x && p.y > q.y);
  vec2 first = turned ? q : p;
  vec2 second = turned ? p : q;
  float area = first.x * second.y - first.y * second.x;
  return turned ? -area : area;
}

void traverseMesh(uint instance, vec3 o, vec3 d, inout Hit hit, uint skipTriangle, bool anyHit) {
  uint ib = instanceAt(instance);
  // The ray in the mesh's space; the direction keeps its length there, so t means the same in both spaces
  vec3 om = vec3(dot(${vec4f('ib', INSTANCE.toObject[0])}.xyz, o) + ${vec4f('ib', INSTANCE.toObject[0])}.w, dot(${vec4f('ib', INSTANCE.toObject[1])}.xyz, o) + ${vec4f('ib', INSTANCE.toObject[1])}.w, dot(${vec4f('ib', INSTANCE.toObject[2])}.xyz, o) + ${vec4f('ib', INSTANCE.toObject[2])}.w);
  vec3 dm = vec3(dot(${vec4f('ib', INSTANCE.toObject[0])}.xyz, d), dot(${vec4f('ib', INSTANCE.toObject[1])}.xyz, d), dot(${vec4f('ib', INSTANCE.toObject[2])}.xyz, d));
  vec3 inv = inverseOf(dm);
  // Nearer to a triangle's plane than this, the ray starts on it (ON_PLANE)
  float onPlane = ${ON_PLANE} * max(max(abs(om.x), abs(om.y)), abs(om.z));
  // Only a hit this near can be of that plane (ON_PLANE_NEAR)
  float nearPlane = ${ON_PLANE_NEAR}.0 * onPlane;
  float least = 0.0;
  if (${has(FEATURE_PANES)}) { least = rayStart; }
  // Two directions across the ray, for the triangles' test: each has a 1 and a 0, and what makes it lie across the
  // ray on the axis the ray runs along most. With the ray they turn the way x, y, z do.
  vec3 size = abs(dm);
  vec3 across = vec3(1.0, 0.0, -dm.x / dm.z);
  vec3 up = vec3(0.0, 1.0, -dm.y / dm.z);
  float most = dm.z;
  if (size.x >= size.y && size.x >= size.z) {
    across = vec3(-dm.y / dm.x, 1.0, 0.0);
    up = vec3(-dm.z / dm.x, 0.0, 1.0);
    most = dm.x;
  } else if (size.y >= size.z) {
    across = vec3(0.0, -dm.z / dm.y, 1.0);
    up = vec3(1.0, -dm.x / dm.y, 0.0);
    most = dm.y;
  }
  if (most < 0.0) { vec3 other = across; across = up; up = other; }
  vec3 along = dm / dot(dm, dm);
  uint stack[${MAX_DEPTH}];
  uint top = 0u;
  uint node = ${u32('ib', INSTANCE.root)};
  // A loop with a constant bound, here and in the other hot loops: to one the compiler cannot prove finite, the
  // browser adds a counter of its own, which some GPUs' compilers handle badly. The bound is never what ends it.
  for (uint step = 0u; step < ${MAX_STEPS}u; step++) {
    steps += 1u;
    if (steps > ${MAX_STEPS}u) { return; }
    uint count = ${u32('2u * node', NODE.count, 'nodes')};
    uint link = ${u32('2u * node', NODE.link, 'nodes')};
    bool descend = false;
    if (count > 0u) {
      // A leaf holds one triangle (count 1: link) or two (link and count - 2)
      uint triangle = link;
      for (uint item = 0u; item < 2u; item++) {
        if (item == 1u) {
          if (count == 1u) { break; }
          triangle = count - 2u;
        }
        if (triangle == skipTriangle) { continue; }
        // The corners seen along the ray, and on which side of each edge the ray passes (Woop et al. 2013). An
        // edge's number is made from its two corners alone, so the two triangles that share an edge get the same
        // number with the other sign: no ray passes between them.
        uint p = triangle * ${TRIANGLE_WORDS / 4}u;
        vec3 a = ${vec3f('p', TRIANGLE.corners[0], 'triangles')} - om;
        vec3 b = ${vec3f('p', TRIANGLE.corners[1], 'triangles')} - om;
        vec3 c = ${vec3f('p', TRIANGLE.corners[2], 'triangles')} - om;
        vec2 a2 = vec2(dot(across, a), dot(up, a));
        vec2 b2 = vec2(dot(across, b), dot(up, b));
        vec2 c2 = vec2(dot(across, c), dot(up, c));
        vec3 one = vec3(c2.x, a2.x, b2.x) * vec3(b2.y, c2.y, a2.y);
        vec3 other = vec3(c2.y, a2.y, b2.y) * vec3(b2.x, c2.x, a2.x);
        vec3 w = one - other;
        // Too near an edge for the plain difference to tell the side
        if (any(lessThanEqual(abs(w), ${NEAR_EDGE} * (abs(one) + abs(other))))) { w = vec3(side(c2, b2), side(a2, c2), side(b2, a2)); }
        if (min(w.x, min(w.y, w.z)) < 0.0 && max(w.x, max(w.y, w.z)) > 0.0) { continue; }
        float det = w.x + w.y + w.z;
        if (det == 0.0) { continue; }
        float invDet = 1.0 / det;
        float t = dot(w, vec3(dot(along, a), dot(along, b), dot(along, c))) * invDet;
        // Nearer than the hit kept; at the same place as it, the one of the two that is met from the front (SAME_PLACE)
        bool nearer = t < hit.t;
        if (${has(FEATURE_TRANSMISSION)}) {
          if ((det > 0.0) != hitFront && hit.instance != NONE && abs(t - hit.t) <= ${SAME_PLACE} * hit.t) { nearer = det > 0.0; }
        }
        if (!(t > least && nearer)) { continue; }
        // A ray that starts on the triangle's plane leaves its surface (ON_PLANE)
        if (t < nearPlane) {
          vec3 face = cross(b - a, c - a);
          float off = dot(face, a);
          if (off * off < onPlane * onPlane * dot(face, face)) { continue; }
        }
        float u = w.y * invDet;
        float v = w.z * invDet;
        // Where the material's alpha is below its cutoff the surface is not there
        uint material = materialAt(ib, triangle);
        if (${has(FEATURE_SIDES)}) {
          // A material with one side is not there for a ray that meets the other; the ray meets the front where
          // det > 0. (One product compared: telling the sides apart as integers cost 8% to 13% of a render.)
          if (det * ${f32('material', MATERIAL.side)} < 0.0) { continue; }
        }
        float cutoff = ${f32('material', MATERIAL.alphaCutoff)};
        if (cutoff > 0.0 && baseColorAt(material, triangle, u, v).a < cutoff) { continue; }
        if (${has(FEATURE_BLEND)}) {
          // A surface that is there for the share alpha of the rays: a random number of this ray and this triangle
          if (!allThere && ${u32('material', MATERIAL.blend)} != 0u) {
            float chance = float(hash32(rayKey ^ hash32(triangle + instance * 0x9e3779b9u)) >> 8u) * ${1 / 16777216};
            if (chance >= baseColorAt(material, triangle, u, v).a) { continue; }
          }
        }
        if (${has(FEATURE_PANES)} && passPanes && ${u32('material', MATERIAL.thin)} == 2u) {
          passed *= paneThrough(material, baseColorAt(material, triangle, u, v).rgb, abs(dot(normalize(cross(b - a, c - a)), normalize(dm))));
          continue;
        }
        if (${renders(RENDER.clear)} && passClear && clearThing(material)) {
          // A clear thing lets the way to a light go straight on (RENDER.clear): a thin wall as a pane does; a
          // solid's surface what is not reflected where light enters it, in its colour, and its inside by its length
          vec3 base = baseColorAt(material, triangle, u, v).rgb;
          float cosine = abs(dot(normalize(cross(b - a, c - a)), normalize(dm)));
          if (${u32('material', MATERIAL.thin)} != 0u) {
            passed *= paneThrough(material, base, cosine);
          } else {
            passed *= base * ((1.0 - dielectric(cosine, ${f32('material', MATERIAL.ior)})) * ${f32('material', MATERIAL.transmission)});
            passedDepth += ${vec3f('material', MATERIAL.attenuation)} * (det > 0.0 ? -t : t);
          }
          continue;
        }
        hit.t = t;
        hit.u = u;
        hit.v = v;
        hit.instance = instance;
        hit.triangle = triangle;
        hitFront = det > 0.0;
        if (anyHit) { return; }
      }
    } else {
      uint first = link;
      uint second = link + 1u;
      float tFirst = enter(first, om, inv, hit.t);
      float tSecond = enter(second, om, inv, hit.t);
      if (tSecond < tFirst) {
        uint n = first; first = second; second = n;
        float t = tFirst; tFirst = tSecond; tSecond = t;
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

void traverse(vec3 o, vec3 d, inout Hit hit, uint skipInstance, uint skipTriangle, bool anyHit) {
  vec3 inv = inverseOf(d);
  uint stack[${MAX_DEPTH}];
  uint top = 0u;
  uint node = 0u;
  steps = 0u;
  for (uint step = 0u; step < ${MAX_STEPS}u; step++) {
    steps += 1u;
    if (steps > ${MAX_STEPS}u) { cutoffs += 1u; return; }
    uint count = ${u32('2u * node', NODE.count, 'nodes')};
    uint link = ${u32('2u * node', NODE.link, 'nodes')};
    bool descend = false;
    if (count > 0u) {
      uint instance = link;
      for (uint item = 0u; item < 2u; item++) {
        if (item == 1u) {
          if (count == 1u) { break; }
          instance = count - 2u;
        }
        traverseMesh(instance, o, d, hit, instance == skipInstance ? skipTriangle : NONE, anyHit);
        if (anyHit && hit.instance != NONE) { return; }
      }
    } else {
      uint first = link;
      uint second = link + 1u;
      float tFirst = enter(first, o, inv, hit.t);
      float tSecond = enter(second, o, inv, hit.t);
      if (tSecond < tFirst) {
        uint n = first; first = second; second = n;
        float t = tFirst; tFirst = tSecond; tSecond = t;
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
Hit closest(vec3 o, vec3 d, float tMax, uint skipInstance, uint skipTriangle) {
  Hit hit = Hit(tMax, 0.0, 0.0, NONE, NONE);
  traverse(o, d, hit, skipInstance, skipTriangle, false);
  return hit;
}

// Whether anything lies before tMax
bool occluded(vec3 o, vec3 d, float tMax, uint skipInstance, uint skipTriangle) {
  Hit hit = Hit(tMax, 0.0, 0.0, NONE, NONE);
  traverse(o, d, hit, skipInstance, skipTriangle, true);
  return hit.instance != NONE;
}

// What reaches tMax (FEATURE_PANES, RENDER.clear): nothing where a surface lies before, else what the panes and,
// with passClear, the clear things on the way let through
vec3 through(vec3 o, vec3 d, float tMax, uint skipInstance, uint skipTriangle) {
  passPanes = true;
  passed = vec3(1.0);
  passedDepth = vec3(0.0);
  bool blocked = occluded(o, d, tMax, skipInstance, skipTriangle);
  passPanes = false;
  return blocked ? vec3(0.0) : passed * exp(-max(passedDepth, vec3(0.0)));
}

// What a pane lets through of the light that meets it at 'cosine', of the colour 'base': what its glass lets through
// (slab), all of it, since a smooth thin wall gives back what its facets lose (the surface's 'through')
vec3 paneThrough(uint material, vec3 base, float cosine) {
  float ior = ${f32('material', MATERIAL.ior)};
  // slab(vec3(dielectric(cosine, ior)), base, cosine, ior).through, written out: slab returns a struct of a later
  // module (bsdf), which GLSL cannot declare ahead
  vec3 reflected = vec3(dielectric(cosine, ior));
  float inside = sqrt(max(1.0 - (1.0 - cosine * cosine) / (ior * ior), 1e-4));
  vec3 tint = pow(base, vec3(1.0 / inside));
  vec3 kept = vec3(1.0) - reflected;
  vec3 through = tint * kept * kept / max(vec3(1.0) - reflected * reflected * tint * tint, vec3(1e-6));
  return through * ((1.0 - ${f32('material', MATERIAL.metallic)}) * ${f32('material', MATERIAL.transmission)});
}
`;
