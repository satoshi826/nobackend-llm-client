// What a modifier's texture says at each vertex of the mesh it gets, as Blender 5.3 places the texture
import { at, invert, mul, transformPoint, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { targetPlace } from './mod-hook';
import type { Settings } from './modifiers';
import { Obj, Texture } from './scene';
import { shadeOf, type Shade } from './texture';

/** Where on the texture each vertex is, by the modifier's texture_coords */
function places(me: MeshData, s: Settings, o: Obj): (v: number) => Vec3 {
  const local = (v: number) => me.vert(v);
  const inSpace = (space: ReturnType<typeof mul>) => (v: number) => transformPoint(space, me.vert(v));
  const coords = s.str('texture_coords');
  if (coords === 'GLOBAL') return inSpace(o.matrixWorld);
  const target = s.get('texture_coords_object');
  if (coords === 'OBJECT' && target instanceof Obj) return inSpace(mul(invert(targetPlace(target, s.get('texture_coords_bone'))), o.matrixWorld));
  const layer = coords === 'UV' ? (me.uvLayers.find((l) => l.name === s.str('uv_layer')) ?? me.uvLayers[me.activeUv]) : undefined;
  if (!layer) return local;
  // A vertex takes the UV of its first face's corner, from -1 to 1 over the image; one on no face takes the middle
  const uv: (Vec3 | undefined)[] = [];
  for (let f = 0; f < me.faceCount; f++) {
    const start = at(me.loopStart, f);
    me.faceVerts(f).forEach((v, i) => {
      uv[v] ??= [at(layer.uv, (start + i) * 2) * 2 - 1, at(layer.uv, (start + i) * 2 + 1) * 2 - 1, 0];
    });
  }
  return (v) => uv[v] ?? [0, 0, 0];
}

/** The modifier's texture at a vertex, 1 everywhere without one */
export function textureShare(me: MeshData, s: Settings, o: Obj): (v: number) => number {
  const shade = textureShade(me, s, o);
  return shade ? (v) => shade(v).value : () => 1;
}
export function textureShade(me: MeshData, s: Settings, o: Obj): ((v: number) => Shade) | undefined {
  const texture = s.get('texture');
  if (!(texture instanceof Texture)) return undefined;
  const [shade, place] = [shadeOf(texture), places(me, s, o)];
  return (v) => shade(place(v));
}
