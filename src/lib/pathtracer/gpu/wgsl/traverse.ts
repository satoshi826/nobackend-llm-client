// The walk through the trees (cpu/trace.ts)
import { MAX_DEPTH } from '../../bvh.ts';
import { INSTANCE, MATERIAL, TRIANGLE, TRIANGLE_WORDS } from '../../layout.ts';
import { FEATURE_BLEND, FEATURE_PANES, FEATURE_SIDES, FEATURE_TRANSMISSION, ON_PLANE, ON_PLANE_NEAR, SAME_PLACE } from '../../prepare.ts';
import { f32, has, u32, vec3f, vec4f } from './storage.ts';

/** The most nodes a ray visits before it is given up (and counted): a broken tree must not hang the GPU */
export const MAX_STEPS = 16384;
/**
 * A ray this near an edge, as a share of the two products whose difference tells the side, has the side told by a
 * difference that is the same for both triangles at the edge; the plain one is off by less than a fifth of this
 */
const NEAR_EDGE = 1e-6;

export const TRAVERSE = /* wgsl */ `
// ---- traversal (cpu/trace.ts)

struct Hit { t: f32, u: f32, v: f32, instance: u32, triangle: u32 }

fn inverse(d: vec3f) -> vec3f { return select(vec3f(1e30), 1.0 / d, abs(d) > vec3f(1e-30)); }

// Where the ray enters the node's box, or INF when it misses it or enters past tBest (and not at the same place: SAME_PLACE)
fn enter(node: u32, o: vec3f, inv: vec3f, tBest: f32) -> f32 {
  let a = (nodes[node].lo - o) * inv;
  let b = (nodes[node].hi - o) * inv;
  let lo = min(a, b);
  let hi = max(a, b);
  let tNear = max(max(lo.x, lo.y), lo.z);
  let tFar = min(min(hi.x, hi.y), hi.z) * 1.0000003;
  var past = tBest;
  if (${has(FEATURE_TRANSMISSION)}) { past = tBest * ${1 + SAME_PLACE}; }
  if (tFar >= max(tNear, 0.0) && tNear < past) { return tNear; }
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
  let om = vec3f(dot(${vec4f('ib', INSTANCE.toObject[0])}.xyz, o) + ${vec4f('ib', INSTANCE.toObject[0])}.w, dot(${vec4f('ib', INSTANCE.toObject[1])}.xyz, o) + ${vec4f('ib', INSTANCE.toObject[1])}.w, dot(${vec4f('ib', INSTANCE.toObject[2])}.xyz, o) + ${vec4f('ib', INSTANCE.toObject[2])}.w);
  let dm = vec3f(dot(${vec4f('ib', INSTANCE.toObject[0])}.xyz, d), dot(${vec4f('ib', INSTANCE.toObject[1])}.xyz, d), dot(${vec4f('ib', INSTANCE.toObject[2])}.xyz, d));
  let inv = inverse(dm);
  // Nearer to a triangle's plane than this, the ray starts on it (ON_PLANE)
  let onPlane = ${ON_PLANE} * max(max(abs(om.x), abs(om.y)), abs(om.z));
  // Only a hit this near can be of that plane (ON_PLANE_NEAR)
  let nearPlane = ${ON_PLANE_NEAR}.0 * onPlane;
  var least = 0.0;
  if (${has(FEATURE_PANES)}) { least = rayStart; }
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
  var node = ${u32('ib', INSTANCE.root)};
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
        let a = ${vec3f('p', TRIANGLE.corners[0], 'triangles')} - om;
        let b = ${vec3f('p', TRIANGLE.corners[1], 'triangles')} - om;
        let c = ${vec3f('p', TRIANGLE.corners[2], 'triangles')} - om;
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
        // Nearer than the hit kept; at the same place as it, the one of the two that is met from the front (SAME_PLACE)
        var nearer = t < (*hit).t;
        if (${has(FEATURE_TRANSMISSION)}) {
          if ((det > 0.0) != hitFront && (*hit).instance != NONE && abs(t - (*hit).t) <= ${SAME_PLACE} * (*hit).t) { nearer = det > 0.0; }
        }
        if (!(t > least && nearer)) { continue; }
        // A ray that starts on the triangle's plane leaves its surface (ON_PLANE)
        if (t < nearPlane) {
          let face = cross(b - a, c - a);
          let off = dot(face, a);
          if (off * off < onPlane * onPlane * dot(face, face)) { continue; }
        }
        let u = w.y * invDet;
        let v = w.z * invDet;
        // Where the material's alpha is below its cutoff the surface is not there
        let material = materialAt(ib, triangle);
        if (${has(FEATURE_SIDES)}) {
          // A material with one side is not there for a ray that meets the other; the ray meets the front where
          // det > 0. (One product compared: telling the sides apart as integers cost 8% to 13% of a render.)
          if (det * ${f32('material', MATERIAL.side)} < 0.0) {
            sideAt = min(sideAt, t);
            continue;
          }
        }
        let cutoff = ${f32('material', MATERIAL.alphaCutoff)};
        if (cutoff > 0.0 && baseColorAt(material, triangle, u, v).a < cutoff) { continue; }
        if (${has(FEATURE_BLEND)}) {
          // A surface that is there for the share alpha of the rays: a random number of this ray and this triangle
          if (!allThere && ${u32('material', MATERIAL.blend)} != 0u) {
            let chance = f32(hash32(rayKey ^ hash32(triangle + instance * 0x9e3779b9u)) >> 8u) * ${1 / 16777216};
            if (chance >= baseColorAt(material, triangle, u, v).a) { continue; }
          }
        }
        if (${has(FEATURE_PANES)} && passPanes && ${u32('material', MATERIAL.thin)} == 2u) {
          passed *= paneThrough(material, baseColorAt(material, triangle, u, v).rgb, abs(dot(normalize(cross(b - a, c - a)), normalize(dm))));
          continue;
        }
        (*hit).t = t;
        (*hit).u = u;
        (*hit).v = v;
        (*hit).instance = instance;
        (*hit).triangle = triangle;
        hitFront = det > 0.0;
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
  let ior = ${f32('material', MATERIAL.ior)};
  return slab(vec3f(dielectric(cosine, ior)), base, cosine, ior).through * ((1.0 - ${f32('material', MATERIAL.metallic)}) * ${f32('material', MATERIAL.transmission)});
}
`;
