import { describe, expect, it } from 'vitest';
import { Light, Mesh, MeshBasicMaterial, SpotLight, type Object3D } from 'three';
import { everything } from '../../../../scripts/e2e/everything';
import { extractScene } from '../../../lib/pathtracer';
import { applyPreset, type Preset } from '../../../lib/scene/presets';
import { fieldsOf, listOf } from '../../../lib/parse';
import { EditorStore } from '../store';

/** The file that sets one of everything, without its pictures (there is no image to load them with here), opened */
async function openedEverything() {
  const json = fieldsOf(JSON.parse(everything()));
  const plain = (m: unknown) => {
    const { normalTexture: _, occlusionTexture: __, ...rest } = fieldsOf(m);
    const { ACME_wear: ___, ...extensions } = fieldsOf(rest.extensions);
    const { baseColorTexture: ____, ...pbr } = fieldsOf(rest.pbrMetallicRoughness);
    return { ...rest, extensions, pbrMetallicRoughness: pbr };
  };
  const store = new EditorStore();
  await store.open([new File([JSON.stringify({ ...json, images: undefined, textures: undefined, samplers: undefined, materials: listOf(json.materials).map(plain) })], 'everything.gltf')]);
  store.models.sync(store.state);
  const id = (name: string) => Object.entries(store.state.objects).find(([, o]) => o.name === name)?.[0] ?? '';
  const object = (name: string): Object3D => {
    const o = store.models.object(id(name));
    if (!o) throw new Error(`no ${name}`);
    return o;
  };
  const change = (name: string, to: Partial<(typeof store.state.objects)[string]>) => {
    store.update((s) => {
      const o = s.objects[id(name)];
      return o ? { ...s, objects: { ...s.objects, [id(name)]: { ...o, ...to } } } : s;
    });
    store.models.sync(store.state);
  };
  return { store, id, object, change };
}

/** The material the path tracer takes from the editor's graph for a sphere with a preset's look */
async function rendered(preset: Preset) {
  const store = new EditorStore();
  await store.addShape('sphere');
  store.update((s) => ({ ...s, materials: Object.fromEntries(Object.entries(s.materials).map(([id, m]) => [id, applyPreset(m, preset)])) }));
  store.models.sync(store.state);
  const material = extractScene(store.models.root, [1, 1, 1]).materials[0];
  if (!material) throw new Error('no material');
  return material;
}

describe('Models', () => {
  it('hands the path tracer the grain of brushed metal and a thin film', async () => {
    expect(await rendered('brushed')).toMatchObject({ anisotropy: 0.8, anisotropyRotation: 0 });
    expect(await rendered('iridescent')).toMatchObject({ iridescence: 1, iridescenceIor: 1.6, iridescenceThickness: 550 });
    expect((await rendered('rubber')).specular).toBeCloseTo(0.3, 5);
  });

  it('hands the path tracer what three.js has no field for: light through wax, and scattering in a solid', async () => {
    const wax = await rendered('wax');
    expect(wax.diffuseTransmission).toBeCloseTo(0.6, 5);
    expect(wax.diffuseTransmissionColor).toEqual([1, 0.7, 0.4]);
    expect(wax.scatterColor).toBeUndefined();
    const jade = await rendered('jade');
    expect(jade).toMatchObject({ transmission: 1, thinWalled: false, scatterColor: [0.2, 0.65, 0.32] });
    expect(jade.attenuationDistance).toBeCloseTo(0.3, 5);
  });

  it('shows what a file sets: lights, morphs and what is hidden, and what the user changes of them', async () => {
    const { store, id, object, change } = await openedEverything();
    expect(object('Ghost').visible).toBe(false);
    const spot = object('Spot');
    const light = store.state.objects[id('Spot')]?.light;
    if (!(spot instanceof SpotLight) || !light) throw new Error('no spot');
    expect(spot.angle).toBeCloseTo(0.5, 5);
    change('Spot', { light: { ...light, intensity: 7, outerCone: 45, innerCone: 9 } });
    expect(spot).toMatchObject({ intensity: 7 });
    expect(spot.angle).toBeCloseTo(Math.PI / 4, 5);
    expect(spot.penumbra).toBeCloseTo(0.8, 5);
    const face = object('Face');
    change('Face', { weights: [0, 1] });
    expect(face instanceof Mesh && face.morphTargetInfluences).toEqual([0, 1]);
    change('Ghost', { visible: true });
    expect(object('Ghost').visible).toBe(true);
  });

  it('draws an unlit material unlit, in both renderers, and lit again once it is', async () => {
    const { store, object } = await openedEverything();
    const worn = () => {
      const sign = object('Sign');
      const material: unknown = sign instanceof Mesh ? sign.material : undefined;
      return material instanceof MeshBasicMaterial;
    };
    expect(worn()).toBe(true);
    store.update((s) => ({ ...s, materials: Object.fromEntries(Object.entries(s.materials).map(([k, m]) => [k, { ...m, unlit: false }])) }));
    store.models.sync(store.state);
    expect(worn()).toBe(false);
  });

  it("draws what hangs under the file's camera where that is, and leaves the sun's light to the drawer", async () => {
    const { store } = await openedEverything();
    const named = (name: string) => {
      const o = store.models.root.getObjectByName(name);
      if (!o) throw new Error(`no ${name}`);
      return o;
    };
    expect(named('Marker').visible).toBe(true);
    const sun = named('Sun');
    expect(sun instanceof Light && sun.intensity).toBe(0);
    store.update((s) => ({ ...s, camera: { ...s.camera, position: [0, 0, 5], target: [0, 0, 0] } }));
    store.models.sync(store.state);
    const at = named('Marker').matrixWorld.elements;
    [-0.5, 0.35, 3].forEach((v, i) => expect(at[12 + i]).toBeCloseTo(v, 4));
  });
});
