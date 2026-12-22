// Color attributes of a mesh: linear colors with alpha on its vertices or its face corners
import { at, f32 } from './math';
import type { MeshData } from './mesh';

export interface ColorAttribute {
  name: string;
  /** Bytes hold sRGB, so they keep fewer colors */
  type: 'FLOAT_COLOR' | 'BYTE_COLOR';
  domain: 'POINT' | 'CORNER';
  /** Linear, four numbers per vertex or corner */
  v: number[];
}

export const toSrgb = (x: number): number => (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);
const toLinear = (x: number): number => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

/** A color as an attribute of this type keeps it; srgb: it is given in sRGB */
export function keptColor(type: ColorAttribute['type'], color: number[], srgb = false): number[] {
  if (type === 'FLOAT_COLOR') return color.map((x, i) => f32(srgb && i < 3 ? toLinear(x) : x));
  return color.map((x, i) => {
    const byte = Math.round(Math.min(1, Math.max(0, i < 3 && !srgb ? toSrgb(x) : x)) * 255) / 255;
    return f32(i < 3 ? toLinear(byte) : byte);
  });
}

/** A new attribute: white */
export const newColors = (me: MeshData, name: string, type: ColorAttribute['type'], domain: ColorAttribute['domain']): ColorAttribute => ({
  name, type, domain, v: Array.from({ length: (domain === 'POINT' ? me.vertCount : me.loopCount) * 4 }, () => 1)
});

/** What bytes hold of a linear color, and back: they are mixed as they are held */
const held = (type: ColorAttribute['type'], x: number, k: number): number => (type === 'FLOAT_COLOR' || k === 3 ? x : toSrgb(x));
const shown = (type: ColorAttribute['type'], x: number, k: number): number => {
  if (type === 'FLOAT_COLOR') return f32(x);
  const byte = Math.round(x * 255) / 255;
  return f32(k === 3 ? byte : toLinear(byte));
};

/** Each half of an attribute's colors, as what is carried from corner to corner with the UV maps */
const layer = (name: string, half: number): string => `\0${half}${name}`;
/** The layers that carry an attribute */
export const layersOf = ({ name }: { name: string }): string[] => [layer(name, 0), layer(name, 1)];
export const isColorLayer = (name: string): boolean => name.startsWith('\0');

/**
 * The mesh with its colors as corner data beside its UV maps, so whatever makes a mesh from it carries them as it
 * carries UVs, and what puts them back on that mesh
 */
export function carryColors(me: MeshData): { me: MeshData; restore: (out: MeshData) => MeshData } {
  const { colors, activeColor, renderColor } = me;
  if (!colors.length) return { me, restore: (out) => out };
  const carried = me.copy();
  carried.colors = [];
  carried.uvLayers.push(...colorLayers(me));
  return {
    me: carried,
    restore(out) {
      restoreColors(out, colors);
      out.activeColor = activeColor;
      out.renderColor = renderColor;
      return out;
    }
  };
}

export function colorLayers(me: MeshData): { name: string; uv: number[] }[] {
  return me.colors.flatMap((c) =>
    [0, 1].map((half) => ({
      name: layer(c.name, half),
      uv: me.loopVert.flatMap((v, l) => {
        const i = (c.domain === 'POINT' ? v : l) * 4 + half * 2;
        return [0, 1].map((k) => held(c.type, c.v[i + k] ?? 0, half * 2 + k));
      })
    }))
  );
}

/** Makes the attributes again from the corner data colorLayers gave; a vertex takes the mean of its corners */
export function restoreColors(out: MeshData, colors: Omit<ColorAttribute, 'v'>[]): void {
  out.colors = colors.map(({ name, type, domain }) => {
    const [rg, ba] = [0, 1].map((half) => out.uvLayers.find((l) => l.name === layer(name, half))?.uv ?? []);
    const corners = Array.from({ length: out.loopCount * 4 }, (_, i) => (i % 4 < 2 ? rg : ba)?.[Math.floor(i / 4) * 2 + (i % 2)] ?? 0);
    if (domain === 'CORNER') return { name, type, domain, v: corners.map((x, i) => shown(type, x, i % 4)) };
    const v = Array.from({ length: out.vertCount * 4 }, () => 0);
    const n = Array.from({ length: out.vertCount }, () => 0);
    out.loopVert.forEach((vert, l) => {
      n[vert] = at(n, vert) + 1;
      for (let k = 0; k < 4; k++) v[vert * 4 + k] = at(v, vert * 4 + k) + at(corners, l * 4 + k);
    });
    return { name, type, domain, v: v.map((x, i) => shown(type, x / (at(n, Math.floor(i / 4)) || 1), i % 4)) };
  });
  out.uvLayers = out.uvLayers.filter((l) => !isColorLayer(l.name));
}
