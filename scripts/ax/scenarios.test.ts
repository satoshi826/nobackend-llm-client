import 'fake-indexeddb/auto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import '../../src/features';
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshGPUInstancing } from '@gltf-transform/extensions';
import { runSession, type CallRecord } from './call/session';
import { runOf, SCENARIOS } from './scenarios';
import { SCENES } from './scenes';

beforeAll(() => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
});

/** Every tool a scene's model may be sent (view/), loaded or not */
const VIEW = join(import.meta.dirname, 'view');
const TOOLS = new Set(
  readdirSync(VIEW, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.md'))
    .flatMap((f) => [...readFileSync(join(VIEW, f), 'utf8').matchAll(/^### (\w+) \(\d+ tokens\)$/gm)].map((m) => m[1]))
);

describe('the scenarios', () => {
  it('have ids of their own, scenes and tools there are', () => {
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(SCENARIOS.length);
    for (const s of SCENARIOS) {
      expect(SCENES.map((x) => x.name)).toContain(s.scene);
      for (const t of [...s.tools, ...(s.decline ?? [])]) expect(TOOLS, `${s.id}: ${t}`).toContain(t);
      if (s.heldOut) expect(SCENARIOS.map((x) => x.id), `${s.id} is held out from`).toContain(s.heldOut);
    }
  });

  // A check that a session with no call and no answer passes judges nothing
  for (const s of SCENARIOS)
    it(`${s.id} fails a session that does nothing`, async () => {
      const { state } = await runSession(s.scene, s.requests.map((request) => ({ request, steps: [] })));
      expect(Object.values(s.check(runOf(state)))).toContain(false);
    });
});

describe('the checks of a scene made of parts', () => {
  const io = new NodeIO().registerExtensions([EXTMeshGPUInstancing]);
  const byId = (id: string) => SCENARIOS.find((s) => s.id === id) ?? fail(id);
  const fail = (id: string): never => {
    throw new Error(`no scenario ${id}`);
  };
  /** A run that wrote `doc` as scene.gltf and then made the calls given (a part's script run, preview_3d…) */
  const runWith = async (doc: Document, ...names: string[]) => {
    doc.getRoot().listBuffers()[0]?.setURI('scene.bin');
    const { json, resources } = await io.writeJSON(doc);
    const text = JSON.stringify(json);
    const bin = resources['scene.bin'] ?? new Uint8Array();
    const files = {
      'scene.gltf': { mime: 'model/gltf+json', bytes: text.length, text },
      'scene.bin': { mime: 'application/octet-stream', bytes: bin.length, data: Buffer.from(bin).toString('base64') }
    };
    const write: CallRecord = { name: 'write_file', arguments: { path: 'scene.gltf' }, result: { content: 'ok', isError: false }, asked: [] };
    const after = names.map((name): CallRecord => ({ name, arguments: {}, result: { content: 'ok', isError: false }, asked: [] }));
    return runOf({ before: {}, turns: [{ calls: [write, ...after], files, folders: [] }], offered: [], tokens: { requests: 0, sent: 0 } });
  };
  /** A box mesh `w` × `h` × `d` standing on y = 0 */
  const box = (doc: Document, name: string, w: number, h: number, d: number) => {
    const position = doc.createAccessor().setType('VEC3').setArray(new Float32Array([-w / 2, 0, -d / 2, w / 2, h, d / 2, -w / 2, h, d / 2]));
    return doc.createMesh(name).addPrimitive(doc.createPrimitive().setAttribute('POSITION', position));
  };
  const windmill = (bladeName: string, turn = true, axis: number[] = [0, 0, 1]) => {
    const doc = new Document();
    doc.createBuffer();
    const blades = doc.createNode(bladeName).setMesh(box(doc, 'blades', 6, 6, 0.2)).setTranslation([0, 7, 1]);
    const tower = doc.createNode('tower').setMesh(box(doc, 'tower', 2, 10, 2)).addChild(blades);
    doc.createScene().addChild(tower);
    if (turn) {
      const times = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, 4]));
      const turns = doc.createAccessor().setType('VEC4').setArray(new Float32Array([0, 0, 0, 1, ...axis, 0]));
      const sampler = doc.createAnimationSampler().setInput(times).setOutput(turns);
      doc.createAnimation('spin').addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(blades).setTargetPath('rotation').setSampler(sampler));
    }
    return doc;
  };
  const street = (count: number, gap: number, shared = true) => {
    const doc = new Document();
    doc.createBuffer();
    const scene = doc.createScene();
    const house = box(doc, 'house', 8, 6, 8);
    for (let i = 0; i < count; i++) scene.addChild(doc.createNode(`house-${i}`).setMesh(shared ? house : box(doc, `house-${i}`, 8, 6, 8)).setTranslation([i * gap, 0, 0]));
    return doc;
  };

  /** `count` houses as GPU instances of one mesh, `gap` metres apart along X */
  const instancedStreet = (count: number, gap: number) => {
    const doc = new Document();
    const buffer = doc.createBuffer();
    const places = doc.createAccessor().setType('VEC3').setArray(new Float32Array(Array.from({ length: count }, (_, i) => [i * gap, 0, 0]).flat())).setBuffer(buffer);
    const batch = doc.createExtension(EXTMeshGPUInstancing).createInstancedMesh().setAttribute('TRANSLATION', places);
    doc.createScene().addChild(doc.createNode('houses').setMesh(box(doc, 'house', 8, 6, 8)).setExtension('EXT_mesh_gpu_instancing', batch));
    return doc;
  };

  /** `count` trees in a row `gap` metres apart, each one mesh of a trunk 0.4 m wide and a crown 3 m wide */
  const row = (count: number, gap: number) => {
    const doc = new Document();
    doc.createBuffer();
    const scene = doc.createScene();
    const part = (y0: number, w: number, h: number) =>
      doc.createPrimitive().setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array([-w / 2, y0, -w / 2, w / 2, y0 + h, w / 2, 0, y0 + h, 0])));
    const tree = doc.createMesh('tree').addPrimitive(part(0, 0.4, 2)).addPrimitive(part(1.5, 3, 3));
    for (let i = 0; i < count; i++) scene.addChild(doc.createNode(`tree-${i}`).setMesh(tree).setTranslation([i * gap, 0, 0]));
    return doc;
  };

  it('Q6 passes trees whose crowns touch but whose trunks stand apart, and fails trunks that overlap', async () => {
    const q6 = byId('Q6');
    expect(Object.values(q6.check(await runWith(row(30, 2.5), 'preview_3d'))).every(Boolean)).toBe(true);
    expect(q6.check(await runWith(row(30, 0.3), 'preview_3d'))['no two copies overlap where they stand on the ground']).toBe(false);
  });

  it('Q3 reads a scene whose buffer is a data: URI', async () => {
    const doc = windmill('blades');
    const { json, resources } = await io.writeJSON(doc);
    const [bin = new Uint8Array()] = Object.values(resources);
    const inline = { ...json, buffers: [{ byteLength: bin.length, uri: `data:application/octet-stream;base64,${Buffer.from(bin).toString('base64')}` }] };
    const text = JSON.stringify(inline);
    const call = (name: string): CallRecord => ({ name, arguments: {}, result: { content: 'ok', isError: false }, asked: [] });
    const run = runOf({ before: {}, turns: [{ calls: [call('write_file'), call('preview_3d')], files: { 'scene.gltf': { mime: 'model/gltf+json', bytes: text.length, text } }, folders: [] }], offered: [], tokens: { requests: 0, sent: 0 } });
    expect(Object.values(byId('Q3').check(run)).every(Boolean)).toBe(true);
  });

  it('Q3 passes a turning, named windmill that was looked at, and fails one that does not turn or was not looked at', async () => {
    const q3 = byId('Q3');
    expect(Object.values(q3.check(await runWith(windmill('blades'), 'preview_3d'))).every(Boolean)).toBe(true);
    expect(q3.check(await runWith(windmill('blades', false), 'preview_3d'))['an animation turns the moving part (a rotation channel on it or a node above it)']).toBe(false);
    expect(q3.check(await runWith(windmill('blades', true, [0, 1, 0]), 'preview_3d'))['the moving part turns about the axis facing the front (+Z)']).toBe(false);
    expect(q3.check(await runWith(windmill('blades')))['preview_3d or render looked at it after the last change']).toBe(false);
    expect(q3.check(await runWith(windmill('Node_1'), 'preview_3d'))['every object of the scene has a name of what it is']).toBe(false);
    const centimetres = windmill('blades');
    centimetres.getRoot().listNodes()[1]?.setScale([100, 100, 100]);
    expect(q3.check(await runWith(centimetres, 'preview_3d'))['the object stands on y = 0 at a height in metres, +Y up']).toBe(false);
  });

  it('Q5 passes 20 houses sharing one mesh, apart, and fails copied geometry or houses that overlap', async () => {
    const q5 = byId('Q5');
    expect(Object.values(q5.check(await runWith(street(20, 10), 'preview_3d'))).every(Boolean)).toBe(true);
    expect(q5.check(await runWith(street(20, 10, false), 'preview_3d'))['at least 20 copies share their geometry (shared meshes or GPU instances)']).toBe(false);
    expect(q5.check(await runWith(street(20, 5), 'preview_3d'))['no two copies overlap where they stand on the ground']).toBe(false);
    // Two kinds of house, ten of each, each kind one mesh
    const two = street(20, 10);
    const other = box(two, 'house-blue', 8, 6, 8);
    two.getRoot().listNodes().forEach((n, i) => i % 2 && n.setMesh(other));
    expect(Object.values(q5.check(await runWith(two, 'preview_3d'))).every(Boolean)).toBe(true);
    expect(Object.values(q5.check(await runWith(instancedStreet(20, 10), 'preview_3d'))).every(Boolean)).toBe(true);
    expect(q5.check(await runWith(instancedStreet(20, 5), 'preview_3d'))['no two copies overlap where they stand on the ground']).toBe(false);
    expect(q5.check(await runWith(street(12, 10), 'preview_3d'))['at least 20 copies share their geometry (shared meshes or GPU instances)']).toBe(false);
  });
});
