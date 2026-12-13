// Turns a scene description into the buffers both renderers trace: the CPU reference reads them as they are, and the
// GPU renderer uploads them as they are, so what the tests check on the CPU is what the shader is given.
//
// Four buffers, all read-only while rendering (a device's default limit is 8 storage buffers for a shader stage; the
// renderer adds two of its own):
//   nodes       the tree over the instances (root: node 0), then one tree for each mesh over its triangles
//   triangles   corners in the mesh's space, in the order the mesh's tree holds the triangles
//   attributes  what shading reads at a hit, for each triangle in the same order (for now the corners' normals)
//   tables      a header, then the instances (in their tree's order), the materials and the lights
// Every record is a multiple of four 32-bit words.
import { buildBvh, NODE_WORDS } from './bvh.ts';
import type { Mesh, Scene } from './scene.ts';
import { at, cross, length, sub, type Vec3 } from './vec.ts';

/** Words of a triangle's corners: three of (x, y, z, w). The first w is kept for the triangle's flags (alpha test). */
export const TRIANGLE_WORDS = 12;
/** Words of a triangle's attributes: three normals (x, y, z, unused) */
export const ATTRIBUTE_WORDS = 12;
/** Words of an instance: world-to-object (3 rows of 4), object-to-world (3 rows of 4), BLAS root, material, 2 unused */
export const INSTANCE_WORDS = 28;
/** Words of a material: base color, metallic, emission, roughness */
export const MATERIAL_WORDS = 8;
/** Words of a light (one emitting triangle, in world space): corner, cdf, edge 1, area, edge 2, unused, emission, unused */
export const LIGHT_WORDS = 16;
/**
 * Words of the tables' header: where the instances, the materials and the lights start (in words) and the number of
 * lights; the lights' total power, epsilon, 2 unused; the environment's radiance, 1 unused; 4 unused
 */
export const HEADER_WORDS = 16;

export interface PreparedScene {
  nodes: ArrayBuffer;
  triangles: Float32Array;
  attributes: Float32Array;
  tables: ArrayBuffer;
}

/** The tables as the CPU reads them */
export interface Tables {
  floats: Float32Array;
  words: Uint32Array;
  /** Where each table starts, in words */
  instances: number;
  materials: number;
  lights: number;
  lightCount: number;
  /** Sum over the lights of luminance × area: a light is chosen in proportion to its share */
  totalPower: number;
  /** Hits nearer than this to a ray's start are not hits */
  epsilon: number;
  environment: Vec3;
}

export function readTables(tables: ArrayBuffer): Tables {
  const floats = new Float32Array(tables);
  const words = new Uint32Array(tables);
  return {
    floats,
    words,
    instances: at(words, 0),
    materials: at(words, 1),
    lights: at(words, 2),
    lightCount: at(words, 3),
    totalPower: at(floats, 4),
    epsilon: at(floats, 5),
    environment: [at(floats, 8), at(floats, 9), at(floats, 10)]
  };
}

export const luminance = (c: Vec3): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);

/** m (3 rows of 4) applied to a point */
function transformPoint(m: ArrayLike<number>, p: Vec3): Vec3 {
  return [
    at(m, 0) * p[0] + at(m, 1) * p[1] + at(m, 2) * p[2] + at(m, 3),
    at(m, 4) * p[0] + at(m, 5) * p[1] + at(m, 6) * p[2] + at(m, 7),
    at(m, 8) * p[0] + at(m, 9) * p[1] + at(m, 10) * p[2] + at(m, 11)
  ];
}

function invert(m: ArrayLike<number>): Float32Array {
  const a: Vec3 = [at(m, 0), at(m, 4), at(m, 8)];
  const b: Vec3 = [at(m, 1), at(m, 5), at(m, 9)];
  const c: Vec3 = [at(m, 2), at(m, 6), at(m, 10)];
  const r0 = cross(b, c);
  const r1 = cross(c, a);
  const r2 = cross(a, b);
  const det = a[0] * r0[0] + a[1] * r0[1] + a[2] * r0[2];
  if (!(Math.abs(det) > 0)) throw new Error('An instance has a transform that cannot be inverted');
  const t: Vec3 = [at(m, 3), at(m, 7), at(m, 11)];
  const out = new Float32Array(12);
  [r0, r1, r2].forEach((row, i) => {
    out[i * 4] = row[0] / det;
    out[i * 4 + 1] = row[1] / det;
    out[i * 4 + 2] = row[2] / det;
    out[i * 4 + 3] = -(row[0] * t[0] + row[1] * t[1] + row[2] * t[2]) / det;
  });
  return out;
}

/** A mesh's own part: its tree, and its triangles and their attributes in the tree's order */
interface PreparedMesh {
  count: number;
  /** min x y z, max x y z */
  box: number[];
  /** The tree's nodes, numbered from 0 as are the triangles they hold */
  nodes: Uint32Array;
  triangles: Float32Array;
  attributes: Float32Array;
}

// A mesh that stays the same object between frames is prepared once: only what moves is made again
const preparedMeshes = new WeakMap<Mesh, PreparedMesh>();

function prepareMesh(mesh: Mesh): PreparedMesh {
  const known = preparedMeshes.get(mesh);
  if (known) return known;
  const count = (mesh.indices ? mesh.indices.length : mesh.positions.length / 3) / 3;
  const corner = (triangle: number, k: number): Vec3 => {
    const v = mesh.indices ? at(mesh.indices, triangle * 3 + k) : triangle * 3 + k;
    return [at(mesh.positions, v * 3), at(mesh.positions, v * 3 + 1), at(mesh.positions, v * 3 + 2)];
  };
  const boxes = new Float64Array(count * 6);
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let t = 0; t < count; t++) {
    const corners = [corner(t, 0), corner(t, 1), corner(t, 2)];
    for (let k = 0; k < 3; k++) {
      const lo = Math.min(...corners.map((p) => p[k] ?? 0));
      const hi = Math.max(...corners.map((p) => p[k] ?? 0));
      boxes[t * 6 + k] = lo;
      boxes[t * 6 + 3 + k] = hi;
      box[k] = Math.min(at(box, k), lo);
      box[3 + k] = Math.max(at(box, 3 + k), hi);
    }
  }
  const triangles = new Float32Array(count * TRIANGLE_WORDS);
  const attributes = new Float32Array(count * ATTRIBUTE_WORDS);
  const bvh = count > 0 ? buildBvh(boxes) : null;
  for (let i = 0; i < count; i++) {
    const source = at(bvh?.order ?? [], i);
    const c0 = corner(source, 0);
    const flat = cross(sub(corner(source, 1), c0), sub(corner(source, 2), c0));
    for (let k = 0; k < 3; k++) {
      triangles.set(corner(source, k), i * TRIANGLE_WORDS + k * 4);
      const v = mesh.indices ? at(mesh.indices, source * 3 + k) : source * 3 + k;
      attributes.set(mesh.normals ? mesh.normals.subarray(v * 3, v * 3 + 3) : flat, i * ATTRIBUTE_WORDS + k * 4);
    }
  }
  const prepared = { count, box, nodes: new Uint32Array(bvh?.nodes ?? new ArrayBuffer(0)), triangles, attributes };
  preparedMeshes.set(mesh, prepared);
  return prepared;
}

export function prepareScene(scene: Scene): PreparedScene {
  const meshes = scene.meshes.map(prepareMesh);
  scene.instances.forEach((instance, i) => {
    if (!meshes[instance.mesh] || !scene.materials[instance.material]) throw new Error(`Instance ${i} names a mesh or a material the scene does not have`);
  });
  // An instance of a mesh without triangles is left out
  const placed = scene.instances.filter((instance) => (meshes[instance.mesh]?.count ?? 0) > 0);
  if (placed.length === 0) throw new Error('The scene has no triangles');

  // The instances' boxes in world space: the corners of the mesh's box, transformed, and a little more, since the
  // renderers take rays into the mesh's space with 32-bit floats
  const worldBoxes = new Float64Array(placed.length * 6).fill(Infinity);
  const sceneBox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  placed.forEach((instance, i) => {
    const box = meshes[instance.mesh]?.box ?? [];
    for (let k = 3; k < 6; k++) worldBoxes[i * 6 + k] = -Infinity;
    for (let corner = 0; corner < 8; corner++) {
      const p = transformPoint(instance.transform ?? IDENTITY, [at(box, corner & 1 ? 3 : 0), at(box, corner & 2 ? 4 : 1), at(box, corner & 4 ? 5 : 2)]);
      for (let k = 0; k < 3; k++) {
        worldBoxes[i * 6 + k] = Math.min(at(worldBoxes, i * 6 + k), at(p, k));
        worldBoxes[i * 6 + 3 + k] = Math.max(at(worldBoxes, i * 6 + 3 + k), at(p, k));
      }
    }
    for (let k = 0; k < 3; k++) {
      const lo = at(worldBoxes, i * 6 + k);
      const hi = at(worldBoxes, i * 6 + 3 + k);
      const pad = 1e-5 * Math.max(Math.abs(lo), Math.abs(hi), hi - lo);
      worldBoxes[i * 6 + k] = lo - pad;
      worldBoxes[i * 6 + 3 + k] = hi + pad;
      sceneBox[k] = Math.min(at(sceneBox, k), lo);
      sceneBox[3 + k] = Math.max(at(sceneBox, 3 + k), hi);
    }
  });
  const tlas = buildBvh(worldBoxes);

  // Nodes: the instances' tree first, then each mesh's, their links moved to where they land
  let nodeCount = tlas.nodeCount;
  let triangleCount = 0;
  const placement = meshes.map((m) => {
    const where = { root: nodeCount, firstTriangle: triangleCount };
    nodeCount += m.nodes.length / NODE_WORDS;
    triangleCount += m.count;
    return where;
  });
  const nodes = new ArrayBuffer(nodeCount * NODE_WORDS * 4);
  const nodeWords = new Uint32Array(nodes);
  nodeWords.set(new Uint32Array(tlas.nodes), 0);
  const triangles = new Float32Array(triangleCount * TRIANGLE_WORDS);
  const attributes = new Float32Array(triangleCount * ATTRIBUTE_WORDS);
  meshes.forEach((m, i) => {
    const { root, firstTriangle } = placement[i] ?? { root: 0, firstTriangle: 0 };
    nodeWords.set(m.nodes, root * NODE_WORDS);
    for (let node = root; node < root + m.nodes.length / NODE_WORDS; node++) {
      const leaf = at(nodeWords, node * NODE_WORDS + 7) > 0;
      nodeWords[node * NODE_WORDS + 3] = at(nodeWords, node * NODE_WORDS + 3) + (leaf ? firstTriangle : root);
    }
    triangles.set(m.triangles, firstTriangle * TRIANGLE_WORDS);
    attributes.set(m.attributes, firstTriangle * ATTRIBUTE_WORDS);
  });

  // Tables: header, instances, materials, lights
  const instanceRecords = new ArrayBuffer(placed.length * INSTANCE_WORDS * 4);
  const instanceFloats = new Float32Array(instanceRecords);
  const instanceWords = new Uint32Array(instanceRecords);
  const lightList: number[] = [];
  let totalPower = 0;
  tlas.order.forEach((source, i) => {
    const instance = placed[source];
    const m = instance && meshes[instance.mesh];
    const where = instance && placement[instance.mesh];
    const material = instance && scene.materials[instance.material];
    if (!instance || !m || !where || !material) return;
    const toWorld = instance.transform ?? IDENTITY;
    instanceFloats.set(invert(toWorld), i * INSTANCE_WORDS);
    instanceFloats.set(toWorld, i * INSTANCE_WORDS + 12);
    instanceWords[i * INSTANCE_WORDS + 24] = where.root;
    instanceWords[i * INSTANCE_WORDS + 25] = instance.material;
    if (luminance(material.emission) <= 0) return;
    for (let t = 0; t < m.count; t++) {
      const corner = (k: number): Vec3 =>
        transformPoint(toWorld, [at(m.triangles, t * TRIANGLE_WORDS + k * 4), at(m.triangles, t * TRIANGLE_WORDS + k * 4 + 1), at(m.triangles, t * TRIANGLE_WORDS + k * 4 + 2)]);
      const v0 = corner(0);
      const e1 = sub(corner(1), v0);
      const e2 = sub(corner(2), v0);
      const area = length(cross(e1, e2)) / 2;
      if (!(area > 0)) continue;
      totalPower += luminance(material.emission) * area;
      lightList.push(...v0, totalPower, ...e1, area, ...e2, 0, ...material.emission, 0);
    }
  });
  const lightCount = lightList.length / LIGHT_WORDS;
  // The running sums become chances; the last is exactly 1, so a random number below 1 always finds a light
  for (let i = 0; i < lightCount; i++) lightList[i * LIGHT_WORDS + 3] = i === lightCount - 1 ? 1 : at(lightList, i * LIGHT_WORDS + 3) / totalPower;

  const instancesAt = HEADER_WORDS;
  const materialsAt = instancesAt + placed.length * INSTANCE_WORDS;
  const lightsAt = materialsAt + scene.materials.length * MATERIAL_WORDS;
  const tables = new ArrayBuffer((lightsAt + lightCount * LIGHT_WORDS) * 4);
  const floats = new Float32Array(tables);
  const words = new Uint32Array(tables);
  const extent = length([at(sceneBox, 3) - at(sceneBox, 0), at(sceneBox, 4) - at(sceneBox, 1), at(sceneBox, 5) - at(sceneBox, 2)]);
  words.set([instancesAt, materialsAt, lightsAt, lightCount]);
  floats.set([totalPower, extent * 1e-5], 4);
  floats.set(scene.environment, 8);
  words.set(instanceWords, instancesAt);
  scene.materials.forEach((material, i) => {
    floats.set([...material.baseColor, material.metallic, ...material.emission, material.roughness], materialsAt + i * MATERIAL_WORDS);
  });
  floats.set(lightList, lightsAt);
  return { nodes, triangles, attributes, tables };
}
