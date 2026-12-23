// @vitest-environment node
import { Document, NodeIO } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';
import { previewLook } from '../scene/preview-look';
import { EMPTY_SCENE } from '../scene/model';
import { FINAL_SKY_WIDTH } from '../scene/sky';
import { sceneLight } from './view-3d.on-use';

/** A scene of one triangle as a .glb, with `extras` on its scene */
async function scene(extras: Record<string, unknown>): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const position = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer);
  const mesh = doc.createMesh('tri').addPrimitive(doc.createPrimitive().setAttribute('POSITION', position));
  doc.getRoot().setDefaultScene(doc.createScene().addChild(doc.createNode('tri').setMesh(mesh)).setExtras(extras));
  return new NodeIO().writeBinary(doc);
}
const shot = async (extras: Record<string, unknown>) => sceneLight({ path: 'scene.glb', files: { 'scene.glb': await scene(extras) } });

describe("render's light and how far its path tracer goes", () => {
  it("is the scene editor's preview's: a new scene's when the scene sets nothing, with the default sun added", async () => {
    const plain = await shot({});
    expect(plain.options.look).toEqual(previewLook(EMPTY_SCENE));
    // The day's sky is shown half a stop up with its sun high, a stop up with it low; an exposure the scene sets stays
    expect(plain.options.look).toMatchObject({ exposure: 2 ** 0.5 });
    const low = { azimuth: 0, elevation: 5, angularDiameter: 0.53, intensity: 3, color: [1, 1, 1] };
    expect((await shot({ sun: low })).options.look).toMatchObject({ exposure: 2 });
    expect((await shot({ sun: low, render: { exposure: 0 } })).options.look).toMatchObject({ exposure: 1 });
    expect(plain.options.sky).toEqual({ file: 'sky', width: FINAL_SKY_WIDTH, height: FINAL_SKY_WIDTH / 2, half: false });
    expect(plain.files['sky']?.size).toBe(FINAL_SKY_WIDTH * (FINAL_SKY_WIDTH / 2) * 4 * 4);
    expect(plain.options).toMatchObject({ samples: EMPTY_SCENE.render.samples, bounces: EMPTY_SCENE.render.bounces, sunAngle: (EMPTY_SCENE.sun.angularDiameter * Math.PI) / 180 });
  });

  it("follows the scene's settings: its environment, background, exposure, tone mapping, and a sun it turned off", async () => {
    const set = await shot({
      environment: { type: 'studio', intensity: 2 },
      background: { type: 'color', color: [0.1, 0.2, 0.3] },
      render: { exposure: -1, toneMapping: 'agx', samples: 64, bounces: 6 },
      sun: { azimuth: 0, elevation: 45, angularDiameter: 0.53, intensity: 3, color: [1, 1, 1] }
    });
    expect(set.options.look).toMatchObject({ toneMapping: 'agx', exposure: 0.5, background: { color: [0.1, 0.2, 0.3] }, sun: null });
    expect(set.options).toMatchObject({ samples: 64, bounces: 6 });
    expect(set.options).not.toEqual((await shot({})).options);
  });

  it('has the HDR picture given with the scene as its environment, and no sun beside it', async () => {
    const files = { 'scene.glb': await scene({ environment: { type: 'image', image: 'room.hdr', intensity: 2, rotation: 90 } }) };
    const environment = { width: 2, height: 1, data: new Uint16Array(8).fill(0x3c00) };
    const lit = await sceneLight({ path: 'scene.glb', files, environment }, true);
    expect(lit.options).toMatchObject({ sky: { file: 'sky', width: 2, height: 1, half: true }, look: { environmentIntensity: 2, environmentRotation: Math.PI / 2, sun: null } });
    expect(lit.files.sky?.size).toBe(16);
    expect(JSON.parse((await lit.files['scene-state.json']?.text()) ?? '')).toMatchObject({ picture: true });
    expect((await sceneLight({ path: 'scene.glb', files })).options).not.toHaveProperty('sky');
  });
});
