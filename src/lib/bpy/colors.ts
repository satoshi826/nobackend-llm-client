// Color attributes of a mesh: linear colors with alpha on its vertices or its face corners
import { f32 } from './math';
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
export const toLinear = (x: number): number => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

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

/** An attribute's numbers as they are mixed: bytes hold sRGB */
export const heldColors = ({ type, v }: Pick<ColorAttribute, 'type' | 'v'>): number[] => (type === 'FLOAT_COLOR' ? v : v.map((x, i) => (i % 4 === 3 ? x : toSrgb(x))));
/** The attribute's numbers of mixed ones */
export const shownColors = (type: ColorAttribute['type'], held: number[]): number[] =>
  held.map((x, i) => {
    if (type === 'FLOAT_COLOR') return f32(x);
    const byte = Math.round(x * 255) / 255;
    return f32(i % 4 === 3 ? byte : toLinear(byte));
  });
