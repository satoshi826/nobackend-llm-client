// Easing from key to key: what is chosen is saved as glTF any player follows the same, and reads back as chosen
import { Document, NodeIO } from '@gltf-transform/core';
import { AnimationMixer, Quaternion } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { easedKeys, keyed, keysAt, movedKeys, pose, valueAt, withKey, withoutKeys } from './animation';
import { targetKey } from './clips';
import { readModel, writeScene } from './gltf';
import { mergeScenes } from './merge';
import { EASES, EMPTY_SCENE, type Ease, type Key, type SceneState, type Track } from './model';

const io = new NodeIO();
const fail = (): never => {
  throw new Error('Missing');
};
const spin = (degrees: number) => [0, Math.sin((degrees * Math.PI) / 360), 0, Math.cos((degrees * Math.PI) / 360)];

/** A triangle with a morph target on a node, as a file */
async function thing(change: (doc: Document) => void = () => {}): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const points = () => doc.createAccessor().setBuffer(buffer).setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  const mesh = doc.createMesh('Tri').addPrimitive(doc.createPrimitive().setAttribute('POSITION', points()).addTarget(doc.createPrimitiveTarget().setAttribute('POSITION', points())));
  doc.createScene().addChild(doc.createNode('Tri').setMesh(mesh.setWeights([0])));
  change(doc);
  return io.writeBinary(doc);
}

async function opened(bytes: Uint8Array, id = 'a') {
  const model = await readModel([{ name: `${id}.glb`, bytes }], id);
  const state: SceneState = { ...EMPTY_SCENE, assets: [id], objects: model.objects, roots: model.roots, materials: model.materials, ...model.settings, ...(model.animation ? { animation: model.animation } : {}) };
  return { state, object: model.roots[0] ?? fail(), save: (s: SceneState) => writeScene(s, new Map([[id, model.asset]]), state) };
}

const tracksOf = (s: SceneState): readonly Track[] => s.animation.clips[0]?.tracks ?? [];
const easing = (s: SceneState) => Object.fromEntries(tracksOf(s).map((t) => [targetKey(t.target).replace(/^.*:/, ''), t.keys.map((k) => k.ease)]));
const withTracks = (s: SceneState, tracks: Track[], length = 4): SceneState => ({ ...s, animation: { ...s.animation, clips: [{ name: 'A', length, tracks, others: [] }] } });
const keysOf = (values: readonly (readonly number[])[], eases: readonly Ease[]): Key[] => values.map((value, i) => ({ time: i * 0.7, value, ease: eases[i] ?? 'linear' }));

/** The thing as three.js plays the file, at times */
async function played(bytes: Uint8Array, times: readonly number[]) {
  const gltf = await new GLTFLoader().parseAsync(new Uint8Array(bytes).buffer, '');
  const node = gltf.scene.getObjectByName('Tri') ?? fail();
  const mixer = new AnimationMixer(gltf.scene);
  mixer.clipAction(gltf.animations[0] ?? fail()).play();
  return times.map((time) => {
    mixer.setTime(time);
    return { translation: node.position.toArray(), rotation: node.quaternion.clone(), weights: 'morphTargetInfluences' in node && Array.isArray(node.morphTargetInfluences) ? node.morphTargetInfluences.map(Number) : [] };
  });
}

/** Expects three.js to play the file as the editor poses the state */
async function agrees(state: SceneState, object: string, bytes: Uint8Array, end: number) {
  // Off the keys' own times: at a step's, a time a rounding apart is another value
  const times = Array.from({ length: 97 }, (_, i) => ((i + 0.37) / 98) * end);
  for (const [i, three] of (await played(bytes, times)).entries()) {
    const own = pose(state, times[i] ?? 0).objects[object] ?? fail();
    own.translation.forEach((v, k) => expect(three.translation[k]).toBeCloseTo(v, 4));
    expect(three.rotation.angleTo(new Quaternion(...own.rotation))).toBeLessThan(2e-3);
    own.weights.forEach((v, k) => expect(three.weights[k]).toBeCloseTo(v, 4));
  }
}

const PLACES = [[0, 0, 0], [2, 1, -1], [2, 1, -1], [-3, 0, 4], [0, 5, 0], [1, 1, 1]];
const TURNS = [0, 90, 270, 260, 20, 200].map(spin);

describe('easing', () => {
  it('eases as named: in slowly from the key, out slowly to the next, both, held, straight', () => {
    const at = (ease: Ease, time: number) => valueAt({ target: { camera: 'fovY' }, keys: [{ time: 0, value: [0], ease }, { time: 2, value: [8], ease }] }, time)[0];
    expect([0.5, 1, 1.5].map((x) => at('linear', x))).toEqual([2, 4, 6]);
    expect([0.5, 1, 1.5].map((x) => at('in', x))).toEqual([0.5, 2, 4.5]);
    expect([0.5, 1, 1.5].map((x) => at('out', x))).toEqual([3.5, 6, 7.5]);
    expect([0.5, 1, 1.5].map((x) => at('inOut', x))).toEqual([1.25, 4, 6.75]);
    expect([0.5, 1.99, 2].map((x) => at('step', x))).toEqual([0, 0, 8]);
  });

  it('mixed in a track, are saved as one spline that three.js plays as the editor does, and read back as chosen', async () => {
    const { state, object, save } = await opened(await thing());
    // Between equal places every ease is the same: only the file's own word tells them apart
    const places: Ease[] = ['in', 'out', 'step', 'linear', 'inOut', 'out'];
    const turns: Ease[] = ['linear', 'in', 'step', 'out', 'inOut', 'linear'];
    const chosen = withTracks(state, [
      { target: { object, path: 'translation' }, keys: keysOf(PLACES, places) },
      { target: { object, path: 'rotation' }, keys: keysOf(TURNS, turns) },
      { target: { object, path: 'morph.0' }, keys: keysOf([[0], [1], [0.2]], ['out', 'step', 'step']) }
    ]);
    const bytes = await save(chosen);
    await agrees(chosen, object, bytes, 3.5);
    const doc = await io.readBinary(bytes);
    expect(doc.getRoot().listAnimations()[0]?.listSamplers().map((s) => s.getInterpolation())).toEqual(['CUBICSPLINE', 'CUBICSPLINE', 'CUBICSPLINE']);
    const back = await opened(bytes, 'b');
    expect(easing(back.state)).toEqual({ translation: places, rotation: turns, 'morph.0': ['out', 'step', 'step'] });
    expect(tracksOf(back.state).map((t) => t.keys.length)).toEqual([6, 6, 3]);
    await agrees(back.state, back.object, bytes, 3.5);
    // And again, with a change: nothing piles up
    const moved = { ...back.state, animation: movedKeys(back.state.animation, [{ track: `${back.object}:translation`, time: tracksOf(back.state)[0]?.keys[1]?.time ?? 0 }], 0.1).animation };
    const again = await opened(await back.save(moved), 'c');
    expect(easing(again.state)).toEqual(easing(back.state));
    // Another tool that keeps no extras loses only what the tangents cannot say
    doc.getRoot().listAnimations()[0]?.listSamplers().forEach((s) => s.setExtras({}));
    expect(easing((await opened(await io.writeBinary(doc), 'd')).state)).toEqual({ translation: ['in', 'inOut', 'step', 'linear', 'inOut', 'inOut'], rotation: ['linear', 'in', 'step', 'out', 'inOut', 'inOut'], 'morph.0': ['out', 'step', 'step'] });
  });

  it.each(EASES)('all %s, reads back so, on frames whose times are no whole 32-bit numbers', async (ease) => {
    const { state, object, save } = await opened(await thing());
    const keys = (values: readonly (readonly number[])[]) => values.map((value, i): Key => ({ time: 37 + i / 30, value, ease }));
    const bytes = await save(withTracks(state, [{ target: { object, path: 'translation' }, keys: keys(PLACES) }, { target: { object, path: 'rotation' }, keys: keys(TURNS) }], 40));
    const back = await opened(bytes, 'b');
    expect(easing(back.state)).toEqual({ translation: PLACES.map(() => ease), rotation: TURNS.map(() => ease) });
    // At a key's own frame, the scene is at that key
    PLACES.forEach((p, i) => pose(back.state, 37 + i / 30).objects[back.object]?.translation.forEach((v, k) => expect(v).toBeCloseTo(p[k] ?? 0, 2)));
    const samplers = (await io.readBinary(bytes)).getRoot().listAnimations()[0]?.listSamplers() ?? [];
    expect(new Set(samplers.map((s) => s.getInterpolation()))).toEqual(new Set([ease === 'linear' ? 'LINEAR' : ease === 'step' ? 'STEP' : 'CUBICSPLINE']));
  });

  it('keep a file\'s own spline as it came, whatever else changes', async () => {
    const TANGENTS = [0, 0, 0, 0, 0, 0, 3, 1, 0, /**/ -2, 5, 1, 1, 0, 0, 4, 4, 4, /**/ 0, 1, 0, 0, 2, 0, 0, 0, 7];
    const bytes = await thing((doc) => {
      const [buffer] = doc.getRoot().listBuffers();
      const [node] = doc.getRoot().listNodes();
      const accessor = (type: 'SCALAR' | 'VEC3', array: number[]) => doc.createAccessor().setBuffer(buffer ?? null).setType(type).setArray(new Float32Array(array));
      const sampler = doc.createAnimationSampler().setInterpolation('CUBICSPLINE').setInput(accessor('SCALAR', [0, 1, 2])).setOutput(accessor('VEC3', TANGENTS));
      doc.createAnimation('A').addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(node ?? null).setTargetPath('translation').setSampler(sampler));
    });
    const { state, object, save } = await opened(bytes);
    expect(easing(state)).toEqual({ translation: ['spline', 'spline', 'spline'] });
    await agrees(state, object, bytes, 2);
    const other = { ...keyed(state, [{ object, path: 'scale' }], 1) };
    const saved = async (s: SceneState) => [...((await io.readBinary(await save(s))).getRoot().listAnimations()[0]?.listChannels().find((c) => c.getTargetPath() === 'translation')?.getSampler()?.getOutput()?.getArray() ?? [])];
    expect(await saved(other)).toEqual(TANGENTS);
    // One of its keys eased: the way after it is the choice's, the way before it the file's
    const eased = { ...state, animation: easedKeys(state.animation, [{ track: `${object}:translation`, time: 1 }], 'inOut') };
    expect((await saved(eased)).slice(0, 12)).toEqual(TANGENTS.slice(0, 12));
    const back = await opened(await save(eased), 'b');
    expect(easing(back.state)).toEqual({ translation: ['spline', 'inOut', 'spline'] });
    await agrees(eased, object, await save(eased), 2);
    // A key put on it where it goes leaves the curve
    const [track = fail()] = tracksOf(state);
    const split = withKey(track, 0.3, valueAt(track, 0.3));
    expect(split.keys).toHaveLength(4);
    for (const time of [0.1, 0.3, 0.6, 0.9, 1.5]) valueAt(split, time).forEach((v, i) => expect(v).toBeCloseTo(valueAt(track, time)[i] ?? 0, 9));
  });

  it('stay with their keys: moved, given another value, and taken over by a key put between', () => {
    const track: Track = { target: { object: 'x', path: 'translation' }, keys: keysOf(PLACES.slice(0, 3), ['in', 'step', 'linear']) };
    const state = withTracks({ ...EMPTY_SCENE }, [track]);
    const { animation } = movedKeys(state.animation, [{ track: 'x:translation', time: 0 }], 0.2);
    expect(easing({ ...state, animation })).toEqual({ translation: ['in', 'step', 'linear'] });
    expect(withKey(track, 0.7, [9, 9, 9]).keys.map((k) => k.ease)).toEqual(['in', 'step', 'linear']);
    expect(withKey(track, 0.3, [9, 9, 9]).keys.map((k) => k.ease)).toEqual(['in', 'in', 'step', 'linear']);
    expect(withKey(track, 5, [9, 9, 9]).keys.map((k) => k.ease)).toEqual(['in', 'step', 'linear', 'linear']);
    expect(easing({ ...state, animation: withoutKeys(state.animation, [{ track: 'x:translation', time: 0 }]) })).toEqual({ translation: ['step', 'linear'] });
    expect(easedKeys(state.animation, [{ track: 'x:translation', time: 0 }], 'in')).toBe(state.animation);
    expect(keysAt(state.animation, [{ track: 'x:translation', time: 0.7 }])).toHaveLength(1);
  });

  it('of the shot\'s values are kept in the file, and its camera moves by them for every player', async () => {
    const { state, save } = await opened(await thing());
    const chosen = withTracks(state, [
      { target: { camera: 'position' }, keys: keysOf([[0, 1, 5], [4, 1, 5], [4, 1, 9]], ['in', 'step', 'linear']) },
      { target: { camera: 'fStop' }, keys: [{ time: 0, value: [2], ease: 'spline', tangents: { in: [0], out: [3] } }, { time: 1, value: [4], ease: 'spline', tangents: { in: [0], out: [0] } }] }
    ], 2);
    const bytes = await save(chosen);
    const back = await opened(bytes, 'b');
    expect(easing(back.state)).toEqual({ position: ['in', 'step', 'linear'], fStop: ['spline', 'spline'] });
    for (const time of [0.2, 0.5, 0.9]) expect(pose(back.state, time).camera.fStop).toBeCloseTo(pose(chosen, time).camera.fStop, 6);
    const node = (await io.readBinary(bytes)).getRoot().listAnimations()[0]?.listChannels().find((c) => c.getTargetPath() === 'translation')?.getSampler();
    // A quarter of the way at half the time
    expect(node?.getOutput()?.getElement(Math.round(0.35 * 24), [])[0]).toBeCloseTo(4 * (Math.round(0.35 * 24) / 24 / 0.7) ** 2, 4);
  });

  it('of a camera another tool moved by curves are read as it moves', async () => {
    const S = [[0, 0, 0, 1], spin(60)];
    const bytes = await thing((doc) => {
      const [buffer] = doc.getRoot().listBuffers();
      const node = doc.createNode('Camera').setCamera(doc.createCamera('Camera').setType('perspective').setZNear(0.1).setYFov(1)).setTranslation([0, 1, 5]);
      doc.getRoot().listScenes()[0]?.addChild(node);
      const accessor = (type: 'SCALAR' | 'VEC3' | 'VEC4', array: number[]) => doc.createAccessor().setBuffer(buffer ?? null).setType(type).setArray(new Float32Array(array));
      const input = accessor('SCALAR', [0, 2]);
      const animation = doc.createAnimation('A');
      for (const [path, type, values] of [['translation', 'VEC3', [[0, 1, 5], [4, 1, 5]]], ['rotation', 'VEC4', S]] as const) {
        const flat = values[0]?.map(() => 0) ?? [];
        const sampler = doc.createAnimationSampler().setInterpolation('CUBICSPLINE').setInput(input).setOutput(accessor(type, values.flatMap((v) => [...flat, ...v, ...flat])));
        animation.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
      }
    });
    const { state } = await opened(bytes);
    expect(easing(state)).toMatchObject({ position: ['inOut', 'inOut'] });
    const gltf = await new GLTFLoader().parseAsync(new Uint8Array(bytes).buffer, '');
    const mixer = new AnimationMixer(gltf.scene);
    mixer.clipAction(gltf.animations[0] ?? fail()).play();
    for (const time of [0.3, 1, 1.6]) {
      mixer.setTime(time);
      const three = gltf.scene.getObjectByName('Camera') ?? fail();
      const { position, target } = pose(state, time).camera;
      position.forEach((v, i) => expect(three.position.toArray()[i]).toBeCloseTo(v, 4));
      const way = target.map((v, i) => v - (position[i] ?? 0));
      const seen = three.getWorldDirection(three.position.clone()).toArray();
      const angle = Math.acos(Math.min(1, way.reduce((sum, v, i) => sum + v * (seen[i] ?? 0), 0) / Math.hypot(...way)));
      expect(angle).toBeLessThan(0.05);
    }
  });

  it('count as a change of the scene, which another\'s version brings and can be told from the user\'s own', () => {
    const base = withTracks({ ...EMPTY_SCENE }, [{ target: { camera: 'fStop' }, keys: keysOf([[2], [8]], ['linear', 'linear']) }]);
    const theirs = { ...base, animation: easedKeys(base.animation, [{ track: 'camera:fStop', time: 0 }], 'in') };
    expect(easing(mergeScenes(base, base, theirs).scene)).toEqual({ fStop: ['in', 'linear'] });
  });
});
