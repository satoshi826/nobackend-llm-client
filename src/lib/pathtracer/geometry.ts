// The scene's surfaces as both renderers trace them, for prepare.ts: the trees' nodes, the triangles and what shading
// reads of them. A mesh's own part is made once for the mesh (prepareMeshes); buildGeometry puts the meshes' parts
// one after the other under a tree over the instances.
import { buildBvh, type Clip, NODE, NODE_WORDS } from './bvh.ts';
import { ATTRIBUTE, ATTRIBUTE_WORDS, EXTRA, EXTRA_WORDS, TRIANGLE, TRIANGLE_WORDS } from './layout.ts';
import type { Instance, Mesh } from './scene.ts';
import { at, cross, dot, length, sub, type Vec3 } from './vec.ts';

// ---- A mesh

/** A mesh's own part: its tree, and its triangles and their attributes in the tree's order */
export interface PreparedMesh {
  count: number;
  /** min x y z, max x y z */
  box: number[];
  /** The tree's nodes, numbered from 0 as are the triangles they hold */
  nodes: Uint32Array;
  triangles: Float32Array;
  attributes: Float32Array;
  /** Whether triangles name their own materials, and the largest they name */
  ownMaterials: boolean;
  lastMaterial: number;
  /** Whether a corner's normal is not its triangle's own */
  smooth: boolean;
  /** EXTRA_WORDS for each triangle, where the mesh has second uvs or colours */
  extras?: Float32Array;
  colored: boolean;
}

// A mesh is prepared once, so that only what moves is made again: for the object it is, and for what it holds. By
// what they hold the last scene's meshes serve the next scene's that are not the same objects: copies (a worker's
// message), or the same model read again.
const preparedMeshes = new WeakMap<Mesh, { key: string; prepared: PreparedMesh }>();
let lastScene = new Map<string, PreparedMesh>();

/** A scene's meshes, each with its own part */
export function prepareMeshes(meshes: Mesh[]): PreparedMesh[] {
  const held = new Map<string, PreparedMesh>();
  const prepared = meshes.map((mesh) => {
    let known = preparedMeshes.get(mesh);
    if (!known) {
      const key = contentKey(mesh);
      known = { key, prepared: held.get(key) ?? lastScene.get(key) ?? prepareMesh(mesh) };
      preparedMeshes.set(mesh, known);
    }
    held.set(known.key, known.prepared);
    return known.prepared;
  });
  lastScene = held;
  return prepared;
}

/**
 * A key of what a mesh holds: each array's length, and two 32-bit sums over the words of them all (6 to 10 ms for
 * 262,144 triangles; their tree takes 1.5 s)
 */
function contentKey(mesh: Mesh): string {
  const lengths: number[] = [];
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (const array of [mesh.positions, mesh.indices, mesh.normals, mesh.uvs, mesh.uvs2, mesh.colors, mesh.materials]) {
    lengths.push(array ? array.length : -1);
    if (!array) continue;
    const words = new Uint32Array(array.buffer, array.byteOffset, array.length);
    for (let i = 0; i < words.length; i++) {
      const word = at(words, i);
      a = Math.imul(a ^ word, 0x01000193);
      b = Math.imul(((b << 5) | (b >>> 27)) ^ word, 0x9e3779b1);
    }
  }
  return `${lengths.join(' ')} ${a >>> 0} ${b >>> 0}`;
}

function prepareMesh(mesh: Mesh): PreparedMesh {
  const { positions, indices } = mesh;
  const count = (indices ? indices.length : positions.length / 3) / 3;
  /** The number of the vertex at a triangle's corner */
  const vertex = (triangle: number, k: number): number => (indices ? at(indices, triangle * 3 + k) : triangle * 3 + k);
  // For the tree's builder: each triangle's corners (nine numbers) and its box. And the mesh's box.
  const corners = new Float64Array(count * 9);
  const boxes = new Float64Array(count * 6);
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) {
      const v = vertex(t, k);
      for (let axis = 0; axis < 3; axis++) corners[t * 9 + k * 3 + axis] = at(positions, v * 3 + axis);
    }
    for (let axis = 0; axis < 3; axis++) {
      const lo = Math.min(at(corners, t * 9 + axis), at(corners, t * 9 + 3 + axis), at(corners, t * 9 + 6 + axis));
      const hi = Math.max(at(corners, t * 9 + axis), at(corners, t * 9 + 3 + axis), at(corners, t * 9 + 6 + axis));
      boxes[t * 6 + axis] = lo;
      boxes[t * 6 + 3 + axis] = hi;
      box[axis] = Math.min(at(box, axis), lo);
      box[3 + axis] = Math.max(at(box, 3 + axis), hi);
    }
  }
  const corner = (triangle: number, k: number): Vec3 => [at(corners, triangle * 9 + k * 3), at(corners, triangle * 9 + k * 3 + 1), at(corners, triangle * 9 + k * 3 + 2)];
  const bvh = count > 0 ? buildBvh(boxes, triangleClip(corners)) : undefined;

  // The triangles and what goes with them, in the order the tree holds them
  const triangles = new Float32Array(count * TRIANGLE_WORDS);
  const triangleWords = new Uint32Array(triangles.buffer);
  const attributes = new Float32Array(count * ATTRIBUTE_WORDS);
  const extras = mesh.uvs2 || mesh.colors ? new Float32Array(count * EXTRA_WORDS).fill(1) : undefined;
  let lastMaterial = 0;
  let smooth = false;
  for (let i = 0; i < count; i++) {
    const source = at(bvh?.order ?? [], i);
    if (mesh.materials) {
      triangleWords[i * TRIANGLE_WORDS + TRIANGLE.material] = at(mesh.materials, source) + 1;
      lastMaterial = Math.max(lastMaterial, at(mesh.materials, source));
    }
    const c0 = corner(source, 0);
    const flat = cross(sub(corner(source, 1), c0), sub(corner(source, 2), c0));
    for (let k = 0; k < 3; k++) {
      triangles.set(corner(source, k), i * TRIANGLE_WORDS + at(TRIANGLE.corners, k));
      const v = vertex(source, k);
      attributes.set(mesh.normals ? mesh.normals.subarray(v * 3, v * 3 + 3) : flat, i * ATTRIBUTE_WORDS + at(ATTRIBUTE.normals, k));
      if (mesh.normals && !smooth) {
        const n: Vec3 = [at(mesh.normals, v * 3), at(mesh.normals, v * 3 + 1), at(mesh.normals, v * 3 + 2)];
        smooth = length(flat) > 0 && !(Math.abs(dot(n, flat)) > (1 - 1e-6) * length(n) * length(flat));
      }
      if (mesh.uvs) {
        attributes[i * ATTRIBUTE_WORDS + at(ATTRIBUTE.uvs, k * 2)] = at(mesh.uvs, v * 2);
        attributes[i * ATTRIBUTE_WORDS + at(ATTRIBUTE.uvs, k * 2 + 1)] = at(mesh.uvs, v * 2 + 1);
      }
      if (extras) {
        extras[i * EXTRA_WORDS + at(EXTRA.uvs, k * 2)] = mesh.uvs2 ? at(mesh.uvs2, v * 2) : 0;
        extras[i * EXTRA_WORDS + at(EXTRA.uvs, k * 2 + 1)] = mesh.uvs2 ? at(mesh.uvs2, v * 2 + 1) : 0;
        if (mesh.colors) extras.set(mesh.colors.subarray(v * 4, v * 4 + 4), i * EXTRA_WORDS + at(EXTRA.colors, k));
      }
    }
  }
  return { count, box, nodes: new Uint32Array(bvh?.nodes ?? new ArrayBuffer(0)), triangles, attributes, ownMaterials: !!mesh.materials, lastMaterial, smooth, extras, colored: !!mesh.colors };
}

/** For the tree's builder: the box of the part of a triangle (nine numbers each in `corners`) between two planes */
function triangleClip(corners: Float64Array): Clip {
  // The triangle cut by two planes has at most five corners; each cut reads one list and writes the other
  const a = new Float64Array(24);
  const b = new Float64Array(24);
  /** Keeps what of the polygon is on the plane's side `sign`; the corners it has then */
  const cut = (from: Float64Array, count: number, to: Float64Array, axis: number, plane: number, sign: number): number => {
    let made = 0;
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count;
      const di = sign * (at(from, i * 3 + axis) - plane);
      const dj = sign * (at(from, j * 3 + axis) - plane);
      if (di >= 0) {
        for (let k = 0; k < 3; k++) to[made * 3 + k] = at(from, i * 3 + k);
        made++;
      }
      if (di >= 0 !== dj >= 0) {
        const t = di / (di - dj);
        for (let k = 0; k < 3; k++) to[made * 3 + k] = k === axis ? plane : at(from, i * 3 + k) + t * (at(from, j * 3 + k) - at(from, i * 3 + k));
        made++;
      }
    }
    return made;
  };
  return (item, axis, low, high, out) => {
    for (let k = 0; k < 9; k++) a[k] = at(corners, item * 9 + k);
    let count = 3;
    if (low > -Infinity) count = cut(a, count, b, axis, low, 1);
    else for (let k = 0; k < 9; k++) b[k] = at(a, k);
    if (high < Infinity) count = cut(b, count, a, axis, high, -1);
    else for (let k = 0; k < count * 3; k++) a[k] = at(b, k);
    if (count === 0) return false;
    out[0] = out[1] = out[2] = Infinity;
    out[3] = out[4] = out[5] = -Infinity;
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) {
        out[k] = Math.min(at(out, k), at(a, i * 3 + k));
        out[3 + k] = Math.max(at(out, 3 + k), at(a, i * 3 + k));
      }
    }
    return true;
  };
}

// ---- The meshes in the scene

/** An instance of a mesh that has triangles */
export interface Placed {
  mesh: PreparedMesh;
  /** The number of the material its mesh's triangles have where they name none of their own */
  material: number;
  /** Object space to world and back: the three rows of each, four numbers a row */
  toWorld: ArrayLike<number>;
  toObject: Float32Array;
  /** Where its mesh is in the scene's buffers: the node its tree starts at, and the number of its first triangle */
  root: number;
  firstTriangle: number;
}

export interface Geometry {
  /** The tree over the instances (root: node 0), then each mesh's tree */
  nodes: ArrayBuffer;
  /** Each mesh's triangles and their attributes, the meshes one after the other */
  triangles: Float32Array;
  attributes: Float32Array;
  /** The instances in the order their tree holds them, and the same in the order the scene lists them */
  instances: Placed[];
  asListed: Placed[];
  /** For each mesh with second uvs or colours: EXTRA_WORDS for each of its triangles, and the number of its first triangle */
  extras: { values: Float32Array; firstTriangle: number }[];
  /** What the instances fill in world space: min x y z, max x y z */
  box: number[];
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);

export function buildGeometry(meshes: PreparedMesh[], instances: Instance[]): Geometry {
  // Where each mesh's nodes and triangles go among the meshes': one mesh after the other
  let meshNodes = 0;
  let triangleCount = 0;
  const places = meshes.map((mesh) => {
    const place = { mesh, firstNode: meshNodes, firstTriangle: triangleCount };
    meshNodes += mesh.nodes.length / NODE_WORDS;
    triangleCount += mesh.count;
    return place;
  });
  // An instance of a mesh without triangles is left out
  const used = instances.flatMap((instance) => {
    const place = places[instance.mesh];
    return place && place.mesh.count > 0 ? [{ ...place, material: instance.material, toWorld: instance.transform ?? IDENTITY }] : [];
  });
  if (used.length === 0) throw new Error('The scene has no triangles');

  // The instances' boxes in world space: the corners of the mesh's box, transformed, and a little more, since the
  // renderers take rays into the mesh's space with 32-bit floats
  const worldBoxes = new Float64Array(used.length * 6).fill(Infinity);
  const sceneBox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  used.forEach(({ mesh, toWorld }, i) => {
    for (let k = 3; k < 6; k++) worldBoxes[i * 6 + k] = -Infinity;
    for (let corner = 0; corner < 8; corner++) {
      const p = transformPoint(toWorld, [at(mesh.box, corner & 1 ? 3 : 0), at(mesh.box, corner & 2 ? 4 : 1), at(mesh.box, corner & 4 ? 5 : 2)]);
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
  const tree = buildBvh(worldBoxes);

  // Nodes: the instances' tree first, then each mesh's, their links moved to where they land
  const firstMeshNode = tree.nodeCount;
  const nodes = new ArrayBuffer((firstMeshNode + meshNodes) * NODE_WORDS * 4);
  const nodeWords = new Uint32Array(nodes);
  nodeWords.set(new Uint32Array(tree.nodes), 0);
  const triangles = new Float32Array(triangleCount * TRIANGLE_WORDS);
  const attributes = new Float32Array(triangleCount * ATTRIBUTE_WORDS);
  for (const { mesh, firstNode, firstTriangle } of places) {
    const root = firstMeshNode + firstNode;
    nodeWords.set(mesh.nodes, root * NODE_WORDS);
    for (let node = root; node < root + mesh.nodes.length / NODE_WORDS; node++) {
      // A leaf names one triangle or two (bvh.ts), a node its children
      const count = at(nodeWords, node * NODE_WORDS + NODE.count);
      nodeWords[node * NODE_WORDS + NODE.link] = at(nodeWords, node * NODE_WORDS + NODE.link) + (count > 0 ? firstTriangle : root);
      if (count > 1) nodeWords[node * NODE_WORDS + NODE.count] = count + firstTriangle;
    }
    triangles.set(mesh.triangles, firstTriangle * TRIANGLE_WORDS);
    attributes.set(mesh.attributes, firstTriangle * ATTRIBUTE_WORDS);
  }

  const asListed = used.map(({ mesh, firstNode, firstTriangle, material, toWorld }): Placed => ({ mesh, material, toWorld, toObject: invert(toWorld), root: firstMeshNode + firstNode, firstTriangle }));
  return {
    nodes,
    triangles,
    attributes,
    instances: Array.from(tree.order).flatMap((listed) => asListed[listed] ?? []),
    asListed,
    extras: places.flatMap(({ mesh, firstTriangle }) => (mesh.extras ? [{ values: mesh.extras, firstTriangle }] : [])),
    box: sceneBox
  };
}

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

/**
 * The triangles of an instance whose material is among `wanted` (for each of the scene's materials, whether it is):
 * each one's number in its mesh, the number of its material (its own, or else its instance's) and its corners in
 * world space
 */
export function* worldTriangles(instance: Placed, wanted: boolean[]): Generator<{ triangle: number; material: number; corners: [Vec3, Vec3, Vec3] }> {
  const { mesh, toWorld } = instance;
  if (!(mesh.ownMaterials ? wanted.slice(0, mesh.lastMaterial + 1).some(Boolean) : wanted[instance.material])) return;
  const words = new Uint32Array(mesh.triangles.buffer);
  const corner = (triangle: number, k: number): Vec3 => {
    const first = triangle * TRIANGLE_WORDS + at(TRIANGLE.corners, k);
    return transformPoint(toWorld, [at(mesh.triangles, first), at(mesh.triangles, first + 1), at(mesh.triangles, first + 2)]);
  };
  for (let triangle = 0; triangle < mesh.count; triangle++) {
    const own = at(words, triangle * TRIANGLE_WORDS + TRIANGLE.material);
    const material = own > 0 ? own - 1 : instance.material;
    if (wanted[material]) yield { triangle, material, corners: [corner(triangle, 0), corner(triangle, 1), corner(triangle, 2)] };
  }
}
