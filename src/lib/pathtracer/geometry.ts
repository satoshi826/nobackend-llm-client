// The scene's surfaces as both renderers trace them, for prepare.ts: the trees' nodes, the triangles and what shading
// reads of them. A mesh's own part is made once for the mesh (prepareMeshes); placeMeshes puts the instances
// over them, and joinMeshes the meshes' parts one after the other under the instances' tree.
import { buildBvh, type Clip, NODE, NODE_WORDS, refitBvh } from './bvh.ts';
import { ATTRIBUTE, ATTRIBUTE_WORDS, EXTRA, EXTRA_WORDS, TRIANGLE, TRIANGLE_WORDS } from './layout.ts';
import type { Instance, Mesh } from './scene.ts';
import { at, cross, dot, length, type Vec3 } from './vec.ts';

// ---- A mesh

/** A mesh's own part: its tree, and its triangles and their attributes in the tree's order */
export interface PreparedMesh {
  count: number;
  /** min x y z, max x y z */
  box: number[];
  /** The tree's nodes, numbered from 0 as are the triangles they hold */
  nodes: Uint32Array;
  triangles: Float32Array;
  /** The triangles' corners at rest, as `triangles` has them, where the mesh has them (Mesh.rest) */
  rest?: Float32Array;
  attributes: Float32Array;
  /** Whether triangles name their own materials, and the largest they name */
  ownMaterials: boolean;
  lastMaterial: number;
  /** Whether a corner's normal is not its triangle's own */
  smooth: boolean;
  /** EXTRA_WORDS for each triangle, where the mesh has second uvs or colours */
  extras?: Float32Array;
  colored: boolean;
  /** The three vertices of each triangle, as `triangles` has them, where the mesh says where it is at rest: it may come posed otherwise (reposeMesh) */
  vertices?: Uint32Array;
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
 * 262,144 triangles; their tree takes 0.5 s)
 */
function contentKey(mesh: Mesh): string {
  const lengths: number[] = [];
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (const array of [mesh.positions, mesh.rest, mesh.indices, mesh.normals, mesh.uvs, mesh.uvs2, mesh.colors, mesh.materials]) {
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
  const { positions, rest: resting, indices, normals, uvs, uvs2, colors, materials } = mesh;
  const count = (indices ? indices.length : positions.length / 3) / 3;
  // For the tree's builder: each triangle's corners (nine numbers) and its box. And the mesh's box.
  const corners = new Float64Array(count * 9);
  const boxes = new Float64Array(count * 6);
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) {
      const v = indices ? (indices[t * 3 + k] ?? 0) : t * 3 + k;
      for (let axis = 0; axis < 3; axis++) corners[t * 9 + k * 3 + axis] = positions[v * 3 + axis] ?? 0;
    }
    for (let axis = 0; axis < 3; axis++) {
      const [a, b, c] = [corners[t * 9 + axis] ?? 0, corners[t * 9 + 3 + axis] ?? 0, corners[t * 9 + 6 + axis] ?? 0];
      const lo = Math.min(a, b, c);
      const hi = Math.max(a, b, c);
      boxes[t * 6 + axis] = lo;
      boxes[t * 6 + 3 + axis] = hi;
      box[axis] = Math.min(box[axis] ?? 0, lo);
      box[3 + axis] = Math.max(box[3 + axis] ?? 0, hi);
    }
  }
  const bvh = count > 0 ? buildBvh(boxes, triangleClip(corners)) : undefined;

  // The triangles and what goes with them, in the order the tree holds them
  const triangles = new Float32Array(count * TRIANGLE_WORDS);
  const triangleWords = new Uint32Array(triangles.buffer);
  const rest = resting ? new Float32Array(count * TRIANGLE_WORDS) : undefined;
  const attributes = new Float32Array(count * ATTRIBUTE_WORDS);
  const extras = uvs2 || colors ? new Float32Array(count * EXTRA_WORDS).fill(1) : undefined;
  const vertices = resting ? new Uint32Array(count * 3) : undefined;
  let lastMaterial = 0;
  let smooth = false;
  for (let i = 0; i < count; i++) {
    const source = bvh?.order[i] ?? 0;
    if (materials) {
      const material = materials[source] ?? 0;
      triangleWords[i * TRIANGLE_WORDS + TRIANGLE.material] = material + 1;
      lastMaterial = Math.max(lastMaterial, material);
    }
    // The triangle's own normal: the cross product of two of its edges
    const c = source * 9;
    const [ux, uy, uz] = [(corners[c + 3] ?? 0) - (corners[c] ?? 0), (corners[c + 4] ?? 0) - (corners[c + 1] ?? 0), (corners[c + 5] ?? 0) - (corners[c + 2] ?? 0)];
    const [vx, vy, vz] = [(corners[c + 6] ?? 0) - (corners[c] ?? 0), (corners[c + 7] ?? 0) - (corners[c + 1] ?? 0), (corners[c + 8] ?? 0) - (corners[c + 2] ?? 0)];
    const flat: Vec3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (let k = 0; k < 3; k++) {
      const v = indices ? (indices[source * 3 + k] ?? 0) : source * 3 + k;
      const corner = i * TRIANGLE_WORDS + at(TRIANGLE.corners, k);
      const normal = i * ATTRIBUTE_WORDS + at(ATTRIBUTE.normals, k);
      if (vertices) vertices[i * 3 + k] = v;
      for (let axis = 0; axis < 3; axis++) {
        triangles[corner + axis] = corners[c + k * 3 + axis] ?? 0;
        if (rest) rest[corner + axis] = resting?.[v * 3 + axis] ?? 0;
        attributes[normal + axis] = normals ? (normals[v * 3 + axis] ?? 0) : (flat[axis] ?? 0);
      }
      if (normals && !smooth) {
        const n: Vec3 = [normals[v * 3] ?? 0, normals[v * 3 + 1] ?? 0, normals[v * 3 + 2] ?? 0];
        smooth = length(flat) > 0 && !(Math.abs(dot(n, flat)) > (1 - 1e-6) * length(n) * length(flat));
      }
      if (uvs) {
        attributes[i * ATTRIBUTE_WORDS + at(ATTRIBUTE.uvs, k * 2)] = uvs[v * 2] ?? 0;
        attributes[i * ATTRIBUTE_WORDS + at(ATTRIBUTE.uvs, k * 2 + 1)] = uvs[v * 2 + 1] ?? 0;
      }
      if (extras) {
        extras[i * EXTRA_WORDS + at(EXTRA.uvs, k * 2)] = uvs2 ? (uvs2[v * 2] ?? 0) : 0;
        extras[i * EXTRA_WORDS + at(EXTRA.uvs, k * 2 + 1)] = uvs2 ? (uvs2[v * 2 + 1] ?? 0) : 0;
        if (colors) for (let channel = 0; channel < 4; channel++) extras[i * EXTRA_WORDS + at(EXTRA.colors, k) + channel] = colors[v * 4 + channel] ?? 0;
      }
    }
  }
  return { count, box, nodes: new Uint32Array(bvh?.nodes ?? new ArrayBuffer(0)), triangles, rest, attributes, ownMaterials: !!materials, lastMaterial, smooth, extras, colored: !!colors, ...(vertices ? { vertices } : {}) };
}

/**
 * A mesh's part where the mesh is posed otherwise: the same triangles of the same vertices, which are elsewhere and
 * face otherwise (positions, normals: as Mesh has them). Its tree is the one it has, with its boxes around the
 * triangles where they are now: in a time that grows with the triangles alone, a hundredth of a new tree's.
 */
export function reposeMesh(prepared: PreparedMesh, positions: Float32Array, normals?: Float32Array): PreparedMesh {
  const { count, vertices } = prepared;
  if (!vertices) throw new Error('A mesh that does not say where it is at rest cannot be posed otherwise');
  const triangles = prepared.triangles.slice();
  const attributes = prepared.attributes.slice();
  const boxes = new Float64Array(count * 6);
  const box = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  const [corner0, corner1, corner2] = TRIANGLE.corners;
  const [normal0, normal1, normal2] = ATTRIBUTE.normals;
  if (corner0 === undefined || corner1 === undefined || corner2 === undefined || normal0 === undefined || normal1 === undefined || normal2 === undefined) throw new Error('unreachable');
  // (plain numbers and no array made for a triangle: this runs for every frame of a figure that moves)
  const flat = new Float64Array(3);
  for (let i = 0; i < count; i++) {
    const [a, b, c] = [(vertices[i * 3] ?? 0) * 3, (vertices[i * 3 + 1] ?? 0) * 3, (vertices[i * 3 + 2] ?? 0) * 3];
    const [triangle, attribute] = [i * TRIANGLE_WORDS, i * ATTRIBUTE_WORDS];
    if (!normals) {
      const ux = (positions[b] ?? 0) - (positions[a] ?? 0);
      const uy = (positions[b + 1] ?? 0) - (positions[a + 1] ?? 0);
      const uz = (positions[b + 2] ?? 0) - (positions[a + 2] ?? 0);
      const vx = (positions[c] ?? 0) - (positions[a] ?? 0);
      const vy = (positions[c + 1] ?? 0) - (positions[a + 1] ?? 0);
      const vz = (positions[c + 2] ?? 0) - (positions[a + 2] ?? 0);
      flat[0] = uy * vz - uz * vy;
      flat[1] = uz * vx - ux * vz;
      flat[2] = ux * vy - uy * vx;
    }
    for (let axis = 0; axis < 3; axis++) {
      const pa = positions[a + axis] ?? 0;
      const pb = positions[b + axis] ?? 0;
      const pc = positions[c + axis] ?? 0;
      const lo = pa < pb ? (pa < pc ? pa : pc) : pb < pc ? pb : pc;
      const hi = pa > pb ? (pa > pc ? pa : pc) : pb > pc ? pb : pc;
      boxes[i * 6 + axis] = lo;
      boxes[i * 6 + 3 + axis] = hi;
      if (lo < (box[axis] ?? 0)) box[axis] = lo;
      if (hi > (box[3 + axis] ?? 0)) box[3 + axis] = hi;
      triangles[triangle + corner0 + axis] = pa;
      triangles[triangle + corner1 + axis] = pb;
      triangles[triangle + corner2 + axis] = pc;
      attributes[attribute + normal0 + axis] = normals ? (normals[a + axis] ?? 0) : (flat[axis] ?? 0);
      attributes[attribute + normal1 + axis] = normals ? (normals[b + axis] ?? 0) : (flat[axis] ?? 0);
      attributes[attribute + normal2 + axis] = normals ? (normals[c + axis] ?? 0) : (flat[axis] ?? 0);
    }
  }
  const nodes = prepared.nodes.slice();
  refitBvh(nodes, boxes);
  return { ...prepared, box: Array.from(box), nodes, triangles, attributes };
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
      const j = i + 1 === count ? 0 : i + 1;
      const di = sign * ((from[i * 3 + axis] ?? 0) - plane);
      const dj = sign * ((from[j * 3 + axis] ?? 0) - plane);
      if (di >= 0) {
        for (let k = 0; k < 3; k++) to[made * 3 + k] = from[i * 3 + k] ?? 0;
        made++;
      }
      if (di >= 0 !== dj >= 0) {
        const t = di / (di - dj);
        for (let k = 0; k < 3; k++) to[made * 3 + k] = k === axis ? plane : (from[i * 3 + k] ?? 0) + t * ((from[j * 3 + k] ?? 0) - (from[i * 3 + k] ?? 0));
        made++;
      }
    }
    return made;
  };
  return (item, axis, low, high, out) => {
    for (let k = 0; k < 9; k++) a[k] = corners[item * 9 + k] ?? 0;
    let count = 3;
    if (low > -Infinity) count = cut(a, count, b, axis, low, 1);
    else for (let k = 0; k < 9; k++) b[k] = a[k] ?? 0;
    if (high < Infinity) count = cut(b, count, a, axis, high, -1);
    else for (let k = 0; k < count * 3; k++) a[k] = b[k] ?? 0;
    if (count === 0) return false;
    out[0] = out[1] = out[2] = Infinity;
    out[3] = out[4] = out[5] = -Infinity;
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) {
        out[k] = Math.min(out[k] ?? 0, a[i * 3 + k] ?? 0);
        out[3 + k] = Math.max(out[3 + k] ?? 0, a[i * 3 + k] ?? 0);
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
  /** Its number among the instances that have triangles, as the scene lists them */
  listed: number;
}

/** The meshes of a scene where its instances have them */
export interface Placing {
  /**
   * The tree over the instances (root: node 0), in the room the largest tree over as many takes: the meshes' trees
   * come after it, so they stay where they are when the instances move
   */
  top: ArrayBuffer;
  /** The instances in the order their tree holds them, and the same in the order the scene lists them */
  instances: Placed[];
  asListed: Placed[];
  /** For each mesh with second uvs or colours: EXTRA_WORDS for each of its triangles, and the number of its first triangle */
  extras: { values: Float32Array; firstTriangle: number }[];
  /** The triangles of all the meshes */
  triangleCount: number;
  /** What the instances fill in world space: min x y z, max x y z */
  box: number[];
}

/** The meshes' parts as the scene's buffers have them, one mesh after the other */
export interface Joined {
  /** The tree over the instances, then each mesh's tree */
  nodes: ArrayBuffer;
  triangles: Float32Array;
  /** The triangles at rest, where a mesh has them */
  rest?: Float32Array;
  attributes: Float32Array;
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);

/** Where each mesh's nodes and triangles are among the meshes': its first node, counted from the first mesh's, and its first triangle */
function placesOf(meshes: PreparedMesh[]): { places: { mesh: PreparedMesh; firstNode: number; firstTriangle: number }[]; meshNodes: number; triangleCount: number } {
  let meshNodes = 0;
  let triangleCount = 0;
  const places = meshes.map((mesh) => {
    const place = { mesh, firstNode: meshNodes, firstTriangle: triangleCount };
    meshNodes += mesh.nodes.length / NODE_WORDS;
    triangleCount += mesh.count;
    return place;
  });
  return { places, meshNodes, triangleCount };
}

/** The instances over the meshes: what changes when one moves, and nothing that takes long */
export function placeMeshes(meshes: PreparedMesh[], instances: Instance[]): Placing {
  const { places, triangleCount } = placesOf(meshes);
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
  // A tree over n things has 2n - 1 nodes at most
  const firstMeshNode = 2 * used.length - 1;
  const top = new ArrayBuffer(firstMeshNode * NODE_WORDS * 4);
  new Uint32Array(top).set(new Uint32Array(tree.nodes, 0, tree.nodeCount * NODE_WORDS));

  const asListed = used.map(({ mesh, firstNode, firstTriangle, material, toWorld }, listed): Placed => ({ mesh, material, toWorld, toObject: invert(toWorld), root: firstMeshNode + firstNode, firstTriangle, listed }));
  return {
    top,
    instances: Array.from(tree.order).flatMap((listed) => asListed[listed] ?? []),
    asListed,
    extras: places.flatMap(({ mesh, firstTriangle }) => (mesh.extras ? [{ values: mesh.extras, firstTriangle }] : [])),
    triangleCount,
    box: sceneBox
  };
}

/** The scene's buffers of the meshes' parts, under the instances' tree `top` (placeMeshes) */
export function joinMeshes(meshes: PreparedMesh[], top: ArrayBuffer): Joined {
  const { places, meshNodes, triangleCount } = placesOf(meshes);
  // Nodes: the instances' tree first, then each mesh's, their links moved to where they land
  const firstMeshNode = top.byteLength / (NODE_WORDS * 4);
  const nodes = new ArrayBuffer((firstMeshNode + meshNodes) * NODE_WORDS * 4);
  const nodeWords = new Uint32Array(nodes);
  nodeWords.set(new Uint32Array(top), 0);
  const triangles = new Float32Array(triangleCount * TRIANGLE_WORDS);
  const rest = meshes.some((mesh) => mesh.rest) ? new Float32Array(triangleCount * TRIANGLE_WORDS) : undefined;
  const attributes = new Float32Array(triangleCount * ATTRIBUTE_WORDS);
  for (const { mesh, firstNode, firstTriangle } of places) {
    nodeWords.set(nodesAt(mesh, firstMeshNode + firstNode, firstTriangle), (firstMeshNode + firstNode) * NODE_WORDS);
    triangles.set(mesh.triangles, firstTriangle * TRIANGLE_WORDS);
    rest?.set(mesh.rest ?? mesh.triangles, firstTriangle * TRIANGLE_WORDS);
    attributes.set(mesh.attributes, firstTriangle * ATTRIBUTE_WORDS);
  }
  return { nodes, triangles, ...(rest ? { rest } : {}), attributes };
}

/** A mesh's tree as the scene's buffers have it: its links moved to where its nodes (from `root` on) and its triangles land */
function nodesAt(mesh: PreparedMesh, root: number, firstTriangle: number): Uint32Array {
  const nodes = mesh.nodes.slice();
  for (let node = 0; node < nodes.length / NODE_WORDS; node++) {
    // A leaf names one triangle or two (bvh.ts), a node its children
    const count = at(nodes, node * NODE_WORDS + NODE.count);
    nodes[node * NODE_WORDS + NODE.link] = at(nodes, node * NODE_WORDS + NODE.link) + (count > 0 ? firstTriangle : root);
    if (count > 1) nodes[node * NODE_WORDS + NODE.count] = count + firstTriangle;
  }
  return nodes;
}

/** A mesh's part of the scene's buffers (Joined), and where it is written there: its first node and its first triangle */
export interface MeshPart {
  node: number;
  triangle: number;
  nodes: Uint32Array;
  triangles: Float32Array;
  attributes: Float32Array;
}

/** The parts of the scene's buffers that the meshes of those numbers have, under the instances' tree `top` */
export function meshParts(meshes: PreparedMesh[], top: ArrayBuffer, which: number[]): MeshPart[] {
  const { places } = placesOf(meshes);
  const firstMeshNode = top.byteLength / (NODE_WORDS * 4);
  return which.flatMap((number) => {
    const place = places[number];
    if (!place) return [];
    const { mesh, firstNode, firstTriangle } = place;
    return [{ node: firstMeshNode + firstNode, triangle: firstTriangle, nodes: nodesAt(mesh, firstMeshNode + firstNode, firstTriangle), triangles: mesh.triangles, attributes: mesh.attributes }];
  });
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
