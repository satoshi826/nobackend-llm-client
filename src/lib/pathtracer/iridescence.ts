// Iridescence (glTF's): a thin film over the surface, whose two sides reflect light that then adds or cancels by
// colour, so the surface's reflection takes colours that change with the angle. Belcour & Barla 2017 as three.js
// has it (after its iridescence_fragment.glsl.js; MIT, NOTICE.txt), without polarization.
//
// As three.js draws it, the film is worked out once for a point, for the direction the surface is seen from, and
// stands in for what the surface reflects head-on (f0): the rest of the surface's formulas stay as they are, and
// with them what they do to lose no light. (three-gpu-pathtracer works the film out for each facet instead.)
import type { Vec3 } from './vec.ts';

const XYZ_TO_RGB = [
  [3.2404542, -1.5371385, -0.4985314],
  [-0.969266, 1.8760108, 0.041556],
  [0.0556434, -0.2040259, 1.0572252]
] as const;

/** How much of each of r, g and b a path difference `opd` (in nm) with a phase shift leaves, as the eye weighs wavelengths */
function sensitivity(opd: number, shift: Vec3): Vec3 {
  const phase = 2 * Math.PI * opd * 1e-9;
  const lobe = (value: number, position: number, variance: number, s: number): number =>
    value * Math.sqrt(2 * Math.PI * variance) * Math.cos(position * phase + s) * Math.exp(-phase * phase * variance);
  const x = (lobe(5.4856e-13, 1.681e6, 4.3278e9, shift[0]) + lobe(9.747e-14, 2.2399e6, 4.5282e9, shift[0])) / 1.0685e-7;
  const y = lobe(4.4201e-13, 1.7953e6, 9.3046e9, shift[1]) / 1.0685e-7;
  const z = lobe(5.2481e-13, 2.2084e6, 6.6121e9, shift[2]) / 1.0685e-7;
  const row = (r: readonly [number, number, number]): number => r[0] * x + r[1] * y + r[2] * z;
  return [row(XYZ_TO_RGB[0]), row(XYZ_TO_RGB[1]), row(XYZ_TO_RGB[2])];
}

const schlick = (cos: number, f0: number): number => f0 + (1 - f0) * Math.pow(Math.max(1 - cos, 0), 5);

/**
 * What a surface under a thin film reflects head-on, as Schlick's formula would need it to give the film's
 * reflection towards `cos` (the cosine of the view direction): the surface without the film reflects `base`
 * head-on; the film has the index of refraction `ior` and is `thickness` nm thick.
 */
export function filmF0(cos: number, base: Vec3, ior: number, thickness: number): Vec3 {
  // As three.js has it: the film's index goes from 1 (no film) at no thickness to `ior` at 0.03 nm, and is `ior` for
  // every thicker film
  const fade = Math.min(Math.max(thickness / 0.03, 0), 1);
  const film = 1 + (ior - 1) * fade * fade * (3 - 2 * fade);
  const edge = Math.pow(Math.max(1 - cos, 0), 5);
  const toF0 = (reflected: number): number => Math.min(Math.max((reflected - edge) / Math.max(1 - edge, 1e-4), 0), 1);
  const cos2Squared = 1 - (1 - cos * cos) / (film * film);
  if (cos2Squared < 0) return [1, 1, 1];
  const cos2 = Math.sqrt(cos2Squared);
  const r0 = ((film - 1) / (film + 1)) ** 2;
  const r12 = schlick(cos, r0);
  const t121 = 1 - r12;
  const phi21 = film < 1 ? 0 : Math.PI;
  const opd = 2 * film * thickness * cos2;
  // For each of r, g and b: the film's far side, then the light that crosses the film once, twice and three times
  const parts = [0, 1, 2].map((c) => {
    const root = Math.sqrt(Math.min(Math.max(base[c] ?? 0, 0), 0.9999));
    const under = (1 + root) / (1 - root);
    const r23 = schlick(cos2, ((under - film) / (under + film)) ** 2);
    const r123 = Math.min(Math.max(r12 * r23, 1e-5), 0.9999);
    const rs = (t121 * t121 * r23) / (1 - r123);
    return { phi: phi21 + (under < film ? Math.PI : 0), r123: Math.sqrt(r123), rs };
  });
  const phi = (m: number): Vec3 => [m * (parts[0]?.phi ?? 0), m * (parts[1]?.phi ?? 0), m * (parts[2]?.phi ?? 0)];
  const once = sensitivity(opd, phi(1));
  const twice = sensitivity(2 * opd, phi(2));
  const channel = (c: number): number => {
    const part = parts[c];
    if (!part) return 0;
    const first = (part.rs - t121) * part.r123;
    const reflected = r12 + part.rs + first * 2 * (once[c] ?? 0) + first * part.r123 * 2 * (twice[c] ?? 0);
    return toF0(Math.max(reflected, 0));
  };
  return [channel(0), channel(1), channel(2)];
}
