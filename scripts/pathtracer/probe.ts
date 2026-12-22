// Runs the shader's functions one by one on the GPU and compares each with the TypeScript function it copies, on the
// same inputs: when an image differs, this says which function does. Runs in the browser (trial/src/runner.js).
import { albedoAt, albedoTable, glassAt, glassTable, sheenAlbedoAt } from '../../src/lib/pathtracer/albedo.ts';
import { evalBsdf, layerF0, sampleBsdf, thinAlpha } from '../../src/lib/pathtracer/cpu/bsdf.ts';
import { cameraRay, renderCpu } from '../../src/lib/pathtracer/cpu/render.ts';
import { NONE, Tracer } from '../../src/lib/pathtracer/cpu/trace.ts';
import { Renderer } from '../../src/lib/pathtracer/gpu/renderer.ts';
import { uploadTextures } from '../../src/lib/pathtracer/gpu/scene.ts';
import { FUNCTIONS } from '../../src/lib/pathtracer/gpu/wgsl/index.ts';
import { COMPARING, PARAMS, PARAMS_BYTES } from '../../src/lib/pathtracer/gpu/wgsl/storage.ts';
import { environmentPdf, environmentRadiance, sampleEnvironment } from '../../src/lib/pathtracer/environment.ts';
import { HEADER, LIGHT_WORDS, put } from '../../src/lib/pathtracer/layout.ts';
import { ALL_FEATURES, FEATURE_ENVIRONMENT, FEATURE_PUNCTUAL, FEATURE_TRANSMISSION, prepareScene, readTables, type PreparedScene } from '../../src/lib/pathtracer/prepare.ts';
import { filmF0 } from '../../src/lib/pathtracer/iridescence.ts';
import { punctualAt } from '../../src/lib/pathtracer/punctual.ts';
import { independent, pixelKey, sobol } from '../../src/lib/pathtracer/rng.ts';
import { cameraBasis, type PunctualLight, type RenderOptions } from '../../src/lib/pathtracer/scene.ts';
import { skyMap } from '../../src/lib/pathtracer/test-scenes.ts';
import { testScene } from './scenes.ts';

const PROBES = /* wgsl */ `
@group(0) @binding(8) var<storage, read> input: array<vec4f>;
@group(0) @binding(9) var<storage, read_write> output: array<vec4f>;

@compute @workgroup_size(64)
fn probeRandom(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&output)) { return; }
  let a = bitcast<vec4u>(input[id.x * 2u]);
  let b = bitcast<vec4u>(input[id.x * 2u + 1u]);
  let key = pixelKey(a.x, a.y, a.z);
  output[id.x] = bitcast<vec4f>(vec4u(key, u32(independent(key, a.w, b.x) * 16777216.0), u32(sobol(key, a.w, b.x) * 16777216.0), 0u));
}

@compute @workgroup_size(64)
fn probeBsdf(@builtin(global_invocation_id) id: vec3u) {
  if (id.x * 2u >= arrayLength(&output)) { return; }
  let a = input[id.x * 8u];
  let b = input[id.x * 8u + 1u];
  let wo = input[id.x * 8u + 2u];
  let wi = input[id.x * 8u + 3u];
  // transmission, eta, whether a thin wall
  let g = input[id.x * 8u + 4u];
  // What the layer reflects head-on
  let f0 = input[id.x * 8u + 5u].xyz;
  let albedo = entriesAt(wo.z, sqrt(b.x)).xyw;
  let through = select(glassAt(wo.z, sqrt(b.x), max(g.y, 1.0 / g.y), g.y < 1.0), albedoAt(wo.z, sqrt(thinAlpha(b.x, g.y))).x, g.z != 0.0);
  // The clear coat: its strength and its facets' alpha
  let coat = vec2f(g.w, input[id.x * 8u + 5u].w);
  let coated = albedoAt(wo.z, sqrt(coat.y));
  // The sheen: its colour and roughness
  let sheen = input[id.x * 8u + 6u];
  let surface = Surface(a.xyz, a.w, b.x, wi.w, f0, albedo.x, albedo.y, g.x, g.y, g.z != 0.0, through, coat.x, coat.y, coated.x, coated.y, vec3f(0.0, 0.0, 1.0), sheen, entriesAt(wo.z, max(sheen.w, 0.07)).z, input[id.x * 8u + 7u].xyz, vec4f(0.0), input[id.x * 8u + 7u].w, albedo.z, a.xyz, vec3f(0.0));
  let e = evalBsdf(surface, wo.xyz, wi.xyz);
  output[id.x * 2u] = vec4f(e.value, e.pdf);
  output[id.x * 2u + 1u] = vec4f(sampleBsdf(surface, wo.xyz, b.z, b.w, wo.w), 0.0);
}

@compute @workgroup_size(64)
fn probeSky(@builtin(global_invocation_id) id: vec3u) {
  if (id.x * 2u >= arrayLength(&output)) { return; }
  // Two random numbers, and a direction of its own
  let a = input[id.x * 2u];
  let d = input[id.x * 2u + 1u].xyz;
  let sky = tableWord(${HEADER.sky}u);
  output[id.x * 2u] = skySample(sky, a.x, a.y);
  output[id.x * 2u + 1u] = vec4f(skyRadiance(sky, d), skyPdf(sky, d));
}

@compute @workgroup_size(64)
fn probeFilm(@builtin(global_invocation_id) id: vec3u) {
  if (id.x * 2u >= arrayLength(&output)) { return; }
  // The cosine, the film's index and thickness; what the surface reflects head-on without it
  let a = input[id.x * 2u];
  output[id.x * 2u] = vec4f(filmF0(a.x, input[id.x * 2u + 1u].xyz, a.y, a.z), 0.0);
  output[id.x * 2u + 1u] = vec4f(0.0);
}

@compute @workgroup_size(64)
fn probePunctual(@builtin(global_invocation_id) id: vec3u) {
  if (id.x * 2u >= arrayLength(&output)) { return; }
  // A point, and where the light's record starts (in vec4s)
  let a = input[id.x];
  let light = punctualAt(u32(a.w), a.xyz);
  output[id.x * 2u] = vec4f(light.wi, light.dist);
  output[id.x * 2u + 1u] = vec4f(light.irradiance, 0.0);
}

@compute @workgroup_size(64)
fn probePrimary(@builtin(global_invocation_id) id: vec3u) {
  if (id.x * 2u >= arrayLength(&output)) { return; }
  let d = cameraRay(id.x, pixelKey(params.seed, params.frame, id.x), 0u).direction;
  let hit = closest(params.camPos, d, INF, NONE, NONE);
  output[id.x * 2u] = vec4f(d, hit.t);
  output[id.x * 2u + 1u] = bitcast<vec4f>(vec4u(hit.instance, hit.triangle, 0u, 0u));
}

@compute @workgroup_size(64)
fn probeEdges(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&output)) { return; }
  let hit = closest(input[id.x * 2u].xyz, input[id.x * 2u + 1u].xyz, INF, NONE, NONE);
  output[id.x] = bitcast<vec4f>(vec4u(hit.instance, hit.triangle, 0u, 0u));
}
`;

const STORAGE = 0x80;
const COPY = 0x4 | 0x8;

export interface ProbeReport {
  /** Random numbers and pixel keys that differ from TypeScript's, of `cases` (must be 0) */
  random: { cases: number; different: number };
  /** The largest difference of the BSDF's value and density, relative to the larger of the value and 1e-3, and of the sampled direction */
  bsdf: { cases: number; evalMax: number; sampleMax: number; noneMismatch: number };
  /**
   * The environment map: the direction picked (largest difference) and its density, the radiance from a direction
   * and that direction's density (largest differences relative to the value, leaving out the `edges` cases where
   * 32 bits put a direction in the texel next to the one 64 bits do)
   */
  sky: { cases: number; directionMax: number; pdfMax: number; radianceMax: number; edges: number };
  /**
   * Lights without a size: the direction to the light and what arrives from it at a point (largest differences, the
   * second relative to the value), leaving out the `edges` cases where 32 bits put a point on the other side of a
   * cone's hard edge
   */
  punctual: { cases: number; directionMax: number; irradianceMax: number; edges: number };
  /** The thin film: what it makes the surface reflect head-on (largest difference) */
  film: { cases: number; max: number };
  /** The camera's ray and its first hit, for every pixel */
  primary: { pixels: number; sameTriangle: number; directionMax: number; distanceMax: number };
  /**
   * Rays aimed at the edges and the corners that the triangles of a bumpy sheet share (a mesh of its own, turned):
   * how many go through the sheet (must be 0)
   */
  edges: { rays: number; missed: number };
  /** One sample of every pixel, GPU against CPU: how many pixels differ by more than 1e-4 (relative to the larger of the value and 1) */
  /** null on a scene with glass, an environment map or lights without a size, which the CPU reference does not draw */
  oneSample: { pixels: number; different: number; meanGpu: number; meanCpu: number } | null;
}

export async function probe(sceneName: string, options: RenderOptions): Promise<ProbeReport> {
  const { scene, camera } = testScene(sceneName);
  const prepared = prepareScene(scene);
  const renderer = await Renderer.create();
  const { device } = renderer;
  const module = device.createShaderModule({ code: FUNCTIONS + PROBES });

  const buffer = (data: ArrayBuffer | Float32Array<ArrayBuffer> | number, usage = STORAGE | COPY): GPUBuffer => {
    const made = device.createBuffer({ size: typeof data === 'number' ? data : Math.max(16, data.byteLength), usage });
    if (typeof data !== 'number') device.queue.writeBuffer(made, 0, data);
    return made;
  };
  /** A scene's buffers as the shader has them (the triangles' attributes after the tables), and its uniform block's words */
  const sceneOn = (scene: PreparedScene, block = new ArrayBuffer(PARAMS_BYTES)): Record<number, GPUBuffer | GPUTextureView> => {
    const attributes = Math.ceil(scene.tables.byteLength / 16);
    const tables = new Uint8Array(attributes * 16 + scene.attributes.byteLength);
    tables.set(new Uint8Array(scene.tables), 0);
    tables.set(new Uint8Array(scene.attributes.buffer, scene.attributes.byteOffset, scene.attributes.byteLength), attributes * 16);
    new Uint32Array(block)[PARAMS.attributes] = attributes;
    return { 0: buffer(block, 0x40 | 0x8), 1: buffer(scene.nodes), 2: buffer(new Float32Array(scene.triangles).buffer), 3: buffer(tables.buffer), 6: uploadTextures(device, scene.textures).createView({ dimension: '2d-array' }) };
  };
  /** Runs one entry point over `count` cases and gives back what it wrote; `comparing`: the shader's COMPARING */
  const run = async (entryPoint: string, count: number, outputFloats: number, resources: Record<number, GPUBuffer | GPUTextureView>, comparing = 0): Promise<ArrayBuffer> => {
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint, constants: { FEATURES: ALL_FEATURES, COMPARING: comparing } } });
    const out = buffer(outputFloats * 4);
    const bindings = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: Object.entries({ ...resources, 9: out }).map(([binding, resource]) => ({ binding: Number(binding), resource: resource instanceof GPUBuffer ? { buffer: resource } : resource }))
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindings);
    pass.dispatchWorkgroups(Math.ceil(count / 64));
    pass.end();
    const read = buffer(outputFloats * 4, 0x1 | 0x8);
    encoder.copyBufferToBuffer(out, 0, read, 0, outputFloats * 4);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(0x1);
    return read.getMappedRange().slice(0);
  };

  // Random numbers
  const cases = 4096;
  const randomIn = new Uint32Array(cases * 8);
  for (let i = 0; i < cases; i++) randomIn.set([i * 7919, i % 5, i * 31 + 1, i % 97, i % 61], i * 8);
  const randomOut = new Uint32Array(await run('probeRandom', cases, cases * 4, { 8: buffer(randomIn.buffer) }));
  let different = 0;
  for (let i = 0; i < cases; i++) {
    const key = pixelKey(i * 7919, i % 5, i * 31 + 1);
    if (randomOut[i * 4] !== key || randomOut[i * 4 + 1] !== independent(key, i % 97, i % 61) * 0x1000000 || randomOut[i * 4 + 2] !== sobol(key, i % 97, i % 61) * 0x1000000) different++;
  }

  // The BSDF: surfaces from diffuse to metal, rough to nearly smooth, with and without the shiny layer, a third of
  // them glass (solid seen from outside and from inside, and thin), both surface models; directions all over the
  // hemisphere, for glass all around
  const u = (i: number, d: number): number => independent(1234, i, d);
  const hemisphere = (a: number, b: number): [number, number, number] => {
    const z = 0.02 + 0.98 * a;
    const r = Math.sqrt(1 - z * z);
    return [r * Math.cos(2 * Math.PI * b), r * Math.sin(2 * Math.PI * b), z];
  };
  // The tables with the glass's table in them, whatever the scene: a material of glass that nothing uses
  const withGlass = prepareScene({ ...scene, materials: [...scene.materials, { baseColor: [1, 1, 1], metallic: 0, roughness: 0, emission: [0, 0, 0], transmission: 1 }] });
  const bsdfIn = new Float32Array(cases * 32);
  for (let i = 0; i < cases; i++) {
    const metallic = [0, 1, u(i, 0)][i % 3] ?? 0;
    const alpha = Math.max((0.05 + 0.95 * u(i, 1)) ** 2, 1e-3);
    const transmission = i % 3 === 2 ? ([1, u(i, 13)][i % 2] ?? 0) : 0;
    const ior = 1.05 + 1.2 * u(i, 14);
    const [x, y, z] = hemisphere(u(i, 10), u(i, 11));
    const wi = [x, y, transmission > 0 && u(i, 15) < 0.5 ? -z : z];
    bsdfIn.set([u(i, 2), u(i, 3), u(i, 4), metallic, alpha, i % 2, u(i, 5), u(i, 6), ...hemisphere(u(i, 7), u(i, 8)), u(i, 9), ...wi, [0, 1, u(i, 12)][i % 4] ?? 0, transmission, ior, i % 7 === 0 ? 1 : 0, 0], i * 32);
    // A thin wall is seen from outside only
    if (i % 5 < 2 && i % 7 !== 0) bsdfIn[i * 32 + 17] = 1 / ior;
    // The layer: as the index of refraction and a colour make it, the colour white for half of them
    const tint = (d: number): number => (i % 2 === 0 ? 1 : 2 * u(i, d));
    bsdfIn.set(layerF0(bsdfIn[i * 32 + 15] ?? 0, ior, [tint(16), tint(17), tint(18)]), i * 32 + 20);
    // A clear coat on one in three
    bsdfIn[i * 32 + 19] = i % 3 === 1 ? u(i, 19) : 0;
    bsdfIn[i * 32 + 23] = Math.max((0.03 + 0.97 * u(i, 20)) ** 2, 1e-3);
    // Sheen on one in four
    if (i % 4 === 2) bsdfIn.set([u(i, 21), u(i, 22), u(i, 23), u(i, 24)], i * 32 + 24);
    // The facets' alpha along x: the same, or up to four times as much (anisotropy) on one in six that is not a thin wall
    bsdfIn[i * 32 + 31] = i % 6 === 4 && i % 7 !== 0 ? Math.min(alpha * (1 + 3 * u(i, 28)), 1) : alpha;
    // The metal's reflection: the base colour, or another on one in five
    bsdfIn.set(i % 5 === 3 ? [u(i, 25), u(i, 26), u(i, 27)] : [u(i, 2), u(i, 3), u(i, 4)], i * 32 + 28);
  }
  // Every other case is a surface as Mitsuba draws it: each from the kernel built so
  const bsdfOn = { 3: buffer(withGlass.tables), 8: buffer(bsdfIn.buffer) };
  const bsdfOwn = new Float32Array(await run('probeBsdf', cases, cases * 8, bsdfOn));
  const bsdfMitsuba = new Float32Array(await run('probeBsdf', cases, cases * 8, bsdfOn, COMPARING.mitsuba));
  const f = (i: number): number => bsdfIn[i] ?? 0;
  let evalMax = 0;
  let sampleMax = 0;
  let noneMismatch = 0;
  for (let i = 0; i < cases; i++) {
    const b = i * 32;
    const wo = [f(b + 8), f(b + 9), f(b + 10)] as const;
    const [once, edge, mean] = albedoAt(albedoTable(), 0, wo[2], Math.sqrt(f(b + 4)));
    const eta = f(b + 17);
    const thin = f(b + 18) !== 0;
    const through = thin ? albedoAt(albedoTable(), 0, wo[2], Math.sqrt(thinAlpha(f(b + 4), eta)))[0] : glassAt(glassTable(), 0, wo[2], Math.sqrt(f(b + 4)), Math.max(eta, 1 / eta), eta < 1);
    const [coatOnce, coatEdge] = albedoAt(albedoTable(), 0, wo[2], Math.sqrt(f(b + 23)));
    const coat = { strength: f(b + 19), alpha: f(b + 23), once: coatOnce, edge: coatEdge };
    const sheen = { color: [f(b + 24), f(b + 25), f(b + 26)] as const, roughness: f(b + 27), albedo: sheenAlbedoAt(albedoTable(), 0, wo[2], Math.max(f(b + 27), 0.07)) };
    const mirror = [f(b + 28), f(b + 29), f(b + 30)] as const;
    const alphaX = f(b + 31) === f(b + 4) ? undefined : f(b + 31);
    const surface = { coat, sheen, mirror, alphaX, baseColor: [f(b), f(b + 1), f(b + 2)] as const, metallic: f(b + 3), alpha: f(b + 4), specular: f(b + 15), f0: [f(b + 20), f(b + 21), f(b + 22)] as const, once, edge, mean, mitsuba: f(b + 5) !== 0, transmission: f(b + 16), eta, thin, through };
    const bsdfOut = surface.mitsuba ? bsdfMitsuba : bsdfOwn;
    const expected = evalBsdf(surface, wo, [f(b + 12), f(b + 13), f(b + 14)]);
    [...expected.value, expected.pdf].forEach((x, k) => {
      evalMax = Math.max(evalMax, Math.abs((bsdfOut[i * 8 + k] ?? 0) - x) / Math.max(Math.abs(x), 1e-3));
    });
    const wi = sampleBsdf(surface, wo, f(b + 6), f(b + 7), f(b + 11));
    const gotZ = bsdfOut[i * 8 + 6] ?? 0;
    // Directions that graze the surface may fall on either side of it in 32 bits
    if (!wi || gotZ === 0) noneMismatch += Math.abs(wi ? wi[2] : gotZ) > 1e-4 ? 1 : 0;
    else wi.forEach((x, k) => (sampleMax = Math.max(sampleMax, Math.abs((bsdfOut[i * 8 + 4 + k] ?? 0) - x))));
  }

  // The environment map, whatever the scene: a small sky that nothing else uses
  const withSky = prepareScene({ ...scene, environmentMap: skyMap(64, 32) });
  const skyTables = readTables(withSky.tables);
  const skyAt = { floats: skyTables.floats, words: skyTables.words, start: skyTables.sky };
  const skyIn = new Float32Array(cases * 8);
  for (let i = 0; i < cases; i++) {
    const z = 2 * u(i, 22) - 1;
    const r = Math.sqrt(1 - z * z);
    skyIn.set([u(i, 20), u(i, 21), 0, 0, r * Math.cos(2 * Math.PI * u(i, 23)), z, r * Math.sin(2 * Math.PI * u(i, 23)), 0], i * 8);
  }
  const skyOut = new Float32Array(await run('probeSky', cases, cases * 8, { 3: buffer(withSky.tables), 8: buffer(skyIn.buffer) }));
  const sky = { cases, directionMax: 0, pdfMax: 0, radianceMax: 0, edges: 0 };
  for (let i = 0; i < cases; i++) {
    const g = (k: number): number => skyOut[i * 8 + k] ?? 0;
    const f = (k: number): number => skyIn[i * 8 + k] ?? 0;
    const picked = sampleEnvironment(skyAt, f(0), f(1));
    const d = [f(4), f(5), f(6)] as const;
    const radiance = environmentRadiance(skyAt, d);
    const pdf = environmentPdf(skyAt, d);
    // (a direction outside the part of the sky that is picked has no density on either side)
    const apart = Math.max(Math.abs(g(3) - picked.pdf) / picked.pdf, g(7) === pdf ? 0 : Math.abs(g(7) - pdf) / pdf);
    if (apart > 0.01) {
      sky.edges++;
      continue;
    }
    sky.pdfMax = Math.max(sky.pdfMax, apart);
    picked.direction.forEach((x, k) => (sky.directionMax = Math.max(sky.directionMax, Math.abs(g(k) - x))));
    radiance.forEach((x, k) => (sky.radianceMax = Math.max(sky.radianceMax, Math.abs(g(4 + k) - x) / Math.max(x, 1e-3))));
  }

  // The thin film: cosines, colours under it, indices from 1.1 to 2.3 and thicknesses up to 800 nm (one in eight thin enough to fade)
  const filmIn = new Float32Array(cases * 8);
  for (let i = 0; i < cases; i++) filmIn.set([0.02 + 0.98 * u(i, 40), 1.1 + 1.2 * u(i, 41), (i % 8 === 0 ? 0.03 : 800) * u(i, 42), 0, u(i, 43), u(i, 44), u(i, 45), 0], i * 8);
  const filmOut = new Float32Array(await run('probeFilm', cases, cases * 8, { 8: buffer(filmIn.buffer) }));
  const film = { cases, max: 0 };
  for (let i = 0; i < cases; i++) {
    const g = (k: number): number => filmIn[i * 8 + k] ?? 0;
    filmF0(g(0), [g(4), g(5), g(6)], g(1), g(2)).forEach((x, k) => (film.max = Math.max(film.max, Math.abs((filmOut[i * 8 + k] ?? 0) - x))));
  }

  // Lights without a size, whatever the scene: of each kind, with and without a range and a fading edge
  const lights: PunctualLight[] = [
    { kind: 'point', position: [0.5, 2, -1], intensity: [3, 2, 1] },
    { kind: 'point', position: [-1, 0.5, 1], intensity: [1, 2, 3], range: 4 },
    { kind: 'spot', position: [2, 3, 1], direction: [-1, -2, -0.5], intensity: [9, 8, 7], cosOuter: Math.cos(0.6), cosInner: Math.cos(0.4) },
    { kind: 'spot', position: [-2, 2, -2], direction: [1, -1, 1], intensity: [5, 6, 7], cosOuter: Math.cos(0.5), cosInner: Math.cos(0.5), range: 6 },
    { kind: 'directional', direction: [0.3, -1, 0.2], irradiance: [1, 0.9, 0.8] }
  ];
  const withLights = prepareScene({ ...scene, lights });
  const lightTables = readTables(withLights.tables);
  const punctualIn = new Float32Array(cases * 4);
  for (let i = 0; i < cases; i++) {
    const record = lightTables.lights + (lightTables.lightCount + (i % lights.length)) * LIGHT_WORDS;
    punctualIn.set([6 * u(i, 30) - 3, 6 * u(i, 31) - 3, 6 * u(i, 32) - 3, record / 4], i * 4);
  }
  const punctualOut = new Float32Array(await run('probePunctual', cases, cases * 8, { 3: buffer(withLights.tables), 8: buffer(punctualIn.buffer) }));
  const punctual = { cases, directionMax: 0, irradianceMax: 0, edges: 0 };
  for (let i = 0; i < cases; i++) {
    const light = lights[i % lights.length];
    if (!light) continue;
    const g = (k: number): number => punctualOut[i * 8 + k] ?? 0;
    const expected = punctualAt(light, [punctualIn[i * 4] ?? 0, punctualIn[i * 4 + 1] ?? 0, punctualIn[i * 4 + 2] ?? 0]);
    if (g(4) > 0 !== expected.irradiance[0] > 0) {
      punctual.edges++;
      continue;
    }
    expected.direction.forEach((x, k) => (punctual.directionMax = Math.max(punctual.directionMax, Math.abs(g(k) - x))));
    if (Number.isFinite(expected.distance)) punctual.directionMax = Math.max(punctual.directionMax, Math.abs(g(3) - expected.distance) / expected.distance);
    expected.irradiance.forEach((x, k) => (punctual.irradianceMax = Math.max(punctual.irradianceMax, Math.abs(g(4 + k) - x) / Math.max(x, 1e-6))));
  }

  // The camera's ray and its first hit
  const pixels = options.width * options.height;
  const basis = cameraBasis(camera, options.width, options.height);
  const block = new ArrayBuffer(PARAMS_BYTES);
  const floats = new Float32Array(block);
  const words = new Uint32Array(block);
  put(floats, 0, PARAMS, { camPos: basis.position, camRight: basis.right, camUp: basis.up, camForward: basis.forward });
  put(words, 0, PARAMS, { width: options.width, height: options.height, seed: options.seed, frame: options.frame });
  const primaryOut = await run('probePrimary', pixels, pixels * 8, sceneOn(prepared, block));
  const primaryFloats = new Float32Array(primaryOut);
  const primaryWords = new Uint32Array(primaryOut);
  const tracer = new Tracer(prepared);
  let sameTriangle = 0;
  let directionMax = 0;
  let distanceMax = 0;
  for (let pixel = 0; pixel < pixels; pixel++) {
    const d = cameraRay(basis, options, pixel, pixelKey(options.seed, options.frame, pixel), 0).direction;
    d.forEach((x, k) => (directionMax = Math.max(directionMax, Math.abs((primaryFloats[pixel * 8 + k] ?? 0) - x))));
    const hit = tracer.closest(basis.position, d, Infinity, NONE, NONE);
    if ((hit?.instance ?? NONE) !== primaryWords[pixel * 8 + 4] || (hit?.triangle ?? NONE) !== primaryWords[pixel * 8 + 5]) continue;
    sameTriangle++;
    if (hit) distanceMax = Math.max(distanceMax, Math.abs((primaryFloats[pixel * 8 + 3] ?? 0) - hit.t) / hit.t);
  }

  // Rays at shared edges and corners: a sheet of 64 × 64 squares, its corners moved about, turned in space. It is
  // nearly flat and the rays come from well above it, so every ray meets the front of every triangle near its aim:
  // a ray that hits nothing went between two triangles.
  const side = 65;
  const sheet = new Float32Array(side * side * 3);
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const n = j * side + i;
      const inner = i > 0 && j > 0 && i < side - 1 && j < side - 1 ? 1 : 0;
      sheet.set([(i + inner * 0.6 * (u(n, 40) - 0.5)) / 32 - 1, 0.01 * (u(n, 41) - 0.5), (j + inner * 0.6 * (u(n, 42) - 0.5)) / 32 - 1], n * 3);
    }
  }
  const sheetIndices = new Uint32Array((side - 1) * (side - 1) * 6);
  for (let j = 0; j < side - 1; j++) {
    for (let i = 0; i < side - 1; i++) {
      const n = j * side + i;
      sheetIndices.set((i + j) % 2 === 0 ? [n, n + side, n + 1, n + 1, n + side, n + side + 1] : [n, n + side, n + side + 1, n, n + side + 1, n + 1], (j * (side - 1) + i) * 6);
    }
  }
  // A turn about an axis that is none of x, y, z, and a move
  const turn = new Float32Array([0.8047379, -0.3106172, 0.5058793, 0.37, 0.5058793, 0.8047379, -0.3106172, -0.21, -0.3106172, 0.5058793, 0.8047379, 0.13]);
  const placed = (n: number): number[] => {
    const [x = 0, y = 0, z = 0] = sheet.subarray(n * 3, n * 3 + 3);
    return [0, 4, 8].map((row) => Math.fround((turn[row] ?? 0) * x + (turn[row + 1] ?? 0) * y + (turn[row + 2] ?? 0) * z + (turn[row + 3] ?? 0)));
  };
  const sheetScene = prepareScene({ meshes: [{ positions: sheet, indices: sheetIndices }], materials: [{ baseColor: [1, 1, 1], metallic: 0, roughness: 1, emission: [0, 0, 0] }], instances: [{ mesh: 0, material: 0, transform: turn }], environment: [0, 0, 0] });
  const rays = 1 << 18;
  const edgesIn = new Float32Array(rays * 8);
  for (let r = 0; r < rays; r++) {
    // An inner corner and one of its neighbours along a row, a column or a square's diagonal; one ray in four at the corner itself
    const i = 2 + Math.floor(u(r, 50) * (side - 4));
    const j = 2 + Math.floor(u(r, 51) * (side - 4));
    const n = j * side + i;
    const other = [n + 1, n + side, (i + j) % 2 === 0 ? n + side - 1 : n + side + 1][r % 3] ?? n;
    const along = r % 4 === 0 ? 0 : u(r, 52);
    const [a, b] = [placed(n), placed(other)];
    const target = a.map((x, k) => x + along * ((b[k] ?? 0) - x));
    // From 2 to 4 above the sheet (its own +y, turned), from all over it
    const [ax, ay, az] = [2 * (u(r, 53) - 0.5), 2 + 2 * u(r, 54), 2 * (u(r, 55) - 0.5)];
    const origin = [0, 4, 8].map((row) => (turn[row] ?? 0) * ax + (turn[row + 1] ?? 0) * ay + (turn[row + 2] ?? 0) * az + (turn[row + 3] ?? 0));
    const d = target.map((x, k) => x - (origin[k] ?? 0));
    const length = Math.hypot(...d);
    edgesIn.set([...origin, 0, ...d.map((x) => x / length), 0], r * 8);
  }
  const edgesOut = new Uint32Array(
    await run('probeEdges', rays, rays * 4, { ...sceneOn(sheetScene), 8: buffer(edgesIn.buffer) })
  );
  let missed = 0;
  for (let r = 0; r < rays; r++) if (edgesOut[r * 4] === NONE) missed++;

  // One whole sample of every pixel, as the CPU reference takes it: without the cache of light
  const one = { ...options, samples: 1, cache: false };
  await renderer.render(scene, camera, one);
  const gpu = await renderer.read();
  const cpu = (prepared.features & (FEATURE_TRANSMISSION | FEATURE_ENVIRONMENT | FEATURE_PUNCTUAL)) === 0 ? renderCpu(prepared, camera, one).pixels : null;
  let differentPixels = 0;
  let meanGpu = 0;
  let meanCpu = 0;
  for (let pixel = 0; pixel < pixels; pixel++) {
    let far = false;
    for (let c = 0; c < 3; c++) {
      const g = gpu[pixel * 4 + c] ?? 0;
      const e = cpu?.[pixel * 4 + c] ?? 0;
      meanGpu += g / (pixels * 3);
      meanCpu += e / (pixels * 3);
      if (Math.abs(g - e) > 1e-4 * Math.max(1, Math.abs(e))) far = true;
    }
    if (far) differentPixels++;
  }
  renderer.destroy();
  return {
    random: { cases, different },
    bsdf: { cases, evalMax, sampleMax, noneMismatch },
    sky,
    punctual,
    film,
    primary: { pixels, sameTriangle, directionMax, distanceMax },
    edges: { rays, missed },
    oneSample: cpu ? { pixels, different: differentPixels, meanGpu, meanCpu } : null
  };
}
