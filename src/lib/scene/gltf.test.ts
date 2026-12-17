// @vitest-environment node
import { Document, PlatformIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRLightsPunctual, KHRMaterialsClearcoat, KHRMaterialsTransmission, KHRMaterialsVolume } from '@gltf-transform/extensions';
import { describe, expect, it } from 'vitest';
import { makeShape, readModel, writeScene, writeSceneFiles, type PickedFile } from './gltf';
import { EMPTY_SCENE, RENDER_RANGES, sunDirection, type SceneState, type Track } from './model';
import { applyPreset, MATERIAL_DEFAULTS, PRESETS } from './presets';
import { KHRMaterialsScatter } from './scatter';

class TestIO extends PlatformIO {
  constructor() {
    super();
    this.setLogger(new Logger(Logger.Verbosity.SILENT));
    this.registerExtensions([...ALL_EXTENSIONS, KHRMaterialsScatter]);
  }
  protected readURI(): Promise<never> {
    return Promise.reject(new Error('no files'));
  }
  protected resolve(_base: string, path: string): string {
    return path;
  }
  protected dirname(): string {
    return '';
  }
}
const io = new TestIO();

/** A scene of a "Table" with a child "Lamp", a camera, a sun and the editor's extras */
function build(): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const position = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 2, 0])).setBuffer(buffer);
  const glass = doc.createMaterial('Glass').setBaseColorFactor([0.5, 0.25, 1, 1]).setMetallicFactor(0).setRoughnessFactor(0.1);
  glass.setExtension('KHR_materials_transmission', doc.createExtension(KHRMaterialsTransmission).createTransmission().setTransmissionFactor(0.9));
  glass.setExtension('KHR_materials_volume', doc.createExtension(KHRMaterialsVolume).createVolume().setThicknessFactor(0.2));
  glass.setExtension('KHR_materials_clearcoat', doc.createExtension(KHRMaterialsClearcoat).createClearcoat().setClearcoatFactor(0.5));
  const mesh = doc.createMesh('TriMesh').addPrimitive(doc.createPrimitive().setAttribute('POSITION', position).setMaterial(glass));
  const table = doc.createNode('').setMesh(mesh).setTranslation([1, 2, 3]).setScale([2, 2, 2]);
  table.addChild(doc.createNode('Lamp').setTranslation([0, 1, 0]));
  const camera = doc
    .createNode('Cam')
    .setTranslation([0, 1, 5])
    .setCamera(doc.createCamera('c').setYFov(0.5).setExtras({ fStop: 2.8, focusDistance: 4, target: [0, 1, 0] }));
  const d = sunDirection({ azimuth: 50, elevation: 30 });
  const sun = doc
    .createNode('Sun')
    .setRotation(lookZ(d))
    .setExtension('KHR_lights_punctual', doc.createExtension(KHRLightsPunctual).createLight('s').setType('directional').setIntensity(5).setExtras({ angularDiameter: 1 }));
  const scene = doc.createScene('S').addChild(table).addChild(camera).addChild(sun);
  scene.setExtras({
    environment: { type: 'studio', intensity: 2, rotation: 90 },
    background: { type: 'color', color: [0.1, 0.2, 0.3] },
    render: { width: 800, samples: 'many', toneMapping: 'agx' }
  });
  doc.getRoot().setDefaultScene(scene);
  return doc;
}

/** A rotation about the axis (0,0,1) × d, from +Z to d */
function lookZ(d: readonly [number, number, number]): [number, number, number, number] {
  const axis = [-d[1], d[0], 0];
  const s = Math.hypot(axis[0] ?? 0, axis[1] ?? 0);
  const angle = Math.acos(d[2]);
  const k = Math.sin(angle / 2) / s;
  return [(axis[0] ?? 0) * k, (axis[1] ?? 0) * k, 0, Math.cos(angle / 2)];
}

const glb = async (doc: Document): Promise<PickedFile> => ({ name: 'model.glb', bytes: await io.writeBinary(doc) });
const close = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i] ?? NaN, 4));

describe('readModel', () => {
  it('reads objects, materials and settings, leaving the camera and sun out of the objects', async () => {
    const model = await readModel([await glb(build())], 'a');
    expect(model.roots).toEqual(['a/n0']);
    expect(Object.keys(model.objects)).toEqual(['a/n0', 'a/n1']);
    expect(model.objects['a/n0']).toMatchObject({ name: 'TriMesh', parent: null, children: ['a/n1'], translation: [1, 2, 3], scale: [2, 2, 2], materials: ['a/m0'], mesh: true });
    expect(model.objects['a/n1']).toMatchObject({ name: 'Lamp', parent: 'a/n0', mesh: false, materials: [] });
    expect(model.materials['a/m0']).toMatchObject({ name: 'Glass', metallic: 0, attenuationDistance: 0, ior: MATERIAL_DEFAULTS.ior, clearcoat: 0.5 });
    expect(model.materials['a/m0']?.transmission).toBeCloseTo(0.9, 5);
    expect(model.materials['a/m0']?.thickness).toBeCloseTo(0.2, 5);
    expect(model.bounds).toEqual({ min: [1, 2, 3], max: [3, 6, 3] });

    const { camera, sun, environment, background, render } = model.settings;
    expect(camera).toMatchObject({ position: [0, 1, 5], target: [0, 1, 0], fStop: 2.8, focusDistance: 4 });
    expect(camera?.fovY).toBeCloseTo((0.5 * 180) / Math.PI, 4);
    expect(sun).toMatchObject({ on: true, intensity: 5, angularDiameter: 1 });
    expect(sun?.azimuth).toBeCloseTo(50, 3);
    expect(sun?.elevation).toBeCloseTo(30, 3);
    expect(environment).toEqual({ type: 'studio', intensity: 2, rotation: 90 });
    expect(background).toEqual({ type: 'color', color: [0.1, 0.2, 0.3] });
    expect(render).toMatchObject({ width: 800, height: 960, toneMapping: 'agx' });
  });

  it('keeps the indices of the bytes it returns', async () => {
    const model = await readModel([await glb(build())], 'a');
    const again = await io.readBinary(model.asset);
    expect(again.getRoot().listNodes().map((n) => n.getName())).toEqual(['', 'Lamp', 'Cam', 'Sun']);
  });

  it('falls back where the file is silent: the target from the view', async () => {
    const doc = build();
    doc.getRoot().listNodes()[2]?.getCamera()?.setExtras({});
    const { camera } = (await readModel([await glb(doc)], 'a')).settings;
    const toMiddle = Math.hypot(2, 3, 2);
    expect(camera?.fStop).toBe(0);
    close(camera?.target ?? [], [0, 1, 5 - toMiddle]);
    expect(camera?.focusDistance).toBeCloseTo(toMiddle, 4);
  });

  it('brings render settings into their ranges, and takes no direction from a target where the camera stands', async () => {
    const doc = new Document();
    const cam = doc.createNode('Cam').setTranslation([0, 1, 5]).setCamera(doc.createCamera('c').setYFov(0).setExtras({ target: [0, 1, 5] }));
    const scene = doc.createScene('S').addChild(cam).setExtras({ render: { width: 0, height: 1e9, samples: 0.4, bounces: 2.6, exposure: -40 } });
    doc.getRoot().setDefaultScene(scene);
    const { render, camera } = (await readModel([await glb(doc)], 'a')).settings;
    expect(render).toMatchObject({ width: RENDER_RANGES.side[0], height: RENDER_RANGES.side[1], samples: 1, bounces: 3, exposure: RENDER_RANGES.exposure[0] });
    close(camera?.target ?? [], [0, 1, 2]);
    expect(camera?.fovY).toBe(EMPTY_SCENE.camera.fovY);
  });

  it('reads a .gltf whose data is in two .bin files', async () => {
    const doc = new Document();
    const triangle = () => new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const p = doc.createAccessor().setType('VEC3').setArray(triangle()).setBuffer(doc.createBuffer().setURI('one.bin'));
    const q = doc.createAccessor().setType('VEC3').setArray(triangle()).setBuffer(doc.createBuffer().setURI('two.bin'));
    const mesh = doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', p)).addPrimitive(doc.createPrimitive().setAttribute('POSITION', q));
    doc.getRoot().setDefaultScene(doc.createScene().addChild(doc.createNode('n').setMesh(mesh)));
    const { json, resources } = await io.writeJSON(doc);
    const files = [{ name: 'm.gltf', bytes: new TextEncoder().encode(JSON.stringify(json)) }, ...Object.entries(resources).map(([name, bytes]) => ({ name, bytes }))];
    const model = await readModel(files, 'a');
    expect((await io.readBinary(model.asset)).getRoot().listBuffers()).toHaveLength(1);
  });

  it('reads a .gltf with its .bin from the picked files, and says which is missing', async () => {
    const json = await io.writeJSON(build(), {});
    const files: PickedFile[] = [{ name: 'scene.gltf', bytes: new TextEncoder().encode(JSON.stringify(json.json)) }];
    const [bin, data] = Object.entries(json.resources)[0] ?? [];
    await expect(readModel(files, 'a')).rejects.toThrow(`names ${bin}, which was not picked: pick it together with the .gltf`);
    const model = await readModel([...files, { name: bin ?? '', bytes: data ?? new Uint8Array() }], 'a');
    expect(Object.keys(model.objects)).toEqual(['a/n0', 'a/n1']);
  });
});

describe('writeScene', () => {
  const stateOf = async (id: string, doc: Document) => {
    const model = await readModel([await glb(doc)], id);
    const state: SceneState = { ...EMPTY_SCENE, assets: [id], objects: model.objects, roots: model.roots, materials: model.materials, ...model.settings };
    return { state, asset: model.asset };
  };

  it("writes a .gltf laid out as text, its data in a .bin beside it, and keeps a part's extras", async () => {
    const doc = build();
    doc.getRoot().listNodes()[0]?.setExtras({ source: 'parts/table.glb' });
    const { state, asset } = await stateOf('a', doc);
    const moved: SceneState = { ...state, objects: { ...state.objects, 'a/n0': { ...(state.objects['a/n0'] ?? fail()), translation: [1, 2, 3] } } };
    const { json, resources } = await writeSceneFiles(moved, new Map([['a', asset]]), 'scene.gltf');
    expect(json).toContain('\n  "asset": {');
    expect(Object.keys(resources)).toEqual(['scene.bin']);
    const back = await readModel([{ name: 'scene.gltf', bytes: new TextEncoder().encode(json) }, ...Object.entries(resources).map(([name, bytes]) => ({ name, bytes }))], 'b');
    close(back.objects['b/n0']?.translation ?? [], [1, 2, 3]);
    const again = await io.readBinary(back.asset);
    expect(again.getRoot().listNodes()[0]?.getExtras()).toEqual({ source: 'parts/table.glb' });
  });

  it('round-trips transforms, materials, camera, sun and extras', async () => {
    const { state, asset } = await stateOf('a', build());
    const moved: SceneState = {
      ...state,
      objects: { ...state.objects, 'a/n0': { ...(state.objects['a/n0'] ?? fail()), translation: [4, 5, 6], rotation: [0, 0.7071068, 0, 0.7071068] } },
      materials: { ...state.materials, 'a/m0': { ...(state.materials['a/m0'] ?? fail()), roughness: 0.7, sheenColor: [1, 0, 0], attenuationDistance: 2 } },
      camera: { position: [3, 2, 1], target: [0, 0, 0], fovY: 50, fStop: 4, focusDistance: 3.7416574, focusOn: null },
      sun: { ...state.sun, azimuth: -120, elevation: 70, intensity: 7 },
      background: { type: 'environment' }
    };
    const back = await readModel([{ name: 'x.glb', bytes: await writeScene(moved, new Map([['a', asset]])) }], 'b');
    expect(Object.keys(back.objects)).toEqual(['b/n0', 'b/n1']);
    close(back.objects['b/n0']?.translation ?? [], [4, 5, 6]);
    close(back.objects['b/n0']?.rotation ?? [], [0, 0.7071068, 0, 0.7071068]);
    expect(back.objects['b/n0']?.children).toEqual(['b/n1']);
    expect(back.materials['b/m0']).toMatchObject({ sheenColor: [1, 0, 0], attenuationDistance: 2 });
    expect(back.materials['b/m0']?.roughness).toBeCloseTo(0.7, 5);
    expect(back.materials['b/m0']?.transmission).toBeCloseTo(0.9, 5);
    const { camera, sun, background, render, environment } = back.settings;
    close(camera?.position ?? [], [3, 2, 1]);
    close(camera?.target ?? [], [0, 0, 0]);
    expect(camera).toMatchObject({ fStop: 4 });
    expect(camera?.fovY).toBeCloseTo(50, 3);
    expect(sun?.azimuth).toBeCloseTo(-120, 3);
    expect(sun?.elevation).toBeCloseTo(70, 3);
    expect(sun?.intensity).toBe(7);
    expect(background).toEqual({ type: 'environment' });
    expect(render).toEqual(state.render);
    expect(environment).toEqual(state.environment);
  });

  it.each(PRESETS)('round-trips the values of the preset %s', async (preset) => {
    const { state, asset } = await stateOf('a', build());
    const look = applyPreset(state.materials['a/m0'] ?? fail(), preset);
    const back = await readModel([{ name: 'x.glb', bytes: await writeScene({ ...state, materials: { 'a/m0': look } }, new Map([['a', asset]])) }], 'b');
    const numbers = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);
    const read = new Map<string, unknown>(Object.entries(back.materials['b/m0'] ?? fail()));
    for (const [key, value] of Object.entries(look)) {
      const got = numbers(read.get(key));
      numbers(value).forEach((v, i) => (typeof v === 'number' ? expect(got[i]).toBeCloseTo(v, 4) : expect(got[i]).toBe(v)));
    }
  });

  it('keeps the textures of the scattering draft extension, which it reads only the values of', async () => {
    const doc = build();
    const json = await io.writeJSON(doc);
    const material = json.json.materials?.[0] ?? fail();
    json.json.images = [{ uri: 'scatter.png' }];
    json.json.textures = [{ source: 0 }];
    json.resources['scatter.png'] = new Uint8Array([137, 80, 78, 71]);
    material.extensions = { ...material.extensions, KHR_materials_scatter: { scatterStrengthFactor: 0.5, multiscatterColorTexture: { index: 0 } } };
    json.json.extensionsUsed = [...(json.json.extensionsUsed ?? []), 'KHR_materials_scatter'];
    const { state, asset } = await stateOf('a', await io.readJSON(json));
    expect(state.materials['a/m0']?.scatter).toBe(0.5);
    const written = await io.writeJSON(await io.readBinary(await writeScene(state, new Map([['a', asset]]))));
    expect(written.json.materials?.[0]?.extensions?.KHR_materials_scatter).toMatchObject({ scatterStrengthFactor: 0.5, multiscatterColorTexture: { index: 0 } });
  });

  it('leaves out a deleted object with the mesh and material only it used, and the sun when off', async () => {
    const { state, asset } = await stateOf('a', build());
    const bytes = await writeScene({ ...state, roots: [], sun: { ...state.sun, on: false } }, new Map([['a', asset]]));
    const doc = await io.readBinary(bytes);
    const root = doc.getRoot();
    expect(root.listNodes().map((n) => n.getName())).toEqual(['Camera']);
    expect([root.listMeshes().length, root.listMaterials().length, root.listAccessors().length, root.listBuffers().length]).toEqual([0, 0, 0, 1]);
  });

  it('keeps its camera and sun apart from the cameras and lights it holds as objects', async () => {
    const doc = new Document();
    const lights = doc.createExtension(KHRLightsPunctual);
    const light = (name: string, intensity: number) => doc.createNode(name).setExtension('KHR_lights_punctual', lights.createLight(name).setType('directional').setIntensity(intensity));
    const group = doc.createNode('G').addChild(light('L2', 1)).addChild(doc.createNode('C2').setTranslation([9, 9, 9]).setCamera(doc.createCamera('c2').setYFov(1.2)));
    const scene = doc.createScene('s').addChild(light('L1', 5)).addChild(doc.createNode('C1').setTranslation([0, 0, 5]).setCamera(doc.createCamera('c1').setYFov(0.5))).addChild(group);
    doc.getRoot().setDefaultScene(scene);
    const { state, asset } = await stateOf('a', doc);
    const back = await readModel([{ name: 'x.glb', bytes: await writeScene(state, new Map([['a', asset]])) }], 'b');
    expect(back.settings.sun?.intensity).toBe(5);
    close(back.settings.camera?.position ?? [], [0, 0, 5]);
    expect(Object.values(back.objects).map((o) => o.name)).toEqual(['G', 'L2', 'C2']);
    // Off, the sun is no node: its values are kept, and the light left is not taken for it
    const off = await readModel([{ name: 'y.glb', bytes: await writeScene({ ...state, sun: { ...state.sun, on: false, azimuth: -40 } }, new Map([['a', asset]])) }], 'c');
    expect(off.settings.sun).toMatchObject({ on: false, azimuth: -40, intensity: 5 });
    expect(Object.values(off.objects).map((o) => o.name)).toEqual(['G', 'L2', 'C2']);
  });

  it('merges two assets into one file', async () => {
    const a = await stateOf('a', build());
    const shape = await makeShape('box');
    const b = await readModel([{ name: 'box.glb', bytes: shape }], 'b');
    const state: SceneState = {
      ...a.state,
      assets: ['a', 'b'],
      objects: { ...a.state.objects, ...b.objects },
      roots: [...a.state.roots, ...b.roots],
      materials: { ...a.state.materials, ...b.materials }
    };
    const back = await readModel([{ name: 'x.glb', bytes: await writeScene(state, new Map([['a', a.asset], ['b', shape]])) }], 'm');
    expect(Object.values(back.objects).map((o) => o.name).sort()).toEqual(['Box', 'Lamp', 'TriMesh']);
    expect(Object.values(back.materials).map((m) => m.name)).toEqual(['Glass', 'Box']);
    expect(back.bounds?.min[0]).toBe(-0.5);
  });
});

describe('animation', () => {
  const stateOf = async (id: string, doc: Document) => {
    const model = await readModel([await glb(doc)], id);
    const state: SceneState = { ...EMPTY_SCENE, assets: [id], objects: model.objects, roots: model.roots, materials: model.materials, ...model.settings, ...(model.animation ? { animation: model.animation } : {}) };
    return { state, asset: model.asset };
  };
  const tracks: Track[] = [
    { target: { object: 'a/n0', path: 'translation' }, interpolation: 'linear', keys: [{ time: 0, value: [1, 2, 3] }, { time: 0.5, value: [4, 2, 3] }] },
    { target: { object: 'a/n0', path: 'rotation' }, interpolation: 'step', keys: [{ time: 0, value: [0, 0, 0, 1] }, { time: 1, value: [0, 1, 0, 0] }] },
    { target: { object: 'a/n1', path: 'scale' }, interpolation: 'cubic', keys: [{ time: 0.25, value: [1, 1, 1], tangents: { in: [0, 0, 0], out: [1, 0, 0] } }, { time: 1, value: [2, 2, 2], tangents: { in: [0, 1, 0], out: [0, 0, 0] } }] },
    { target: { camera: 'position' }, interpolation: 'linear', keys: [{ time: 0, value: [0, 1, 5] }, { time: 1, value: [2, 1, 5] }] },
    { target: { camera: 'fStop' }, interpolation: 'step', keys: [{ time: 0, value: [2] }, { time: 0.5, value: [8] }] }
  ];
  const animated = (state: SceneState): SceneState => ({
    ...state,
    camera: { ...state.camera, focusOn: 'a/n1' },
    animation: {
      fps: 30,
      active: 1,
      clips: [
        { name: 'Idle', length: 3, tracks: [tracks[0] ?? fail()] },
        { name: 'Shot', length: 1, tracks }
      ]
    }
  });

  it('round-trips clips: objects as channels, the camera in extras, the frame rate, the clip shown and the focus target', async () => {
    const { state, asset } = await stateOf('a', build());
    const back = await readModel([{ name: 'x.glb', bytes: await writeScene(animated(state), new Map([['a', asset]])) }], 'b');
    const rename = (t: Track): Track => ('object' in t.target ? { ...t, target: { ...t.target, object: t.target.object.replace('a/', 'b/') } } : t);
    expect(back.animation?.fps).toBe(30);
    expect(back.animation?.active).toBe(1);
    expect(back.animation?.clips.map((c) => [c.name, c.length])).toEqual([
      ['Idle', 3],
      ['Shot', 1]
    ]);
    const shot = back.animation?.clips[1]?.tracks ?? [];
    expect(shot.map((t) => t.target)).toEqual(tracks.map(rename).map((t) => t.target));
    shot.forEach((t, i) => {
      const want = tracks[i] ?? fail();
      expect(t.interpolation).toBe(want.interpolation);
      t.keys.forEach((k, j) => {
        const w = want.keys[j] ?? fail();
        expect(k.time).toBeCloseTo(w.time, 5);
        close(k.value, w.value);
        if (w.tangents) close([...(k.tangents?.in ?? []), ...(k.tangents?.out ?? [])], [...w.tangents.in, ...w.tangents.out]);
      });
    });
    expect(back.settings.camera?.focusOn).toBe('b/n1');
  });

  it('moves the camera node at every frame for other readers, and reads the extras rather than that motion', async () => {
    const { state, asset } = await stateOf('a', build());
    const doc = await io.readBinary(await writeScene(animated(state), new Map([['a', asset]])));
    const camera = doc.getRoot().listNodes().find((n) => n.getCamera());
    const shot = doc.getRoot().listAnimations()[1];
    const moves = shot?.listChannels().filter((c) => c.getTargetNode() === camera) ?? [];
    expect(moves.map((c) => c.getTargetPath())).toEqual(['translation', 'rotation']);
    // 1 s at 30 fps: frames 0 to 30
    expect(moves[0]?.getSampler()?.getInput()?.getCount()).toBe(31);
    expect(shot?.getExtras()).toMatchObject({ length: 1, camera: { fStop: { interpolation: 'step', keys: [{ time: 0, value: 2 }, { time: 0.5, value: 8 }] } } });
  });

  it('reads the motion of a camera node another tool animated as the camera\'s position and target', async () => {
    const doc = build();
    const camera = doc.getRoot().listNodes().find((n) => n.getCamera()) ?? fail();
    const buffer = doc.getRoot().listBuffers()[0];
    const times = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, 2])).setBuffer(buffer ?? null);
    const places = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 1, 5, 4, 1, 5])).setBuffer(buffer ?? null);
    const sampler = doc.createAnimationSampler().setInput(times).setOutput(places);
    doc.createAnimation('Dolly').addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(camera).setTargetPath('translation').setSampler(sampler));
    const model = await readModel([await glb(doc)], 'a');
    const [position, target] = model.animation?.clips[0]?.tracks ?? [];
    expect(position?.target).toEqual({ camera: 'position' });
    close(position?.keys[1]?.value ?? [], [4, 1, 5]);
    // Looking down -Z from the node, as far ahead as the target was
    close(target?.keys[1]?.value ?? [], [4, 1, 0]);
  });

  it('writes the assets\' own motion of objects only as the state has it, keeping their morph weights', async () => {
    const doc = build();
    const table = doc.getRoot().listNodes()[0] ?? fail();
    const buffer = doc.getRoot().listBuffers()[0] ?? null;
    const times = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, 1])).setBuffer(buffer);
    const slide = doc.createAnimationSampler().setInput(times).setOutput(doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0])).setBuffer(buffer));
    const morph = doc.createAnimationSampler().setInput(times).setOutput(doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, 1])).setBuffer(buffer));
    doc
      .createAnimation('Walk')
      .addSampler(slide)
      .addSampler(morph)
      .addChannel(doc.createAnimationChannel().setTargetNode(table).setTargetPath('translation').setSampler(slide))
      .addChannel(doc.createAnimationChannel().setTargetNode(table).setTargetPath('weights').setSampler(morph));
    const { state, asset } = await stateOf('a', doc);
    expect(state.animation.clips[0]?.tracks.map((t) => t.target)).toEqual([{ object: 'a/n0', path: 'translation' }]);
    const still: SceneState = { ...state, animation: { ...state.animation, clips: [] } };
    const written = await io.readBinary(await writeScene(still, new Map([['a', asset]])));
    expect(written.getRoot().listAnimations().flatMap((a) => a.listChannels().map((c) => c.getTargetPath()))).toEqual(['weights']);
    const again = await io.readBinary(await writeScene(state, new Map([['a', asset]])));
    expect(again.getRoot().listAnimations().flatMap((a) => a.listChannels().map((c) => c.getTargetPath())).sort((x, y) => (x ?? '').localeCompare(y ?? ''))).toEqual(['translation', 'weights']);
  });
});

describe('makeShape', () => {
  it.each(['plane', 'box', 'sphere'] as const)('makes a %s with one object and one white dielectric material', async (kind) => {
    const model = await readModel([{ name: 'shape.glb', bytes: await makeShape(kind) }], 's');
    expect(Object.keys(model.objects)).toEqual(['s/n0']);
    const name = kind[0]?.toUpperCase() + kind.slice(1);
    expect(model.materials).toEqual({ 's/m0': { ...MATERIAL_DEFAULTS, name, metallic: 0, roughness: 0.5 } });
    const { min, max } = model.bounds ?? fail();
    expect(min[1]).toBeCloseTo(0, 5);
    expect(max[1]).toBeCloseTo(kind === 'plane' ? 0 : 1, 5);
    expect(max[0] - min[0]).toBeCloseTo(1, 5);
  });
});

function fail(): never {
  throw new Error('missing');
}
