// The environment's light as a picture (equirectangular, as three.js reads it: the first row is straight down, a
// row's middle looks along +X, the angle around +Y growing along the row towards +Z). The preview and the path
// tracer both take it as a three.js texture; the path tracer's has the sun's disc in it, which is how it draws a sun
// with a size (its own lights have none), and finds it as often as its light deserves.
import type { EnvironmentState, SunState, Vec3 } from './model';
import { sunDirection } from './model';

export interface SkyPicture {
  width: number;
  height: number;
  /** r, g, b, a for each texel, linear, the bottom row (straight down) first */
  data: Float32Array;
}

const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

const ZENITH: Vec3 = [0.16, 0.32, 0.72];
const HORIZON: Vec3 = [0.72, 0.8, 0.9];
const GROUND: Vec3 = [0.24, 0.22, 0.2];

/** A clear day: deep blue above, pale at the horizon, a dull ground below */
function sky(y: number): Vec3 {
  if (y >= 0) return mix(HORIZON, ZENITH, Math.sqrt(y));
  return mix(HORIZON, GROUND, smooth(0, 0.08, -y));
}

/** A grey room: a broad light overhead, walls a little darker, the floor darker still */
function studio(y: number): Vec3 {
  const v = 0.18 + 0.32 * smooth(-0.3, 0.6, y) + 1.6 * smooth(0.55, 0.95, y);
  return [v, v, v];
}

/** The lamps around the viewer's studio, evenly, and how wide each is (as a cosine of half of it) */
const LAMPS = 5;
const LAMP_EDGE = Math.cos((10 * Math.PI) / 180);

/**
 * The studio as a photographer lights it for metal and glass: tall lamps around on dark walls, so that a metal has
 * bright and dark to reflect, and glass a dark or bright rim whichever way it is seen. A plain material gets about the
 * light the studio gives it
 */
function litStudio([x, y, z]: Vec3): number {
  const step = (2 * Math.PI) / LAMPS;
  const phi = Math.atan2(z, x);
  const off = phi - Math.round(phi / step) * step;
  const lamp = smooth(LAMP_EDGE - 0.012, LAMP_EDGE + 0.012, Math.cos(off)) * smooth(-0.25, -0.15, y) * (1 - smooth(0.6, 0.7, y));
  const wall = 0.12 + 0.08 * smooth(-0.3, 0.6, y);
  return wall + 1.2 * lamp + 1.9 * smooth(0.72, 0.8, y) + 0.1 * smooth(0, 0.6, -y);
}

/** litStudio as a picture, times `intensity`, `width` texels wide */
export function litStudioPicture(intensity: number, width: number): SkyPicture {
  const height = width / 2;
  const data = new Float32Array(width * height * 4).fill(1);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = litStudio(direction(x, y, width, height)) * intensity;
      data.fill(v, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  return { width, height, data };
}

/** Direction of a texel's middle */
function direction(x: number, y: number, width: number, height: number): Vec3 {
  const phi = 2 * Math.PI * ((x + 0.5) / width - 0.5);
  const lat = Math.PI * ((y + 0.5) / height - 0.5);
  return [Math.cos(lat) * Math.cos(phi), Math.sin(lat), Math.cos(lat) * Math.sin(phi)];
}

/**
 * The procedural environment ('sky' or 'studio') `width` texels wide, times its intensity, with the sun's disc
 * when `sun` is given and on
 */
export function skyPicture(environment: Pick<EnvironmentState, 'type' | 'intensity'>, sun: SunState | null, width: number): SkyPicture {
  const height = width / 2;
  const data = new Float32Array(width * height * 4);
  const shade = environment.type === 'studio' ? studio : sky;
  for (let y = 0; y < height; y++) {
    const lat = Math.PI * ((y + 0.5) / height - 0.5);
    const c = shade(Math.sin(lat));
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = c[0] * environment.intensity;
      data[i + 1] = c[1] * environment.intensity;
      data[i + 2] = c[2] * environment.intensity;
      data[i + 3] = 1;
    }
  }
  if (sun?.on && sun.intensity > 0) paintSun({ width, height, data }, sun);
  return { width, height, data };
}

/** Subsamples along each side of a texel, to weigh how much of it the disc covers */
const SUB = 4;

/**
 * Adds the sun's disc: each texel it covers gets the share of the sun's light its covered part takes, so that the
 * disc, summed over its solid angle, gives `intensity` on a surface facing it, however few texels it covers
 */
export function paintSun(picture: SkyPicture, sun: SunState): void {
  const { width, height, data } = picture;
  const d = sunDirection(sun);
  const radius = Math.max((sun.angularDiameter * Math.PI) / 360, 1e-4);
  const cosRadius = Math.cos(radius);
  const sunLat = Math.asin(d[1]);
  const rowOf = (lat: number) => (lat / Math.PI + 0.5) * height - 0.5;
  const reach = radius + Math.PI / height;
  const first = Math.max(0, Math.floor(rowOf(sunLat - reach)));
  const last = Math.min(height - 1, Math.ceil(rowOf(sunLat + reach)));
  const covered: { index: number; cover: number; solid: number }[] = [];
  let nearest = { index: 0, dot: -2, solid: 0 };
  let total = 0;
  for (let y = first; y <= last; y++) {
    const lat0 = Math.PI * (y / height - 0.5);
    const lat1 = Math.PI * ((y + 1) / height - 0.5);
    const solid = ((2 * Math.PI) / width) * (Math.sin(lat1) - Math.sin(lat0));
    for (let x = 0; x < width; x++) {
      const centre = direction(x, y, width, height);
      const dot = centre[0] * d[0] + centre[1] * d[1] + centre[2] * d[2];
      if (dot > nearest.dot) nearest = { index: y * width + x, dot, solid };
      // Far from the disc (by more than a texel's diagonal): nothing to weigh
      if (dot < Math.cos(Math.min(Math.PI, reach + (2 * Math.PI) / width))) continue;
      let inside = 0;
      for (let sy = 0; sy < SUB; sy++)
        for (let sx = 0; sx < SUB; sx++) {
          const s = direction(x - 0.5 + (sx + 0.5) / SUB, y - 0.5 + (sy + 0.5) / SUB, width, height);
          if (s[0] * d[0] + s[1] * d[1] + s[2] * d[2] >= cosRadius) inside++;
        }
      if (inside === 0) continue;
      const cover = inside / (SUB * SUB);
      covered.push({ index: y * width + x, cover, solid });
      total += cover * solid;
    }
  }
  // A disc smaller than the subsamples: all of it in the texel nearest the sun
  if (covered.length === 0) {
    covered.push({ index: nearest.index, cover: 1, solid: nearest.solid });
    total = nearest.solid;
  }
  for (const { index, cover } of covered) {
    const radiance = (sun.intensity * cover) / total;
    for (let c = 0; c < 3; c++) data[index * 4 + c] = (data[index * 4 + c] ?? 0) + radiance * (sun.color[c] ?? 0);
  }
}
