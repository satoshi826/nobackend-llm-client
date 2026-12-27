// The sun and the sky for a height of the sun, from the air itself: sunlight loses its blue on the long way through
// the air when the sun is low, and what it loses there is the sky's blue. One scattering is followed (Rayleigh's on
// the air, Mie's on haze) with ozone's absorption, which keeps the sky blue once the sun is under the horizon; the
// scatterings after it are a constant factor. Below the horizon lie hills in haze, in the same picture: the room
// looks out from a hillside.
import { clamp, each, mix, noise, radians, seeded, smooth, type Triple } from './numbers.ts';

/** What the sun gives a surface that faces it above the air (three.js's units of a directional light) */
const SUN_POWER = 34;
const MORE_SCATTERING = 1.75;
/** The radii of the earth and of the air's end, in km */
const [EARTH, AIR] = [6360, 6440];
// For each km at the ground: Rayleigh's scattering, Mie's scattering and loss, and ozone's absorption where it is thickest
const RAYLEIGH: Triple = [0.0058, 0.0135, 0.0331];
const [MIE, MIE_LOSS] = [0.0052, 0.0058];
const OZONE: Triple = [0.0013, 0.0036, 0.00016];
/** How much haze scatters on rather than back (Henyey and Greenstein's g) */
const FORWARD = 0.78;

/** The densities of the air, the haze and the ozone at a height in km */
const densities = (height: number): Triple => [Math.exp(-height / 8), Math.exp(-height / 1.2), Math.max(0, 1 - Math.abs(height - 25) / 15)];

/** The share of each colour of light that comes from space down to a height, `up` being the cosine to straight up */
function through(height: number, up: number): Triple {
  const r = EARTH + height;
  if (up < 0 && EARTH * EARTH > r * r * (1 - up * up)) return [0, 0, 0];
  const length = -r * up + Math.sqrt(AIR * AIR - r * r * (1 - up * up));
  let [air, haze, ozone] = [0, 0, 0];
  const steps = 24;
  for (let i = 0; i < steps; i++) {
    // The steps grow with the distance: the air is thick near the ground
    const [a, b] = [(i / steps) ** 2 * length, ((i + 1) / steps) ** 2 * length];
    const t = (a + b) / 2;
    const [ofAir, ofHaze, ofOzone] = densities(Math.sqrt(r * r + t * t + 2 * r * t * up) - EARTH);
    air += ofAir * (b - a);
    haze += ofHaze * (b - a);
    ozone += ofOzone * (b - a);
  }
  return each((k) => Math.exp(-(RAYLEIGH[k] * air + MIE_LOSS * haze + OZONE[k] * ozone)));
}

/** `through` for every height and direction, worked out once: rows by height (0 to 80 km), columns by the cosine */
const [ROWS, COLUMNS] = [40, 160];
const cosineAt = (column: number): number => {
  const s = (column / (COLUMNS - 1)) * 2 - 1;
  return Math.sign(s) * s * s;
};
let table: Float32Array | undefined;
function throughAt(height: number, up: number, out: Float64Array): void {
  if (!table) {
    table = new Float32Array(ROWS * COLUMNS * 3);
    for (let row = 0; row < ROWS; row++) for (let column = 0; column < COLUMNS; column++) table.set(through((row / (ROWS - 1)) ** 2 * (AIR - EARTH), cosineAt(column)), (row * COLUMNS + column) * 3);
  }
  const y = clamp(Math.sqrt(Math.max(0, height) / (AIR - EARTH))) * (ROWS - 1);
  const x = clamp((Math.sign(up) * Math.sqrt(Math.abs(up)) + 1) / 2) * (COLUMNS - 1);
  const [y0, x0] = [Math.min(ROWS - 2, Math.floor(y)), Math.min(COLUMNS - 2, Math.floor(x))];
  const [fy, fx] = [y - y0, x - x0];
  const at = (y0 * COLUMNS + x0) * 3;
  for (let k = 0; k < 3; k++) {
    const low = mix(table[at + k] ?? 0, table[at + 3 + k] ?? 0, fx);
    const high = mix(table[at + COLUMNS * 3 + k] ?? 0, table[at + COLUMNS * 3 + 3 + k] ?? 0, fx);
    out[k] = mix(low, high, fy);
  }
}

/** The way to the sun: `azimuth` 0 is straight out of the window (-x), 90 to the left as one looks out (+z) */
export function sunWay(azimuth: number, height: number): Triple {
  const [a, h] = [radians(azimuth), radians(height)];
  return [-Math.cos(h) * Math.cos(a), Math.sin(h), Math.cos(h) * Math.sin(a)];
}

/** What the sun gives a surface that faces it, for r, g and b: nothing once its disc is under the horizon */
export function sunLight(height: number): Triple {
  const [r, g, b] = through(0.3, Math.sin(radians(Math.max(height, 0))));
  const disc = smooth(-0.6, 0.6, height) * SUN_POWER;
  return [r * disc, g * disc, b * disc];
}

// The light scattered once on the way in, before the angle to the sun is counted: for heights above the horizon and
// angles round the vertical from the sun's; Rayleigh's share and the haze's apart
const [UP, ROUND] = [40, 25];
const STEPS = 20;
/** The sine of the height of a row: closer together at the horizon */
const sineAt = (row: number): number => (row / (UP - 1)) ** 2 * 0.998 + 0.002;

function scattered(height: number): Float32Array {
  const [sunUp, sunAcross] = [Math.sin(radians(height)), Math.cos(radians(height))];
  const out = new Float32Array(UP * ROUND * 6);
  const from = 0.3;
  const r = EARTH + from;
  const lit = new Float64Array(3);
  for (let row = 0; row < UP; row++) {
    const up = sineAt(row);
    const across = Math.sqrt(1 - up * up);
    const length = -r * up + Math.sqrt(AIR * AIR - r * r * (1 - up * up));
    for (let column = 0; column < ROUND; column++) {
      const toSun = up * sunUp + across * sunAcross * Math.cos((column / (ROUND - 1)) * Math.PI);
      let [air, haze, ozone] = [0, 0, 0];
      const sum = [0, 0, 0, 0, 0, 0];
      for (let i = 0; i < STEPS; i++) {
        const [a, b] = [(i / STEPS) ** 2 * length, ((i + 1) / STEPS) ** 2 * length];
        const [t, step] = [(a + b) / 2, b - a];
        const distance = Math.sqrt(r * r + t * t + 2 * r * t * up);
        const [ofAir, ofHaze, ofOzone] = densities(distance - EARTH);
        air += (ofAir * step) / 2;
        haze += (ofHaze * step) / 2;
        ozone += (ofOzone * step) / 2;
        throughAt(distance - EARTH, (r * sunUp + t * toSun) / distance, lit);
        for (let k = 0; k < 3; k++) {
          const light = (lit[k] ?? 0) * Math.exp(-((RAYLEIGH[k] ?? 0) * air + MIE_LOSS * haze + (OZONE[k] ?? 0) * ozone)) * step;
          sum[k] = (sum[k] ?? 0) + light * ofAir * (RAYLEIGH[k] ?? 0);
          sum[3 + k] = (sum[3 + k] ?? 0) + light * ofHaze * MIE;
        }
        air += (ofAir * step) / 2;
        haze += (ofHaze * step) / 2;
        ozone += (ofOzone * step) / 2;
      }
      out.set(sum, (row * ROUND + column) * 6);
    }
  }
  return out;
}

/** The hills, the nearest first: how high they stand (in sines of the height), how rough their line is, and how much haze lies before their top */
const HILLS = [
  { seed: 21, high: -0.06, rough: 0.16, cells: 11, haze: 0.12, colour: [0.055, 0.075, 0.04] },
  { seed: 9, high: 0.005, rough: 0.12, cells: 8, haze: 0.42, colour: [0.05, 0.07, 0.055] },
  { seed: 14, high: 0.05, rough: 0.11, cells: 5, haze: 0.74, colour: [0.045, 0.06, 0.07] }
] satisfies { seed: number; high: number; rough: number; cells: number; haze: number; colour: Triple }[];
/** What the pictures of the hills need that stays whatever the sun does, for a width: the hills' lines, and the woods on them */
const linesFor = (width: number): { tops: Float32Array; hill: (typeof HILLS)[number] }[] =>
  HILLS.map((hill) => {
    const [coarse, middle, fine] = [noise(hill.seed, hill.cells), noise(hill.seed + 1, hill.cells * 5), noise(hill.seed + 2, hill.cells * 40)];
    const tops = Float32Array.from({ length: width }, (_, column) => {
      const u = ((column + 0.5) / width) * hill.cells;
      return hill.high + hill.rough * (coarse(u, 0.5) - 0.4 + 0.22 * (middle(u * 5, 0.5) - 0.5) + 0.05 * (fine(u * 40, 0.5) - 0.5));
    });
    return { tops, hill };
  });
let lines: ReturnType<typeof linesFor> = [];
const woods = noise(3, 160, 80);

export interface Sky {
  width: number;
  height: number;
  /** r, g, b, 1 for each texel, linear, the first row looking straight down, as three.js has a picture of the sky */
  data: Float32Array;
}

/** The sky as a picture all round (equirectangular), the sun itself left out: written into `into`, as wide and high as it is */
export function skyPicture(azimuth: number, height: number, into: Sky): Sky {
  const { width, height: rows, data } = into;
  if (lines[0]?.tops.length !== width) lines = linesFor(width);
  const light = scattered(height);
  const sun = sunWay(azimuth, height);
  const sunAngle = Math.atan2(sun[2], sun[0]);
  // Night is never black: a little light of the stars and of the towns
  const night: Triple = [0.0011, 0.0016, 0.0032];
  const power = SUN_POWER * MORE_SCATTERING;

  /** The sky's light for a column's share of `light` (c0, fc), a sine of the height and a cosine to the sun, into `out` at `to` */
  const above = (c0: number, fc: number, y: number, toSun: number, out: Float32Array, to: number): void => {
    const row = Math.sqrt(clamp((y - 0.002) / 0.998)) * (UP - 1);
    const r0 = Math.min(UP - 2, Math.floor(row));
    const fr = row - r0;
    const rayleigh = 0.0596831 * (1 + toSun * toSun);
    const wide = 1 + FORWARD * FORWARD - 2 * FORWARD * toSun;
    const mie = (0.0795775 * (1 - FORWARD * FORWARD)) / (wide * Math.sqrt(wide));
    const at = (r0 * ROUND + c0) * 6;
    const [a, b, c, d] = [(1 - fr) * (1 - fc), (1 - fr) * fc, fr * (1 - fc), fr * fc];
    for (let k = 0; k < 3; k++) {
      const [i, j] = [at + k, at + ROUND * 6 + k];
      const air = (light[i] ?? 0) * a + (light[i + 6] ?? 0) * b + (light[j] ?? 0) * c + (light[j + 6] ?? 0) * d;
      const haze = (light[i + 3] ?? 0) * a + (light[i + 9] ?? 0) * b + (light[j + 3] ?? 0) * c + (light[j + 9] ?? 0) * d;
      out[to + k] = (air * rayleigh + haze * mie) * power + (night[k] ?? 0);
    }
  };

  // What lies on the ground takes the sun's light and the sky's: the sky's by what is straight above
  const zenith = new Float32Array(3);
  above(0, 0, 1, sun[1], zenith, 0);
  const direct = sunLight(height);
  const ground = each((k) => (direct[k] * Math.max(0, sun[1] + 0.12)) / Math.PI + (zenith[k] ?? 0));
  const haze = new Float32Array(3);
  /** As soft as a texel: the hills' lines */
  const soft = 1.2 / rows;
  const highest = Math.max(...lines.map(({ hill }) => hill.high + hill.rough));

  for (let column = 0; column < width; column++) {
    // three.js's picture: along a row the angle grows, the middle looking along +x
    const angle = ((column + 0.5) / width - 0.5) * 2 * Math.PI;
    const cosine = Math.cos(angle - sunAngle);
    const round = (Math.acos(clamp(cosine, -1, 1)) / Math.PI) * (ROUND - 1);
    const c0 = Math.min(ROUND - 2, Math.floor(round));
    const across = cosine * Math.hypot(sun[0], sun[2]);
    // The haze before the hills is the sky's light just over the horizon there
    above(c0, round - c0, 0.03, across + 0.03 * sun[1], haze, 0);
    for (let row = 0; row < rows; row++) {
      const lift = ((row + 0.5) / rows - 0.5) * Math.PI;
      const y = Math.sin(lift);
      const to = (row * width + column) * 4;
      if (y > 0) above(c0, round - c0, y, across * Math.cos(lift) + y * sun[1], data, to);
      else for (let k = 0; k < 3; k++) data[to + k] = haze[k] ?? 0;
      data[to + 3] = 1;
      if (y > highest) continue;
      // From the farthest hill that shows to the nearest, each over what is behind it
      const whole = lines.findIndex(({ tops }) => (tops[column] ?? 0) - y > soft);
      for (let i = whole < 0 ? lines.length - 1 : whole; i >= 0; i--) {
        const line = lines[i];
        const deep = (line?.tops[column] ?? 0) - y;
        if (!line || deep < -soft) continue;
        const share = smooth(-soft, soft, deep);
        // Lower down a hill is nearer, with less haze before it, and its trees are seen
        const thick = line.hill.haze * Math.exp(-deep * 3.5);
        const tree = 0.55 + 0.9 * woods((column / width) * 160 * 4, ((y * 60) / (1.02 + y)) * (i + 1));
        for (let k = 0; k < 3; k++) data[to + k] = mix(data[to + k] ?? 0, mix((ground[k] ?? 0) * (line.hill.colour[k] ?? 0) * tree, haze[k] ?? 0, thick), share);
      }
    }
  }
  return into;
}

/** The light that the sky gives a wall that faces the window's way out, for r, g and b */
export function skyOnWindow({ width, height, data }: Sky): Triple {
  const sum: Triple = [0, 0, 0];
  const step = Math.max(1, Math.floor(width / 64));
  for (let row = 0; row < height; row += step) {
    const lift = ((row + 0.5) / height - 0.5) * Math.PI;
    for (let column = 0; column < width; column += step) {
      const angle = ((column + 0.5) / width - 0.5) * 2 * Math.PI;
      const facing = -Math.cos(angle) * Math.cos(lift);
      if (facing <= 0) continue;
      const weight = facing * Math.cos(lift) * ((Math.PI * step) / height) * ((2 * Math.PI * step) / width);
      for (const k of [0, 1, 2] as const) sum[k] += (data[(row * width + column) * 4 + k] ?? 0) * weight;
    }
  }
  return sum;
}

/** Towns far off in the hills, into a sky's picture: they show once the sun is down */
export function townLights(height: number, { width, height: rows, data }: Sky): void {
  const share = smooth(-2, -6, height);
  if (share <= 0) return;
  const random = seeded(5);
  for (let i = 0; i < 70; i++) {
    // In three groups before the window (the picture's middle looks into the room), and some apart
    const town = [0.965, 0.03, 0.09][i % 4];
    const u = town === undefined ? random(-0.2, 0.2) : town + random(-0.018, 0.018) * random();
    const lift = town === undefined ? random(-0.13, -0.03) : -0.055 + random(-0.022, 0.012);
    const [column, row] = [Math.floor((((u % 1) + 1) % 1) * width), Math.floor((lift / Math.PI + 0.5) * rows)];
    const strength = share * random(0.05, 0.5) ** 2 * (width / 1024) ** 2;
    const at = (row * width + column) * 4;
    ([1, 0.62, 0.28] satisfies Triple).forEach((tint, k) => (data[at + k] = (data[at + k] ?? 0) + strength * tint));
  }
}
