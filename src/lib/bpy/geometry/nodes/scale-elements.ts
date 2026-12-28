// Scale Elements: the selected faces, or edges, that hang together scaled as one about their middle
import { add, at, dot, length, normalize, scale, sub, type Vec3 } from '../../math';
import { ctxOf, pick, POSITION, type Vals } from '../field';
import type { NodeFn } from '../node';
import { GeoMesh } from '../set';
import { meshNode } from './mesh-ops';

export const SCALE_NODES: Record<string, NodeFn> = {
  GeometryNodeScaleElements: (c) => {
    const faces = c.prop('domain') === 'FACE';
    const mode = c.text('Scale Mode');
    const single = mode === 'Single Axis';
    return {
      Geometry: meshNode(c, 'Geometry', (mesh) => {
        // As in Blender, with nothing chosen all stays
        if (!mode) return mesh;
        const { me } = mesh;
        const ctx = ctxOf({ k: 'MESH', mesh }, faces ? 'FACE' : 'EDGE');
        const sel = c.field('Selection').at(ctx);
        const vertsOf = (i: number): number[] => (faces ? me.faceVerts(i) : [at(me.edges, i * 2), at(me.edges, i * 2 + 1)]);
        const taken = Array.from({ length: ctx.n }, (_, i) => i).filter((i) => pick(sel, i));
        // Which vertex stands for all those a vertex hangs together with
        const root = Array.from({ length: me.vertCount }, (_, v) => v);
        const rootOf = (v: number): number => {
          let r = v;
          while (at(root, r) !== r) r = at(root, r);
          root[v] = r;
          return r;
        };
        for (const i of taken) {
          const [first = 0, ...rest] = vertsOf(i);
          for (const v of rest) root[rootOf(v)] = rootOf(first);
        }
        const parts = new Map<number, number[]>();
        for (const i of taken) {
          const r = rootOf(vertsOf(i)[0] ?? 0);
          parts.set(r, [...(parts.get(r) ?? []), i]);
        }
        const [by, axes] = [c.field('Scale').at(ctx), c.field('Axis').at(ctx)];
        const middles = (c.linked('Center') ? c.field('Center') : POSITION).at(ctx);
        const vec = (v: Vals, i: number): Vec3 => [pick(v, i, 0), pick(v, i, 1), pick(v, i, 2)];
        const co = Float32Array.from(me.co);
        for (const part of parts.values()) {
          const mean = (value: (i: number) => Vec3): Vec3 => scale(part.map(value).reduce(add, [0, 0, 0]), 1 / part.length);
          const [size] = mean((i) => [pick(by, i), 0, 0]);
          const middle = mean((i) => vec(middles, i));
          const way = mean((i) => vec(axes, i));
          const axis: Vec3 = length(way) > 0 ? normalize(way) : [1, 0, 0];
          for (const v of new Set(part.flatMap(vertsOf))) {
            const from = sub(me.vert(v), middle);
            co.set(single ? add(me.vert(v), scale(axis, dot(axis, from) * (size - 1))) : add(middle, scale(from, size)), v * 3);
          }
        }
        const out = new GeoMesh(me, mesh.attrs, mesh.each).copy();
        out.me.co = co;
        return out;
      })
    };
  }
};
