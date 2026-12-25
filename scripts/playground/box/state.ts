// The box: what a view of it is made of (beside what every view has, ../state.ts), and where everything stands at first.
import type { Triple } from '../numbers.ts';
import { colour, part, readLamp, readView, triple, type View } from '../state.ts';

/** Wall to wall, in metres */
export const BOX = { left: -3.6, right: 3.6, back: -4.2, front: 4.2, high: 3.6 };

/** `flux`: its light at the full, in lumens by three.js's count */
export const LIGHTS = {
  panel: { label: '天井の板', at: [0, 3.5, -0.9], half: [0.7, 0.03, 0.7], flux: 90, color: '#ffe2bd', level: 0.55 },
  warm: { label: '球 1', at: [-0.15, 1.5, -2.9], half: [0.13, 0.13, 0.13], flux: 42, color: '#ff9340', level: 0.55 },
  cool: { label: '球 2', at: [2.75, 0.4, -1.75], half: [0.13, 0.13, 0.13], flux: 42, color: '#2f9dff', level: 0.7 },
  small: { label: '球 3', at: [-0.95, 0.09, 1.0], half: [0.09, 0.09, 0.09], flux: 20, color: '#ffd9a0', level: 0.25 },
  cube: { label: '立方体', at: [-2.75, 0.17, -2.7], half: [0.17, 0.17, 0.17], flux: 42, color: '#ff4fa3', level: 0.6 }
} satisfies Record<string, { label: string; at: Triple; half: Triple; flux: number; color: string; level: number }>;
export type LightName = keyof typeof LIGHTS;
export const LIGHT_NAMES = ['panel', 'warm', 'cool', 'small', 'cube'] as const satisfies LightName[];

/** `half`: half its sides, before it is turned by `yaw` (degrees) */
export const THINGS = {
  tall: { at: [-1.35, 1, -2.05], half: [0.46, 1, 0.46], yaw: 17 },
  screen: { at: [2.05, 0.75, -1.05], half: [0.8, 0.75, 0.05], yaw: -24 },
  chrome: { at: [1.05, 0.58, -2.75], half: [0.58, 0.58, 0.58], yaw: 0 },
  gold: { at: [0.6, 0.38, -0.85], half: [0.38, 0.38, 0.38], yaw: -20 },
  cream: { at: [0.6, 1.02, -0.85], half: [0.26, 0.26, 0.26], yaw: 0 },
  glass: { at: [-0.45, 0.4, 0], half: [0.4, 0.4, 0.4], yaw: 0 },
  blue: { at: [1.6, 0.31, 0.35], half: [0.31, 0.31, 0.31], yaw: 0 },
  amber: { at: [-1.7, 0.24, 0.3], half: [0.24, 0.24, 0.24], yaw: 32 },
  ring: { at: [-2.65, 0.6, -0.75], half: [0.6, 0.6, 0.14], yaw: 52 },
  steel: { at: [0.62, 0.17, 0.75], half: [0.17, 0.17, 0.17], yaw: 0 },
  green: { at: [2.7, 0.2, 0.75], half: [0.2, 0.2, 0.2], yaw: 14 }
} satisfies Record<string, { at: Triple; half: Triple; yaw: number }>;
export type ThingName = keyof typeof THINGS;
export const THING_NAMES = ['tall', 'screen', 'chrome', 'gold', 'cream', 'glass', 'blue', 'amber', 'ring', 'steel', 'green'] as const satisfies ThingName[];
export type Name = LightName | ThingName;
export const NAMES: readonly Name[] = [...LIGHT_NAMES, ...THING_NAMES];

/** Half the sides of the upright box round a thing as it stands */
export function around(name: Name): Triple {
  const { half: [x, y, z], yaw } = { yaw: 0, ...{ ...LIGHTS, ...THINGS }[name] };
  // (what is as long as wide is round, or near enough a cube)
  const [cos, sin] = [Math.abs(Math.cos((yaw * Math.PI) / 180)), Math.abs(Math.sin((yaw * Math.PI) / 180))];
  return [x * cos + z * sin, y, x * sin + z * cos];
}

export interface BoxState extends View {
  lights: Record<LightName, { on: boolean; level: number; color: string }>;
  places: Record<Name, Triple>;
}

const each = <K extends string, V>(names: readonly K[], value: (name: K) => V): Record<K, V> => {
  const all: Partial<Record<K, V>> = {};
  for (const name of names) all[name] = value(name);
  const whole = (record: Partial<Record<K, V>>): record is Record<K, V> => names.every((name) => name in record);
  if (!whole(all)) throw new Error('A name was left out');
  return all;
};
/** Everything where it is at first, new each time */
export const first = (): Pick<BoxState, 'lights' | 'places'> => ({
  lights: each(LIGHT_NAMES, (name) => ({ on: true, level: LIGHTS[name].level, color: LIGHTS[name].color })),
  places: each(NAMES, (name): Triple => [...{ ...LIGHTS, ...THINGS }[name].at])
});

export const START: BoxState = {
  way: 'tracer',
  camera: { position: [0.35, 1.55, 3.7], yaw: 3, pitch: -7, fov: 54 },
  exposure: { auto: true, ev: 0 },
  effects: { bloom: false, lens: false, bounce: true, occlusion: true, contact: true, caustics: false, fine: false },
  ...first()
};

export function readBox(value: unknown): BoxState {
  const [lights, places] = [part(value, 'lights'), part(value, 'places')];
  return {
    ...readView(value, START),
    lights: each(LIGHT_NAMES, (name) => ({ ...readLamp(lights[name], START.lights[name]), color: colour(part(lights, name).color, START.lights[name].color) })),
    places: each(NAMES, (name) => triple(places[name], START.places[name]))
  };
}
