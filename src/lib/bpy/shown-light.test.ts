// What a shown .blend tells of its light and finish, in the words of the app's own scenes
import { describe, expect, test } from 'vitest';
import { Session } from './api';
import { Light, ShaderNode, type Blend } from './scene';
import { tellLight, worldLight } from './shown-light';
import { isRecord } from './values';

/** A new file's scene without its lamp, with a world of a strength */
function scene(strength: number, color = [1, 1, 1, 1]): Blend {
  const { blend } = new Session(Infinity);
  for (const o of blend.objects.filter((x) => x.data instanceof Light)) blend.remove(o);
  blend.scene.world ??= blend.newWorld('World');
  const background = blend.scene.world.nodes.find((n) => n.idname === 'ShaderNodeBackground');
  background?.inputs.set('Color', color);
  background?.inputs.set('Strength', strength);
  return blend;
}
const lamp = (blend: Blend, type: Light['type']): void => {
  blend.link(blend.scene.collection, blend.newObject('Lamp', Object.assign(blend.newLight('Lamp', type), { energy: 100 })));
};
const DEG = 180 / Math.PI;
const told = (blend: Blend, name: string): unknown => blend.scene.props.get(name);

describe('the light of a shown .blend', () => {
  test('a world of one colour lights with its colour times its strength, and is behind the model', () => {
    const blend = scene(2, [0.5, 0.5, 0.5, 1]);
    expect(tellLight(blend)).toEqual({ worldLost: false });
    expect(told(blend, 'environment')).toEqual({ type: 'color', color: [1, 1, 1], intensity: 1, rotation: 0 });
    expect(told(blend, 'background')).toEqual({ type: 'color', color: [1, 1, 1] });
    // No lamp is a sun: the scene has none, where a scene that says nothing has a new scene's
    expect(told(blend, 'sun')).toEqual({});
  });

  test('nothing is told of the light of a file with none to see by: a view lights it', () => {
    const blend = scene(0.01);
    tellLight(blend);
    expect(['environment', 'background', 'sun'].map((name) => told(blend, name))).toEqual([undefined, undefined, undefined]);
    expect(told(blend, 'render')).not.toHaveProperty('exposure');
  });

  test('a dark world with a lamp is the file\'s own light, and a sun lamp is its sun', () => {
    const blend = scene(0);
    lamp(blend, 'SUN');
    tellLight(blend);
    expect(told(blend, 'environment')).toMatchObject({ type: 'color', color: [0, 0, 0] });
    expect(told(blend, 'sun')).toBeUndefined();
  });

  test("a sky is the app's sky under the sun Blender's has at that height: a lamp of the scene where its disc shows, at the file's exposure", () => {
    const withSky = (disc: boolean) => {
      const blend = scene(2);
      const world = blend.scene.world;
      const sky = new ShaderNode('Sky Texture', 'ShaderNodeTexSky');
      sky.props.set('sun_elevation', Math.PI / 6);
      sky.props.set('sun_rotation', Math.PI / 2);
      sky.props.set('sun_disc', disc);
      const background = world?.nodes.find((n) => n.idname === 'ShaderNodeBackground');
      if (!world || !background) throw new Error('no world');
      world.nodes.push(sky);
      world.links.push({ from: sky, fromSocket: 'Color', to: background, toSocket: 'Color' });
      expect(worldLight(world)).toMatchObject({ kind: 'sky' });
      expect(tellLight(blend)).toEqual({ worldLost: false });
      expect(told(blend, 'environment')).toMatchObject({ type: 'sky' });
      expect(told(blend, 'render')).toMatchObject({ exposure: 0 });
      return blend;
    };
    // At 30 degrees 150, 123, 87 arrive at strength 1: twice that, from over +X
    const shown = withSky(true);
    const lamp = shown.objects.find((o) => o.data instanceof Light);
    expect(lamp?.data instanceof Light && [lamp.data.type, Math.round(lamp.data.energy), lamp.data.color.map((c) => Math.round(c * 100))]).toEqual(['SUN', 300, [100, 82, 58]]);
    expect(lamp?.rotationEuler.map((r) => Math.round(r * DEG))).toEqual([-60, 0, -90]);
    expect(told(shown, 'sun')).toBeUndefined();
    const hidden = withSky(false);
    expect(hidden.objects.some((o) => o.data instanceof Light)).toBe(false);
    const sun = told(hidden, 'sun');
    expect(isRecord(sun) && [sun.azimuth, sun.elevation, sun.intensity].map((v) => Math.round(Number(v)))).toEqual([90, 30, 300]);
  });

  test('a world of other nodes is not shown, and the light is left to the view', () => {
    const blend = scene(1);
    lamp(blend, 'POINT');
    const world = blend.scene.world;
    const background = world?.nodes.find((n) => n.idname === 'ShaderNodeBackground');
    if (!world || !background) throw new Error('no world');
    const picture = new ShaderNode('Environment Texture', 'ShaderNodeTexEnvironment');
    world.nodes.push(picture);
    world.links.push({ from: picture, fromSocket: 'Color', to: background, toSocket: 'Color' });
    expect(tellLight(blend)).toEqual({ worldLost: true });
    expect(told(blend, 'environment')).toBeUndefined();
  });

  test('its finish is the file\'s: samples, bounces, exposure and view, under what the scene already says', () => {
    const blend = scene(1);
    const s = blend.scene;
    s.cycles.set('samples', 256);
    s.cycles.set('max_bounces', 6);
    s.cycles.set('film_exposure', 2);
    Object.assign(s, { viewExposure: 0.5, viewTransform: 'Filmic', resolutionX: 800, resolutionY: 600, resolutionPercentage: 50 });
    s.props.set('render', { samples: 32 });
    tellLight(blend);
    expect(told(blend, 'render')).toEqual({ samples: 32, bounces: 6, exposure: 1.5, toneMapping: 'aces', width: 400, height: 300 });
  });
});
