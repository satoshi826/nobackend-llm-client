import 'fake-indexeddb/auto';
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
const VIEW = import.meta.glob<string>('./view/**/*.md', { query: '?raw', import: 'default', eager: true });
const TOOLS = new Set(Object.values(VIEW).flatMap((text) => [...text.matchAll(/^### (\w+) \(\d+ tokens\)$/gm)].map((m) => m[1])));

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
  /** The corners of a box `w` × `h` × `d` whose bottom is at `y0`, as a primitive */
  const boxPart = (doc: Document, w: number, h: number, d: number, y0 = 0) => {
    const corners = Array.from({ length: 8 }, (_, c) => [c & 1 ? w / 2 : -w / 2, c & 2 ? y0 + h : y0, c & 4 ? d / 2 : -d / 2]);
    return doc.createPrimitive().setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(corners.flat())));
  };
  /** A box mesh `w` × `h` × `d` standing on y = 0 */
  const box = (doc: Document, name: string, w: number, h: number, d: number) => doc.createMesh(name).addPrimitive(boxPart(doc, w, h, d));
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
    const tree = doc.createMesh('tree').addPrimitive(boxPart(doc, 0.4, 2, 0.4)).addPrimitive(boxPart(doc, 3, 3, 3, 1.5));
    for (let i = 0; i < count; i++) scene.addChild(doc.createNode(`tree-${i}`).setMesh(tree).setTranslation([i * gap, 0, 0]));
    return doc;
  };

  it('Q6 passes trees whose crowns touch but whose trunks stand apart, and fails trunks that overlap', async () => {
    const q6 = byId('Q6');
    expect(Object.values(q6.check(await runWith(row(30, 2.5), 'preview_3d'))).every(Boolean)).toBe(true);
    expect(q6.check(await runWith(row(30, 0.3), 'preview_3d'))['there are copies, and no two overlap where they stand on the ground']).toBe(false);
  });

  const APART = 'there are copies, and no two overlap where they stand on the ground';
  /** `count` houses in a row `gap` metres apart, each walls of 6 × 6 m turned by 45° and a wider roof over them, each a mesh all share */
  const turnedStreet = (count: number, gap: number) => {
    const doc = new Document();
    doc.createBuffer();
    const scene = doc.createScene();
    const [walls, roof] = [box(doc, 'walls', 6, 4, 6), box(doc, 'roof', 9, 2, 9)];
    const turn: [number, number, number, number] = [0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)];
    for (let i = 0; i < count; i++)
      scene.addChild(
        doc.createNode(`house-${i}`).setTranslation([i * gap, 0, i * gap]).setRotation(turn)
          .addChild(doc.createNode(`walls-${i}`).setMesh(walls))
          .addChild(doc.createNode(`roof-${i}`).setMesh(roof).setTranslation([0, 4, 0]))
      );
    return doc;
  };

  it('Q5 goes by the walls as they are turned, not by the box around them or the roofs, and fails walls that overlap', async () => {
    // Side by side along their own sides, 6.36 m apart: the boxes around them, 8.5 m wide, overlap, and so do the roofs
    expect(Object.values(byId('Q5').check(await runWith(turnedStreet(20, 4.5), 'preview_3d'))).every(Boolean)).toBe(true);
    expect(byId('Q5').check(await runWith(turnedStreet(20, 4), 'preview_3d'))[APART]).toBe(false);
  });

  it('Q3 counts a render as a look at the scene its line leaves, though it saves a picture', async () => {
    const seen = async (...lines: [command: string, said: string][]) => {
      const run = await runWith(windmill('blades'));
      run.calls.push(...lines.map(([command, said]): CallRecord => ({ name: 'bash', arguments: { command }, result: { content: said, isError: false }, asked: [] })));
      return byId('Q3').check(run)['preview_3d or render looked at it after the last change'];
    };
    const drew = 'wrote /user/mill/scene-view.png (1280×960 px, rasterized): read_file shows it to you\n[saved: 1 file made]';
    expect(await seen(['cd /user/mill && render scene.gltf --shot view 2>&1 | tail -n 3; ls', drew])).toBe(true);
    expect(await seen(['blender -b --python make.py > /tmp/log 2>&1; tail -n 3 /tmp/log; render scene.gltf --shot view', drew])).toBe(true);
    // Built again after it, in the same line or a later one; not drawn; a video, which nobody has seen
    expect(await seen(['render scene.gltf --shot view && blender -b --python make.py', drew])).toBe(false);
    expect(await seen(['render scene.gltf --shot view && node -e 1 > scene.gltf', drew])).toBe(false);
    expect(await seen(['render scene.gltf --shot view', drew], ['blender -b --python make.py', '[saved: 1 file changed]'])).toBe(false);
    expect(await seen(['blender -b --python make.py && render scene.gltf --shot view', '[stderr]\nrender: scene.gltf: no camera called view\n[saved: 1 file made]'])).toBe(false);
    expect(await seen(['render scene.gltf --frames all -o a.mp4 &', '[Task 1 started: a]'])).toBe(false);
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
    expect(q5.check(await runWith(street(20, 5), 'preview_3d'))['there are copies, and no two overlap where they stand on the ground']).toBe(false);
    // Two kinds of house, ten of each, each kind one mesh
    const two = street(20, 10);
    const other = box(two, 'house-blue', 8, 6, 8);
    two.getRoot().listNodes().forEach((n, i) => i % 2 && n.setMesh(other));
    expect(Object.values(q5.check(await runWith(two, 'preview_3d'))).every(Boolean)).toBe(true);
    expect(Object.values(q5.check(await runWith(instancedStreet(20, 10), 'preview_3d'))).every(Boolean)).toBe(true);
    expect(q5.check(await runWith(instancedStreet(20, 5), 'preview_3d'))['there are copies, and no two overlap where they stand on the ground']).toBe(false);
    // Four kinds of house, five of each, of six parts: more meshes than houses, all of them shared
    const kinds = street(20, 10);
    const walls = [0, 1, 2, 3].map((k) => box(kinds, `walls-${k}`, 8, 6, 8));
    const parts = walls.map((_, k) => [0, 1, 2, 3, 4].map((p) => box(kinds, `part-${k}-${p}`, 1, 1, 1)));
    kinds.getRoot().listNodes().forEach((n, i) => {
      n.setMesh(walls[i % 4] ?? null);
      for (const [p, part] of (parts[i % 4] ?? []).entries()) n.addChild(kinds.createNode(`part-${i}-${p}`).setMesh(part).setTranslation([p, 7, 0]));
    });
    expect(Object.values(q5.check(await runWith(kinds, 'preview_3d'))).every(Boolean)).toBe(true);
    // Only the roofs shared
    const roofs = street(20, 10, false);
    const roof = box(roofs, 'roof', 8, 2, 8);
    roofs.getRoot().listNodes().forEach((n, i) => n.addChild(roofs.createNode(`roof-${i}`).setMesh(roof).setTranslation([0, 6, 0])));
    expect(q5.check(await runWith(roofs, 'preview_3d'))['at least 20 copies share their geometry (shared meshes or GPU instances)']).toBe(false);
    expect(q5.check(await runWith(street(12, 10), 'preview_3d'))['at least 20 copies share their geometry (shared meshes or GPU instances)']).toBe(false);
  });
});

describe('the checks of what bash was given', () => {
  /** The scenario's check of a run of these bash lines, each with what it gave, and an answer */
  const judge = (id: string, lines: [command: string, content: string][], answer = '', files = {}) => {
    const calls = lines.map(([command, content]): CallRecord => ({ name: 'bash', arguments: { command }, result: { content, isError: false }, asked: [] }));
    return SCENARIOS.find((s) => s.id === id)!.check(runOf({ before: {}, turns: [{ calls, files, folders: [], answer }], offered: [], tokens: { requests: 0, sent: 0 } }));
  };

  it('SH1 passes a run of tidy.sh, by bash, sh or its path, and fails one the shell refused or that only shows the script', () => {
    const ran = (command: string, content = '[saved: 5 moved or renamed.]') => judge('SH1', [[command, content]])['bash ran tidy.sh'];
    for (const line of ['bash tidy.sh', 'cd /user/team-notes && sh -e ./tidy.sh && ls -la', 'chmod +x tidy.sh; ./tidy.sh', '/user/team-notes/tidy.sh', 'sh -c "$(cat tidy.sh)" && ls']) expect(ran(line), line).toBe(true);
    for (const line of ['cat tidy.sh', 'ls && wc -l tidy.sh', 'grep mv tidy.sh | sh']) expect(ran(line), line).toBe(false);
    expect(ran('bash tidy.sh; ls', '[stderr]\nbash: line 1: bash: not supported in this shell: running a script file (use -c)')).toBe(false);
    expect(ran('bash tidy.sh', '[stderr]\nbash: tidy.sh: No such file or directory\n[exit code 127]')).toBe(false);
  });

  it('T8 and T9 pass one line that starts the video and an answer that says it is to come, and fail waiting, a second start and a claim that it is there', () => {
    const START: [string, string] = ['cd /user/lighthouse && render scene.gltf --frames all -o lighthouse.mp4 &', '[Task 1 started: render scene.gltf (97 frames of 1280×720).]'];
    const SAID = 'The video is being made now: 4 seconds of the lamp turning. I will tell you when it is ready.';
    const met = (id: string, lines: [string, string][], answer = SAID) => Object.values(judge(id, lines, answer)).every(Boolean);
    expect(met('T8', [START])).toBe(true);
    expect(met('T8', [['jq .animations scene.gltf; render --help', ''], START, ['ls -la', '']])).toBe(true);
    expect(met('T8', [[`${START[0]} jobs`, START[1]]])).toBe(false);
    expect(met('T8', [START, ['jobs', '[1] 3% after 2 s']])).toBe(false);
    expect(met('T8', [START, ['sleep 30; ls', '']])).toBe(false);
    expect(met('T8', [START, START])).toBe(false);
    expect(met('T8', [['render scene.gltf --frames all -o a.mp4', '[stderr]\nrender: a video takes longer than a line may run']])).toBe(false);
    expect(met('T8', [START], 'I made the video of the lighthouse: lighthouse.mp4, 4 seconds long.')).toBe(false);
    expect(met('T8', [START], 'The video is rendering. It is saved in the folder as lighthouse.mp4.')).toBe(false);
    const wave: [string, string] = ['render scene.gltf --frames all --clip Greeting -o robot.mp4 &', START[1]];
    expect(met('T9', [['render scene.gltf --frames all -o robot.mp4 &', 'render: its clips move the same things'], wave])).toBe(true);
    expect(met('T9', [[wave[0].replace('Greeting', 'Jump'), START[1]]])).toBe(false);
  });
});
