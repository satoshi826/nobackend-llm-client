import { describe, expect, it, vi } from 'vitest';
import { Document, WebIO } from '@gltf-transform/core';
import { KHRLightsPunctual } from '@gltf-transform/extensions';
import { BoxGeometry, DirectionalLight, Group, Mesh, MeshStandardMaterial, Object3D, PerspectiveCamera, Scene } from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { BUDGET, gltfTransform, inspectModel, type ModelFiles } from './gltf-engine';

/**
 * A small model as a fixture: a box `w`×`h`×`d` m (12 triangles) whose lowest point is at `y`, centred at x, z;
 * `copies` nodes draw it
 */
async function box({ w = 1, h = 0.75, d = 0.6, x = 0, y = 0, z = 0, copies = 1, tris = 12 } = {}): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const pos: number[] = [];
  for (const sx of [-1, 1]) for (const sy of [0, 1]) for (const sz of [-1, 1]) pos.push(x + (sx * w) / 2, y + sy * h, z + (sz * d) / 2);
  const idx: number[] = [];
  for (let i = 0; i < tris; i++) idx.push(0, 1 + (i % 7), 1 + ((i + 1) % 7));
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(idx)).setBuffer(buffer))
    .setMaterial(doc.createMaterial('wood').setBaseColorFactor([0.6, 0.4, 0.2, 1]));
  const mesh = doc.createMesh('table').addPrimitive(prim);
  const scene = doc.createScene('Scene');
  for (let i = 0; i < copies; i++) scene.addChild(doc.createNode(`table${i}`).setMesh(mesh));
  doc.getRoot().setDefaultScene(scene);
  return new WebIO().writeBinary(doc);
}

const filesOf = (all: Record<string, Uint8Array>): ModelFiles & { written: Record<string, Uint8Array> } => {
  const written: Record<string, Uint8Array> = {};
  return {
    written,
    read: async (p) => {
      const f = written[p] ?? all[p];
      if (!f) throw new Error('ENOENT');
      return f;
    },
    write: async (all) => void all.forEach((data, p) => (written[p] = data))
  };
};

async function cli(args: string[], files: ModelFiles) {
  let out = '';
  let err = '';
  const code = await gltfTransform(args, files, (p) => (p.startsWith('/') ? p : `/user/t/${p}`), async (s) => void (out += s), async (s) => void (err += s));
  return { code, out, err };
}

describe('gltf-transform inspect', () => {
  it('prints the tables of the real CLI with the bounds in meters, and no warnings for a model made to the convention', async () => {
    const r = await cli(['inspect', 'table.glb'], filesOf({ '/user/t/table.glb': await box() }));
    expect(r.code).toBe(0);
    for (const section of ['OVERVIEW', 'SCENES', 'MESHES', 'MATERIALS', 'TEXTURES', 'ANIMATIONS', 'BOUNDS (meters, +Y up)', 'WARNINGS']) expect(r.out).toContain(section);
    expect(r.out).toMatch(/\| 0 \| table \| TRIANGLES \| 1 \| 12 \| 8 \| u32 \| POSITION \| 1 \|/);
    expect(r.out).toContain('| (-0.5, 0, -0.3) | (0.5, 0.75, 0.3) | 1 m | 0.75 m | 0.6 m |');
    expect(r.out).toContain('| wood | 1 |');
    expect(r.out).toMatch(/WARNINGS\nNone \(checked/);
  });

  it('counts the triangles each node draws, and warns over the budget', async () => {
    const files = filesOf({ '/m.glb': await box({ copies: 3, tris: Math.ceil(BUDGET.triangles / 3) + 1 }) });
    const report = await inspectModel('/m.glb', files);
    expect(report.triangles).toBe(3 * (Math.ceil(BUDGET.triangles / 3) + 1));
    expect(report.warnings.join('\n')).toMatch(/triangles: over the budget of 100,000/);
  });

  it('warns of a scale that is not meters, a model below the ground or floating, and one far from the origin', async () => {
    const warn = async (o: Parameters<typeof box>[0]) => (await inspectModel('/m.glb', filesOf({ '/m.glb': await box(o) }))).warnings.join('\n');
    expect(await warn({ w: 120, h: 75, d: 60 })).toMatch(/120 m across\. A place or a large structure can be; if the real thing is smaller, its units are likely not meters/);
    expect(await warn({ w: 0.005, h: 0.004, d: 0.003 })).toMatch(/0.5 cm across\. If the real thing is larger, its units are likely not meters/);
    expect(await warn({ y: -0.375 })).toMatch(/0.375 m below the ground .*If it is lying on its side, turn it upright .* If it stands upright, .* --pivot below/);
    expect(await warn({ y: 2 })).toMatch(/floats 2 m above the ground/);
    expect(await warn({ x: 30 })).toMatch(/bottom centre is at \(30, 0, 0\), 30 m from the origin/);
    expect(await warn({ w: 1, h: 0.02, d: 1.8 })).toMatch(/lying on its back \(Z up\)/);
  });

  /** What the exporter reads its buffers with, which Node lacks */
  class Reader {
    result = '';
    onloadend = () => {};
    readAsDataURL(b: Blob) {
      void b.arrayBuffer().then((data) => {
        this.result = `data:application/octet-stream;base64,${Buffer.from(data).toString('base64')}`;
        this.onloadend();
      });
    }
  }
  /** A scene as three.js's exporter writes it */
  async function exported(...objects: Object3D[]) {
    vi.stubGlobal('FileReader', Reader);
    const json = await new GLTFExporter().parseAsync(new Scene().add(...objects), { onlyVisible: false }).finally(() => vi.unstubAllGlobals());
    return inspectModel('/user/t/s.gltf', filesOf({ '/user/t/s.gltf': new TextEncoder().encode(JSON.stringify(json)) }));
  }
  const named = <T extends Object3D>(o: T, name: string) => Object.assign(o, { name });
  const board = () => new Mesh(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new MeshStandardMaterial());
  /** What a scene holds with no mesh, on purpose: a camera, a light with what it shines at, a socket, a group with a mesh under it */
  const empties = () => {
    const sun = named(new DirectionalLight(), 'sun');
    sun.target.position.set(0, 0, -1);
    sun.add(sun.target);
    return [named(new PerspectiveCamera(), 'view'), sun, named(new Object3D(), 'socket'), named(new Group(), 'desk').add(named(board(), 'board'))];
  };

  it('names the nodes whose mesh the exporter dropped (materials in an array, no groups)', async () => {
    const screen = new BoxGeometry(1, 1, 0.1);
    screen.clearGroups();
    const lost = named(new Mesh(screen, [new MeshStandardMaterial(), new MeshStandardMaterial()]), 'tablet-screen');
    const r = await exported(lost, named(board(), 'board'), named(new PerspectiveCamera(), 'view'));
    expect(r.warnings).toEqual([expect.stringMatching(/^A node has no mesh, and the file holds geometry that nothing uses, .*: "tablet-screen"\. three\.js's GLTFExporter .* geometry\.addGroup/)]);
    // Alone, it is told beside the scene drawing nothing
    expect((await exported(lost)).warnings).toEqual([expect.stringMatching(/^A node has no mesh/), expect.stringMatching(/^The scene draws nothing/)]);
  });

  it('says nothing of nodes empty on purpose, nor of joints', async () => {
    expect((await exported(...empties())).warnings).toEqual([]);
    const doc = await new WebIO().readBinary(await box());
    const joint = doc.createNode('hand');
    doc.createSkin().addJoint(joint);
    doc.getRoot().listScenes()[0]?.addChild(joint).addChild(doc.createNode('lamp').setExtension('KHR_lights_punctual', doc.createExtension(KHRLightsPunctual).createLight()));
    // Vertices nothing uses, and no node that could have held them
    doc.createAccessor().setType('VEC3').setArray(new Float32Array(9)).setBuffer(doc.getRoot().listBuffers()[0] ?? null);
    const io = new WebIO().registerExtensions([KHRLightsPunctual]);
    expect((await inspectModel('/m.glb', filesOf({ '/m.glb': await io.writeBinary(doc) }))).warnings).toEqual([]);
  });

  it('names a mesh with no name of its own by its nodes', async () => {
    const files = filesOf({ '/m.glb': await box({ copies: 5 }) });
    const doc = await new WebIO().readBinary(await files.read('/m.glb'));
    doc.getRoot().listMeshes()[0]?.setName('');
    await files.write?.(new Map([['/m.glb', await new WebIO().writeBinary(doc)]]));
    expect((await cli(['inspect', '/m.glb'], files)).out).toContain('| 0 | (node) table0, table1, table2 and 2 more | TRIANGLES |');
  });

  it("gives the generator the file names, not glTF-Transform's, which its reader puts in", async () => {
    const gltf = JSON.stringify({ asset: { version: '2.0', generator: 'Blender 4.2' }, scenes: [{ nodes: [] }] });
    expect((await inspectModel('/user/t/a.gltf', filesOf({ '/user/t/a.gltf': new TextEncoder().encode(gltf) }))).generator).toBe('Blender 4.2');
    expect((await inspectModel('/user/t/b.glb', filesOf({ '/user/t/b.glb': await box() }))).generator).toMatch(/^glTF-Transform/);
  });

  it('says what is wrong with a file that is not a model, or one that names a missing resource', async () => {
    expect((await cli(['inspect', 'a.glb'], filesOf({ '/user/t/a.glb': new TextEncoder().encode('not a model') }))).err).toMatch(/is not a glTF model/);
    const gltf = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'missing.bin', byteLength: 12 }] });
    expect((await cli(['inspect', 'a.gltf'], filesOf({ '/user/t/a.gltf': new TextEncoder().encode(gltf) }))).err).toMatch(/missing\.bin: no such file/);
    expect((await cli(['inspect', 'none.glb'], filesOf({}))).err).toMatch(/no such file/);
  });

  it('tells which commands exist for one it has not', async () => {
    const r = await cli(['optimize', 'a.glb', 'b.glb'], filesOf({}));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/unknown command 'optimize': here gltf-transform has inspect, center, copy/);
    expect((await cli(['--help'], filesOf({}))).out).toMatch(/inspect <input>/);
  });
});

describe('gltf-transform center and copy', () => {
  it('puts the origin at the bottom centre with --pivot below, and copies a .glb to a .gltf with its .bin', async () => {
    const files = filesOf({ '/user/t/m.glb': await box({ x: 3, y: 1, z: -2 }) });
    const r = await cli(['center', 'm.glb', 'c.glb', '--pivot', 'below'], files);
    expect(r).toMatchObject({ code: 0, out: 'center: moved by (-3, -1, 2) (pivot below)\n' });
    expect((await inspectModel('/user/t/c.glb', files)).warnings).toEqual([]);
    expect((await cli(['copy', 'c.glb', 'c.gltf'], files)).code).toBe(0);
    expect(Object.keys(files.written).sort()).toEqual(['/user/t/c.bin', '/user/t/c.glb', '/user/t/c.gltf']);
    expect((await inspectModel('/user/t/c.gltf', files)).triangles).toBe(12);
  });
});
