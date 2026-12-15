// The test scenes by the names the Mitsuba references carry. No Node API here: the browser's page loads it too.
import type { RenderOptions } from '../../src/lib/pathtracer/scene.ts';
import { conductorLit, cornell, farFurnace, fogRoom, furnace, furnaceAll, glassLit, mediumBall, lampsLit, materials, skyLit, textured, type TestScene } from '../../src/lib/pathtracer/test-scenes.ts';

const SCENES: Record<string, () => TestScene> = {
  cornell,
  furnace_diffuse: () => furnace('diffuse'),
  furnace_metal: () => furnace('metal'),
  conductor_lit: () => conductorLit(),
  glass_lit: () => glassLit(),
  sky_lit: () => skyLit(),
  lamps_lit: () => lampsLit(),
  textured,
  materials,
  furnace_all: () => furnaceAll()
};
export const SCENE_NAMES = Object.keys(SCENES);
/** Scenes without a Mitsuba reference, checked otherwise (measure.ts) */
const MORE: Record<string, () => TestScene> = {
  far_furnace: () => farFurnace(),
  medium_ball: () => mediumBall(),
  fog_room: () => fogRoom(),
  fog_pane: () => fogRoom(true),
  pane_room: () => fogRoom(true, false)
};
/** Those that measure.ts media draws with Cycles, with the most surfaces a path of ours scatters at */
export const CYCLES_TEST_SCENES: Record<string, number> = { medium_ball: 64, fog_room: 32, fog_pane: 32, pane_room: 32 };

export function testScene(name: string): TestScene {
  const make = SCENES[name] ?? MORE[name];
  if (!make) throw new Error(`No scene "${name}" (${SCENE_NAMES.join(', ')})`);
  return make();
}

/**
 * How a scene's surfaces are drawn when it is checked: as Mitsuba draws them where there is a Mitsuba reference;
 * the others as the renderer draws by default, with no light lost
 */
export const surfaceOf = (name: string): 'mitsuba' | undefined => (['materials', 'furnace_all'].includes(name) ? undefined : 'mitsuba');

/** The settings the Mitsuba references were rendered with (gen.py): paths end by roulette only, Mitsuba's surface */
export const REFERENCE_OPTIONS: RenderOptions = { width: 256, height: 256, samples: 64, maxBounces: 64, rrStart: 8, seed: 1, frame: 0, surface: 'mitsuba' };
