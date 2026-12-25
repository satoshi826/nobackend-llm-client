// The voxel_remesh operator: Remesh's surface, drawn onto the mesh it is made of, with what that mesh has on it
import { heldColors, shownColors } from './colors';
import { UvLayer } from './columns';
import { at, f32, length, scale, sub, type Vec3 } from './math';
import { edgeKey, type MeshData } from './mesh';
import { voxelSurface } from './remesh';
import { TriTree, type Spot } from './tri-tree';

/** volume: the vertices are moved onto the mesh; attributes: its UV maps, colors, groups, materials and shading go over */
export function voxelRemesh(me: MeshData, { size, volume, attributes }: { size: number; volume: boolean; attributes: boolean }): MeshData {
  // Drawn from a little outside, the surface reaches into the corners the voxels cut off
  const out = voxelSurface(me, size, volume ? 0.3 : 0);
  out.calcEdges();
  const tree = new TriTree(me);
  if (volume) {
    const normals = out.vertexNormals();
    normals.forEach((n, v) => {
      const p = out.vert(v);
      const far = tree.along(p, n);
      if (far !== Infinity) out.setVert(v, [p[0] + n[0] * far, p[1] + n[1] * far, p[2] + n[2] * far]);
    });
  }
  if (attributes) transfer(me, tree, out);
  else out.sharpFace.fill(at(me.sharpFace, 0));
  return out;
}

/** Each vertex, corner, edge and face takes what the mesh has where it is nearest */
function transfer(me: MeshData, tree: TriTree, out: MeshData): void {
  const spots = me.uvLayers.length || me.colors.length || me.groups.length ? Array.from({ length: out.vertCount }, (_, v) => tree.nearest(out.vert(v))) : [];
  /** Values mixed at a spot: n for each of the mesh's vertices or corners, as index says for a corner of its triangle */
  const mixed = (values: ArrayLike<number>, n: number, spot: Spot, index: (loop: number) => number): number[] => {
    const [a = 0, b = 0, c = 0] = [0, 1, 2].map((i) => index(at(tree.loops, spot.tri * 3 + i)) * n);
    return Array.from({ length: n }, (_, k) => 0 + at(values, a + k) * spot.parts[0] + at(values, b + k) * spot.parts[1] + at(values, c + k) * spot.parts[2]);
  };
  const vertex = (l: number): number => at(me.loopVert, l);
  const corner = (l: number): number => l;
  const ofCorners = (values: ArrayLike<number>, n: number): number[] => {
    const each = spots.map((spot) => mixed(values, n, spot, corner));
    return Array.from(out.loopVert, (v) => each[v] ?? []).flat();
  };
  out.uvLayers = me.uvLayers.map((l) => new UvLayer(l.name, ofCorners(l.uv, 2)));
  out.activeUv = me.activeUv;
  out.renderUv = me.renderUv;
  out.colors = me.colors.map((c) => {
    const held = heldColors(c);
    const v = c.domain === 'POINT' ? spots.flatMap((spot) => mixed(held, 4, spot, vertex)) : ofCorners(held, 4);
    // Blender leaves out what is below a byte
    return { ...c, v: shownColors(c.type, c.type === 'BYTE_COLOR' ? v.map((x) => Math.floor(x * 255 + 1e-5) / 255) : v) };
  });
  out.groups = me.groups.map((g) => {
    const held = g.w.map((w) => Math.max(0, w));
    const inGroup = (spot: Spot): boolean => [0, 1, 2].some((i) => at(g.w, vertex(at(tree.loops, spot.tri * 3 + i))) >= 0);
    return { ...g, w: spots.map((spot) => (inGroup(spot) ? f32(at(mixed(held, 1, spot, vertex), 0)) : -1)) };
  });
  Object.assign(out, { activeColor: me.activeColor, renderColor: me.renderColor, activeGroup: me.activeGroup });

  const face = (p: Vec3): number => at(tree.faceOf, tree.nearest(p).tri);
  const mixedFaces = me.materialIndex.some((m) => m !== me.materialIndex[0]) || me.sharpFace.some((x) => x !== me.sharpFace[0]);
  for (let f = 0; f < out.faceCount; f++) {
    const from = mixedFaces ? face(out.faceCenter(f)) : 0;
    out.materialIndex[f] = at(me.materialIndex, from);
    out.sharpFace[f] = at(me.sharpFace, from);
  }
  if (!me.sharpEdge.includes(1)) return;
  // An edge takes after the one of the nearest face whose middle is nearest
  const edges = new Map<number, number>();
  me.sharpEdge.forEach((_, e) => edges.set(edgeKey(at(me.edges, e * 2), at(me.edges, e * 2 + 1)), e));
  const middle = (a: Vec3, b: Vec3): Vec3 => scale([a[0] + b[0], a[1] + b[1], a[2] + b[2]], 0.5);
  for (let e = 0; e < out.sharpEdge.length; e++) {
    const p = middle(out.vert(at(out.edges, e * 2)), out.vert(at(out.edges, e * 2 + 1)));
    const vs = me.faceVerts(face(p));
    const away = vs.map((v, i) => length(sub(middle(me.vert(v), me.vert(at(vs, (i + 1) % vs.length))), p)));
    const i = away.indexOf(Math.min(...away));
    out.sharpEdge[e] = at(me.sharpEdge, edges.get(edgeKey(at(vs, i), at(vs, (i + 1) % vs.length))) ?? -1);
  }
}
