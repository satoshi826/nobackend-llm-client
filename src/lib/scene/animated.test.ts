// @vitest-environment node
// A part that moves (a node's own animation, a skinned mesh's skeleton and its animation) keeps moving through the
// scene's flow: placed in a scene, placed again after it is rebuilt, and opened, edited and saved in the editor.
import { Document, Logger, PlatformIO, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { describe, expect, it } from 'vitest';
import { readModel, writeScene } from './gltf';
import { EMPTY_SCENE, type SceneState } from './model';
import { placePart } from './parts';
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

/** A windmill: a Tower and, under it, Blades that turn about Z once in `seconds` (clip Spin) */
function windmill(seconds = 4): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const position = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer);
  const mesh = doc.createMesh('Blade').addPrimitive(doc.createPrimitive().setAttribute('POSITION', position));
  const blades = doc.createNode('Blades').setMesh(mesh).setTranslation([0, 5, 0.5]);
  const tower = doc.createNode('Tower').setMesh(mesh).addChild(blades);
  doc.getRoot().setDefaultScene(doc.createScene().addChild(tower));
  const s = Math.SQRT1_2;
  const times = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, seconds / 2, seconds])).setBuffer(buffer);
  const turns = doc.createAccessor().setType('VEC4').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 0, 0, s, -s])).setBuffer(buffer);
  const sampler = doc.createAnimationSampler().setInput(times).setOutput(turns).setInterpolation('LINEAR');
  doc.createAnimation('Spin').addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(blades).setTargetPath('rotation').setSampler(sampler));
  return doc;
}

/** A figure: a skinned Body on a Hips → Arm skeleton, the Arm swinging (clip Wave) */
function figure(): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const f = (a: number[]) => new Float32Array(a);
  const position = doc.createAccessor().setType('VEC3').setArray(f([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer);
  const joints = doc.createAccessor().setType('VEC4').setArray(new Uint16Array([0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])).setBuffer(buffer);
  const weights = doc.createAccessor().setType('VEC4').setArray(f([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])).setBuffer(buffer);
  const mesh = doc
    .createMesh('Body')
    .addPrimitive(doc.createPrimitive().setAttribute('POSITION', position).setAttribute('JOINTS_0', joints).setAttribute('WEIGHTS_0', weights));
  const arm = doc.createNode('Arm').setTranslation([0, 1, 0]);
  const hips = doc.createNode('Hips').addChild(arm);
  const ibm = doc.createAccessor().setType('MAT4').setArray(f([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1])).setBuffer(buffer);
  const skin = doc.createSkin('Rig').addJoint(hips).addJoint(arm).setSkeleton(hips).setInverseBindMatrices(ibm);
  const body = doc.createNode('Body').setMesh(mesh).setSkin(skin);
  doc.getRoot().setDefaultScene(doc.createScene().addChild(doc.createNode('Figure').addChild(hips).addChild(body)));
  const times = doc.createAccessor().setType('SCALAR').setArray(f([0, 1])).setBuffer(buffer);
  const swing = doc.createAccessor().setType('VEC4').setArray(f([0, 0, 0, 1, 0, 0, 0.5, 0.8660254])).setBuffer(buffer);
  const sampler = doc.createAnimationSampler().setInput(times).setOutput(swing);
  doc.createAnimation('Wave').addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(arm).setTargetPath('rotation').setSampler(sampler));
  return doc;
}

/** Each clip's channels as `clip: node.path from..to seconds`, and each skin's joints by name */
function motion(doc: Document): { clips: string[]; skins: string[] } {
  const root = doc.getRoot();
  return {
    clips: root.listAnimations().flatMap((a) =>
      a.listChannels().map((c) => {
        const times = c.getSampler()?.getInput()?.getArray() ?? [];
        return `${a.getName()}: ${c.getTargetNode()?.getName() ?? '?'}.${c.getTargetPath() ?? '?'} ${times[0] ?? '?'}..${times[times.length - 1] ?? '?'}`;
      })
    ),
    skins: root.listSkins().map((s) => {
      const body = s.listParents().find((p): p is Node => p.propertyType === 'Node');
      return `${body?.getName() ?? '?'}: ${s.listJoints().map((j) => j.getName()).join(' ')} ibm ${s.getInverseBindMatrices()?.getCount() ?? 0}`;
    })
  };
}

/** The document written as scene.gltf and read again, as a node script's io does */
async function throughFile(doc: Document): Promise<Document> {
  doc.getRoot().listBuffers()[0]?.setURI('scene.bin');
  return io.readJSON(await io.writeJSON(doc));
}

const placed = async () => {
  const scene = new Document();
  placePart(scene, windmill(), 'parts/windmill.glb');
  placePart(scene, figure(), 'parts/figure.glb');
  return throughFile(scene);
};

describe('a part that moves', () => {
  it('keeps its animation and skin when placed in a scene', async () => {
    expect(motion(await placed())).toEqual({
      clips: ['Spin: Blades.rotation 0..4', 'Wave: Arm.rotation 0..1'],
      skins: ['Body: Hips Arm ibm 2']
    });
  });

  it('placed again after it is rebuilt, has the new motion only, on the new nodes', async () => {
    const scene = await placed();
    placePart(scene, windmill(6), 'parts/windmill.glb');
    placePart(scene, figure(), 'parts/figure.glb');
    const back = await throughFile(scene);
    expect(motion(back)).toEqual({
      clips: ['Spin: Blades.rotation 0..6', 'Wave: Arm.rotation 0..1'],
      skins: ['Body: Hips Arm ibm 2']
    });
    expect(back.getRoot().listNodes().every((n) => n.listParents().some((p) => p.propertyType === 'Scene' || p.propertyType === 'Node'))).toBe(true);
  });

  it('keeps its animation and skin through the editor: opened, moved and saved', async () => {
    const scene = await placed();
    const { json, resources } = await io.writeJSON(scene);
    const files = [{ name: 'scene.gltf', bytes: new TextEncoder().encode(JSON.stringify(json)) }, ...Object.entries(resources).map(([name, bytes]) => ({ name, bytes }))];
    const model = await readModel(files, 'a');
    expect(model.animation?.clips.map((c) => c.name)).toEqual(['Spin', 'Wave']);
    const windmillId = Object.entries(model.objects).find(([, o]) => o.name === 'windmill')?.[0] ?? '';
    const state: SceneState = {
      ...EMPTY_SCENE,
      assets: ['a'],
      objects: { ...model.objects, [windmillId]: { ...model.objects[windmillId]!, translation: [10, 0, 0] } },
      roots: model.roots,
      materials: model.materials,
      ...model.settings,
      ...(model.animation ? { animation: model.animation } : {})
    };
    // The GLB of the same document the editor saves as scene.gltf
    const back = await io.readBinary(await writeScene(state, new Map([['a', model.asset]]), state));
    expect(motion(back)).toEqual({
      clips: ['Spin: Blades.rotation 0..4', 'Wave: Arm.rotation 0..1'],
      skins: ['Body: Hips Arm ibm 2']
    });
    expect(back.getRoot().listNodes().find((n) => n.getName() === 'windmill')?.getTranslation()).toEqual([10, 0, 0]);
  });
});
