import { describe, expect, it } from 'vitest';
import type { LightSettings } from './gltf';
import { EMPTY_SCENE } from './model';
import { choseLight, firstLight, litBy, sceneLit } from './view-light';

const NONE: LightSettings = {};
const BLUE: LightSettings = { background: { type: 'color', color: [0, 0, 1] } };
const PICTURE: LightSettings = { environment: { type: 'image', image: 'sky.hdr', intensity: 1, rotation: 0 } };

describe('the light a model is looked at in', () => {
  it("is the file's own where it sets one, else the studio", () => {
    expect([NONE, BLUE, PICTURE].map(firstLight)).toEqual(['studio', 'own', 'studio']);
  });

  it("takes what the file leaves out from a new scene, as the editor and render do", () => {
    expect(litBy({}, BLUE)).toEqual({ sun: EMPTY_SCENE.sun, environment: EMPTY_SCENE.environment, background: BLUE.background });
  });

  it('turns the sun and leaves the rest of the light', () => {
    const studio = litBy({}, NONE);
    expect(litBy({ direction: { azimuth: -90, elevation: 10 } }, NONE)).toEqual({ ...studio, sun: { ...studio.sun, azimuth: -90, elevation: 10 } });
  });

  it("puts a plain colour behind, the file's where it names one", () => {
    expect(litBy({ plain: true }, NONE).background.type).toBe('color');
    expect(litBy({ light: 'sky', plain: true }, BLUE).background).toEqual(BLUE.background);
    expect(litBy({ plain: false }, BLUE).background).toEqual({ type: 'environment' });
  });

  it("goes to the scene with the sun's light as it arrives through the air, as a glTF light says it", () => {
    const seen = litBy({ light: 'evening' }, NONE).sun;
    const { sun, environment } = sceneLit({ light: 'evening' }, NONE);
    expect(sun.intensity).toBeLessThan(seen.intensity);
    expect(sun.color[0]).toBe(1);
    expect(sun.color[2]).toBeLessThan(0.4);
    expect(environment.type).toBe('sky');
    expect(sceneLit({}, NONE)).toEqual(litBy({}, NONE));
    expect(sceneLit({}, BLUE)).toEqual(litBy({}, BLUE));
  });

  it('is chosen once it is another than the first', () => {
    expect(choseLight({}, NONE)).toBe(false);
    expect(choseLight({ light: 'studio' }, NONE)).toBe(false);
    expect(choseLight({ light: 'studio' }, BLUE)).toBe(true);
    expect(choseLight({ plain: true }, NONE)).toBe(true);
  });
});
