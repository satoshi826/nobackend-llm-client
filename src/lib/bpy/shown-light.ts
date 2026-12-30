// What lights a shown .blend and how its picture is finished, in the words this app's own scenes have for them
// (own.ts OwnScene). A world of one colour is told as that colour all around, and behind the model. A sky is told as
// the app's sky under the sun that Blender's sky has at that height, in Blender's own brightness, so that the file's
// exposure fits it: its sun is a lamp of the model where the sky shows its disc and the file has no sun lamp. Nothing is
// told of the light where the file has none to see by, or a world that is not worked out: a view then lights it itself
import { Light, outputIn, type Blend, type NodeLink, type Scene, type ShaderNode, type World } from './scene';
import type { OwnScene } from './own';
import { isRecord } from './values';

type Vec3 = [number, number, number];

/** An even world darker than this lights nothing to see by */
const DIM = 0.1;
const DEG = 180 / Math.PI;
/** The stops of exposure, either way, that a scene of the app's takes (src/lib/scene/model.ts RENDER_RANGES) */
const MOST_STOPS = 5;
const luminance = ([r, g, b]: Vec3): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
/** Blender's views as the app's tone mappings: Filmic as the nearest filmic curve, what has no curve as the one that keeps colours */
const TONE: Record<string, NonNullable<OwnScene['render']>['toneMapping']> = { AgX: 'agx', Filmic: 'aces', 'Khronos PBR Neutral': 'neutral', Standard: 'neutral' };

type WorldLight = { kind: 'color'; radiance: Vec3 } | { kind: 'sky'; strength: number; elevation: number; rotation: number; disc: boolean; size: number; intensity: number } | { kind: 'other' };

/**
 * What arrives from the sun of Blender's sky on a surface facing it, by its height in degrees (linear r, g, b, in the
 * unit a sun lamp's strength has): measured in Blender 5.3 on renders of a matte plane under the sky as a new Sky
 * Texture has it, with and without its disc, at strength 1
 */
const SUN: [number, Vec3][] = [
  [0, [0, 0, 0]],
  [5, [72.3, 36.9, 8.4]],
  [15, [126.8, 93.7, 53]],
  [30, [150, 123, 87]],
  [60, [161.5, 138.9, 109.7]],
  [85, [163.7, 142, 114.3]]
];
/** How much the app's sky under that sun lights the ground more than Blender's does (from 15 to 85 degrees: 1.2 to 1.5 by colour) */
const SKY_OVER = 1.3;
function sunAt(degrees: number): Vec3 {
  const at = Math.max(0, SUN.findIndex(([e]) => e >= degrees));
  const [[e0, a], [e1, b]] = [SUN[Math.max(0, at - 1)] ?? [0, [0, 0, 0]], SUN[degrees > 85 ? SUN.length - 1 : at] ?? [0, [0, 0, 0]]];
  const t = e1 > e0 ? Math.min(1, Math.max(0, (degrees - e0) / (e1 - e0))) : 0;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** What a world lights with: its Background's color times its strength, a sky linked to it, or what is not worked out here */
export function worldLight(world: World | null): WorldLight {
  if (!world) return { kind: 'color', radiance: [0, 0, 0] };
  const [r = 0, g = 0, b = 0] = world.color;
  const other: WorldLight = { kind: 'other' };
  const into = (node: ShaderNode, socket: string): NodeLink | undefined => world.links.find((l) => l.to === node && l.toSocket === socket && !l.mute);
  const out = outputIn(world.nodes, 'ShaderNodeOutputWorld');
  if (!out) return world.nodes.length ? other : { kind: 'color', radiance: [r, g, b] };
  const background = into(out, 'Surface')?.from;
  if (!background) return { kind: 'color', radiance: [0, 0, 0] };
  const strength = background.inputs.get('Strength') ?? 1;
  if (background.idname !== 'ShaderNodeBackground' || background.mute || into(background, 'Strength') || typeof strength !== 'number') return other;
  const from = into(background, 'Color')?.from;
  if (from?.idname === 'ShaderNodeTexSky' && !from.mute) {
    const number = (name: string, missing: number) => (typeof from.props.get(name) === 'number' ? Number(from.props.get(name)) : missing);
    return { kind: 'sky', strength, elevation: number('sun_elevation', Math.PI / 12), rotation: number('sun_rotation', 0), disc: from.props.get('sun_disc') !== false, size: number('sun_size', 0.00951), intensity: number('sun_intensity', 1) };
  }
  const color = background.inputs.get('Color');
  if (from || !Array.isArray(color)) return other;
  const [x = 0, y = 0, z = 0] = color;
  return { kind: 'color', radiance: [x * strength, y * strength, z * strength] };
}

/**
 * Puts them among the scene's custom properties, which the model's file tells as its extras: what the scene has there
 * already (the scene editor's, saved into the file) stays. Gives whether the world is one it does not show
 */
export function tellLight(blend: Blend): { worldLost: boolean } {
  const { scene } = blend;
  const lights = blend.visibleObjects().flatMap((o) => (o.data instanceof Light && o.data.energy > 0 ? [o.data] : []));
  const world = worldLight(scene.world);
  const lit = world.kind === 'sky' || (world.kind === 'color' && (lights.length > 0 || luminance(world.radiance) >= DIM));
  const given = <K extends keyof OwnScene>(name: K, value: () => NonNullable<OwnScene[K]>): void => {
    if (!isRecord(scene.props.get(name))) scene.props.set(name, value());
  };
  const finished = finish(scene, lit ? suitedBy(world, lights) : undefined);
  // Blender's sky is so bright that a file is exposed for it by more stops than the app's scenes take: what is over is
  // taken from the sky's light (not from the file's lamps, which few scenes have beside a sky)
  const over = world.kind === 'sky' && finished.exposure !== undefined ? finished.exposure - Math.min(MOST_STOPS, Math.max(-MOST_STOPS, finished.exposure)) : 0;
  if (over) finished.exposure = (finished.exposure ?? 0) - over;
  if (lit) {
    if (world.kind === 'sky') sky(blend, { ...world, strength: world.strength * 2 ** over }, lights, given);
    else {
      given('environment', () => ({ type: 'color', color: world.radiance, intensity: 1, rotation: 0 }));
      given('background', () => ({ type: 'color', color: world.radiance }));
    }
    // Without a sun of its own it has none (a scene without the word has a new scene's)
    if (world.kind !== 'sky' && !lights.some((l) => l.type === 'SUN')) given('sun', () => ({}));
  }
  const render = scene.props.get('render');
  scene.props.set('render', { ...finished, ...(isRecord(render) && render), ...size(scene) } satisfies OwnScene['render']);
  return { worldLost: world.kind === 'other' };
}

/**
 * A sky: the app's, which is the sky of its sun, under the sun Blender's sky has. Where the sky shows its disc and no
 * lamp is a sun, that sun is made a lamp of the scene, which the model then has as any sun lamp (the first is the
 * app's sun); else it is told as a sun that is off, which only says what sky it is
 */
function sky(blend: Blend, world: Extract<WorldLight, { kind: 'sky' }>, lights: Light[], given: <K extends keyof OwnScene>(name: K, value: () => NonNullable<OwnScene[K]>) => void): void {
  const [r, g, b] = sunAt(world.elevation * DEG);
  const most = Math.max(r, g, b) * world.strength * world.intensity;
  const color: Vec3 = most > 0 ? [r / Math.max(r, g, b), g / Math.max(r, g, b), b / Math.max(r, g, b)] : [1, 1, 1];
  // (the sky takes its brightness from the sun told, which the disc's own intensity is no part of)
  given('environment', () => ({ type: 'sky', intensity: 1 / (SKY_OVER * world.intensity), rotation: 0 }));
  if (lights.some((l) => l.type === 'SUN')) return;
  if (!world.disc || !(most > 0)) return given('sun', () => ({ azimuth: 180 - world.rotation * DEG, elevation: world.elevation * DEG, intensity: most, color, angularDiameter: world.size * DEG }));
  const sun = Object.assign(blend.newLight('Sun', 'SUN'), { energy: most, color, angle: world.size });
  // A lamp shines down its -Z: its +Z is towards the sun, which at no rotation stands over +Y and turns towards +X
  blend.link(blend.scene.collection, Object.assign(blend.newObject('Sun', sun), { rotationEuler: [world.elevation - Math.PI / 2, 0, -world.rotation] }));
}

const size = (scene: Scene): { width: number; height: number } => {
  const [width = 0, height = 0] = [scene.resolutionX, scene.resolutionY].map((x) => Math.round((x * scene.resolutionPercentage) / 100));
  return { width, height };
};

/** The brightness a picture's middle has, and the stops by which a scene's light may miss it before a view exposes it by itself */
const MIDDLE = 0.16;
const MISSED = 2;
/**
 * The exposure that suits the light of a world and the sun lamps, in stops: 0 where the file's own (0) shows it
 * neither burnt out nor black. From what a matte gray ground under them gives back; other lamps are not weighed, whose
 * light depends on where they stand
 */
function suitedBy(world: WorldLight, lights: Light[]): number {
  const suns = lights.reduce((sum, l) => sum + (l.type === 'SUN' ? l.energy * 2 ** l.exposure * luminance([l.color[0] ?? 0, l.color[1] ?? 0, l.color[2] ?? 0]) * 0.7 : 0), 0);
  // (Blender's sky: its sun by its height, and about an eightieth of it from the sky all around)
  const sun = world.kind === 'sky' ? luminance(sunAt(world.elevation * DEG)) * world.strength : 0;
  const around = world.kind === 'sky' ? sun * ((world.disc ? world.intensity * Math.sin(world.elevation) : 0) + 0.075) : world.kind === 'color' ? luminance(world.radiance) * Math.PI : 0;
  const ground = (around + suns) / (2 * Math.PI);
  // (with other lamps the world alone does not say that the picture is black)
  if (!(ground > 0) || (ground < MIDDLE && lights.some((l) => l.type !== 'SUN'))) return 0;
  const stops = Math.log2(MIDDLE / ground);
  return Math.abs(stops) < MISSED ? 0 : Math.round(stops * 10) / 10;
}

/**
 * How its picture is finished: the samples and bounces Cycles is set to, and, where its own light is seen as the
 * file has it, its exposure: the file's where it sets one, else what suits its light (suited)
 */
function finish(scene: Scene, suited: number | undefined): Omit<NonNullable<OwnScene['render']>, 'width' | 'height'> {
  const [samples, bounces, film] = ['samples', 'max_bounces', 'film_exposure'].map((name) => scene.cycles.get(name));
  const exposure = scene.viewExposure + (typeof film === 'number' && film > 0 ? Math.log2(film) : 0);
  const toneMapping = TONE[scene.viewTransform];
  return { ...(typeof samples === 'number' && { samples }), ...(typeof bounces === 'number' && { bounces }), ...(suited !== undefined && (exposure === 0 ? { suited } : { exposure })), ...(toneMapping && { toneMapping }) };
}
