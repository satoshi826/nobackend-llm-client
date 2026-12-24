// The light a model is looked at in (the 3D view of a file): the file's own where it has one, or one of a few to choose
// from. Each is in the scene editor's terms (its sun, environment and background), so that what the user looked at can
// become the scene's own there, and looks the same.
import { daylight } from './atmosphere';
import type { LightSettings } from './gltf';
import { DEFAULT_SUN, EMPTY_SCENE, type BackgroundState, type SceneState, type Shown, type SunState } from './model';

/** The lights to choose from; own: the file's */
export const VIEW_LIGHTS = ['own', 'studio', 'sky', 'evening', 'room'] as const;
export type ViewLight = (typeof VIEW_LIGHTS)[number];

/** What the user chose for looking; what is left out is as the light has it */
export interface ViewChoice {
  light?: ViewLight;
  /** Where its sun or lamp is, in degrees (SunState) */
  direction?: Pick<SunState, 'azimuth' | 'elevation'>;
  /** A plain colour behind the model, or the environment */
  plain?: boolean;
}

/** The views the user turns to in one press; reset: the one a model is first seen from */
export const TURNS = ['reset', 'front', 'right', 'top', 'back', 'left', 'bottom'] as const;
export type Turn = (typeof TURNS)[number];

/** The clip that plays (or all as one): it stood at `time` seconds at `since` (Date.now()), and goes on from there while playing */
export interface Play {
  clip: Shown;
  playing: boolean;
  time: number;
  since: number;
}
/** Where a clip of a length stands now */
export const timeOf = ({ playing, time, since }: Play, length: number, now: number): number => (playing && length > 0 ? (time + (now - since) / 1000) % length : time);

/** How a model is drawn: as it is, the edges of its faces, or seen through */
export const VIEW_STYLES = ['shaded', 'wireframe', 'through'] as const;
export type ViewStyle = (typeof VIEW_STYLES)[number];

/** How the user looks at a model */
export interface Viewing extends ViewChoice {
  style?: ViewStyle;
  play: Play;
  /** The side they turned to last, until they turn the model away from it */
  side?: { name: Turn };
  /** What lies over the view's edges, in CSS pixels: the model is framed in the rest */
  covered?: { top: number; right: number; bottom: number; left: number };
  /** The picture of it asked for last, in pixels */
  picture?: { width: number; height: number };
  /** The version it is compared with (its time), left of `split`: the share of the view's width that one takes */
  compare?: { at: number; split: number };
  /** The parts outlined (by their nodes in the file), and whether a press of a part tells which it is */
  point?: { nodes: number[]; picks: boolean };
}

export type Lit = Pick<SceneState, 'sun' | 'environment' | 'background'>;

/** The colour of the plain ground behind a model whose file names none (linear): that of --ground-* halfway out, dark, which the view draws */
const PLAIN: BackgroundState = { type: 'color', color: [0.034, 0.042, 0.07] };

/** A sky is seen behind the model; a studio lights it from out of sight */
const lit = (sun: Partial<SunState>, type: 'sky' | 'studio', intensity: number): Lit => ({
  sun: { ...DEFAULT_SUN, ...sun },
  environment: { type, intensity, rotation: 0 },
  background: type === 'sky' ? { type: 'environment' } : PLAIN
});

/** A wide lamp gives a soft shadow (angularDiameter); a sun, a sharp one */
const LIGHTS: Record<Exclude<ViewLight, 'own'>, Lit> = {
  studio: lit({ azimuth: 50, elevation: 55, angularDiameter: 16, intensity: 2.2, color: [1, 1, 1] }, 'studio', 1.2),
  // One sky (atmosphere.ts) with its sun high and low: the evening's colours come of the height alone. Its sun above
  // the air is a new scene's (DEFAULT_SUN) once through it with the sun high, and its exposure the day's (exposureOf)
  sky: lit({ intensity: 3.2, color: [1, 1, 1] }, 'sky', 1),
  evening: lit({ azimuth: -92, elevation: 5, intensity: 3.2, color: [1, 1, 1] }, 'sky', 1),
  room: lit({ azimuth: -50, elevation: 40, angularDiameter: 10, intensity: 3.5, color: [1, 0.86, 0.7] }, 'studio', 0.14)
};

/** Whether the file sets a light the view can show: not a picture it names, which the file does not hold */
export const hasOwnLight = ({ sun, environment, background }: LightSettings): boolean => (sun !== undefined || environment !== undefined || background !== undefined) && environment?.type !== 'image';

/** The light a model is shown in before the user chooses */
export const firstLight = (own: LightSettings): ViewLight => (hasOwnLight(own) ? 'own' : 'studio');

/** How much longer a camera would expose under a low sun, whose light the air takes most of */
const exposed = (elevation: number) => 1 + 9 * Math.exp(-elevation / 4);

/** Whether the light is the sky of atmosphere.ts, whose sun is told as it is above the air */
export const underSky = (choice: ViewChoice, own: LightSettings): boolean => ['sky', 'evening'].includes(choice.light ?? firstLight(own));

/** The choice as a scene takes it, whose sun is what arrives */
export function sceneLit(choice: ViewChoice, own: LightSettings): Lit {
  const seen = litBy(choice, own);
  if (!underSky(choice, own)) return seen;
  const [r, g, b] = daylight(seen.sun).sun.irradiance;
  const intensity = Math.max(r, g, b);
  return { ...seen, sun: { ...seen.sun, intensity, color: intensity > 0 ? [r / intensity, g / intensity, b / intensity] : seen.sun.color } };
}

/** The choice in the editor's terms. own: what the file says, on what a new scene has, as the editor and `render` read it */
export function litBy(choice: ViewChoice, own: LightSettings): Lit {
  const light = choice.light ?? firstLight(own);
  const { sun, environment, background } = light === 'own' ? { ...EMPTY_SCENE, ...own } : LIGHTS[light];
  const plain = own.background?.type === 'color' ? own.background : PLAIN;
  const turned = { ...sun, ...choice.direction };
  return {
    sun: underSky(choice, own) ? { ...turned, intensity: turned.intensity * exposed(turned.elevation) } : turned,
    environment,
    background: choice.plain === undefined ? background : choice.plain ? plain : { type: 'environment' }
  };
}

/** Whether the user chose to look at the model in another light than it is first shown in */
export const choseLight = ({ light, direction, plain }: ViewChoice, own: LightSettings): boolean => (light !== undefined && light !== firstLight(own)) || direction !== undefined || plain !== undefined;
