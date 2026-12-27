import { describe, expect, it } from 'vitest';
import { cameraRay } from './cpu/render.ts';
import { ENVIRONMENT, ENVIRONMENT_HEADER } from './environment.ts';
import { BACKDROP, HEADER, MATERIAL } from './layout.ts';
import { FEATURE_BACKGROUND, FEATURE_COAT_NORMAL, FEATURE_SKY_TURN, prepareScene, readTables } from './prepare.ts';
import { cameraBasis, type Camera, type Material, type RenderOptions, type Rotation, type Scene } from './scene.ts';
import { cornell } from './test-scenes.ts';
import { add, dot, scale, sub, type Vec3 } from './vec.ts';

const options: RenderOptions = { width: 8, height: 6, samples: 1, maxBounces: 4, rrStart: 4, seed: 1, frame: 0 };
const QUARTER: Rotation = [0, 0, 1, 0, 1, 0, -1, 0, 0];
const sky = { width: 4, height: 2, data: new Float32Array(4 * 2 * 3).fill(1) };

describe('the lens', () => {
  it('keeps a pixel\'s rays together on the plane at the focus distance, and starts them across the disc', () => {
    const camera: Camera = { position: [0, 1, 5], target: [0, 1, 0], up: [0, 1, 0], fovY: 40, lensRadius: 0.2, focusDistance: 3 };
    const basis = cameraBasis(camera, options.width, options.height);
    const forward = basis.forward;
    const meets: Vec3[] = [];
    for (let sample = 0; sample < 16; sample++) {
      const ray = cameraRay(basis, options, 13, 99, sample);
      expect(dot(sub(ray.origin, camera.position), forward)).toBeCloseTo(0, 6);
      expect(Math.hypot(...sub(ray.origin, camera.position))).toBeLessThanOrEqual(0.2 + 1e-9);
      meets.push(add(ray.origin, scale(ray.direction, (3 - dot(sub(ray.origin, camera.position), forward)) / dot(ray.direction, forward))));
    }
    // The pinhole's ray of the same sample meets the plane where the lens's rays do, to within the pixel's spread
    const pinhole = cameraRay(cameraBasis({ ...camera, lensRadius: undefined }, options.width, options.height), options, 13, 99, 0);
    const spread = (2 * 3 * Math.tan((40 * Math.PI) / 360)) / options.height;
    for (const point of meets) expect(Math.hypot(...sub(point, add(pinhole.origin, scale(pinhole.direction, 3 / dot(pinhole.direction, forward)))))).toBeLessThan(spread * 1.5);
  });
});

describe('what camera rays see and how the skies are turned', () => {
  const base = cornell().scene;

  it('costs a scene without them nothing: no feature and no record', () => {
    const prepared = prepareScene({ ...base, environmentMap: sky, environmentRotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
    expect(prepared.features & (FEATURE_BACKGROUND | FEATURE_SKY_TURN)).toBe(0);
    expect(new Uint32Array(prepared.tables)[17]).toBe(0);
  });

  it('writes the turns as their transposes, the colour and the picture', () => {
    const scene: Scene = { ...base, environmentMap: sky, environmentRotation: QUARTER, background: [0.5, 0.25, 2], backgroundMap: sky, backgroundRotation: QUARTER };
    const prepared = prepareScene(scene);
    expect(prepared.features & (FEATURE_BACKGROUND | FEATURE_SKY_TURN)).toBe(FEATURE_BACKGROUND | FEATURE_SKY_TURN);
    const words = new Uint32Array(prepared.tables);
    const floats = new Float32Array(prepared.tables);
    const at = words[HEADER.backdrop] ?? 0;
    expect(at % 4).toBe(0);
    const rows = Array.from(floats.subarray(at + BACKDROP.skyTurn[0], at + BACKDROP.skyTurn[0] + 12));
    expect(rows).toEqual([0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0]);
    expect(Array.from(floats.subarray(at + BACKDROP.backgroundTurn[0], at + BACKDROP.backgroundTurn[0] + 12))).toEqual(rows);
    expect(Array.from(floats.subarray(at + BACKDROP.color, at + BACKDROP.color + 3))).toEqual([0.5, 0.25, 2]);
    // The picture is the last of the tables, after all that a thing's moving changes
    const picture = words[at + BACKDROP.picture] ?? 0;
    expect(picture).toBeGreaterThan(prepared.head / 4);
    expect([words[picture + ENVIRONMENT.width], words[picture + ENVIRONMENT.height]]).toEqual([4, 2]);
    expect(prepared.tables.byteLength).toBe((picture + ENVIRONMENT_HEADER + 8) * 4);
  });

  it('has no picture where the background is a colour alone, also after triangles with colours of their own', () => {
    const [first, ...rest] = base.meshes;
    if (!first) throw new Error('no mesh');
    const coloured = { ...first, colors: new Float32Array((first.positions.length / 3) * 4).fill(1) };
    const prepared = prepareScene({ ...base, meshes: [coloured, ...rest], background: [0.5, 0.25, 2] });
    const words = new Uint32Array(prepared.tables);
    expect(words[HEADER.extras]).toBeGreaterThan(0);
    expect(words[(words[HEADER.backdrop] ?? 0) + BACKDROP.picture]).toBe(0);
  });
});

describe('the clear coat\'s normal', () => {
  const base = cornell().scene;
  const texture = { width: 1, height: 1, data: new Uint8Array([128, 128, 255, 255]) };
  const coated = (more: Partial<Material>): Scene => ({ ...base, textures: [texture], materials: base.materials.map((m, i) => (i === 0 ? { ...m, clearcoat: 1, ...more } : m)) });

  it('is its own where the coat has a normal texture or the surface one, with the texture and scale in the record', () => {
    expect(prepareScene(coated({})).features & FEATURE_COAT_NORMAL).toBe(0);
    expect(prepareScene(coated({ normalTexture: 0 })).features & FEATURE_COAT_NORMAL).toBe(FEATURE_COAT_NORMAL);
    const prepared = prepareScene(coated({ clearcoatNormalTexture: 0, clearcoatNormalScale: 0.5 }));
    expect(prepared.features & FEATURE_COAT_NORMAL).toBe(FEATURE_COAT_NORMAL);
    const b = readTables(prepared.tables).materials;
    expect(new Uint32Array(prepared.tables)[b + MATERIAL.clearcoatNormalTexture]).toBe(1);
    expect(new Float32Array(prepared.tables)[b + MATERIAL.clearcoatNormalScale]).toBe(0.5);
    expect(() => prepareScene(coated({ clearcoatNormalTexture: 3 }))).toThrow(/texture/);
  });
});
