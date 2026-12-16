// Linear colours (as the scene keeps them) as the browser's colour input shows them: sRGB, 8 bits a channel
import type { Vec3 } from './model';

const toSrgb = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055);
const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

export const hexOf = (c: Vec3): string => `#${c.map((v) => Math.round(Math.min(1, Math.max(0, toSrgb(v))) * 255).toString(16).padStart(2, '0')).join('')}`;

export const linearOf = (hex: string): Vec3 => {
  const n = (i: number) => toLinear(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255);
  return [n(0), n(1), n(2)];
};
