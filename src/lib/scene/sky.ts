// The environment's light as a picture (equirectangular, as three.js reads it: the first row is straight down, a
// row's middle looks along +X, the angle around +Y growing along the row towards +Z). The preview and the path
// tracer both take it as a three.js texture. The sun is not in it: a drawer has it as a light of its own
// (preview-look.ts), the path tracer one with the size of its disc.
import { daylightArriving, type Sun } from './atmosphere';
import type { EnvironmentState, Vec3 } from './model';

export interface SkyPicture {
  width: number;
  height: number;
  /** r, g, b, a for each texel, linear, the bottom row (straight down) first */
  data: Float32Array;
}

/** An HDR picture that is the environment, as SkyPicture but in half floats: it is large, and read as such */
export interface HdrPicture extends Omit<SkyPicture, 'data'> {
  data: Uint16Array;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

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

/** The environment's width, in texels, for a final picture: the shell's render's and the editor's are one */
export const FINAL_SKY_WIDTH = 1024;

/**
 * The procedural environment `width` texels wide, times its intensity. 'sky': the clear day's sky that goes with the
 * scene's sun (atmosphere.ts: the sky under which that sun's light is what arrives), as its place and its light say
 * whether it is on or off: one that is off is behind a cloud, and its sky still lights the scene. 'studio': the grey
 * room, whatever the sun. 'color': its colour all over
 */
export function skyPicture(environment: Pick<EnvironmentState, 'type' | 'intensity' | 'color'>, sun: Sun, width: number): SkyPicture {
  const height = width / 2;
  if (environment.type === 'color') {
    const data = new Float32Array(width * height * 4).fill(1);
    const [r, g, b] = (environment.color ?? [1, 1, 1]).map((v) => v * environment.intensity);
    for (let i = 0; i < data.length; i += 4) data.set([r ?? 0, g ?? 0, b ?? 0], i);
    return { width, height, data };
  }
  if (environment.type !== 'studio') {
    const data = daylightArriving(sun).picture(width, 'down');
    if (environment.intensity !== 1) for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) data[i + c] = (data[i + c] ?? 0) * environment.intensity;
    return { width, height, data };
  }
  const data = new Float32Array(width * height * 4).fill(1);
  for (let y = 0; y < height; y++) {
    const [v] = studio(Math.sin(Math.PI * ((y + 0.5) / height - 0.5)));
    for (let x = 0; x < width; x++) data.fill(v * environment.intensity, (y * width + x) * 4, (y * width + x) * 4 + 3);
  }
  return { width, height, data };
}
