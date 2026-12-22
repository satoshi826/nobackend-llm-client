import { describe, expect, it } from 'vitest';
import { renderCpu, type Strategy } from './render.ts';
import { Tracer } from './trace.ts';
import { FEATURE_UV_TRANSFORM, FEATURE_SPECULAR, prepareScene, readTables } from '../prepare.ts';
import type { Scene, Wrap } from '../scene.ts';
import { cornell, furnace, furnaceAll, materials, mean, OPTIONS, SEED } from '../test-scenes.ts';
import { sampleTexture } from '../texture.ts';
import { at } from '../vec.ts';

describe('the reference renderer', () => {
  it('cannot tell a white sphere from the white sky around it', () => {
    const { scene, camera } = furnace('diffuse', 64, 32);
    // Shaded flat or with the sphere's own normals, every path leaves the sphere for the sky: each sample is 1
    const flat: Scene = { ...scene, meshes: scene.meshes.map((mesh) => ({ positions: mesh.positions })) };
    for (const each of [flat, scene]) {
      const { pixels, dropped } = renderCpu(prepareScene(each), camera, OPTIONS);
      expect(dropped).toBe(0);
      for (let i = 0; i < pixels.length; i++) expect(at(pixels, i)).toBeCloseTo(1, 6);
    }
    // As Mitsuba draws it, a direction chosen about the sphere's own normal that points below the triangle ends the
    // path, and that light is lost: a little, and never a gain
    const lossy = mean(renderCpu(prepareScene(scene), camera, { ...OPTIONS, surface: 'mitsuba' }).pixels);
    expect(lossy).toBeGreaterThan(0.995);
    expect(lossy).toBeLessThan(1);
  });

  it('loses no light and gains none: white spheres of every kind and a floor with a tilted normal are the white sky', () => {
    const { scene, camera } = furnaceAll(48, 24);
    // The two glass spheres made opaque, the layer plain and no clear coat: the reference draws none of these
    scene.materials = scene.materials.map((material) => ({ ...material, transmission: 0, specularColor: undefined, ior: undefined, clearcoat: undefined, sheenColor: undefined }));
    const options = { ...OPTIONS, width: 32, height: 32, samples: 64 };
    const kept = renderCpu(prepareScene(scene), camera, options).pixels;
    expect(Math.abs(mean(kept) - 1)).toBeLessThan(0.003);
    // Each sphere and the floor, as blocks of 8×8 pixels: none darker or brighter than noise allows
    for (let block = 0; block < 16; block++) {
      let sum = 0;
      for (let p = 0; p < 64; p++) sum += at(kept, (((block >> 2) * 8 + (p >> 3)) * 32 + (block & 3) * 8 + (p & 7)) * 4);
      expect(Math.abs(sum / 64 - 1), `block ${block}`).toBeLessThan(0.02);
    }
    // As Mitsuba draws surfaces, light is lost
    expect(mean(renderCpu(prepareScene(scene), camera, { ...options, surface: 'mitsuba' }).pixels)).toBeLessThan(0.99);
  });

  it.each([
    ['the Cornell box', cornell],
    ['the box with textures, a shiny layer and a textured light', materials]
  ])('gathers the same light whichever way it looks for the lights: %s', (_, make) => {
    const { scene, camera } = make();
    const prepared = prepareScene(scene);
    // Eight renders with different seeds for each way: their spread says how far two ways may differ by chance
    const of = (strategy: Strategy): { mean: number; error: number } => {
      const means = Array.from({ length: 8 }, (_, seed) => mean(renderCpu(prepared, camera, { ...OPTIONS, width: 16, height: 16, samples: 6, seed: seed + SEED }, strategy).pixels));
      const m = means.reduce((a, b) => a + b) / means.length;
      return { mean: m, error: Math.sqrt(means.reduce((a, b) => a + (b - m) ** 2, 0) / (means.length - 1) / means.length) };
    };
    const mis = of('mis');
    expect(mis.mean).toBeGreaterThan(0.1);
    for (const strategy of ['light', 'bsdf'] as const) {
      const other = of(strategy);
      expect(Math.abs(other.mean - mis.mean) / Math.hypot(other.error, mis.error), strategy).toBeLessThan(4);
    }
  });

  it('gives a pixel the same value whether it is rendered alone or with the rest', () => {
    const { scene, camera } = cornell();
    const prepared = prepareScene(scene);
    const options = { ...OPTIONS, samples: 2 };
    const whole = renderCpu(prepared, camera, options).pixels;
    const part = renderCpu(prepared, camera, options, 'mis', 100, 140).pixels;
    expect(Array.from(part)).toEqual(Array.from(whole.subarray(400, 560)));
    expect(Array.from(renderCpu(prepared, camera, { ...options, seed: 2 }).pixels)).not.toEqual(Array.from(whole));
  });

  it('renders an instance that is moved as the same mesh made in that place', () => {
    const { scene, camera } = cornell();
    const moved: Scene = {
      ...scene,
      meshes: scene.meshes.map((mesh) => ({ positions: mesh.positions.map((x, i) => (i % 3 === 0 ? x - 5 : i % 3 === 2 ? x * 2 : x)) })),
      instances: scene.instances.map((instance) => ({ ...instance, transform: new Float32Array([1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 0.5, 0]) }))
    };
    const options = { ...OPTIONS, samples: 4 };
    const a = mean(renderCpu(prepareScene(scene), camera, options).pixels);
    const b = mean(renderCpu(prepareScene(moved), camera, options).pixels);
    expect(Math.abs(a - b) / a).toBeLessThan(0.01);
  });
});

describe('textures', () => {
  /** A square before the origin (z = -1, x and y in 0..1, u = x, v = 1 - y) carrying a 2×2 texture */
  const square = (wrap: Wrap, alphaCutoff?: number): Scene => ({
    meshes: [{ positions: new Float32Array([0, 0, -1, 1, 0, -1, 1, 1, -1, 0, 0, -1, 1, 1, -1, 0, 1, -1]), uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0]) }],
    materials: [{ baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0], baseColorTexture: 0, alphaCutoff }],
    instances: [{ mesh: 0, material: 0 }],
    // Top row: black, white. Bottom row: sRGB 188 (half as bright as white), white with alpha 0.
    textures: [{ width: 2, height: 2, data: new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255, 188, 188, 188, 255, 255, 255, 255, 0]), wrapU: wrap, wrapV: wrap }],
    environment: [0, 0, 0]
  });

  it("gives a pixel's own colour at its middle, decoded from sRGB, and weighs the four around a point", () => {
    const prepared = prepareScene(square('clamp'));
    const tables = readTables(prepared.tables);
    expect(sampleTexture(prepared, tables, 0, 0.25, 0.25)).toEqual([0, 0, 0, 1]);
    expect(sampleTexture(prepared, tables, 0, 0.75, 0.25)).toEqual([1, 1, 1, 1]);
    expect(sampleTexture(prepared, tables, 0, 0.25, 0.75)[0]).toBeCloseTo(0.5, 2);
    // Half-way between black and white the light is halved, not the byte
    expect(sampleTexture(prepared, tables, 0, 0.5, 0.25)[0]).toBeCloseTo(0.5, 6);
    expect(sampleTexture(prepared, tables, 0, 0.75, 0.5)[3]).toBeCloseTo(0.5, 6);
  });

  it('is read where its transform puts a point', () => {
    // u and v swapped, then moved half a pixel's width along u
    const scene = square('clamp');
    scene.textures = scene.textures?.map((texture) => ({ ...texture, transform: [0, 1, 0.5, 1, 0, 0] as const }));
    const prepared = prepareScene(scene);
    expect(prepared.features & FEATURE_UV_TRANSFORM).toBe(FEATURE_UV_TRANSFORM);
    expect(prepareScene(square('clamp')).features & FEATURE_UV_TRANSFORM).toBe(0);
    // (0.25, 0.25) is read at (0.75, 0.25): white
    expect(sampleTexture(prepared, readTables(prepared.tables), 0, 0.25, 0.25)).toEqual([1, 1, 1, 1]);
  });

  it('goes on outside 0..1 as the texture says', () => {
    const red = (wrap: Wrap, u: number): number => {
      const prepared = prepareScene(square(wrap));
      return at(sampleTexture(prepared, readTables(prepared.tables), 0, u, 0.25), 0);
    };
    // u = 1.25: the first pixel again when repeated, the last when clamped or mirrored
    expect(red('repeat', 1.25)).toBe(0);
    expect(red('clamp', 1.25)).toBe(1);
    expect(red('mirror', 1.25)).toBe(1);
    expect(red('mirror', 1.75)).toBe(0);
    expect(red('repeat', -0.25)).toBe(1);
  });

  /** The square lit by a small light at (lightX, lightY, 1) that faces it, seen from before it; `material` and `texture` change its surface */
  const lit = (lightX: number, lightY: number, material: Partial<Scene['materials'][number]>, texture?: number[]): number => {
    const light = [lightX - 0.5, lightY - 0.5, 1, lightX - 0.5, lightY + 0.5, 1, lightX + 0.5, lightY + 0.5, 1, lightX - 0.5, lightY - 0.5, 1, lightX + 0.5, lightY + 0.5, 1, lightX + 0.5, lightY - 0.5, 1];
    const scene: Scene = {
      ...square('clamp'),
      materials: [
        { baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0], specular: 0, ...material },
        { baseColor: [0, 0, 0], metallic: 0, roughness: 1, emission: [50, 50, 50], specular: 0 }
      ],
      textures: texture ? [{ width: 1, height: 1, data: new Uint8Array(texture) }] : []
    };
    scene.meshes.push({ positions: new Float32Array(light) });
    scene.instances.push({ mesh: 1, material: 1 });
    return mean(renderCpu(prepareScene(scene), { position: [0.5, 0.5, 0.9], target: [0.5, 0.5, -1], up: [0, 1, 0], fovY: 30 }, { ...OPTIONS, width: 8, height: 8, samples: 64 }).pixels);
  };

  it("bends the normal along u for the normal texture's x and up the image for its y", () => {
    // x = 0.6: the surface leans towards +u, which is +x here, so the light on that side lights it more
    const leanU = { normalTexture: 0 };
    const towardsU = [204, 128, 230, 255];
    expect(lit(3, 0.5, leanU, towardsU)).toBeGreaterThan(2 * lit(-2, 0.5, leanU, towardsU));
    // y = 0.6: towards the top of the image, where v is 0, which is +y here
    const up = [128, 204, 230, 255];
    expect(lit(0.5, 3, leanU, up)).toBeGreaterThan(2 * lit(0.5, -2, leanU, up));
    // A scale of -1 leans it the other way
    expect(lit(-2, 0.5, { normalTexture: 0, normalScale: -1 }, towardsU)).toBeGreaterThan(2 * lit(3, 0.5, { normalTexture: 0, normalScale: -1 }, towardsU));
    // Without the texture the two sides are alike
    expect(lit(3, 0.5, {})).toBeCloseTo(lit(-2, 0.5, {}), 1);
  });

  it('changes nothing where a texture of numbers is 1, and scales where it is less', () => {
    const shiny = { metallic: 0.5, roughness: 0.5 };
    expect(lit(3, 0.5, { ...shiny, metallicRoughnessTexture: 0 }, [0, 255, 255, 255])).toBe(lit(3, 0.5, shiny));
    // Green 0 and blue 0: as smooth as a surface gets and no metal, which is another surface
    expect(lit(3, 0.5, { ...shiny, metallicRoughnessTexture: 0 }, [0, 0, 0, 255])).not.toBe(lit(3, 0.5, shiny));
    expect(lit(3, 0.5, { ...shiny, metallicRoughnessTexture: 0 }, [0, 0, 0, 255])).toBe(lit(3, 0.5, { metallic: 0, roughness: 0 }));
  });

  it('builds the shader for the layer of what is not metal where a texture can make a metal less of one', () => {
    const layer = (material: Partial<Scene['materials'][number]>): number =>
      prepareScene({ ...square('clamp'), materials: [{ baseColor: [1, 1, 1], metallic: 1, roughness: 0.5, emission: [0, 0, 0], ...material }] }).features & FEATURE_SPECULAR;
    expect(layer({})).toBe(0);
    expect(layer({ metallicRoughnessTexture: 0 })).toBe(FEATURE_SPECULAR);
    expect(layer({ metallicTexture: 0 })).toBe(FEATURE_SPECULAR);
  });

  it('is refused by the reference renderer where it is one the reference does not read', () => {
    expect(() => lit(3, 0.5, { roughnessTexture: 0 }, [0, 0, 0, 255])).toThrow(/does not draw textures of the layers/);
    expect(() => lit(3, 0.5, { metallic: 1, metallicTexture: 0 }, [0, 0, 0, 255])).toThrow(/does not draw textures of the layers/);
  });

  it('emits the emission times its texture, and finds such a light both ways', () => {
    /** The square as the only light, lighting a floor under it, with the camera looking at the floor */
    const glow = (strategy: Strategy, texture?: number[]): number => {
      const scene: Scene = {
        ...square('clamp'),
        materials: [
          { baseColor: [0, 0, 0], metallic: 0, roughness: 1, emission: [4, 4, 4], specular: 0, emissiveTexture: texture ? 0 : undefined },
          { baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0], specular: 0 }
        ],
        textures: texture ? [{ width: 2, height: 1, data: new Uint8Array(texture) }] : []
      };
      scene.meshes.push({ positions: new Float32Array([-2, -0.5, 2, 3, -0.5, 2, 3, -0.5, -1, -2, -0.5, 2, 3, -0.5, -1, -2, -0.5, -1]) });
      scene.instances.push({ mesh: 1, material: 1 });
      return mean(renderCpu(prepareScene(scene), { position: [0.5, 1.5, 3], target: [0.5, -0.5, 0], up: [0, 1, 0], fovY: 30 }, { ...OPTIONS, width: 12, height: 12, samples: 256 }, strategy).pixels);
    };
    const white = [255, 255, 255, 255, 255, 255, 255, 255];
    expect(glow('mis', white)).toBe(glow('mis'));
    // Half of it black: about half the light, whichever way the light is found
    const half = [255, 255, 255, 255, 0, 0, 0, 255];
    expect(glow('mis', half) / glow('mis')).toBeGreaterThan(0.35);
    expect(glow('mis', half) / glow('mis')).toBeLessThan(0.65);
    expect(glow('light', half) / glow('mis', half)).toBeCloseTo(1, 1);
    expect(glow('bsdf', half) / glow('mis', half)).toBeCloseTo(1, 1);
  });

  it('lets a ray through where alpha is below the cutoff, and only there', () => {
    const NO = 0xffffffff;
    const hits = (scene: Scene, x: number, y: number): boolean => new Tracer(prepareScene(scene)).closest([x, y, 0], [0, 0, -1], Infinity, NO, NO) !== null;
    // The pixel with alpha 0 is the bottom right one: v > 0.5, so y < 0.5
    expect(hits(square('clamp', 0.5), 0.9, 0.1)).toBe(false);
    expect(hits(square('clamp', 0.5), 0.1, 0.1)).toBe(true);
    expect(hits(square('clamp', 0.5), 0.9, 0.9)).toBe(true);
    expect(hits(square('clamp'), 0.9, 0.1)).toBe(true);
    expect(new Tracer(prepareScene(square('clamp', 0.5))).occluded([0.9, 0.1, 0], [0, 0, -1], 10, NO, NO)).toBe(false);
  });
});
