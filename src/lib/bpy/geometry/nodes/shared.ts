// The nodes geometry trees share with materials (Math, Mix, Color Ramp, the textures): the material's own functions,
// given a field's values on the elements in place of a surface's points
import { NODE_TYPES } from '../../scene';
import { COLOR_NODES } from '../../shader/color';
import { MATH_NODES } from '../../shader/math';
import type { NodeCall as ShaderCall, NodeFn as ShaderFn, Outputs } from '../../shader/node';
import { NOISE_NODES } from '../../shader/noise';
import { PATTERN_NODES } from '../../shader/pattern';
import type { Column, Columns } from '../../shader/points';
import { BpyError } from '../../scene';
import { constant, Field, full, POSITION, type Ctx, type Vals } from '../field';
import type { NodeCall, NodeFn, Out } from '../node';
import { WIDTH, type Kind } from '../set';

/** Map Range as in a material, but where From Min is From Max a number gives To Min, not zero */
const mapRange: ShaderFn = (c) => {
  const { Result, ...rest } = MATH_NODES.ShaderNodeMapRange?.(c) ?? {};
  if (!(Result instanceof Float32Array)) return rest;
  const [a, b, to] = [c.number('From Min'), c.number('From Max'), c.number('To Min')];
  return { Result: Result.map((x, i) => (a[i] === b[i] ? (to[i] ?? 0) : x)) };
};
const FNS: Record<string, ShaderFn | undefined> = { ...MATH_NODES, ...COLOR_NODES, ...PATTERN_NODES, ...NOISE_NODES, ShaderNodeMapRange: mapRange };
/** Those that read nothing of a surface */
const SHARED = ['ShaderNodeMath', 'ShaderNodeVectorMath', 'ShaderNodeMapRange', 'ShaderNodeClamp', 'ShaderNodeMix', 'ShaderNodeMixRGB', 'ShaderNodeValToRGB', 'ShaderNodeCombineXYZ', 'ShaderNodeSeparateXYZ', 'ShaderNodeValue', 'ShaderNodeGamma', 'ShaderNodeBlackbody', 'ShaderNodeTexNoise', 'ShaderNodeTexVoronoi', 'ShaderNodeTexWhiteNoise', 'ShaderNodeTexChecker', 'ShaderNodeTexGradient', 'ShaderNodeTexWave', 'ShaderNodeTexBrick', 'ShaderNodeTexMagic', 'ShaderNodeVectorRotate'];

const column = (v: Vals, n: number, k: number): Column => {
  const w = WIDTH[v.t];
  const a = full(v, n);
  if (w === 1) return a instanceof Float32Array ? a : Float32Array.from(a);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = a[i * w + k] ?? 0;
  return out;
};

/** A field of nothing but single values is one too, where the node does not read a place */
function folded(f: Field): Field {
  const ctx: Ctx = { domain: 'POINT', n: 1, memo: new Map() };
  const { a } = f.at(ctx);
  return ctx.missed ? f : constant(f.t, a);
}

function bridge(fn: ShaderFn): NodeFn {
  return (c: NodeCall) => {
    const { node } = c;
    const runs = new WeakMap<Map<Field, Vals>, Outputs>();
    const run = (ctx: Ctx): Outputs => {
      const have = runs.get(ctx.memo);
      if (have) return have;
      const { n } = ctx;
      const vector = (id: string): Columns => {
        const v = c.field(id, 'VECTOR').at(ctx);
        return [column(v, n, 0), column(v, n, 1), column(v, n, 2)];
      };
      const call: ShaderCall = {
        n,
        node,
        get points(): never {
          throw new BpyError('RuntimeError', `Error: The node "${c.node.name}" reads a surface, which a geometry node tree has none of`);
        },
        number: (id) => column(c.field(id, 'VALUE').at(ctx), n, 0),
        vector,
        linked: (id) => c.linked(id),
        place: () => {
          if (c.has('Vector') && c.linked('Vector')) return vector('Vector');
          const v = POSITION.at(ctx);
          return [column(v, n, 0), column(v, n, 1), column(v, n, 2)];
        },
        moved: () => call
      };
      const made = fn(call);
      runs.set(ctx.memo, made);
      return made;
    };
    const out: Record<string, Out> = {};
    for (const o of c.node.kind.outputs) {
      const t: Kind = o.t === 'VECTOR' ? 'VECTOR' : o.t === 'RGBA' ? 'RGBA' : 'VALUE';
      const field = new Field(t, (ctx) => {
        const all = run(ctx);
        const given = all[o.id];
        const v = typeof given === 'function' ? given() : given;
        if (!v) throw new BpyError('RuntimeError', `Error: The node "${c.node.name}" gives nothing at "${o.n}"`);
        const w = WIDTH[t];
        const a = new Float32Array(ctx.n * w);
        if (Array.isArray(v)) {
          for (let k = 0; k < 3; k++) {
            const col = v[k];
            for (let i = 0; i < ctx.n; i++) a[i * w + k] = col?.[i] ?? 0;
          }
          if (w === 4) for (let i = 0; i < ctx.n; i++) a[i * 4 + 3] = 1;
        } else a.set(v.subarray(0, ctx.n));
        return { t, n: ctx.n, a };
      });
      out[o.id] = () => (c.node.kind.inputs.every((s) => !c.linked(s.id) || c.field(s.id).single) ? folded(field) : field);
    }
    return out;
  };
}

export const SHARED_NODES: Record<string, NodeFn> = Object.fromEntries(SHARED.flatMap((id): [string, NodeFn][] => {
  const fn = FNS[id];
  return fn && NODE_TYPES[id] ? [[id, bridge(fn)]] : [];
}));
