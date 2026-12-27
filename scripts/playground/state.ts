// What a view of the room is made of: all that a picture depends on, as it is saved beside the picture and read back
// from the page's address (vite.config.ts serves the files).
import type { Triple } from './numbers.ts';

/** three.js as it comes, and our path tracer */
export const WAYS = ['three', 'tracer'] as const;
export type Way = (typeof WAYS)[number];

/** The room's lamps. All but the first two are hidden: one sees what they light, not where it comes from */
export const LAMPS = ['ceiling', 'lamp', 'cove', 'sofa', 'shelf', 'passage'] as const;
export type Lamp = (typeof LAMPS)[number];
export type Lamps = Record<Lamp, { on: boolean; /** Dimmed: the share of its light, 0 to 1 */ level: number }>;

/** What every scene of the page has: how it is drawn, from where, and how the picture is made of the light */
export interface View {
  way: Way;
  camera: {
    /** The eye */
    position: Triple;
    /** Degrees: 0 looks at the wall at -z, 90 at the one at -x */
    yaw: number;
    /** Degrees up */
    pitch: number;
    /** Degrees from the lower edge of the picture to the upper */
    fov: number;
  };
  /** In stops. `auto`: as an eye used to the room's light would see it, and `ev` more or less; else `ev` from 1 */
  exposure: { auto: boolean; ev: number };
  effects: Effects;
  /** The picture's width and height in pixels, where it was saved with one */
  size?: { width: number; height: number };
}
/** `lens`: only what lies as far as what is in the picture's middle is sharp; `bounce`: light that comes by way of other surfaces; `occlusion`: corners and gaps get less of the light from everywhere; `contact`: the narrow shadow where a thing meets what it stands on; `caustics`: light that mirrors and glass throw, followed from the lamps (it takes long); `fine`: as many pixels as the screen has */
export interface Effects {
  bloom: boolean;
  lens: boolean;
  bounce: boolean;
  occlusion: boolean;
  contact: boolean;
  caustics: boolean;
  fine: boolean;
}

/** The dusk room */
export interface State extends View {
  /** Degrees: from straight out of the window, to the left as one looks out; and above the horizon */
  sun: { azimuth: number; height: number };
  /** `power`: its light in candela as three.js counts, 0 for off */
  ball: { position: Triple; color: string; power: number };
  lights: Lamps;
}

const lit = (...levels: [ceiling: number, lamp: number, cove: number, sofa: number, shelf: number, passage: number]): Lamps => {
  const of = (at: number): Lamps[Lamp] => ({ on: (levels[at] ?? 0) > 0, level: levels[at] || 0.7 });
  return { ceiling: of(0), lamp: of(1), cove: of(2), sofa: of(3), shelf: of(4), passage: of(5) };
};
/** The page's two times of day: where the sun is, and the lamps as they are at first */
export const TIMES = {
  evening: { sun: { azimuth: 33, height: 8 }, lights: lit(0, 0.7, 0, 0, 0, 0) },
  night: { sun: { azimuth: 33, height: -8 }, lights: lit(0, 0.6, 0.55, 0.7, 0.7, 0.8) }
} satisfies Record<string, Pick<State, 'sun' | 'lights'>>;

export const START: State = {
  way: 'tracer',
  camera: { position: [2.95, 1.5, 3.2], yaw: 34, pitch: -4, fov: 52 },
  ...TIMES.evening,
  ball: { position: [-2.5, 0.55, 0.1], color: '#4f9dff', power: 0.5 },
  exposure: { auto: true, ev: 0 },
  effects: { bloom: false, lens: false, bounce: true, occlusion: true, contact: true, caustics: false, fine: false }
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const number = (value: unknown, otherwise: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : otherwise);
const flag = (value: unknown, otherwise: boolean): boolean => (typeof value === 'boolean' ? value : otherwise);
export const triple = (value: unknown, otherwise: Triple): Triple => (Array.isArray(value) ? [number(value[0], otherwise[0]), number(value[1], otherwise[1]), number(value[2], otherwise[2])] : otherwise);
export const colour = (value: unknown, otherwise: string): string => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : otherwise);
export const part = (value: unknown, name: string): Record<string, unknown> => {
  const found = isRecord(value) ? value[name] : undefined;
  return isRecord(found) ? found : {};
};
/** A lamp's switch and dimmer; it was only on or off in older files */
export const readLamp = (given: unknown, start: { on: boolean; level: number }): { on: boolean; level: number } => {
  if (typeof given === 'boolean') return { on: given, level: start.level };
  const said = isRecord(given) ? given : {};
  return { on: flag(said.on, start.on), level: Math.min(1, Math.max(0, number(said.level, start.level))) };
};

/** What a file holds of a view: what is missing or no such value is the starting one's */
export function readView(value: unknown, start: View): View {
  const [camera, exposure, effects, size] = ['camera', 'exposure', 'effects', 'size'].map((name) => part(value, name));
  const [width, height] = [number(size?.width, 0), number(size?.height, 0)];
  return {
    way: (isRecord(value) ? WAYS.find((name) => name === value.way) : undefined) ?? start.way,
    camera: { position: triple(camera?.position, start.camera.position), yaw: number(camera?.yaw, start.camera.yaw), pitch: number(camera?.pitch, start.camera.pitch), fov: number(camera?.fov, start.camera.fov) },
    // (older files hold stops beside what the page finds, by the name 'brightness')
    exposure: { auto: exposure?.auto !== false, ev: number(exposure?.ev, number(isRecord(value) ? value.brightness : undefined, start.exposure.ev)) },
    effects: { bloom: flag(effects?.bloom, start.effects.bloom), lens: flag(effects?.lens, start.effects.lens), bounce: flag(effects?.bounce, start.effects.bounce), occlusion: flag(effects?.occlusion, start.effects.occlusion), contact: flag(effects?.contact, start.effects.contact), caustics: flag(effects?.caustics, start.effects.caustics), fine: flag(effects?.fine, start.effects.fine) },
    ...(width > 0 && height > 0 ? { size: { width: Math.round(width), height: Math.round(height) } } : {})
  };
}

/** The dusk room's state from what a file holds */
export function readState(value: unknown): State {
  const [sun, ball, lights] = ['sun', 'ball', 'lights'].map((name) => part(value, name));
  const lamp = (name: Lamp): Lamps[Lamp] => readLamp(lights?.[name], START.lights[name]);
  return {
    ...readView(value, START),
    sun: { azimuth: number(sun?.azimuth, START.sun.azimuth), height: number(sun?.height, START.sun.height) },
    ball: { position: triple(ball?.position, START.ball.position), color: colour(ball?.color, START.ball.color), power: Math.max(0, number(ball?.power, START.ball.power)) },
    lights: { ceiling: lamp('ceiling'), lamp: lamp('lamp'), cove: lamp('cove'), sofa: lamp('sofa'), shelf: lamp('shelf'), passage: lamp('passage') }
  };
}

/** What a room's light is multiplied by for the picture, for the mean light in it: an eye does not make up for all of it, a dark room stays darker */
export const exposureFor = ({ auto, ev }: View['exposure'], mean: number): number => (auto ? 0.18 / (mean + 0.0015) ** 0.8 : 1) * 2 ** ev;
