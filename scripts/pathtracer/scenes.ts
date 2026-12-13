// The test scenes by the names the Mitsuba references carry. No Node API here: the browser's page loads it too.
import type { RenderOptions } from '../../src/lib/pathtracer/scene.ts';
import { conductorLit, cornell, furnace, materials, textured, type TestScene } from '../../src/lib/pathtracer/test-scenes.ts';

const SCENES: Record<string, () => TestScene> = {
  cornell,
  furnace_diffuse: () => furnace('diffuse'),
  furnace_metal: () => furnace('metal'),
  conductor_lit: () => conductorLit(),
  textured,
  materials
};
export const SCENE_NAMES = Object.keys(SCENES);

export function testScene(name: string): TestScene {
  const make = SCENES[name];
  if (!make) throw new Error(`No scene "${name}" (${SCENE_NAMES.join(', ')})`);
  return make();
}

/** The settings the Mitsuba references were rendered with (gen.py): paths end by roulette only, Mitsuba's masking */
export const REFERENCE_OPTIONS: RenderOptions = { width: 256, height: 256, samples: 64, maxBounces: 64, rrStart: 8, seed: 1, frame: 0, masking: 'separable' };
