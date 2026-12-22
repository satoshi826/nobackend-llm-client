// @vitest-environment node
// A file that sets one of everything: what the editor reads of it, and that saving leaves what was not changed
import { describe, expect, it } from 'vitest';
import { everything, NOTES } from '../../../scripts/e2e/everything';
import { fieldsOf, isRecord, listOf } from '../parse';
import { pose } from './animation';
import { readModel, writeScene, writeSceneFiles } from './gltf';
import { mergeScenes, sceneChanges } from './merge';
import { easesOf, EMPTY_SCENE, type SceneState } from './model';
import { applyPreset, presetOf } from './presets';
import { nextTurn, takeBack } from './turn';

const fail = (): never => {
  throw new Error('missing');
};

async function opened(json = everything(), asset = 'a') {
  const model = await readModel([{ name: 'scene.gltf', bytes: new TextEncoder().encode(json) }], asset);
  const state: SceneState = { ...EMPTY_SCENE, ...model.settings, assets: [asset], objects: model.objects, roots: model.roots, materials: model.materials, animation: model.animation ?? EMPTY_SCENE.animation, file: model.file };
  const id = (name: string) => Object.entries(state.objects).find(([, o]) => o.name === name)?.[0] ?? fail();
  const object = (name: string, from = state) => from.objects[id(name)] ?? fail();
  const materialId = (name: string) => Object.entries(state.materials).find(([, m]) => m.name === name)?.[0] ?? fail();
  const material = (name: string) => state.materials[materialId(name)] ?? fail();
  const assets = new Map([[asset, model.asset]]);
  /** The file as saved, its JSON read as anything */
  const saved = async (now: SceneState): Promise<unknown> => JSON.parse((await writeSceneFiles(now, assets, state, 'scene.gltf')).json);
  const again = async (now: SceneState, name = 'b') => {
    const back = await readModel([{ name: 's.glb', bytes: await writeScene(now, assets, state) }], name);
    return { ...EMPTY_SCENE, ...back.settings, assets: [name], objects: back.objects, roots: back.roots, materials: back.materials, animation: back.animation ?? EMPTY_SCENE.animation, file: back.file } satisfies SceneState;
  };
  return { state, id, object, materialId, material, saved, again };
}

/** The value at a path of a JSON, by keys and places */
const at = (v: unknown, ...path: (string | number)[]): unknown => path.reduce<unknown>((x, k) => (typeof k === 'number' ? listOf(x)[k] : fieldsOf(x)[k]), v);
const named = (json: unknown, list: string, name: string): unknown => listOf(at(json, list)).find((x) => fieldsOf(x).name === name);
const changed = (state: SceneState, id: string, change: Partial<SceneState['objects'][string]>): SceneState => ({ ...state, objects: { ...state.objects, [id]: { ...(state.objects[id] ?? fail()), ...change } } });

describe('a file that sets one of everything, read', () => {
  it('has the lights and cameras its objects hold', async () => {
    const { object } = await opened();
    expect(object('Lamp').light).toMatchObject({ kind: 'point', intensity: 20, range: 8, color: [1, 0.6, 0.3] });
    const spot = object('Spot').light;
    expect(spot?.kind).toBe('spot');
    expect(spot?.innerCone).toBeCloseTo((0.2 * 180) / Math.PI);
    expect(spot?.outerCone).toBeCloseTo((0.5 * 180) / Math.PI);
    expect(object('Rim').light).toMatchObject({ kind: 'directional', intensity: 1.5, range: 0 });
    expect(object('Close-up').lens).toMatchObject({ kind: 'perspective', near: 0.1, far: 0 });
    expect(object('Plan').lens).toEqual({ kind: 'orthographic', halfWidth: 3, halfHeight: 2, near: 0.5, far: 40 });
  });

  it('has its morphs, skeleton, meshes and what is not drawn', async () => {
    const { object, id } = await opened();
    expect(object('Face')).toMatchObject({ weights: [0.5, 0], morphs: ['Smile', 'Blink'] });
    expect(object('Body').skin).toEqual({ name: 'Rig', joints: [id('Hips'), id('Arm')] });
    expect(object('Body').facts).toEqual([{ name: 'skin.skeleton', value: 'Hips' }]);
    expect(object('Leaf').geometry).toMatchObject({ vertices: 24, triangles: 12, uvSets: 1, colors: true, instances: 0 });
    expect(object('Dust').geometry).toMatchObject({ vertices: 60, triangles: 0, points: true });
    expect(object('Fence').geometry?.instances).toBe(3);
    expect(object('Ghost').visible).toBe(false);
  });

  it('has what its materials do with light, and the pictures laid on them', async () => {
    const { material } = await opened();
    expect(material('Leaf green')).toMatchObject({ alphaMode: 'mask', doubleSided: true });
    expect(material('Leaf green').alphaCutoff).toBeCloseTo(0.3);
    expect(material('Gauze')).toMatchObject({ alphaMode: 'blend', opacity: 0.4 });
    expect(material('Neon').unlit).toBe(true);
    const oak = material('Oak');
    expect(oak.textures.map((x) => [x.slot, x.name, x.size, x.strength])).toEqual([
      ['baseColorTexture', 'planks', '64 × 64', 1],
      ['normalTexture', 'dents', '32 × 32', 0.5],
      ['occlusionTexture', 'scratches', '16 × 16', 0.6],
      ['wearTexture', 'scratches', '16 × 16', 1]
    ].sort((a, b) => oak.textures.findIndex((x) => x.slot === a[0]) - oak.textures.findIndex((x) => x.slot === b[0])));
    expect(oak.textures.find((x) => x.slot === 'baseColorTexture')).toMatchObject({ uv: 1, offset: [0.25, 0], scale: [2, 3], wrap: ['mirror', 'clamp'] });
    expect(material('Neon').textures[0]?.pixelated).toBe(true);
    expect(oak.facts).toEqual(expect.arrayContaining([{ name: 'ACME_wear.amount', value: '0.4' }, { name: 'ACME_wear.where', value: 'worn at the edges' }, { name: 'extras.note', value: 'note of the oak' }]));
  });

  it('has the names and values of what the editor has no value for, wherever it hangs', async () => {
    const { state, object } = await opened();
    expect(object('Table').facts).toEqual([
      { name: 'extras.note', value: 'note of the table' },
      { name: 'extras.size.seats', value: '4' },
      { name: 'extras.size.legs', value: '1, 2, 3, 4' },
      { name: 'ACME_furniture.style', value: 'made by hand' },
      { name: 'mesh.extras.made', value: 'note of the mesh' },
      { name: 'mesh.primitives.0.KHR_materials_variants.mappings.0.material', value: 'Skin' },
      { name: 'mesh.primitives.0.KHR_materials_variants.mappings.0.variants', value: 'Night' }
    ]);
    expect(state.file.scenes).toEqual([{ name: 'Storage', nodes: ['Spare chair'] }]);
    expect(state.file.unused).toEqual([{ kind: 'material', name: 'Unused paint' }]);
    expect(state.file.camera.map((f) => f.name)).toEqual(expect.arrayContaining(['camera.perspective.znear', 'camera.perspective.zfar', 'camera.extras.lens']));
    expect(object('Marker')).toMatchObject({ parent: null, fixedTo: 'camera', mesh: true });
    expect(state.file.sun).toEqual([{ name: 'name', value: 'Sun' }, { name: 'light.name', value: 'Daylight' }]);
    expect(state.file.facts).toEqual(expect.arrayContaining([{ name: 'asset.copyright', value: 'Someone, 2026' }, { name: 'extras.note', value: 'note of the file' }, { name: 'KHR_materials_variants.variants', value: 'Day, Night' }, { name: 'ACME_studio.crew.lead', value: 'Aki' }, { name: 'scene.extras.note', value: 'note of the scene' }, { name: 'Greeting.extras.note', value: 'note of the clip' }]));
    // Each of the notes is told once, somewhere
    const all = [...Object.values(state.objects).flatMap((o) => o.facts), ...Object.values(state.materials).flatMap((m) => m.facts), ...state.file.camera, ...state.file.sun, ...state.file.facts].map((f) => f.value);
    for (const note of NOTES) expect(all, note).toContain(note);
  });

  it('has everything its clip moves as keys, and what it has no value for as what it is', async () => {
    const { state, id, object, materialId } = await opened();
    const [clip = fail()] = state.animation.clips;
    expect(clip.tracks.map((t) => [t.target, easesOf(t)])).toEqual([
      [{ object: id('Arm'), path: 'rotation' }, ['step']],
      [{ object: id('Face'), path: 'morph.0' }, ['linear']],
      [{ object: id('Veil'), path: 'translation' }, ['inOut']],
      [{ material: materialId('Oak'), path: 'roughness' }, ['linear']],
      [{ object: id('Lamp'), path: 'light.intensity' }, ['linear']],
      [{ object: id('Marker'), path: 'translation' }, ['linear']],
      [{ material: materialId('Oak'), path: 'baseColorTexture.offset' }, ['linear']],
      [{ sun: 'azimuth' }, ['linear']],
      [{ sun: 'elevation' }, ['linear']]
    ]);
    expect(clip.others).toEqual([{ of: 'Close-up lens', path: 'perspective/yfov', interpolation: 'linear', times: [0, 1, 2] }]);
    const now = pose(state, 0.5);
    expect(object('Face', now).weights).toEqual([0.75, 0]);
    expect(object('Lamp', now).light?.intensity).toBeCloseTo(40);
    expect(now.materials[materialId('Oak')]?.roughness).toBeCloseTo(0.45);
    expect(now.materials[materialId('Oak')]?.textures.find((x) => x.slot === 'baseColorTexture')?.offset[0]).toBeCloseTo(0.75);
  });
});

describe('a file that sets one of everything, saved', () => {
  it('is as it was where nothing was changed', async () => {
    const { state, again } = await opened();
    expect(sceneChanges(state, await again(state))).toEqual([]);
  });

  it('keeps all of it when one thing is changed', async () => {
    const { state, id, saved } = await opened();
    const [was, now] = [await saved(state), await saved(changed(state, id('Table'), { translation: [3, 0, 0] }))];
    expect(at(now, 'nodes', 0, 'translation')).toEqual([3, 0, 0]);
    if (!isRecord(was) || !isRecord(now)) return fail();
    const nodes = (v: unknown) => listOf(v).slice(1);
    expect({ ...now, nodes: nodes(now.nodes) }).toEqual({ ...was, nodes: nodes(was.nodes) });
    // And as the file had it, what glTF-Transform knows nothing of among it
    const read: unknown = JSON.parse(everything());
    for (const list of ['scenes', 'cameras', 'skins', 'materials', 'nodes'])
      for (const x of listOf(at(read, list))) {
        const { extensions, extras } = fieldsOf(x);
        const there = fieldsOf(named(now, list, String(fieldsOf(x).name)));
        expect(there.extras).toEqual(extras);
        for (const [name, value] of Object.entries(fieldsOf(extensions))) if (name.startsWith('ACME_f')) expect(fieldsOf(there.extensions)[name]).toEqual(value);
      }
    for (const key of ['asset', 'extras', 'extensions']) expect(at(now, key)).toEqual(at(read, key));
    expect(listOf(now.extensionsUsed)).toEqual(expect.arrayContaining([...listOf(at(read, 'extensionsUsed'))]));
    expect(at(named(now, 'cameras', 'Close-up lens'), 'perspective', 'zfar')).toBeUndefined();
    expect(JSON.stringify(now)).not.toContain('NBL_kept');
  });

  it('points at the same things once others have gone', async () => {
    const { state, id, saved } = await opened();
    const gone = [id('Leaf'), id('Spot'), id('Sign')];
    const now = await saved({ ...state, roots: state.roots.filter((r) => !gone.includes(r)) });
    const channels = listOf(at(now, 'animations', 0, 'channels')).flatMap((c) => at(c, 'target', 'extensions', 'KHR_animation_pointer', 'pointer') ?? []);
    const [oak, lamp] = channels.map((p) => /\/(\d+)\//.exec(String(p))?.[1]);
    expect(fieldsOf(at(now, 'materials', Number(oak))).name).toBe('Oak');
    expect(fieldsOf(at(now, 'extensions', 'KHR_lights_punctual', 'lights', Number(lamp))).name).toBe('Bulb');
    const wear = at(named(now, 'materials', 'Oak'), 'extensions', 'ACME_wear', 'wearTexture', 'index');
    expect(at(now, 'images', Number(at(now, 'textures', Number(wear), 'source')), 'name')).toBe('scratches');
    // The other scene still has its chair, whose mesh the table shared
    expect(fieldsOf(at(now, 'nodes', Number(at(now, 'scenes', 1, 'nodes', 0)))).name).toBe('Spare chair');
  });

  it('writes the lights, cameras, morphs, materials and what is shown as they were changed', async () => {
    const { state, id, object, materialId, material, again, saved } = await opened();
    const lamp = object('Lamp').light ?? fail();
    let now = changed(state, id('Lamp'), { light: { ...lamp, intensity: 5, range: 0, color: [0, 1, 0] } });
    now = changed(now, id('Close-up'), { lens: { kind: 'perspective', fovY: 50, near: 0.2, far: 30 } });
    now = changed(now, id('Face'), { weights: [0, 1] });
    now = changed(now, id('Ghost'), { visible: true });
    now = { ...now, materials: { ...now.materials, [materialId('Skin')]: { ...material('Skin'), opacity: 0.25, alphaMode: 'blend', doubleSided: true, unlit: true } } };
    const back = await again(now);
    const from = (name: string) => Object.values(back.objects).find((o) => o.name === name);
    expect(from('Lamp')?.light).toMatchObject({ intensity: 5, range: 0, color: [0, 1, 0] });
    const lens = from('Close-up')?.lens;
    expect(lens).toMatchObject({ kind: 'perspective', near: 0.2, far: 30 });
    expect(from('Face')?.weights).toEqual([0, 1]);
    expect(from('Ghost')?.visible).toBe(true);
    expect(Object.values(back.materials).find((m) => m.name === 'Skin')).toMatchObject({ opacity: 0.25, alphaMode: 'blend', doubleSided: true, unlit: true });
    expect(sceneChanges(now, back)).toEqual([]);
    // No other light took its values
    expect(named(at(await saved(now), 'extensions', 'KHR_lights_punctual'), 'lights', 'Beam')).toMatchObject({ intensity: 60 });
  });

  it('writes keys of morphs, and leaves what else the clip moves', async () => {
    const { state, again } = await opened();
    const [clip = fail()] = state.animation.clips;
    const tracks = clip.tracks.map((t) => ('object' in t.target && t.target.path === 'morph.0' ? { ...t, keys: t.keys.map((k) => ({ ...k, value: [0.8] })) } : t));
    const back = await again({ ...state, animation: { ...state.animation, clips: [{ ...clip, tracks }] } });
    const [now = fail()] = back.animation.clips;
    expect(now.tracks.find((t) => 'object' in t.target && t.target.path === 'morph.0')?.keys.map((k) => k.value[0]?.toFixed(3))).toEqual(['0.800', '0.800', '0.800']);
    expect(now.others).toEqual(clip.others);
  });

  it('keeps an extension the reader has to know, and reads the file all the same', async () => {
    const json = fieldsOf(JSON.parse(everything()));
    const { state, saved } = await opened(JSON.stringify({ ...json, extensionsRequired: ['ACME_wear'] }));
    expect(at(await saved(state), 'extensionsRequired')).toEqual(['ACME_wear']);
  });
});

describe("a model's changes to all of it", () => {
  it('are told, and taken back with what the user changed since kept', async () => {
    const { state, id, object, again } = await opened();
    const json = everything().replace('"intensity":20', '"intensity":40').replace('worn at the edges', 'worn all over').replace('"weights":[0.5,0]', '"weights":[0.2,0]').replace('"alphaMode":"BLEND"', '"alphaMode":"MASK"').replace('Storage', 'Attic');
    const { state: theirs } = await opened(json, 'c');
    const changes = sceneChanges(state, theirs).map((c) => `${c.of.name ?? c.of.kind}.${c.field}`);
    expect(changes.sort()).toEqual(['Face.weights', 'Gauze.alphaMode', 'Lamp.light.intensity', 'Oak.facts', 'file.scenes']);
    // The user warms the lamp as the model makes it brighter: both hold, and taking back leaves the user's
    const ours = changed(state, id('Lamp'), { light: { ...(object('Lamp').light ?? fail()), color: [1, 0, 0] } });
    const { scene, declined } = mergeScenes(state, ours, theirs);
    expect(declined).toEqual([]);
    const lamp = (s: SceneState) => Object.values(s.objects).find((o) => o.name === 'Lamp')?.light;
    expect(lamp(scene)).toMatchObject({ intensity: 40, color: [1, 0, 0] });
    const back = takeBack(nextTurn(null, ours, scene, () => false), scene).takenBack.scene;
    expect(lamp(back)).toMatchObject({ intensity: 20, color: [1, 0, 0] });
    expect(sceneChanges(ours, back)).toEqual([]);
    expect(sceneChanges(state, await again(state))).toEqual([]);
  });
});

describe('a preset', () => {
  it("leaves a material's textures, what its opacity does and its back as they are", async () => {
    const { material } = await opened();
    const leaf = applyPreset(material('Leaf green'), 'gold');
    expect(leaf).toMatchObject({ alphaMode: 'mask', doubleSided: true });
    expect(presetOf(leaf)).toBe('gold');
    expect(applyPreset(material('Oak'), 'gold').textures).toHaveLength(4);
    expect(applyPreset(material('Neon'), 'gold').unlit).toBe(false);
  });
});
