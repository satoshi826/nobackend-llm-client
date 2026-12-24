// @vitest-environment node
// Morph targets each with keys of its own, through the one channel of weights glTF has for them all
import { Document, NodeIO } from '@gltf-transform/core';
import { AnimationMixer } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { edited, pose, withoutKeys } from './animation';
import { targetKey } from './clips';
import { readModel, writeScene } from './gltf';
import { sceneChanges } from './merge';
import { EMPTY_SCENE, morphPath, type Ease, type Key, type SceneState, type Track } from './model';

const fail = (): never => {
  throw new Error('missing');
};
const io = new NodeIO();

/** A face of four morph targets, the last at 0.3; `weights`: the file's own keys at 0 and 1 */
async function face(weights?: number[], extras = {}): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const accessor = (type: 'VEC3' | 'SCALAR', array: number[]) => doc.createAccessor().setBuffer(buffer).setType(type).setArray(new Float32Array(array));
  const part = doc.createPrimitive().setAttribute('POSITION', accessor('VEC3', [0, 0, 0, 1, 0, 0, 0, 1, 0]));
  for (let i = 0; i < 4; i++) part.addTarget(doc.createPrimitiveTarget().setAttribute('POSITION', accessor('VEC3', [0, 0, i, 0, 0, 0, 0, 0, 0])));
  const mesh = doc.createMesh('Face').addPrimitive(part).setWeights([0, 0, 0, 0.3]).setExtras({ targetNames: ['Smile', 'Blink', 'Frown', 'Pout'] });
  const node = doc.createNode('Face').setMesh(mesh);
  doc.createScene().addChild(node);
  if (weights) {
    const sampler = doc.createAnimationSampler().setInput(accessor('SCALAR', [0, 1])).setOutput(accessor('SCALAR', weights)).setExtras(extras);
    doc.createAnimation('Talk').addSampler(sampler).addChannel(doc.createAnimationChannel().setSampler(sampler).setTargetNode(node).setTargetPath('weights'));
  }
  return io.writeBinary(doc);
}

async function opened(bytes: Uint8Array) {
  const model = await readModel([{ name: 'face.glb', bytes }], 'a');
  const state: SceneState = { ...EMPTY_SCENE, assets: ['a'], objects: model.objects, roots: model.roots, materials: model.materials, ...model.settings, ...(model.animation ? { animation: model.animation } : {}) };
  return { state, object: model.roots[0] ?? fail(), save: (s: SceneState) => writeScene(s, new Map([['a', model.asset]]), state) };
}

const keys = (...of: [number, number, Ease?][]): Key[] => of.map(([time, value, ease = 'linear']) => ({ time, value: [value], ease }));
const withTracks = (s: SceneState, tracks: Track[]): SceneState => ({ ...s, animation: { ...s.animation, clips: [{ name: 'Talk', length: 4, tracks, others: [] }] } });
const said = (s: SceneState) => (s.animation.clips[0]?.tracks ?? []).map((t) => [targetKey(t.target), t.keys.map((k) => [Number(k.time.toFixed(5)), k.ease])]);

/** Expects three.js to play the file as the editor poses the state */
async function agrees(state: SceneState, object: string, bytes: Uint8Array) {
  const gltf = await new GLTFLoader().parseAsync(new Uint8Array(bytes).buffer, '');
  const node = gltf.scene.getObjectByName('Face') ?? fail();
  const mixer = new AnimationMixer(gltf.scene);
  mixer.clipAction(gltf.animations[0] ?? fail()).play();
  // Up to its last key: there three.js starts again
  for (let time = 0.013; time < (gltf.animations[0]?.duration ?? 0); time += 0.05) {
    mixer.setTime(time);
    const three: unknown = Reflect.get(node, 'morphTargetInfluences');
    const own = pose(state, time).objects[object]?.weights ?? [];
    own.forEach((w, i) => expect(Array.isArray(three) ? Number(three[i]) : NaN, `${i} at ${time}`).toBeCloseTo(w, 3));
  }
}

describe('keys of each morph target', () => {
  const cases: [string, Record<number, Key[]>][] = [
    ['one alone', { 1: keys([0.5, 0, 'inOut'], [2, 1]) }],
    ['one key', { 2: keys([1, 0.4]) }],
    ['several at the same times', { 0: keys([0, 0], [1, 1], [3.5, 0]), 1: keys([0, 1], [1, 0], [3.5, 1]) }],
    ['several at times of their own, each eased its way', { 0: keys([0, 0, 'in'], [2, 1, 'step'], [3.5, 0.2]), 1: keys([0.5, 1, 'step'], [1, 0], [3, 0.7, 'out'], [3.5, 0]), 3: keys([0.2, 0.3, 'out'], [3.1, 0.9]) }],
    ['one that stays what it is without the clip', { 3: keys([0, 0.3], [2, 0.3]) }]
  ];
  it.each(cases)('are saved and read back: %s', async (_, of) => {
    const { state, object, save } = await opened(await face());
    const now = withTracks(state, Object.entries(of).map(([i, k]) => ({ target: { object, path: morphPath(Number(i)) }, keys: k })));
    const bytes = await save(now);
    expect((await io.readBinary(bytes)).getRoot().listAnimations()[0]?.listChannels().map((c) => c.getTargetPath())).toEqual(['weights']);
    const back = await opened(bytes);
    expect(said(back.state)).toEqual(said(now));
    await agrees(now, object, bytes);
    await agrees(back.state, object, bytes);
    // And again: nothing piles up
    expect(said((await opened(await back.save({ ...back.state, animation: { ...back.state.animation, fps: 30 } }))).state)).toEqual(said(now));
  });

  it("are, in another tool's file, of those the clip changes", async () => {
    const { state, object, save } = await opened(await face([0, 0, 0, 0.3, 1, 0.5, 0, 0.3]));
    expect(said(state)).toEqual([[`${object}:morph.0`, [[0, 'linear'], [1, 'linear']]], [`${object}:morph.1`, [[0, 'linear'], [1, 'linear']]]]);
    // One without keys, set to something else, is so all through the clip
    const o = state.objects[object] ?? fail();
    const now = { ...state, objects: { ...state.objects, [object]: { ...o, weights: [0, 0, 0.8, 0.3] } } };
    const bytes = await save(now);
    const back = await opened(bytes);
    expect(sceneChanges(now, back.state)).toEqual([]);
    expect(pose(back.state, 0.5).objects[object]?.weights.map((w) => Number(w.toFixed(4)))).toEqual([0.5, 0.25, 0.8, 0.3]);
    await agrees(now, object, bytes);
  });

  it('are shown where the clip holds them all still', async () => {
    const { state } = await opened(await face([0, 0, 0, 0.3, 0, 0, 0, 0.3]));
    expect(state.animation.clips[0]?.tracks).toHaveLength(4);
  });

  it('are what the numbers say, once another tool has changed those', async () => {
    const { state } = await opened(await face([0, 0, 0, 0.3, 1, 1, 0, 0.3], { parts: { 0: {}, 1: { times: [0] } } }));
    expect(said(state).map(([, k]) => k)).toEqual([[[0, 'linear'], [1, 'linear']], [[0, 'linear'], [1, 'linear']]]);
  });

  it('are made and taken away one by one', async () => {
    const { state, object } = await opened(await face([0, 0, 0, 0.3, 1, 0.5, 0, 0.3]));
    const set = (weights: number[]) => (s: SceneState): SceneState => ({ ...s, objects: { ...s.objects, [object]: { ...(s.objects[object] ?? fail()), weights } } });
    const smiling = edited(state, 0.5, set([0.9, 0.25, 0, 0.3]));
    expect(said(smiling).map(([k, x]) => [k, x?.length])).toEqual([[`${object}:morph.0`, 3], [`${object}:morph.1`, 2]]);
    const auto = edited(state, 0.5, set([0.5, 0.25, 0.6, 0.3]), true);
    expect(said(auto).at(-1)).toEqual([`${object}:morph.2`, [[0.5, 'linear']]]);
    const without = withoutKeys(state.animation, [0, 1].map((time) => ({ track: `${object}:morph.1`, time })));
    expect(without.clips[0]?.tracks.map((t) => targetKey(t.target))).toEqual([`${object}:morph.0`]);
  });
});
