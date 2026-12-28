// What a material's surface looks like at some points, as glTF's PBR says it: every shader and mix of them as one color
// with how metallic, rough and clear it is
import { type ShaderNode } from '../scene';
import { cannot, type Evaluation } from './evaluate';
import { filled, type Column, type Columns } from './points';

/** Each is worked out when it is asked for */
export interface Look {
  color: () => Columns;
  metal: () => Column;
  rough: () => Column;
  /** How much of the light goes through it, as through glass */
  through: () => Column;
  /** How much it mirrors beside its color, 0.5 as most things do */
  gloss: () => Column;
  /** How much of it is there: what is behind shows through the rest */
  alpha: () => Column;
  /** The light it gives */
  glow: () => Columns;
  /** The way it faces, in the world, where nodes turn it */
  normal?: () => Columns;
  /** Whether it is light and nothing else */
  light?: boolean;
}

/** The inputs of the shaders a glTF knows no other way: their color, how rough they are where it is an input, and what they are else */
interface Kind {
  color: string;
  rough?: string;
  metal?: number;
  through?: number;
  gloss?: number;
}
const KINDS: Record<string, Kind | undefined> = {
  ShaderNodeBsdfDiffuse: { color: 'Color' },
  ShaderNodeBsdfTranslucent: { color: 'Color' },
  ShaderNodeSubsurfaceScattering: { color: 'Color' },
  ShaderNodeBsdfSheen: { color: 'Color' },
  ShaderNodeBsdfToon: { color: 'Color' },
  ShaderNodeBsdfHair: { color: 'Color', gloss: 0.5 },
  ShaderNodeBsdfHairPrincipled: { color: 'Color', rough: 'Roughness', gloss: 0.5 },
  ShaderNodeEeveeSpecular: { color: 'Base Color', rough: 'Roughness', gloss: 0.5 },
  ShaderNodeBsdfAnisotropic: { color: 'Color', rough: 'Roughness', metal: 1, gloss: 0.5 },
  ShaderNodeBsdfMetallic: { color: 'Base Color', rough: 'Roughness', metal: 1, gloss: 0.5 },
  ShaderNodeBsdfGlass: { color: 'Color', rough: 'Roughness', through: 1, gloss: 0.5 },
  ShaderNodeBsdfRefraction: { color: 'Color', rough: 'Roughness', through: 1, gloss: 0.5 }
};
/** The input that has a shader's color */
export const colorOf = (n: ShaderNode): string | undefined => (n.idname === 'ShaderNodeBsdfPrincipled' ? 'Base Color' : (KINDS[n.idname]?.color ?? (n.kind.inputs.some((s) => s.id === 'Color') ? 'Color' : undefined)));

const clamp = (x: number): number => Math.min(1, Math.max(0, x));

/** What a material's surface looks like; nothing linked to it is black */
export function lookOf(e: Evaluation): Look {
  const { n } = e.points;
  const same = (v: number) => (): Column => filled(n, v);
  const flat = (v: number) => (): Columns => [filled(n, v), filled(n, v), filled(n, v)];
  const NONE: Look = { color: flat(0), metal: same(0), rough: same(1), through: same(0), gloss: same(0), alpha: same(1), glow: flat(0) };

  /** Two looks as one, each with its share at a point; added: neither takes from the other */
  const joined = (a: Look, b: Look, shares: () => [Column, Column], added: boolean): Look => {
    let made: [Column, Column] | undefined;
    /** What each has of the matter there */
    const parts = (): [Column, Column] => {
      if (made) return made;
      const [x, y] = shares();
      const [p, q] = [a.alpha(), b.alpha()];
      const has = (own: Column, share: Column, light: boolean) => own.map((v, i) => (added && light ? 0 : v * (share[i] ?? 0)));
      return (made = [has(p, x, !!a.light && !b.light), has(q, y, !!b.light && !a.light)]);
    };
    const mean = (x: Column, y: Column): Column => {
      const [p, q] = parts();
      return x.map((v, i) => {
        const [s, t] = [p[i] ?? 0, q[i] ?? 0];
        return s + t > 0 ? (v * s + (y[i] ?? 0) * t) / (s + t) : v;
      });
    };
    const three = (x: Columns, y: Columns): Columns => [mean(x[0], y[0]), mean(x[1], y[1]), mean(x[2], y[2])];
    const sum = (x: Column, y: Column): Column => {
      const [s, t] = shares();
      return x.map((v, i) => v * (s[i] ?? 0) + (y[i] ?? 0) * (t[i] ?? 0));
    };
    const { normal: na, glow: ga } = a;
    const { normal: nb, glow: gb } = b;
    const straight = () => e.points.normals();
    return {
      color: () => three(a.color(), b.color()),
      metal: () => mean(a.metal(), b.metal()),
      rough: () => mean(a.rough(), b.rough()),
      through: () => mean(a.through(), b.through()),
      gloss: () => mean(a.gloss(), b.gloss()),
      alpha: () => (added ? ((y) => a.alpha().map((v, i) => Math.max(v, y[i] ?? 0)))(b.alpha()) : sum(a.alpha(), b.alpha())),
      glow: () => {
        const [x, y] = [ga(), gb()];
        return [sum(x[0], y[0]), sum(x[1], y[1]), sum(x[2], y[2])];
      },
      ...((na ?? nb) && { normal: () => three((na ?? straight)(), (nb ?? straight)()) }),
      ...(a.light && b.light && { light: true })
    };
  };

  const shaderAt = (node: ShaderNode, id: string): Look => {
    const link = e.link(node, id);
    if (!link) return NONE;
    const { from } = link;
    const c = e.call(from);
    const turned = c.linked('Normal') ? { normal: () => c.vector('Normal') } : {};
    const lit = (color: string, strength?: string) => (): Columns => {
      const [v, s] = [c.vector(color), strength === undefined ? undefined : c.number(strength)];
      return s ? [v[0].map((x, i) => x * (s[i] ?? 0)), v[1].map((x, i) => x * (s[i] ?? 0)), v[2].map((x, i) => x * (s[i] ?? 0))] : v;
    };
    switch (from.idname) {
      case 'ShaderNodeBsdfPrincipled':
        return { color: () => c.vector('Base Color'), metal: () => c.number('Metallic').map(clamp), rough: () => c.number('Roughness').map(clamp), through: () => c.number('Transmission Weight').map(clamp), gloss: () => c.number('Specular IOR Level'), alpha: () => c.number('Alpha').map(clamp), glow: lit('Emission Color', 'Emission Strength'), ...turned };
      case 'ShaderNodeEmission':
      case 'ShaderNodeBackground':
        return { ...NONE, glow: lit('Color', 'Strength'), light: true };
      case 'ShaderNodeBsdfTransparent':
        return { ...NONE, alpha: same(0) };
      case 'ShaderNodeMixShader':
        return joined(shaderAt(from, 'Shader'), shaderAt(from, 'Shader_001'), () => {
          const f = c.number('Fac').map(clamp);
          return [f.map((x) => 1 - x), f];
        }, false);
      case 'ShaderNodeAddShader':
        return joined(shaderAt(from, 'Shader'), shaderAt(from, 'Shader_001'), () => [filled(n, 1), filled(n, 1)], true);
    }
    const kind = KINDS[from.idname];
    if (kind) {
      const { rough, metal = 0, through = 0, gloss = 0 } = kind;
      return { ...NONE, color: () => c.vector(kind.color), rough: rough === undefined ? same(1) : () => c.number(rough).map(clamp), metal: same(metal), through: same(through), gloss: same(gloss), ...turned };
    }
    if (from.kind.outputs.find((o) => o.id === link.fromSocket)?.t === 'SHADER') throw cannot(from);
    // A color in a shader's place shines as it is
    return { ...NONE, glow: () => e.vector(node, id), light: true };
  };
  const out = e.material.output;
  return out ? shaderAt(out, 'Surface') : NONE;
}
