// A clear day's sky, from the scattering of the sun's light in the air: Rayleigh by the air itself, Mie by haze, less
// what ozone takes, and what is scattered more than once (after Hillaire, "A Scalable and Production Ready Sky and
// Atmosphere Rendering Technique", 2020). A high sun gives a blue sky and a white light, a low one a sunset, by itself.
// Plain numbers only, the same for the same sun: whatever draws a scene takes the same sky.
//
// Units are three.js's and glTF's for a sun (lux): a light's intensity × colour is what arrives on a surface facing it,
// and a white matte surface under E has the radiance E / π. The sky's radiance is in the same, so a scene's own lamps
// stand to it as they do to a directional light.
import { sunDirection, type SunState, type Vec3 } from './model';

/** A sun: where it is, how wide it looks and its light */
export type Sun = Pick<SunState, 'azimuth' | 'elevation' | 'angularDiameter' | 'intensity' | 'color'>;

export interface Daylight {
  /** The sun apart from the sky: what shines, casts the shadow, and is seen as the disc */
  sun: {
    /** Towards it (unit, +Y up) */
    direction: Vec3;
    /** The angle its disc spans, in radians */
    angle: number;
    /** What arrives on a surface facing it, less what the air took (linear r, g, b); 0 below the horizon */
    irradiance: Vec3;
  };
  /** What arrives from the sky alone on level ground (linear r, g, b) */
  sky: Vec3;
  /**
   * The radiance around, without the sun's disc (the glow about it stays), neither clamped nor tone mapped: the sky,
   * and below the horizon a level, dry, matte earth that the sun and the sky light, fading into the haze far away.
   * r, g, b, 1 for each texel of an equirectangular picture `width` × `width` / 2: a row's middle looks along +X, the
   * angle around +Y growing along the row towards +Z; the first row is straight up or straight down (three.js's
   * DataTexture)
   */
  picture(width: number, first: 'up' | 'down'): Float32Array;
}

// Lengths in km, coefficients per km
const GROUND = 6360;
const TOP = 6460;
/** Where the sky is seen from: high enough that the far ground fades into the haze at the horizon */
const EYE = GROUND + 0.1;
const RAYLEIGH: Vec3 = [5.802e-3, 13.558e-3, 33.1e-3];
/** The haze of a clear day: it takes about a twentieth of the light from straight up */
const MIE = 0.038;
const MIE_TAKEN = 0.042;
const OZONE: Vec3 = [0.65e-3, 1.881e-3, 0.085e-3];
/** How much the haze scatters ahead */
const AHEAD = 0.8;
/** The ground's share of light given back: dry earth */
const ALBEDO: Vec3 = [0.3, 0.27, 0.235];

const rayleighAt = (h: number) => Math.exp(-h / 8);
const mieAt = (h: number) => Math.exp(-h / 1.2);
const ozoneAt = (h: number) => Math.max(0, 1 - Math.abs(h - 25) / 15);

/** Distance along a ray from height r (to the planet's middle), going up at cosine mu, out of the air */
const toTop = (r: number, mu: number) => -r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + TOP * TOP));
/** Distance to the ground, or null past it */
const toGround = (r: number, mu: number): number | null => {
  const d = r * r * (mu * mu - 1) + GROUND * GROUND;
  return mu < 0 && d >= 0 ? -r * mu - Math.sqrt(d) : null;
};

/** A table over two axes of 0 to 1, `channels` numbers a cell, read between its cells */
class Table {
  readonly data: Float32Array;
  readonly columns: number;
  readonly rows: number;
  readonly channels: number;
  constructor(columns: number, rows: number, channels: number) {
    this.columns = columns;
    this.rows = rows;
    this.channels = channels;
    this.data = new Float32Array(columns * rows * channels);
  }
  read(u: number, v: number, out: Float64Array): void {
    const { columns, rows, channels, data } = this;
    const x = Math.min(Math.max(u, 0), 1) * (columns - 1);
    const y = Math.min(Math.max(v, 0), 1) * (rows - 1);
    const x0 = Math.min(Math.floor(x), columns - 2);
    const y0 = Math.min(Math.floor(y), rows - 2);
    const fx = x - x0;
    const fy = y - y0;
    const a = (y0 * columns + x0) * channels;
    const b = a + columns * channels;
    for (let c = 0; c < channels; c++)
      out[c] = ((data[a + c] ?? 0) * (1 - fx) + (data[a + channels + c] ?? 0) * fx) * (1 - fy) + ((data[b + c] ?? 0) * (1 - fx) + (data[b + channels + c] ?? 0) * fx) * fy;
  }
}

const H = Math.sqrt(TOP * TOP - GROUND * GROUND);
/** What gets through the air from a height, towards a direction that does not meet the ground */
function throughTable(): Table {
  const table = new Table(128, 32, 3);
  const steps = 40;
  for (let j = 0; j < table.rows; j++) {
    const rho = (H * j) / (table.rows - 1);
    const r = Math.sqrt(rho * rho + GROUND * GROUND);
    const least = TOP - r;
    for (let i = 0; i < table.columns; i++) {
      const d = least + ((rho + H - least) * i) / (table.columns - 1);
      const mu = d === 0 ? 1 : Math.min(1, Math.max(-1, (H * H - rho * rho - d * d) / (2 * r * d)));
      let ray = 0;
      let mie = 0;
      let ozone = 0;
      for (let s = 0; s < steps; s++) {
        const t0 = d * (s / steps) ** 2;
        const t1 = d * ((s + 1) / steps) ** 2;
        const t = (t0 + t1) / 2;
        const h = Math.max(0, Math.sqrt(r * r + t * t + 2 * r * t * mu) - GROUND);
        ray += rayleighAt(h) * (t1 - t0);
        mie += mieAt(h) * (t1 - t0);
        ozone += ozoneAt(h) * (t1 - t0);
      }
      for (let c = 0; c < 3; c++) table.data[(j * table.columns + i) * 3 + c] = Math.exp(-((RAYLEIGH[c] ?? 0) * ray + MIE_TAKEN * mie + (OZONE[c] ?? 0) * ozone));
    }
  }
  return table;
}

/** Reads throughTable; nothing where the ground is in the way */
function through(table: Table, r: number, mu: number, out: Float64Array): void {
  if (toGround(r, mu) !== null) return void out.fill(0);
  const rho = Math.sqrt(Math.max(0, r * r - GROUND * GROUND));
  const least = TOP - r;
  table.read((toTop(r, mu) - least) / (rho + H - least), rho / H, out);
}

interface Ray {
  /** Its height and the cosine of its way from straight up */
  r: number;
  mu: number;
  /** The sun's cosine from straight up, and from the ray */
  sunMu: number;
  nu: number;
  end: number;
  steps: number;
  /** The share of the air's first scattering that goes along the ray (the haze's is told apart: Along.haze) */
  rayleigh: number;
}
/** What comes along a ray for a sun of 1 above the air, r, g, b each */
class Along {
  /** All but the haze's first scattering */
  readonly light = new Float64Array(3);
  /** That, before the haze's phase shapes it */
  readonly haze = new Float64Array(3);
  /** What of an even light of 1 around is scattered along it */
  readonly even = new Float64Array(3);
  /** What gets through from its end */
  readonly left = new Float64Array(3);
}
const lit = new Float64Array(3);
const again = new Float64Array(3);

/** Follows a ray through the air, its steps closer together near its start. more: moreTable, or null to leave it out */
function follow(table: Table, more: Table | null, o: Ray, out: Along): void {
  const { r, mu, sunMu, nu, end, steps, rayleigh } = o;
  const { light, haze, even, left } = out;
  light.fill(0);
  haze.fill(0);
  even.fill(0);
  left.fill(1);
  for (let s = 0; s < steps; s++) {
    const t0 = end * (s / steps) ** 2;
    const t1 = end * ((s + 1) / steps) ** 2;
    const t = (t0 + t1) / 2;
    const at = Math.max(Math.sqrt(r * r + t * t + 2 * r * t * mu), GROUND + 1e-3);
    const h = at - GROUND;
    const ray = rayleighAt(h);
    const mie = mieAt(h);
    const ozone = ozoneAt(h);
    const muHere = (r * sunMu + t * nu) / at;
    through(table, at, muHere, lit);
    more?.read((muHere + 0.3) / 1.3, Math.sqrt(h / (TOP - GROUND)), again);
    for (let c = 0; c < 3; c++) {
      const air = (RAYLEIGH[c] ?? 0) * ray;
      const taken = air + MIE_TAKEN * mie + (OZONE[c] ?? 0) * ozone;
      const step = Math.exp(-taken * (t1 - t0));
      // The step's length, thinned on the way through the step itself
      const length = ((left[c] ?? 0) * (1 - step)) / Math.max(taken, 1e-9);
      const all = air + MIE * mie;
      light[c] = (light[c] ?? 0) + length * (air * rayleigh * (lit[c] ?? 0) + (more ? all * (again[c] ?? 0) : 0));
      haze[c] = (haze[c] ?? 0) + length * MIE * mie * (lit[c] ?? 0);
      even[c] = (even[c] ?? 0) + length * all;
      left[c] = (left[c] ?? 0) * step;
    }
  }
}

const EVENLY = 1 / (4 * Math.PI);

/** The light scattered more than once, the same from every side, by the sun's cosine and the height */
function moreTable(table: Table): Table {
  const more = new Table(24, 12, 3);
  const out = new Along();
  const around = 6;
  const bands = 12;
  for (let j = 0; j < more.rows; j++) {
    const r = GROUND + Math.max(0.01, (j / (more.rows - 1)) ** 2 * (TOP - GROUND) * 0.999);
    for (let i = 0; i < more.columns; i++) {
      const sunMu = (i / (more.columns - 1)) * 1.3 - 0.3;
      const sunSide = Math.sqrt(Math.max(0, 1 - sunMu * sunMu));
      const second = [0, 0, 0];
      const share = [0, 0, 0];
      for (let a = 0; a < around; a++)
        for (let b = 0; b < bands; b++) {
          const mu = 1 - (2 * (b + 0.5)) / bands;
          const nu = mu * sunMu + Math.sqrt(1 - mu * mu) * sunSide * Math.cos((Math.PI * (a + 0.5)) / around);
          const ground = toGround(r, mu);
          follow(table, null, { r, mu, sunMu, nu, end: ground ?? toTop(r, mu), steps: 16, rayleigh: EVENLY }, out);
          through(table, GROUND + 1e-3, sunMu, lit);
          for (let c = 0; c < 3; c++) {
            const earth = ground === null ? 0 : (((out.left[c] ?? 0) * (ALBEDO[c] ?? 0)) / Math.PI) * Math.max(0, sunMu) * (lit[c] ?? 0);
            second[c] = (second[c] ?? 0) + ((out.light[c] ?? 0) + (out.haze[c] ?? 0) * EVENLY + earth) / (around * bands);
            share[c] = (share[c] ?? 0) + (out.even[c] ?? 0) / (around * bands);
          }
        }
      for (let c = 0; c < 3; c++) more.data[(j * more.columns + i) * 3 + c] = (second[c] ?? 0) / (1 - (share[c] ?? 0));
    }
  }
  return more;
}

/** The air's own tables, the same for every sun: made once, when a sky is first asked for */
let air: { table: Table; more: Table; overhead: Float64Array } | undefined;
function theAir() {
  if (air) return air;
  const table = throughTable();
  const overhead = new Float64Array(3);
  through(table, EYE, 1, overhead);
  return (air = { table, more: moreTable(table), overhead });
}

/** How the haze scatters towards an angle (its cosine) from the sun's rays: Cornette and Shanks */
const hazePhase = (nu: number) => {
  const apart = 1 + AHEAD * AHEAD - 2 * AHEAD * nu;
  return ((3 / (8 * Math.PI)) * (1 - AHEAD * AHEAD) * (1 + nu * nu)) / ((2 + AHEAD * AHEAD) * apart * Math.sqrt(apart));
};

/** How far below level the horizon is, seen from EYE */
const HORIZON = -Math.acos(GROUND / EYE);
/** The sky's table: around from the sun to the far side, and rows closer together near the horizon */
const SIDES = 33;
const UP = 40;
const DOWN = 16;

const rgb = (v: Float64Array): Vec3 => [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];

const luminance = ([r, g, b]: Vec3) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * The lowest the sun is taken to be, in degrees, when a sky is fitted to its light: lower, next to nothing comes
 * through the air, and a sky bright enough for the light would be white all over. Below it the sky darkens to dusk
 * under the light as it is given
 */
const FITTED_FROM = 2;

/**
 * The daylight in which `intensity` × `color` is what arrives here, as a glTF directional light says: that light as it
 * is, and the sky of a white sun as much stronger or weaker as gives as bright a light. (Not of a sun of the light's
 * colour: a low sun's is what the air left of white, and would lose its blue to the air twice)
 */
export function daylightArriving(sun: Sun): Daylight {
  const white = { ...sun, intensity: 1, color: [1, 1, 1] satisfies Vec3 };
  const light: Vec3 = [sun.intensity * sun.color[0], sun.intensity * sun.color[1], sun.intensity * sun.color[2]];
  const { overhead } = theAir();
  const arriving = new Float64Array(3);
  through(theAir().table, EYE, Math.sin((Math.max(sun.elevation, FITTED_FROM) * Math.PI) / 180), arriving);
  const fitted = luminance(light) / luminance(rgb(arriving.map((v, c) => v / (overhead[c] ?? 1))));
  const day = daylight({ ...white, intensity: fitted });
  return { ...day, sun: { ...day.sun, irradiance: light } };
}

/**
 * The daylight of a sun whose `intensity` × `color` is what arrives when it stands overhead: the lower it is, the more
 * of that the air takes; of one below the horizon, dusk
 */
export function daylight(sun: Sun): Daylight {
  const { table, more, overhead } = theAir();
  const direction = sunDirection(sun);
  const sunMu = direction[1];
  const sunSide = Math.hypot(direction[0], direction[2]);
  // Above the air it is as much brighter as the air takes when it is overhead
  const above = new Float64Array(3).map((_, c) => (sun.intensity * (sun.color[c] ?? 0)) / (overhead[c] ?? 1));
  const irradiance = new Float64Array(3);
  through(table, EYE, sunMu, irradiance);
  for (let c = 0; c < 3; c++) irradiance[c] = (irradiance[c] ?? 0) * (above[c] ?? 0);

  const up = new Table(SIDES, UP, 6);
  const down = new Table(SIDES, DOWN, 6);
  const out = new Along();
  const fill = new Float64Array(3);
  for (const half of [up, down]) {
    const from = half === up ? HORIZON + 1e-5 : HORIZON - 1e-5;
    const to = half === up ? Math.PI / 2 : -Math.PI / 2;
    for (let j = 0; j < half.rows; j++) {
      const v = j / (half.rows - 1);
      const lat = from + (to - from) * v * v;
      const mu = Math.sin(lat);
      const side = Math.cos(lat);
      // The part of the sky a cell stands for, as light on level ground
      const share = ((to - from) * 2 * v * side * Math.max(0, mu) * 2 * Math.PI) / ((half.rows - 1) * (SIDES - 1));
      for (let i = 0; i < SIDES; i++) {
        const nu = mu * sunMu + side * sunSide * Math.cos((Math.PI * i) / (SIDES - 1));
        const ground = half === down ? toGround(EYE, mu) : null;
        follow(table, more, { r: EYE, mu, sunMu, nu, end: ground ?? toTop(EYE, mu), steps: 32, rayleigh: (3 / (16 * Math.PI)) * (1 + nu * nu) }, out);
        for (let c = 0; c < 3; c++) {
          const cell = (j * SIDES + i) * 6 + c;
          const earth = ground === null ? 0 : (((out.left[c] ?? 0) * (ALBEDO[c] ?? 0)) / Math.PI) * ((irradiance[c] ?? 0) * Math.max(0, sunMu) + (fill[c] ?? 0));
          const light = (out.light[c] ?? 0) * (above[c] ?? 0);
          const haze = (out.haze[c] ?? 0) * (above[c] ?? 0);
          half.data[cell] = light + earth;
          half.data[cell + 3] = haze;
          if (half === up) fill[c] = (fill[c] ?? 0) + (light + haze * hazePhase(nu)) * share * (i === 0 || i === SIDES - 1 ? 0.5 : 1);
        }
      }
    }
  }

  return {
    sun: { direction, angle: (sun.angularDiameter * Math.PI) / 180, irradiance: rgb(irradiance) },
    sky: rgb(fill),
    picture(width, first) {
      const height = width / 2;
      const data = new Float32Array(width * height * 4).fill(1);
      const facing = Math.atan2(direction[2], direction[0]);
      // Each column's place in the tables, the same in every row
      const aways = Float64Array.from({ length: width }, (_, x) => Math.cos(2 * Math.PI * ((x + 0.5) / width - 0.5) - facing));
      const places = aways.map((away) => (Math.acos(Math.min(1, Math.max(-1, away))) / Math.PI) * (SIDES - 1));
      const row = new Float64Array(SIDES * 6);
      const cell = new Float64Array(6);
      for (let y = 0; y < height; y++) {
        const lat = Math.PI * (first === 'down' ? (y + 0.5) / height - 0.5 : 0.5 - (y + 0.5) / height);
        const flat = Math.sin(lat) * sunMu;
        const side = Math.cos(lat) * sunSide;
        const half = lat >= HORIZON ? up : down;
        const v = Math.sqrt(half === up ? (lat - HORIZON) / (Math.PI / 2 - HORIZON) : (HORIZON - lat) / (HORIZON + Math.PI / 2));
        for (let i = 0; i < SIDES; i++) {
          half.read(i / (SIDES - 1), v, cell);
          row.set(cell, i * 6);
        }
        for (let x = 0; x < width; x++) {
          const place = places[x] ?? 0;
          const a = Math.min(Math.floor(place), SIDES - 2);
          const f = place - a;
          const phase = hazePhase(flat + side * (aways[x] ?? 0));
          const i = (y * width + x) * 4;
          for (let c = 0; c < 3; c++) {
            const near = (row[a * 6 + c] ?? 0) + (row[a * 6 + c + 3] ?? 0) * phase;
            const far = (row[a * 6 + 6 + c] ?? 0) + (row[a * 6 + 9 + c] ?? 0) * phase;
            data[i + c] = near + (far - near) * f;
          }
        }
      }
      return data;
    }
  };
}
