// The UV Warp modifier: the UVs moved, turned and scaled about a center, then as one object lies seen from another
import { influence } from './influence';
import { at, f32, invert, mul, transformPoint, type Vec3 } from './math';
import type { MeshData } from './mesh';
import { targetPlace } from './mod-hook';
import type { Settings } from './modifiers';
import { Obj } from './scene';

export function uvWarp(me: MeshData, s: Settings): MeshData {
  const layer = me.uvLayers.find((l) => l.name === s.str('uv_layer')) ?? me.uvLayers[me.activeUv];
  if (!layer) return me;
  const [cu = 0, cv = 0] = s.nums('center');
  const [du = 0, dv = 0] = s.nums('offset');
  const [su = 1, sv = 1] = s.nums('scale');
  const angle = s.num('rotation');
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const [from, to] = [s.get('object_from'), s.get('object_to')];
  const seen = from instanceof Obj && to instanceof Obj ? mul(invert(targetPlace(to, s.get('bone_to'))), targetPlace(from, s.get('bone_from'))) : undefined;
  const [u, v] = ['XYZ'.indexOf(s.str('axis_u')), 'XYZ'.indexOf(s.str('axis_v'))];
  const warp = (x: number, y: number): [number, number] => {
    const [a, b] = [x - cu + du, y - cv + dv];
    let [p, q] = [(a * cos - b * sin) * su, (a * sin + b * cos) * sv];
    if (seen) {
      const point: Vec3 = [0, 0, 0];
      point[u] = p;
      point[v] = q;
      const moved = transformPoint(seen, point);
      [p, q] = [at(moved, u), at(moved, v)];
    }
    return [p + cu, q + cv];
  };
  const share = influence(me.groups, s);
  const uv = layer.uv;
  me.loopVert.forEach((vert, l) => {
    const [x, y] = [at(uv, l * 2), at(uv, l * 2 + 1)];
    const [p, q] = warp(x, y);
    const w = share(vert);
    uv[l * 2] = f32(x + (p - x) * w);
    uv[l * 2 + 1] = f32(y + (q - y) * w);
  });
  return me;
}
