// What lights a shown .blend and how its picture is finished, in the words this app's own scenes have for them
// (own.ts OwnScene). A world of one colour is told as the grey room that lights a floor as much, with that colour
// behind the model; a sky as the app's sky with its sun behind a cloud, in the app's own brightness, as Blender's sky
// is set for an exposure of its own. Nothing is told of the light where the file has none to see by, or a world that is
// not worked out: a view then lights it itself
import { Light, outputIn, type Blend, type NodeLink, type Scene, type ShaderNode, type World } from './scene';
import type { OwnScene } from './own';
import { isRecord } from './values';

type Vec3 = [number, number, number];

/** What a floor gets from the app's grey room at intensity 1, as the radiance of an even sky that gives it as much */
export const STUDIO_FLOOR = 1.168;
/** An even world darker than this lights nothing to see by */
const DIM = 0.1;
const DEG = 180 / Math.PI;
const luminance = ([r, g, b]: Vec3): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
/** Blender's views as the app's tone mappings: Filmic as the nearest filmic curve, what has no curve as the one that keeps colours */
const TONE: Record<string, NonNullable<OwnScene['render']>['toneMapping']> = { AgX: 'agx', Filmic: 'aces', 'Khronos PBR Neutral': 'neutral', Standard: 'neutral' };

type WorldLight = { kind: 'color'; radiance: Vec3 } | { kind: 'sky'; elevation: number; rotation: number } | { kind: 'other' };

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
    return { kind: 'sky', elevation: number('sun_elevation', Math.PI / 12), rotation: number('sun_rotation', 0) };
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
  if (lit) {
    if (world.kind === 'sky') given('environment', () => ({ type: 'sky', intensity: 1, rotation: 0 }));
    else {
      given('environment', () => ({ type: 'studio', intensity: luminance(world.radiance) / STUDIO_FLOOR, rotation: 0 }));
      given('background', () => ({ type: 'color', color: world.radiance }));
    }
    // Without a sun of its own it has none (a scene without the word has a new scene's): a sky's is where its node has it
    if (!lights.some((l) => l.type === 'SUN')) given('sun', () => (world.kind === 'sky' ? { azimuth: 180 - world.rotation * DEG, elevation: world.elevation * DEG } : {}));
  }
  const render = scene.props.get('render');
  scene.props.set('render', { ...finish(scene, lit && world.kind === 'color'), ...(isRecord(render) && render), ...size(scene) } satisfies OwnScene['render']);
  return { worldLost: world.kind === 'other' };
}

const size = (scene: Scene): { width: number; height: number } => {
  const [width = 0, height = 0] = [scene.resolutionX, scene.resolutionY].map((x) => Math.round((x * scene.resolutionPercentage) / 100));
  return { width, height };
};

/** How its picture is finished: the samples and bounces Cycles is set to, and, where its own light is seen as the file has it (own), its exposure */
function finish(scene: Scene, own: boolean): Omit<NonNullable<OwnScene['render']>, 'width' | 'height'> {
  const [samples, bounces, film] = ['samples', 'max_bounces', 'film_exposure'].map((name) => scene.cycles.get(name));
  const exposure = scene.viewExposure + (typeof film === 'number' && film > 0 ? Math.log2(film) : 0);
  const toneMapping = TONE[scene.viewTransform];
  return { ...(typeof samples === 'number' && { samples }), ...(typeof bounces === 'number' && { bounces }), ...(own && { exposure }), ...(toneMapping && { toneMapping }) };
}
