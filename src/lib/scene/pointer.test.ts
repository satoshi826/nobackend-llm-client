// @vitest-environment node
// Animation of what is no node: materials, lights and the sun, through the file and back (KHR_animation_pointer)
import { describe, expect, it } from 'vitest';
import { everything } from '../../../scripts/e2e/everything';
import { fieldsOf, listOf } from '../parse';
import { edited, pose, valueAt, valueOf, withKey } from './animation';
import { targetKey } from './clips';
import { readModel, writeScene, writeSceneFiles } from './gltf';
import { mergeScenes, sceneChanges } from './merge';
import { EMPTY_SCENE, MATERIAL_PATHS, sunDirection, type Ease, type Key, type SceneState, type Track, type TrackTarget } from './model';

const fail = (): never => {
  throw new Error('missing');
};

async function opened(json = everything(), asset = 'a') {
  const model = await readModel([{ name: 'scene.gltf', bytes: new TextEncoder().encode(json) }], asset);
  const sceneOf = (m: typeof model, name: string): SceneState => ({ ...EMPTY_SCENE, ...m.settings, assets: [name], objects: m.objects, roots: m.roots, materials: m.materials, animation: m.animation ?? EMPTY_SCENE.animation, file: m.file });
  const state = sceneOf(model, asset);
  const assets = new Map([[asset, model.asset]]);
  const id = (name: string) => Object.entries(state.objects).find(([, o]) => o.name === name)?.[0] ?? fail();
  const material = (name: string) => Object.entries(state.materials).find(([, m]) => m.name === name)?.[0] ?? fail();
  const again = async (now: SceneState) => sceneOf(await readModel([{ name: 's.glb', bytes: await writeScene(now, assets, state) }], asset), asset);
  const saved = async (now: SceneState): Promise<unknown> => JSON.parse((await writeSceneFiles(now, assets, state, 'scene.gltf')).json);
  return { state, id, material, again, saved };
}

const keys = (...of: [number, number | readonly number[], Ease?][]): Key[] => of.map(([time, value, ease = 'linear']) => ({ time, value: typeof value === 'number' ? [value] : value, ease }));
const withTracks = (state: SceneState, tracks: Track[], length = 4): SceneState => ({ ...state, animation: { fps: 24, active: 0, clips: [{ name: 'Clip', others: [], ...state.animation.clips[0], length, tracks }] } });
const trackOf = (state: SceneState, target: TrackTarget): Track | undefined => state.animation.clips.flatMap((c) => c.tracks).find((t) => targetKey(t.target) === targetKey(target));
/** Two scenes' values at times all along their clips */
const expectSame = (a: SceneState, b: SceneState, targets: readonly TrackTarget[]) => {
  for (let time = 0; time <= 4; time += 0.17)
    for (const t of targets) {
      const [x, y] = [valueOf(pose(a, time), t) ?? fail(), valueOf(pose(b, time), t) ?? fail()];
      x.forEach((v, i) => expect(Math.abs(v - (y[i] ?? NaN)), `${targetKey(t)} at ${time}`).toBeLessThan(2e-3));
    }
};
const channels = (json: unknown) => listOf(fieldsOf(listOf(fieldsOf(json).animations)[0]).channels).map((c) => fieldsOf(fieldsOf(c).target));
const pointers = (json: unknown) => channels(json).flatMap((t) => fieldsOf(fieldsOf(t.extensions).KHR_animation_pointer).pointer ?? []).filter((p) => !String(p).startsWith('/cameras'));

describe('animation of materials', () => {
  it('goes to the file and back for every value, each with its easing', async () => {
    const { state, material, again, saved } = await opened();
    const id = material('Skin');
    const base = state.materials[id] ?? fail();
    const tracks = MATERIAL_PATHS.filter((p) => p !== 'baseColor' && p !== 'opacity').map((path, i): Track => {
      const wide = Array.isArray(base[path]) ? 3 : 1;
      const value = (v: number) => Array.from({ length: wide }, (_, k) => v + k / 8);
      return { target: { material: id, path }, keys: [{ time: 0, value: value(0.25), ease: (['linear', 'step', 'in', 'out', 'inOut'] as const)[i % 5] ?? 'linear' }, { time: 1, value: value(0.75), ease: 'in' }, { time: 3, value: value(0.5), ease: 'out' }] };
    });
    const now = withTracks(state, tracks);
    const back = await again(now);
    expect(back.animation).toEqual(now.animation);
    expect(sceneChanges(now, back)).toEqual([]);
    // What is pointed at is there for a player to find
    const json = await saved(now);
    const at = (pointer: string) => pointer.split('/').slice(1).reduce<unknown>((x, k) => (Array.isArray(x) ? listOf(x)[Number(k)] : fieldsOf(x)[k]), json);
    expect(pointers(json)).toHaveLength(tracks.length);
    for (const p of pointers(json)) expect(at(String(p).split('/').slice(0, -1).join('/')), String(p)).toBeDefined();
    expect(channels(json).every((t) => t.path === 'pointer' && !('node' in t))).toBe(true);
    expect(fieldsOf(json).extensionsUsed).toContain('KHR_animation_pointer');
  });

  const cases: [string, Key[] | null, Key[] | null][] = [
    ['the colour alone', keys([0, [1, 0, 0], 'inOut'], [2, [0, 1, 0]]), null],
    ['the opacity alone', null, keys([0.5, 1, 'step'], [2, 0.25, 'in'], [3, 0.5])],
    ['one key of the opacity', null, keys([1, 0.5])],
    ['both alike', keys([0, [1, 0, 0]], [2, [0, 1, 0]]), keys([0, 1], [2, 0])],
    ['both at other times, straight', keys([0, [1, 0, 0]], [2, [0, 1, 0]]), keys([1, 1], [3, 0])],
    ['both, each eased its own way', keys([0, [1, 0, 0], 'in'], [2, [0, 1, 0], 'step'], [3.5, [0, 0, 1]]), keys([0.5, 1, 'step'], [1, 0.5, 'inOut'], [3, 0, 'out'], [4, 1])]
  ];
  it.each(cases)('has %s as its own keys, though the file has one value for both', async (_, colour, opacity) => {
    const { state, material, again, saved } = await opened();
    const id = material('Gauze');
    const targets = [{ material: id, path: 'baseColor' }, { material: id, path: 'opacity' }] satisfies TrackTarget[];
    const now = withTracks(state, [...(colour ? [{ target: targets[0] ?? fail(), keys: colour }] : []), ...(opacity ? [{ target: targets[1] ?? fail(), keys: opacity }] : [])]);
    expect(pointers(await saved(now))).toHaveLength(1);
    const back = await again(now);
    expect(back.animation.clips[0]?.tracks.map((t) => [targetKey(t.target), t.keys.map((k) => [k.time, k.ease])])).toEqual(now.animation.clips[0]?.tracks.map((t) => [targetKey(t.target), t.keys.map((k) => [k.time, k.ease])]));
    expectSame(now, back, targets);
  });

  it('keeps the still half of a colour as the user has it since', async () => {
    const { state, material, again } = await opened();
    const id = material('Gauze');
    const first = withTracks(state, [{ target: { material: id, path: 'baseColor' }, keys: keys([0, [1, 0, 0]], [2, [0, 1, 0]]) }]);
    const back = await again(first);
    const changed = await again({ ...back, materials: { ...back.materials, [id]: { ...(back.materials[id] ?? fail()), opacity: 0.9 } } });
    expect(valueOf(pose(changed, 1), { material: id, path: 'opacity' })).toEqual([0.9]);
    expect(trackOf(changed, { material: id, path: 'opacity' })).toBeUndefined();
  });

  it('goes with its material once nothing wears it', async () => {
    const { state, id, material, again } = await opened();
    const veil = withTracks(state, [{ target: { material: material('Gauze'), path: 'roughness' }, keys: keys([0, 0], [1, 1]) }]);
    const gone = await again({ ...veil, roots: state.roots.filter((r) => r !== id('Veil')) });
    expect(gone.animation.clips[0]?.tracks).toEqual([]);
    expect(Object.values(gone.materials).some((m) => m.name === 'Gauze')).toBe(false);
    // The oak is worn in the file's other scene too
    const oak = await again({ ...state, roots: state.roots.filter((r) => r !== id('Table') && r !== id('Ghost')) });
    expect(oak.animation.clips[0]?.tracks.filter((t) => 'material' in t.target)).toHaveLength(2);
    // One the file holds unused has its own still
    const unused = material('Unused paint');
    const now = withTracks(state, [{ target: { material: unused, path: 'roughness' }, keys: keys([0, 0], [1, 1]) }]);
    expect((await again(now)).animation).toEqual(now.animation);
  });
});

describe('animation of lights', () => {
  it('goes to the file and back, cones in degrees', async () => {
    const { state, id, again, saved } = await opened();
    const target = (path: 'color' | 'intensity' | 'range' | 'innerCone' | 'outerCone'): TrackTarget => ({ object: id('Spot'), path: `light.${path}` });
    const tracks: Track[] = [
      { target: target('color'), keys: keys([0, [1, 0, 0], 'inOut'], [2, [0, 0, 1]]) },
      { target: target('intensity'), keys: keys([0, 0, 'step'], [1, 50, 'linear'], [2, 5]) },
      { target: target('outerCone'), keys: keys([0, 20, 'out'], [2, 60]) },
      { target: target('innerCone'), keys: keys([0, 10], [2, 30]) },
      { target: target('range'), keys: keys([0, 2], [2, 9]) }
    ];
    const now = withTracks(state, tracks);
    const back = await again(now);
    expectSame(now, back, tracks.map((t) => t.target));
    expect(back.animation.clips[0]?.tracks.map((t) => t.keys.map((k) => k.ease))).toEqual(tracks.map((t) => t.keys.map((k) => k.ease)));
    expect(pointers(await saved(now))).toContain('/extensions/KHR_lights_punctual/lights/2/spot/outerConeAngle');
  });

  it('is of every object that holds the light, until one goes another way', async () => {
    // The spot holds the lamp's bulb too
    const { state, id, again, saved } = await opened(everything().replace('"KHR_lights_punctual":{"light":2}', '"KHR_lights_punctual":{"light":1}'));
    const [lamp, spot] = [id('Lamp'), id('Spot')].map((object): TrackTarget => ({ object, path: 'light.intensity' }));
    if (!lamp || !spot) return fail();
    expect([trackOf(state, lamp)?.keys, trackOf(state, spot)?.keys]).toEqual([keys([0, 20], [1, 60], [2, 20]), keys([0, 20], [1, 60], [2, 20])]);
    // Changed for one alone, by a key or by its still colour
    const track = trackOf(state, spot) ?? fail();
    const [clip = fail()] = state.animation.clips;
    const keyed: SceneState = { ...state, animation: { ...state.animation, clips: [{ ...clip, tracks: clip.tracks.map((t) => (t === track ? withKey(t, 1, [5]) : t)) }] } };
    const back = await again(keyed);
    expect([1, 2].map((i) => pose(back, 1).objects[i === 1 ? id('Lamp') : id('Spot')]?.light?.intensity)).toEqual([60, 5]);
    const object = state.objects[id('Spot')] ?? fail();
    const red: SceneState = { ...state, objects: { ...state.objects, [id('Spot')]: { ...object, light: object.light && { ...object.light, color: [1, 0, 0] } } } };
    const both = await again(red);
    expect([id('Lamp'), id('Spot')].map((x) => pose(both, 1).objects[x]?.light)).toMatchObject([{ intensity: 60, color: [1, 0.6, 0.3] }, { intensity: 60, color: [1, 0, 0] }]);
    // Alike, one channel says it for both
    expect(pointers(await saved({ ...state, animation: { ...state.animation, fps: 30 } })).filter((p) => String(p).endsWith('intensity'))).toHaveLength(1);
  });
});

describe('animation of the sun', () => {
  const day: Track[] = [
    { target: { sun: 'azimuth' }, keys: keys([0, -90, 'inOut'], [4, 100]) },
    { target: { sun: 'elevation' }, keys: keys([0, 5, 'out'], [2, 70, 'in'], [4, 5]) },
    { target: { sun: 'angularDiameter' }, keys: keys([0, 1], [4, 2]) },
    { target: { sun: 'intensity' }, keys: keys([0, 0.5], [2, 6], [4, 0.5]) },
    { target: { sun: 'color' }, keys: keys([0, [1, 0.4, 0.2]], [2, [1, 1, 1]], [4, [1, 0.4, 0.2]]) }
  ];

  it('goes to the file and back, and turns its node for every other player', async () => {
    const { state, again, saved } = await opened();
    const now = withTracks(state, day);
    const back = await again(now);
    expectSame(now, back, day.map((t) => t.target));
    const json = await saved(now);
    expect(channels(json).filter((t) => t.path === 'rotation')).toHaveLength(1);
    expect(pointers(json)).toEqual(['/extensions/KHR_lights_punctual/lights/0/intensity', '/extensions/KHR_lights_punctual/lights/0/color']);
    // Without what only this editor reads: from the node
    const plain: unknown = JSON.parse(JSON.stringify(json));
    for (const a of listOf(fieldsOf(plain).animations)) Reflect.deleteProperty(fieldsOf(fieldsOf(a).extras), 'sun');
    const files = await writeSceneFiles(now, new Map([['a', (await readModel([{ name: 's.gltf', bytes: new TextEncoder().encode(everything()) }], 'a')).asset]]), state, 'scene.gltf');
    const model = await readModel([{ name: 'scene.gltf', bytes: new TextEncoder().encode(JSON.stringify(plain)) }, ...Object.entries(files.resources).map(([name, bytes]) => ({ name, bytes }))], 'a');
    const read = { ...state, animation: model.animation ?? fail() };
    for (let t = 0; t <= 4; t += 0.3) sunDirection(pose(read, t).sun).forEach((v, i) => expect(v).toBeCloseTo(sunDirection(pose(now, t).sun)[i] ?? NaN, 2));
  });

  it('waits in the file while the sun is off, and moves it again once it is on', async () => {
    const { state, again, saved } = await opened();
    const [clip = fail()] = state.animation.clips;
    // A clip of the sun alone, between two others; and one with more than the sun
    const other = (name: string) => ({ name, length: 2, others: [], tracks: clip.tracks.filter((t) => 'object' in t.target) });
    const clips = [{ ...clip, tracks: [...clip.tracks.filter((t) => !('sun' in t.target)), ...day], length: 4 }, { name: 'Day', length: 6, others: [], tracks: day }, other('Last')];
    const now: SceneState = { ...state, animation: { fps: 24, active: 1, clips } };
    const inOrder = (s: SceneState) => ({ ...s.animation, clips: s.animation.clips.map((c) => ({ ...c, tracks: c.tracks.toSorted((a, b) => targetKey(a.target).localeCompare(targetKey(b.target))) })) });
    const off = await again({ ...now, sun: { ...now.sun, on: false } });
    expect(off.sun.on).toBe(false);
    expect(inOrder(off)).toEqual(inOrder(now));
    expect(off.file?.facts).toEqual(now.file?.facts);
    expect(listOf(fieldsOf(await saved({ ...now, sun: { ...now.sun, on: false } })).animations)).toHaveLength(2);

    // From the file as it is with the sun off: saved again as it is, and with the sun on
    const bytes = await writeScene({ ...now, sun: { ...now.sun, on: false } }, new Map([['a', (await readModel([{ name: 's.gltf', bytes: new TextEncoder().encode(everything()) }], 'a')).asset]]), state);
    const model = await readModel([{ name: 's.glb', bytes }], 'a');
    const read: SceneState = { ...EMPTY_SCENE, ...model.settings, assets: ['a'], objects: model.objects, roots: model.roots, materials: model.materials, animation: model.animation ?? fail(), file: model.file };
    for (const on of [false, true]) {
      const glb = await readModel([{ name: 's.glb', bytes: await writeScene({ ...read, sun: { ...read.sun, on } }, new Map([['a', model.asset]]), read) }], 'a');
      const seen: SceneState = { ...read, ...glb.settings, animation: glb.animation ?? fail() };
      expect(seen.sun.on).toBe(on);
      expect(seen.animation.clips.map((c) => [c.name, c.length])).toEqual([[clip.name, 4], ['Day', 6], ['Last', 2]]);
      expect(seen.animation.active).toBe(1);
      expectSame(now, seen, day.map((t) => t.target));
    }
  });

  it('is given a node where the file has no sun', async () => {
    const json = fieldsOf(JSON.parse(everything()));
    const nodes = listOf(json.nodes).map((n) => (fieldsOf(n).name === 'Sun' || fieldsOf(n).name === 'Rim' ? { name: fieldsOf(n).name } : n));
    const { state, again } = await opened(JSON.stringify({ ...json, nodes, animations: [] }));
    const now = withTracks(state, day);
    expectSame(now, await again(now), day.map((t) => t.target));
  });

  it("has a turn over the top of the sky as the node goes, not as its two angles' lines", async () => {
    const { state } = await opened();
    const track = (path: 'azimuth' | 'elevation') => trackOf(state, { sun: path }) ?? fail();
    // The file's: a turn of its node between two quaternions, which the straight lines would miss by degrees
    const node = { target: { object: '', path: 'rotation' }, keys: keys([0, [-0.35, 0.2, 0.08, 0.91]], [1, [-0.35, -0.2, -0.08, 0.91]]) } satisfies Track;
    for (const time of [0, 0.2, 0.5, 0.8]) {
      const [x = 0, y = 0, z = 0, w = 1] = valueAt(node, time);
      const n = Math.hypot(x, y, z, w) ** 2;
      const real = [(2 * (x * z + y * w)) / n, (2 * (y * z - x * w)) / n, 1 - (2 * (x * x + y * y)) / n];
      const [azimuth = 0] = valueAt(track('azimuth'), time);
      const [elevation = 0] = valueAt(track('elevation'), time);
      sunDirection({ azimuth, elevation }).forEach((v, i) => expect(Math.abs(v - (real[i] ?? NaN))).toBeLessThan(0.005));
    }
  });
});

describe('what is fixed to the camera and the sun', () => {
  it('stays under them where they are saved, moved or not, with its keys', async () => {
    const { state, id, again, saved } = await opened();
    const marker = state.objects[id('Marker')] ?? fail();
    const now: SceneState = { ...state, camera: { ...state.camera, position: [0, 1, 6], target: [0, 1, 0] }, objects: { ...state.objects, [id('Marker')]: { ...marker, scale: [0.2, 0.2, 0.2] } } };
    const back = await again(now);
    expect(sceneChanges(now, back)).toEqual([]);
    expect(Object.values(back.objects).find((o) => o.name === 'Marker')).toMatchObject({ fixedTo: 'camera', scale: [0.2, 0.2, 0.2] });
    const without = await saved({ ...state, roots: state.roots.filter((r) => r !== id('Marker')) });
    const shot = listOf(fieldsOf(without).nodes).find((n) => fieldsOf(n).name === 'Shot');
    expect(fieldsOf(shot).children).toBeUndefined();
  });
});

describe('what the user did not change', () => {
  it('leaves the clip in the file as it was, whoever made the values', async () => {
    const { state, saved } = await opened();
    const was = fieldsOf(listOf(fieldsOf(JSON.parse(everything())).animations)[0]);
    const now = fieldsOf(listOf(fieldsOf(await saved(structuredClone(state))).animations)[0]);
    expect([now.channels, now.extras]).toEqual([was.channels, was.extras]);
  });
});

describe('an edit at a time', () => {
  it('makes keys of what is animated, and with auto key of what is not', async () => {
    const { state, id, material } = await opened();
    const oak = material('Oak');
    const change = (s: SceneState): SceneState => {
      const [m, o] = [s.materials[oak] ?? fail(), s.objects[id('Lamp')] ?? fail()];
      return { ...s, sun: { ...s.sun, intensity: 9 }, materials: { ...s.materials, [oak]: { ...m, roughness: 0.33, metallic: 0.5 } }, objects: { ...s.objects, [id('Lamp')]: { ...o, light: o.light && { ...o.light, color: [0, 1, 0] } } } };
    };
    const plain = edited(state, 0.5, change);
    expect(trackOf(plain, { material: oak, path: 'roughness' })?.keys.map((k) => k.time)).toEqual([0, 0.5, 1, 2]);
    expect(plain.materials[oak]).toMatchObject({ metallic: 0.5, roughness: 0.7 });
    expect(plain.sun.intensity).toBe(9);
    const auto = edited(state, 0.5, change, true);
    for (const t of [{ sun: 'intensity' }, { material: oak, path: 'metallic' }, { object: id('Lamp'), path: 'light.color' }] satisfies TrackTarget[]) expect(trackOf(auto, t)?.keys.map((k) => k.time), targetKey(t)).toEqual([0.5]);
  });

  it('is put into a version of the file with other ids', async () => {
    const { state, material } = await opened();
    const { state: theirs, material: their } = await opened(everything().replace('"roughnessFactor":0.5', '"roughnessFactor":0.6'), 'b');
    const ours: SceneState = { ...state, animation: { ...state.animation, clips: state.animation.clips.map((c) => ({ ...c, tracks: c.tracks.map((t) => ('material' in t.target && t.target.path === 'roughness' ? withKey(t, 0, [1]) : t)) })) } };
    const { scene } = mergeScenes(state, ours, theirs);
    expect(trackOf(scene, { material: their('Oak'), path: 'roughness' })?.keys[0]?.value).toEqual([1]);
    expect(trackOf(scene, { material: material('Oak'), path: 'roughness' })).toBeUndefined();
  });
});
