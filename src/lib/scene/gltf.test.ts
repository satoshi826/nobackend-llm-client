// @vitest-environment node
import { Document, PlatformIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRLightsPunctual, KHRMaterialsClearcoat, KHRMaterialsTransmission, KHRMaterialsVolume } from '@gltf-transform/extensions';
import { describe, expect, it } from 'vitest';
import { makeShape, readFileLight, readModel, writeScene, writeSceneFiles, type PickedFile } from './gltf';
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

describe('readFileLight', () => {
  it('reads the same light as the editor does, and the clips by their names', async () => {
    const doc = build();
    doc.createAnimation('Walk');
    doc.createAnimation('');
    const file = await glb(doc);
    const { sun, environment, background, render } = (await readModel([file], 'a')).settings;
    const light = await readFileLight(file.bytes);
    expect(light.settings).toEqual({ sun, environment, background, render });
    expect(light.clips).toEqual(['Walk', '']);
  });

  it('reads a .gltf whose resources are not there, and says nothing of a light it does not set', async () => {
    const json = { asset: { version: '2.0' }, buffers: [{ uri: 'gone.bin', byteLength: 12 }], meshes: [], nodes: [{ name: 'A' }], scenes: [{ nodes: [0] }], scene: 0 };
    const { settings, clips } = await readFileLight(new TextEncoder().encode(JSON.stringify(json)));
    expect(Object.values(settings).filter((v) => v !== undefined)).toEqual([]);
    expect(clips).toEqual([]);
  });

  it('refuses what is not a glTF model', async () => {
    await expect(readFileLight(new TextEncoder().encode('{}'))).rejects.toThrow('not a glTF model');
  });
});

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
    // An exposure the file does not say is left to the scene's light; one it says is kept, 0 too
    const read = async (said: Record<string, unknown>) => {
      scene.setExtras({ render: said });
      return (await readModel([await glb(doc)], 'a')).settings.render;
    };
    expect(await read({ samples: 8 })).toMatchObject({ samples: 8, exposure: null });
    expect(await read({ exposure: 0 })).toMatchObject({ samples: EMPTY_SCENE.render.samples, exposure: 0 });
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

  /** A .gltf that names two pictures of one name in two folders, by the paths given */
  const twoPictures = (uris: string[]): PickedFile => ({ name: 'm.gltf', bytes: new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{}], images: uris.map((uri) => ({ uri })), textures: uris.map((_, source) => ({ source })), materials: uris.map((name, index) => ({ name, pbrMetallicRoughness: { baseColorTexture: { index } } })) })) });
  const picture = (name: string, byte: number): PickedFile => ({ name, bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, byte]) });
  const picturesOf = async (files: PickedFile[]) => (await io.readBinary((await readModel(files, 'a')).asset)).getRoot().listMaterials().map((m) => m.getBaseColorTexture()?.getImage()?.[4]);

  it('takes each resource by its path, so that two of one name in two folders are not taken for each other', async () => {
    const files = [twoPictures(['textures/a/base.png', './textures/b%20c/base.png']), picture('textures/b c/base.png', 2), picture('textures/a/base.png', 1)];
    expect(await picturesOf(files)).toEqual([1, 2]);
  });

  it('takes a resource in a folder from a file picked by its name alone, but not from another resource of that name', async () => {
    expect(await picturesOf([twoPictures(['textures/base.png']), picture('base.png', 1)])).toEqual([1]);
    await expect(picturesOf([twoPictures(['textures/base.png', 'base.png']), picture('base.png', 1)])).rejects.toThrow('names textures/base.png, which was not picked');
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
    const { json, resources } = await writeSceneFiles(moved, new Map([['a', asset]]), state, 'scene.gltf');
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
    const back = await readModel([{ name: 'x.glb', bytes: await writeScene(moved, new Map([['a', asset]]), state) }], 'b');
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
    const back = await readModel([{ name: 'x.glb', bytes: await writeScene({ ...state, materials: { 'a/m0': look } }, new Map([['a', asset]]), state) }], 'b');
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
    const written = await io.writeJSON(await io.readBinary(await writeScene(state, new Map([['a', asset]]), state)));
    expect(written.json.materials?.[0]?.extensions?.KHR_materials_scatter).toMatchObject({ scatterStrengthFactor: 0.5, multiscatterColorTexture: { index: 0 } });
  });

  it('leaves out a deleted object with the mesh and material only it used, and the sun when off', async () => {
    const { state, asset } = await stateOf('a', build());
    const bytes = await writeScene({ ...state, roots: [], sun: { ...state.sun, on: false } }, new Map([['a', asset]]), state);
    const doc = await io.readBinary(bytes);
    const root = doc.getRoot();
    expect(root.listNodes().map((n) => n.getName())).toEqual(['Cam']);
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
    const back = await readModel([{ name: 'x.glb', bytes: await writeScene(state, new Map([['a', asset]]), state) }], 'b');
    expect(back.settings.sun?.intensity).toBe(5);
    close(back.settings.camera?.position ?? [], [0, 0, 5]);
    expect(Object.values(back.objects).map((o) => o.name)).toEqual(['G', 'L2', 'C2']);
    // Off, the sun is no node: its values are kept, and the light left is not taken for it
    const off = await readModel([{ name: 'y.glb', bytes: await writeScene({ ...state, sun: { ...state.sun, on: false, azimuth: -40 } }, new Map([['a', asset]]), state) }], 'c');
    expect(off.settings.sun).toMatchObject({ on: false, azimuth: -40, intensity: 5 });
    expect(Object.values(off.objects).map((o) => o.name)).toEqual(['G', 'L2', 'C2']);
  });

  /** A light, a set with a crane that holds the camera and a mark, a second camera and lamp, each named and noted */
  function studio(): Document {
    const doc = new Document();
    const lights = doc.createExtension(KHRLightsPunctual);
    const light = (name: string) => doc.createNode(name).setExtras({ of: name }).setExtension('KHR_lights_punctual', lights.createLight(`${name} light`).setType('directional').setIntensity(4).setExtras({ note: name }));
    const camera = (name: string) => doc.createNode(name).setExtras({ of: name }).setCamera(doc.createCamera(`${name} lens`).setYFov(0.5).setZNear(0.2).setZFar(50).setExtras({ note: name }));
    // Rolled, as the editor's camera never is
    const view = camera('view').setTranslation([0, 2, 0]).setRotation([0, 0, Math.SQRT1_2, Math.SQRT1_2]).addChild(doc.createNode('mark').setExtras({ of: 'mark' }));
    const crane = doc.createNode('crane').setTranslation([3, 0, 0]).setScale([2, 2, 2]).addChild(doc.createNode('arm')).addChild(view).addChild(doc.createNode('hook'));
    const scene = doc.createScene('Studio').setExtras({ source: 'scene.mjs' }).addChild(doc.createNode('floor')).addChild(crane).addChild(camera('close-up')).addChild(light('key')).addChild(light('rim'));
    const buffer = doc.createBuffer();
    const times = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, 2])).setBuffer(buffer);
    const animation = doc.createAnimation('Pan').setExtras({ by: 'pan.mjs' });
    for (const n of [view, scene.listChildren()[2] ?? fail(), scene.listChildren()[0] ?? fail()]) {
      const sampler = doc.createAnimationSampler().setInput(times).setOutput(doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 1, 5, 4, 1, 5])).setBuffer(buffer));
      animation.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(n).setTargetPath('translation').setSampler(sampler));
    }
    doc.getRoot().setDefaultScene(scene).setExtras({ project: 'studio' });
    return doc;
  }
  const readStudio = async () => {
    const file = await glb(studio());
    const model = await readModel([file], 'a');
    const state: SceneState = { ...EMPTY_SCENE, assets: ['a'], objects: model.objects, roots: model.roots, materials: model.materials, ...model.settings, animation: model.animation ?? fail() };
    const id = (name: string) => Object.entries(state.objects).find(([, o]) => o.name === name)?.[0] ?? fail();
    const write = async (s: SceneState) => (await io.writeJSON(await io.readBinary(await writeScene(s, new Map([['a', model.asset]]), state)))).json;
    return { state, id, write, json: (await io.writeJSON(await io.readBinary(file.bytes))).json };
  };
  const node = <T extends { name?: string }>(json: { nodes?: T[] }, name: string) => json.nodes?.find((n) => n.name === name) ?? fail();

  it('writes a scene nothing was changed in as it was: names, order, extras, cameras, lights and animations', async () => {
    const { state, write, json } = await readStudio();
    expect(await write(state)).toEqual(json);
  });

  it('writes the camera and sun changed on their own nodes, and what else the file says as it was', async () => {
    const { state, write, json } = await readStudio();
    const out = await write({ ...state, camera: { ...state.camera, position: [9, 1, 0], target: [9, 1, -4], focusDistance: 4 }, sun: { ...state.sun, azimuth: 90, elevation: 0 } });
    expect(out.nodes?.map((n) => n.name)).toEqual(json.nodes?.map((n) => n.name));
    expect(out.scenes).toEqual(json.scenes);
    expect(out.cameras?.map((c) => c.name)).toEqual(json.cameras?.map((c) => c.name));
    // Under the crane, at 3 on x and twice the size
    close(node(out, 'view').translation ?? [], [3, 0.5, 0]);
    expect(node(out, 'view').extras).toEqual({ of: 'view' });
    expect(out.cameras?.find((c) => c.name === 'view lens')).toMatchObject({ extras: { note: 'view', fStop: 0, focusDistance: 4, target: [9, 1, -4] }, perspective: { yfov: 0.5, znear: 0.2, zfar: 50 } });
    close(node(out, 'key').rotation ?? [], [0, Math.SQRT1_2, 0, Math.SQRT1_2]);
    for (const same of ['close-up', 'rim', 'mark', 'crane']) expect(node(out, same)).toEqual(node(json, same));
  });

  it('keeps the camera where it stands in the world when what it hangs from is moved or deleted', async () => {
    const { state, id, write } = await readStudio();
    const crane = state.objects[id('crane')] ?? fail();
    const moved = await write({ ...state, objects: { ...state.objects, [id('crane')]: { ...crane, translation: [5, 0, 0], rotation: [0, 1, 0, 0] } } });
    close(node(moved, 'view').translation ?? [], [1, 2, 0]);
    const gone = await write({ ...state, roots: state.roots.filter((r) => r !== id('crane')) });
    expect(gone.scenes?.[0]?.nodes?.map((n) => gone.nodes?.[n]?.name)).toEqual(['view', 'floor', 'close-up', 'key', 'rim']);
    close(node(gone, 'view').translation ?? [], [3, 4, 0]);
    close(node(gone, 'view').rotation ?? [], [0, 0, Math.SQRT1_2, Math.SQRT1_2]);
    expect(node(gone, 'mark').extras).toEqual({ of: 'mark' });
  });

  it("changes a clip in the file's animation of its name, keeping its extras and what the editor does not hold", async () => {
    const { state, write } = await readStudio();
    const [clip = fail()] = state.animation.clips;
    const out = await write({ ...state, animation: { ...state.animation, clips: [{ ...clip, length: 3 }] } });
    expect(out.animations?.map((a) => [a.name, a.extras])).toEqual([['Pan', { by: 'pan.mjs', length: 3 }]]);
    // The camera under the crane is moved by no track of the editor's
    expect(out.animations?.[0]?.channels.map((c) => out.nodes?.[c.target.node ?? -1]?.name).sort()).toEqual(['close-up', 'floor', 'view']);
  });

  it('gives a camera or a sun the file lacks a node of its own, before those it holds as objects', async () => {
    const doc = new Document();
    const scene = doc.createScene().addChild(doc.createNode('desk'));
    doc.getRoot().setDefaultScene(scene);
    const { state, asset } = await stateOf('a', doc);
    const names = async (s: SceneState) => {
      const { json } = await io.writeJSON(await io.readBinary(await writeScene(s, new Map([['a', asset]]), state)));
      return [json.scenes?.[0]?.nodes?.map((n) => json.nodes?.[n]?.name), json.scenes?.[0]?.extras];
    };
    expect(await names(state)).toEqual([['desk'], undefined]);
    expect(await names({ ...state, camera: { ...state.camera, fStop: 2 }, sun: { ...state.sun, intensity: 9 } })).toEqual([['Camera', 'Sun', 'desk'], undefined]);
    expect(await names({ ...state, sun: { ...state.sun, on: false } })).toEqual([['desk'], { sun: { azimuth: 35, elevation: 40, angularDiameter: 0.53, intensity: 3, color: [1, 0.96, 0.9] } }]);
    expect(await names({ ...state, environment: { ...state.environment, type: 'studio' } })).toEqual([['desk'], { environment: { type: 'studio', intensity: 1, rotation: 0 } }]);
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
    const back = await readModel([{ name: 'x.glb', bytes: await writeScene(state, new Map([['a', a.asset], ['b', shape]]), a.state) }], 'm');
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
    { target: { object: 'a/n0', path: 'translation' }, keys: [{ time: 0, value: [1, 2, 3], ease: 'linear' }, { time: 0.5, value: [4, 2, 3], ease: 'linear' }] },
    { target: { object: 'a/n0', path: 'rotation' }, keys: [{ time: 0, value: [0, 0, 0, 1], ease: 'step' }, { time: 1, value: [0, 1, 0, 0], ease: 'step' }] },
    { target: { object: 'a/n1', path: 'scale' }, keys: [{ time: 0.25, value: [1, 1, 1], ease: 'spline', tangents: { in: [0, 0, 0], out: [1, 0, 0] } }, { time: 1, value: [2, 2, 2], ease: 'spline', tangents: { in: [0, 1, 0], out: [0, 0, 0] } }] },
    { target: { camera: 'position' }, keys: [{ time: 0, value: [0, 1, 5], ease: 'linear' }, { time: 1, value: [2, 1, 5], ease: 'linear' }] },
    { target: { camera: 'fStop' }, keys: [{ time: 0, value: [2], ease: 'step' }, { time: 0.5, value: [8], ease: 'step' }] }
  ];
  const animated = (state: SceneState): SceneState => ({
    ...state,
    camera: { ...state.camera, focusOn: 'a/n1' },
    animation: {
      fps: 30,
      active: 1,
      clips: [
        { name: 'Idle', length: 3, others: [], tracks: [tracks[0] ?? fail()] },
        { name: 'Shot', length: 1, others: [], tracks }
      ]
    }
  });

  it('round-trips clips: objects as channels, the camera in extras, the frame rate, the clip shown and the focus target', async () => {
    const { state, asset } = await stateOf('a', build());
    const back = await readModel([{ name: 'x.glb', bytes: await writeScene(animated(state), new Map([['a', asset]]), state) }], 'b');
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
      expect(t.keys.map((k) => k.ease)).toEqual(want.keys.map((k) => k.ease));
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
    const doc = await io.readBinary(await writeScene(animated(state), new Map([['a', asset]]), state));
    const camera = doc.getRoot().listNodes().find((n) => n.getCamera());
    const shot = doc.getRoot().listAnimations()[1];
    const moves = shot?.listChannels().filter((c) => c.getTargetNode() === camera) ?? [];
    expect(moves.map((c) => c.getTargetPath())).toEqual(['translation', 'rotation']);
    // 1 s at 30 fps: frames 0 to 30
    expect(moves[0]?.getSampler()?.getInput()?.getCount()).toBe(31);
    expect(shot?.getExtras()).toMatchObject({ length: 1, camera: { fStop: { keys: [{ time: 0, value: 2, easing: 'step' }, { time: 0.5, value: 8, easing: 'step' }] } } });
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

  it('writes the assets\' own motion of objects only as the state has it, morph weights among it', async () => {
    const doc = build();
    const table = doc.getRoot().listNodes()[0] ?? fail();
    const buffer = doc.getRoot().listBuffers()[0] ?? null;
    const [part = fail()] = table.getMesh()?.listPrimitives() ?? [];
    part.addTarget(doc.createPrimitiveTarget().setAttribute('POSITION', part.getAttribute('POSITION')));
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
    expect(state.animation.clips[0]?.tracks.map((t) => t.target)).toEqual([{ object: 'a/n0', path: 'translation' }, { object: 'a/n0', path: 'morph.0' }]);
    const still: SceneState = { ...state, animation: { ...state.animation, clips: [] } };
    const written = await io.readBinary(await writeScene(still, new Map([['a', asset]]), state));
    expect(written.getRoot().listAnimations().flatMap((a) => a.listChannels().map((c) => c.getTargetPath()))).toEqual([]);
    const again = await io.readBinary(await writeScene(state, new Map([['a', asset]]), state));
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
