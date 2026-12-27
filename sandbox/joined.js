// Many meshes of one shape and material, as a scattering has them, drawn at once: each mesh drawn by itself costs the
// page's thread a few microseconds, so 10,000 of them leave the view no time to turn. The meshes stay in the graph, for
// all that finds, measures or moves them; only a camera no longer sees them. Used by the 3D view (view-3d.js, which has
// this file beside it) and the scene editor (src/features/scene-editor/three/models.ts).
import { Group, InstancedMesh, Matrix4 } from 'three';

/** The only layer of the meshes drawn at once, and one of what draws them: no camera sees it, and a ray that is to hit them enables it */
export const JOINED = 1;
/** As many alike are drawn at once: fewer cost little, and drawing at once takes shaders of its own to build */
const LEAST = 32;
const STILL = new Matrix4();

/** Whether what a material shows depends on which mesh is drawn first, as three.js orders them: thin lines of one colour do not */
const ordered = (m) => (m.transparent && !m.wireframe) || m.transmission > 0;

/** What draws the meshes alike under `root` (its matrices up to date) at once: group, to be drawn with root, not under it */
export function joinerOf(root) {
  const group = new Group();
  let drawn = new Map();
  return {
    group,
    /** Follows the meshes: where they are, what they wear, which show */
    update() {
      const sets = new Map();
      root.traverseVisible((mesh) => {
        if (!mesh.isMesh || mesh.isInstancedMesh) return;
        mesh.layers.set(0);
        const materials = [mesh.material].flat();
        if (mesh.isSkinnedMesh || mesh.morphTargetInfluences?.length || materials.some(ordered)) return;
        // A node of several materials is a group of meshes that lie in it as they are: such a group is what is placed
        const placed = mesh.parent?.isGroup && mesh.parent.parent && mesh.matrix.equals(STILL) ? mesh.parent : mesh;
        // Mirrored triangles are told apart by draw, not within one
        if (!placed.parent || placed.matrix.determinant() < 0) return;
        // Those under one parent: from there each is moved, turned and scaled alone, which the shaders' normals ask for
        const key = [placed.parent.id, mesh.geometry.id, ...materials.map((m) => m.id)].join();
        const set = sets.get(key);
        if (set) set.push([mesh, placed.matrix]);
        else sets.set(key, [[mesh, placed.matrix, placed.parent]]);
      });
      const before = drawn;
      drawn = new Map();
      for (const [key, set] of sets) {
        if (set.length < LEAST) continue;
        const [[first, , parent]] = set;
        let one = before.get(key);
        if (!one || one.instanceMatrix.count < set.length) {
          one = new InstancedMesh(first.geometry, first.material, set.length);
          Object.assign(one, { matrixWorld: parent.matrixWorld, matrixAutoUpdate: false, matrixWorldAutoUpdate: false, raycast: () => {} });
          one.layers.enable(JOINED);
        } else before.delete(key);
        set.forEach(([mesh, matrix], i) => {
          mesh.layers.set(JOINED);
          matrix.toArray(one.instanceMatrix.array, i * 16);
        });
        one.instanceMatrix.needsUpdate = true;
        Object.assign(one, { count: set.length, boundingBox: null, boundingSphere: null, castShadow: first.castShadow, receiveShadow: first.receiveShadow });
        drawn.set(key, one);
      }
      for (const one of before.values()) one.dispose();
      group.clear();
      if (drawn.size) group.add(...drawn.values());
    }
  };
}
