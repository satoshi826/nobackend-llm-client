// The page that tries the WebGL2 path tracer by hand (index.html; serve.ts serves it): a test scene, turned by
// dragging, drawn by the WebGL2 renderer or, with "webgpu", by the WebGPU one, with the time a frame takes and the
// samples the picture has. check.ts drives the same page (window.webgl2) for the numbers.
import * as THREE from 'three';
import { renderCpu } from '../../../src/lib/pathtracer/cpu/render.ts';
import { extractCamera, extractScene } from '../../../src/lib/pathtracer/extract.ts';
import { live as liveGl, pictureSize, type GlLive } from '../../../src/lib/pathtracer/gl/live.ts';
import { GlRenderer, type GlLook } from '../../../src/lib/pathtracer/gl/renderer.ts';
import { TooLarge } from '../../../src/lib/pathtracer/gl/scene.ts';
import { prepareScene, type PreparedScene } from '../../../src/lib/pathtracer/prepare.ts';
import type { Camera, Scene } from '../../../src/lib/pathtracer/scene.ts';
import { RR_START, SEED } from '../../../src/lib/pathtracer/shot.ts';
import { testScene } from '../scenes.ts';

const TEST_SCENES = ['cornell', 'textured', 'materials', 'conductor_lit', 'glass_lit', 'sky_lit', 'lamps_lit', 'fog_room', 'pane_room', 'lamps_sized', 'emission_colored', 'posed', 'one_sided', 'inside_out'];

/** What a showcase scene's file gives (serve.ts --showcase=folder): a three.js scene, its cameras, and what the path tracer needs beside */
interface Showcase {
  scene: THREE.Scene;
  cameras: Record<string, THREE.PerspectiveCamera>;
  exposure?: number;
  sunAngle?: number;
  pathTracer?: { sky?: THREE.Texture; fog?: { density: number }; sunAngle?: number };
}
const SHOWCASE = import.meta.glob<{ default: (three: typeof THREE, options: { standIns: boolean }) => Showcase | Promise<Showcase> }>('@showcase/*.js');
const showcaseOf = (name: string): string | undefined => Object.keys(SHOWCASE).find((path) => path.endsWith(`/${name}.js`));
const SCENES = [...Object.keys(SHOWCASE).map((path) => path.slice(path.lastIndexOf('/') + 1, -3)), ...TEST_SCENES];
const SIZES: [number, number][] = [
  [640, 360],
  [960, 540],
  [480, 270],
  [320, 180]
];
/** The most surfaces a path scatters at (?bounces=) */
const BOUNCES = Number(new URLSearchParams(location.search).get('bounces') ?? 12);
/** The camera turned about its target (radians), and nearer or further (zoom times as far) */
function turned(camera: Camera, yaw: number, pitch: number, zoom = 1): Camera {
  const [x, y, z] = [camera.position[0] - camera.target[0], camera.position[1] - camera.target[1], camera.position[2] - camera.target[2]];
  const far = Math.hypot(x, y, z);
  const around = Math.atan2(x, z) + yaw;
  const above = Math.max(-1.5, Math.min(1.5, Math.asin(y / far) + pitch));
  const r = far * zoom;
  return { ...camera, position: [camera.target[0] + r * Math.cos(above) * Math.sin(around), camera.target[1] + r * Math.sin(above), camera.target[2] + r * Math.cos(above) * Math.cos(around)] };
}

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const tenth = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.9)] ?? 0;
const frameShown = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** What draws live pictures on a canvas, by either renderer */
interface Drawn {
  frame(camera: Camera): Promise<number>;
  /** What the canvas shows now, as r, g, b, a bytes, rows from the top */
  shown(): Uint8ClampedArray;
  note(): string;
  close(): void;
}

function pixelsOf(canvas: HTMLCanvasElement): Uint8ClampedArray {
  const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true });
  if (!copy) throw new Error('No 2D canvas');
  copy.drawImage(canvas, 0, 0);
  return copy.getImageData(0, 0, canvas.width, canvas.height).data;
}

interface Made {
  scene: Scene;
  /** The scene made ready, for what draws it without a live picture (which makes its own ready): made when first asked for */
  readonly prepared: PreparedScene;
  camera: Camera;
  look: GlLook;
  /** A showcase scene as three.js draws it: what is shown where the device cannot hold the scene */
  three?: THREE.Scene;
}
/**
 * A test scene by its name, or one made of one: lamps_sized, the lamps of lamps_lit as balls; emission_colored, the
 * Cornell box with a colour at each vertex that its lamp's light is multiplied by
 */
function variant(name: string): { scene: Scene; camera: Camera } {
  if (name === 'lamps_sized') {
    const { scene, camera } = testScene('lamps_lit');
    return { scene: { ...scene, lights: (scene.lights ?? []).map((light) => (light.kind === 'directional' ? light : { ...light, radius: 0.25 })) }, camera };
  }
  if (name === 'emission_colored') {
    const { scene, camera } = testScene('cornell');
    const meshes = scene.meshes.map((mesh) => {
      const colors = new Float32Array((mesh.positions.length / 3) * 4);
      for (let i = 0; i < colors.length; i++) colors[i] = i % 4 === 3 ? 1 : 0.35 + 0.65 * Math.abs(Math.sin(i * 12.9898));
      return { ...mesh, colors };
    });
    return { scene: { ...scene, meshes, materials: scene.materials.map((material) => ({ ...material, emissionColored: true })) }, camera };
  }
  if (name === 'posed') {
    // The Cornell box whose last mesh says where it is at rest: "Change the light" then poses it otherwise each frame
    const { scene, camera } = testScene('cornell');
    return { scene: { ...scene, meshes: scene.meshes.map((mesh, i) => (i === scene.meshes.length - 1 ? { ...mesh, rest: mesh.positions } : mesh)) }, camera };
  }
  if (name === 'one_sided' || name === 'inside_out') {
    // The lit metal ball with one side only; inside_out: its normals face the other way, as a mesh exported so has them
    const { scene, camera } = testScene('conductor_lit');
    const meshes = scene.meshes.map((mesh, i) => (name === 'inside_out' && i === 0 && mesh.normals ? { ...mesh, normals: mesh.normals.map((n) => -n) } : mesh));
    return { scene: { ...scene, meshes, materials: scene.materials.map((material, i) => (i === 0 ? { ...material, side: 'front' as const } : material)) }, camera };
  }
  return testScene(name);
}

const made = new Map<string, Made>();
function madeOf(scene: Scene, camera: Camera, look: GlLook, three?: THREE.Scene): Made {
  let prepared: PreparedScene | undefined;
  return {
    scene,
    camera,
    look,
    ...(three ? { three } : {}),
    get prepared() {
      return (prepared ??= prepareScene(scene));
    }
  };
}
function sceneOf(name: string): Made {
  let one = made.get(name);
  if (!one) {
    if (showcaseOf(name)) throw new Error(`The scene ${name} is not loaded yet`);
    const { scene, camera } = variant(name);
    one = madeOf(scene, camera, { exposure: 1, neutral: true });
    made.set(name, one);
  }
  return one;
}

const numberOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** Makes a scene ready: a showcase scene is built by its file, without what stands in for the path tracer's light there */
async function load(name: string, lens = ''): Promise<Made> {
  const file = showcaseOf(name);
  const maker = file ? SHOWCASE[file] : undefined;
  if (!maker || made.has(name)) return sceneOf(name);
  const built = await (await maker()).default(THREE, { standIns: false });
  const { scene } = built;
  const off: THREE.Object3D[] = [];
  let sun: THREE.DirectionalLight | undefined;
  scene.traverse((object) => {
    if (object.userData.standIn === true) off.push(object);
    if (object instanceof THREE.DirectionalLight) sun = object;
    if (!(object instanceof THREE.Mesh)) return;
    for (const material of [object.material].flat()) {
      if (!(material instanceof THREE.MeshStandardMaterial)) continue;
      if (material.lightMap?.userData.standIn === true) material.lightMap = null;
      if (material.envMap?.userData.standIn === true) material.envMap = null;
    }
  });
  for (const object of off) object.removeFromParent();
  scene.updateMatrixWorld(true);
  const beside = built.pathTracer ?? {};
  if (beside.sky) {
    scene.environment = beside.sky;
    if (!(scene.background instanceof THREE.Color)) scene.background = beside.sky;
  }
  const degrees = numberOf(sun?.userData.sunAngle);
  const sunAngle = built.sunAngle ?? beside.sunAngle ?? numberOf(scene.userData.sunAngle) ?? numberOf(sun?.userData.angularDiameter) ?? (degrees === undefined ? undefined : (degrees * Math.PI) / 180);
  const taken = extractScene(scene, [0, 0, 0], sunAngle === undefined ? {} : { sunAngle });
  if (beside.fog) taken.fog = { density: beside.fog.density, color: [1, 1, 1] };
  const through = built.cameras[lens] ?? Object.values(built.cameras)[0];
  if (!through) throw new Error(`The scene ${name} has no camera`);
  through.updateMatrixWorld(true);
  const towards = through.getWorldDirection(new THREE.Vector3());
  // The lens: three-gpu-pathtracer's bokehSize and focusDistance on the camera, or a point to keep sharp and an f-number
  const focus: unknown = through.userData.focus;
  const fstop = numberOf(through.userData.fstop);
  const sharp = focus instanceof THREE.Vector3 ? focus.clone().sub(through.position).dot(towards) : numberOf(Reflect.get(through, 'focusDistance'));
  const bokeh = focus instanceof THREE.Vector3 && fstop !== undefined ? through.getFocalLength() / fstop : numberOf(Reflect.get(through, 'bokehSize'));
  const camera = extractCamera({ matrixWorld: through.matrixWorld, fov: through.fov, ...(sharp !== undefined && bokeh !== undefined ? { bokehSize: bokeh, focusDistance: sharp } : {}) });
  // The point the camera turns about: the one it keeps sharp, else one three units ahead
  const far = sharp ?? 3;
  camera.target = [camera.position[0] + towards.x * far, camera.position[1] + towards.y * far, camera.position[2] + towards.z * far];
  const one = madeOf(taken, camera, { exposure: (built.exposure ?? 1) * (numberOf(through.userData.light) ?? 1), neutral: true }, scene);
  made.set(name, one);
  return one;
}

/** A canvas of that size in place of the page's */
function canvasOf(width: number, height: number, id = 'picture'): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.id = id;
  [canvas.width, canvas.height] = [width, height];
  document.querySelector(`#${id}`)?.replaceWith(canvas);
  return canvas;
}

let gl: GlRenderer | undefined;

function drawnByGl(name: string, width: number, height: number, bands = 1, id = 'picture'): Drawn & { renderer: GlRenderer; live: GlLive } {
  const { look } = sceneOf(name);
  const canvas = canvasOf(width, height, id);
  const renderer = GlRenderer.create(canvas);
  gl = renderer;
  const asked = new URLSearchParams(location.search);
  renderer.block = Number(asked.get('block') ?? 0);
  // (?memory=: the megabytes taken as what the device has for the scene and the picture)
  if (asked.has('memory')) renderer.memory = Number(asked.get('memory')) * 2 ** 20;
  if (renderer.block > 0 || asked.has('whole')) renderer.whole = true;
  const live = liveGl(renderer, { width, height, samples: 1, bounces: BOUNCES }, look, { target: 33, steps: [2, 3, 4], bands });
  return {
    renderer,
    live,
    frame: (camera) => live.frame(sceneOf(name).scene, camera),
    shown() {
      renderer.show(look);
      return pixelsOf(canvas);
    },
    note: () =>
      `renders to float targets; ${(renderer.bytes / 2 ** 20).toFixed(0)} MB on the device of ${(renderer.memory / 2 ** 20).toFixed(0)} MB${renderer.shrunk > 0 ? `, textures at 1/${2 ** renderer.shrunk} size` : ''}; moving at 1/${live.state().step} size, ${live.state().each} samples a frame; context lost ${renderer.losses} times${live.leftOut().length > 0 ? `; drawn without ${live.leftOut().map((what) => (what === 'caustics' ? "the lights' own paths (what glass and mirrors throw)" : 'the colours glass bends apart')).join(' and ')}` : ''}`,
    close: () => renderer.close()
  };
}

/**
 * A scene the device cannot hold (TooLarge), drawn by three.js's own renderer in the other's place, with the reason.
 * A test scene has no three.js scene: only the reason is shown.
 */
function orThree(name: string, drawn: Drawn, width: number, height: number, id: string): Drawn {
  let three: { renderer: THREE.WebGLRenderer; camera: THREE.PerspectiveCamera; canvas: HTMLCanvasElement } | undefined;
  let why = '';
  return {
    async frame(camera) {
      if (!why) {
        try {
          return await drawn.frame(camera);
        } catch (error) {
          if (!(error instanceof TooLarge)) throw error;
          why = error.message;
          drawn.close();
          const canvas = canvasOf(width, height, id);
          three = { renderer: new THREE.WebGLRenderer({ canvas, antialias: true }), camera: new THREE.PerspectiveCamera(camera.fovY, width / height, 0.01, 1000), canvas };
          three.renderer.setSize(width, height, false);
        }
      }
      const scene = sceneOf(name).three;
      if (three && scene) {
        three.camera.position.set(...camera.position);
        three.camera.up.set(...camera.up);
        three.camera.lookAt(...camera.target);
        three.renderer.render(scene, three.camera);
      }
      return 0;
    },
    shown: () => (three ? pixelsOf(three.canvas) : drawn.shown()),
    note: () => (why ? `${why}: drawn by three.js` : drawn.note()),
    close: () => (three ? three.renderer.dispose() : drawn.close())
  };
}

async function drawnByGpu(name: string, width: number, height: number, id = 'picture'): Promise<Drawn> {
  const { look } = sceneOf(name);
  const canvas = canvasOf(width, height, id);
  const { Renderer, live } = await import('../../../src/lib/pathtracer/index.ts');
  const { loadDenoiser } = await import('oidn-webgpu');
  const weights = await import('../../../sandbox/denoiser/rt_hdr_alb_nrm_small.tza?url');
  const renderer = await Renderer.create(canvas);
  const network = await loadDenoiser(await (await fetch(weights.default)).arrayBuffer(), { device: renderer.device, hdr: true });
  let last: GPUBuffer | undefined;
  const picture = await live(
    renderer,
    { width, height, samples: 1, bounces: BOUNCES },
    async ({ light, albedo, normal }) => {
      const of = (data: GPUBuffer): { data: GPUBuffer; width: number; height: number } => ({ data, width, height });
      const { output } = await network.denoise({ color: of(light), albedo: of(albedo), normal: of(normal) }, { priority: 'throughput' });
      if (!(output.data instanceof GPUBuffer)) throw new Error('The denoiser gave back no buffer');
      last = output.data;
      return output.data;
    },
    look
  );
  return {
    async frame(camera) {
      const samples = await picture.frame(sceneOf(name).scene, camera);
      await renderer.device.queue.onSubmittedWorkDone();
      return samples;
    },
    shown() {
      if (last) renderer.show(last, width, height, look);
      return pixelsOf(canvas);
    },
    note: () => 'with the cache of light, the lights\' own paths and Open Image Denoise',
    close: () => picture.close()
  };
}

// ---- What check.ts asks for

/** The WebGL2 renderer's picture of a scene against the CPU reference's, with the same random numbers */
function against(name: string, size: number, samples: number): { gl: number; cpu: number; apart: number; worst: number } {
  const { prepared, camera } = sceneOf(name);
  const options = { width: size, height: size, samples, maxBounces: BOUNCES, rrStart: RR_START, seed: SEED, frame: 0, sampler: 'independent' } as const;
  const renderer = GlRenderer.create(canvasOf(size, size));
  renderer.begin(prepared, camera, options);
  // (a few at a time: a device ends a draw that takes too long)
  for (let k = 0; k < samples; k += 4) renderer.add(Math.min(4, samples - k));
  const ours = renderer.read();
  renderer.close();
  const { pixels } = renderCpu(prepared, camera, options);
  let [a, b, square, worst] = [0, 0, 0, 0];
  for (let i = 0; i < ours.length; i++) {
    if (i % 4 === 3) continue;
    const [x, y] = [ours[i] ?? 0, pixels[i] ?? 0];
    a += x;
    b += y;
    square += (x - y) * (x - y);
    worst = Math.max(worst, Math.abs(x - y));
  }
  const count = (ours.length / 4) * 3;
  // (apart: the root of the mean square difference over the reference's mean)
  return { gl: a / count, cpu: b / count, apart: Math.sqrt(square / count) / (b / count), worst };
}

/**
 * The WebGL2 renderer's picture of a scene beside the WebGPU renderer's without what this one leaves out (the light's
 * own paths, the cache of light, the colours glass bends apart), with the same random numbers
 */
async function beside(name: string, size: number, samples: number): Promise<{ gl: number; gpu: number; apart: number; worst: number; lost: number }> {
  const { scene, prepared, camera } = sceneOf(name);
  const options = { width: size, height: size, samples, maxBounces: BOUNCES, rrStart: RR_START, seed: SEED, frame: 0, sampler: 'independent' } as const;
  const renderer = GlRenderer.create(canvasOf(size, size));
  renderer.begin(prepared, camera, options);
  for (let k = 0; k < samples; k += 4) {
    renderer.add(Math.min(4, samples - k));
    await renderer.done();
  }
  const lost = renderer.losses;
  const ours = lost > 0 ? new Float32Array(size * size * 4) : renderer.read();
  renderer.close();
  const { Renderer } = await import('../../../src/lib/pathtracer/index.ts');
  const other = await Renderer.create();
  await other.render(scene, camera, { ...options, caustics: false, cache: false, dispersion: false });
  const pixels = await other.read();
  other.device.destroy();
  let [a, b, square, worst] = [0, 0, 0, 0];
  for (let i = 0; i < ours.length; i++) {
    if (i % 4 === 3) continue;
    const [x, y] = [ours[i] ?? 0, pixels[i] ?? 0];
    a += x;
    b += y;
    square += (x - y) * (x - y);
    worst = Math.max(worst, Math.abs(x - y));
  }
  const count = (ours.length / 4) * 3;
  return { gl: a / count, gpu: b / count, apart: Math.sqrt(square / count) / (b / count), worst, lost };
}

/** The time one sample of every pixel takes, in ms: the median of some runs of so many samples */
async function speed(name: string, width: number, height: number, samples: number, by: 'gl' | 'gl-sobol' | 'gl-whole' | 'gpu' | 'gpu-plain'): Promise<{ ms: number; first: number }> {
  const { scene, prepared, camera } = sceneOf(name);
  const options = { width, height, samples, maxBounces: BOUNCES, rrStart: RR_START, seed: SEED, frame: 0 };
  const runs: number[] = [];
  if (by === 'gpu' || by === 'gpu-plain') {
    const { Renderer } = await import('../../../src/lib/pathtracer/index.ts');
    const renderer = await Renderer.create();
    for (let run = 0; run < 4; run++) {
      const began = performance.now();
      // (plain: without the cache of light, which this renderer has none of)
      await renderer.render(scene, camera, { ...options, frame: run, ...(by === 'gpu-plain' ? { cache: false } : {}) });
      await renderer.device.queue.onSubmittedWorkDone();
      runs.push((performance.now() - began) / samples);
    }
    renderer.device.destroy();
  } else {
    const renderer = GlRenderer.create(canvasOf(width, height));
    if (by === 'gl-whole') renderer.whole = true;
    for (let run = 0; run < 4; run++) {
      const began = performance.now();
      renderer.begin(prepared, camera, { ...options, frame: run, sampler: by === 'gl-sobol' ? 'sobol' : 'independent' });
      // (a few at a time, as a live picture's frames take them: the samples a pixel has in the mean are what counts)
      for (let k = 0; k < samples; k += 2) {
        renderer.add(2);
        await renderer.done();
      }
      runs.push((performance.now() - began) / renderer.samples);
    }
    renderer.close();
  }
  return { ms: median(runs.slice(1)), first: (runs[0] ?? 0) * samples };
}

/** How far two pictures of the canvas are apart: the root of the mean square difference of r, g, b, each from 0 to 1 */
function apart(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let square = 0;
  for (let i = 0; i < a.length; i++) if (i % 4 !== 3) square += (((a[i] ?? 0) - (b[i] ?? 0)) / 255) ** 2;
  return Math.sqrt(square / ((a.length / 4) * 3));
}

/** The picture the others are held against (reference) */
let ref: Uint8ClampedArray = new Uint8ClampedArray();

/** Makes the picture the others are held against: the WebGL2 renderer's samples' own mean, as the canvas shows it */
async function reference(name: string, width: number, height: number, samples: number): Promise<void> {
  const { prepared, camera, look } = sceneOf(name);
  const canvas = canvasOf(width, height);
  const renderer = GlRenderer.create(canvas);
  renderer.begin(prepared, camera, { width, height, maxBounces: BOUNCES, rrStart: RR_START, seed: 7, frame: 99 });
  for (let k = 0; k < samples; k += 8) {
    renderer.add(8);
    await renderer.done();
  }
  renderer.show(look, true);
  ref = pixelsOf(canvas);
  renderer.close();
}

/**
 * A live picture while the camera turns, then while it stands: the time a moving frame takes, and how far the
 * picture shown is from the reference after so many seconds of standing
 */
async function settle(name: string, width: number, height: number, by: 'gl' | 'gpu', seconds: number[]): Promise<Record<string, unknown>> {
  const { camera } = sceneOf(name);
  const drawn = by === 'gl' ? drawnByGl(name, width, height) : await drawnByGpu(name, width, height);
  const moving: number[] = [];
  for (let k = 1; k <= 60; k++) {
    const began = performance.now();
    await drawn.frame(turned(camera, (k <= 30 ? k : 60 - k) * 0.01, 0));
    moving.push(performance.now() - began);
  }
  // (the last moving frame is one step from the view that stands)
  const lastMoving = apart(drawn.shown(), ref);
  const began = performance.now();
  const errors: Record<string, { apart: number; samples: number }> = {};
  const frames: number[] = [];
  let next = 0;
  let samples = 0;
  while (next < seconds.length) {
    const from = performance.now();
    samples = await drawn.frame(camera);
    frames.push(performance.now() - from);
    const stood = (performance.now() - began) / 1000;
    const due = seconds[next] ?? 0;
    if (stood >= due) {
      errors[`${due}s`] = { apart: Number(apart(drawn.shown(), ref).toFixed(4)), samples };
      next++;
    }
  }
  const note = drawn.note();
  drawn.close();
  return { by, moving: { first: moving[0], median: median(moving.slice(5)), tenth: tenth(moving.slice(5)) }, lastMoving: Number(lastMoving.toFixed(4)), standing: { median: median(frames), tenth: tenth(frames) }, errors, note };
}

/** The context lost and given back in the middle of a picture: whether the picture comes back */
async function lose(name: string, width: number, height: number): Promise<Record<string, unknown>> {
  const { camera } = sceneOf(name);
  const drawn = drawnByGl(name, width, height);
  for (let k = 0; k < 20; k++) await drawn.frame(camera);
  const before = apart(drawn.shown(), ref);
  const extension = drawn.renderer.gl.getExtension('WEBGL_lose_context');
  extension?.loseContext();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const whileLost = await drawn.frame(camera);
  extension?.restoreContext();
  await new Promise((resolve) => setTimeout(resolve, 100));
  let samples = 0;
  for (let k = 0; k < 20; k++) samples = await drawn.frame(camera);
  const after = apart(drawn.shown(), ref);
  const losses = drawn.renderer.losses;
  drawn.close();
  return { losses, whileLost, samplesAfter: samples, before: Number(before.toFixed(4)), after: Number(after.toFixed(4)) };
}

/** Leaves a picture on the canvas to look at: the last of some frames that turn, then so many frames that stand */
async function picture(name: string, width: number, height: number, standing: number): Promise<void> {
  const { camera } = sceneOf(name);
  const drawn = drawnByGl(name, width, height);
  for (let k = 20; k >= 1; k--) await drawn.frame(turned(camera, k * 0.01, 0));
  for (let k = 0; k < standing; k++) await drawn.frame(camera);
  drawn.shown();
}

/**
 * A still as the app takes a scene's shot (sandbox/view-3d.js), left on the canvas finished by three.js as there:
 * by the WebGL2 path tracer in so many ms at most (0: until it has its samples), by the WebGPU one with the app's
 * denoiser, or by three.js. Gives the time it took from its start, the scene's making ready and the shaders in it,
 * and the samples it has, or why it has none
 */
async function still(name: string, width: number, height: number, by: 'gl' | 'gpu' | 'three', samples: number, ms = 0): Promise<{ ms: number; samples?: number; leftOut?: string[]; kept?: number; why?: string }> {
  const { scene, camera, look, three } = sceneOf(name);
  const picture = { width, height, samples, bounces: BOUNCES };
  const shown = new THREE.WebGLRenderer({ canvas: canvasOf(width, height), antialias: true, preserveDrawingBuffer: true });
  shown.setSize(width, height, false);
  shown.toneMapping = THREE.NeutralToneMapping;
  shown.toneMappingExposure = look.exposure;
  const began = performance.now();
  const show = (pixels: Float32Array): void => {
    const data = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.FloatType);
    data.colorSpace = THREE.LinearSRGBColorSpace;
    data.needsUpdate = true;
    const flipped = new THREE.OrthographicCamera(-1, 1, -1, 1, 0, 2);
    flipped.position.z = 1;
    shown.render(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: data, side: THREE.DoubleSide })), flipped);
  };
  try {
    if (by === 'gl') {
      const { GlRenderer: Gl, renderShot } = await import('../../../src/lib/pathtracer/webgl2.ts');
      const renderer = Gl.create(document.createElement('canvas'));
      try {
        const time = ms > 0 ? { clock: { now: () => performance.now(), after: (wait: number, fn: () => void) => setTimeout(fn, wait) }, until: began + ms, shots: 1 } : undefined;
        const shot = await renderShot(renderer, scene, camera, picture, { exposure: look.exposure, ...(time ? { time } : {}) });
        show(shot.pixels);
        // The light the filter leaves of the samples' own, over the picture
        const mean = (pixels: Float32Array): number => pixels.reduce((sum, v, i) => (i % 4 === 3 ? sum : sum + Math.min(v, 100)), 0) / pixels.length;
        return { ms: performance.now() - began, samples: shot.samples, leftOut: shot.leftOut, kept: mean(shot.pixels) / mean(renderer.read()) };
      } finally {
        renderer.close();
      }
    }
    if (by === 'gpu') {
      const { Renderer, renderShot } = await import('../../../src/lib/pathtracer/index.ts');
      const renderer = await Renderer.create();
      try {
        const { device } = renderer;
        const shot = await renderShot(renderer, scene, camera, picture, { denoise: async (noisy) => (await import('../../../sandbox/denoiser.ts')).denoiserOn(device)(noisy) });
        show(shot.pixels);
        return { ms: performance.now() - began, samples: shot.samples };
      } finally {
        renderer.destroy();
      }
    }
    if (!three) return { ms: 0, why: 'a test scene has no three.js scene' };
    const through = new THREE.PerspectiveCamera(camera.fovY, width / height, 0.01, 1000);
    through.position.set(...camera.position);
    through.up.set(...camera.up);
    through.lookAt(...camera.target);
    shown.render(three, through);
    shown.getContext().finish();
    return { ms: performance.now() - began };
  } catch (error) {
    return { ms: performance.now() - began, why: error instanceof Error ? error.message : String(error) };
  }
}

const api = { load, against, beside, speed, reference, settle, lose, picture, still };
declare global {
  interface Window {
    webgl2: typeof api;
  }
}
window.webgl2 = api;

// ---- By hand

const controls = document.querySelector('#controls');
const report = document.querySelector('#report');
const query = new URLSearchParams(location.search);

function choice(label: string, options: string[], chosen: string): HTMLSelectElement {
  const select = document.createElement('select');
  select.title = label;
  for (const option of options) select.append(new Option(option, option, false, option === chosen));
  controls?.append(select);
  return select;
}

async function byHand(): Promise<void> {
  // (where a finger points, a phone: a light scene first, at the size of its screen)
  const phone = matchMedia('(pointer: coarse)').matches;
  const scene = choice('Scene', SCENES, query.get('scene') ?? (phone ? SCENES.find((name) => name === 'gems') : undefined) ?? SCENES[0] ?? 'cornell');
  // (device: the size the picture is shown at on this screen, with fewer pixels where a finger points than where a mouse does)
  const size = choice('Size', ['device', ...SIZES.map(([w, h]) => `${w}x${h}`)], query.get('size') ?? (phone ? 'device' : '640x360'));
  const by = choice('Renderer', ['both', 'webgl2', 'webgpu'], query.get('by') ?? ('gpu' in navigator ? 'both' : 'webgl2'));
  const bands = choice('Draws a frame (WebGL2)', ['1', '4', '16'], query.get('bands') ?? '1');
  const turning = document.createElement('button');
  turning.textContent = 'Turn';
  const changing = document.createElement('button');
  changing.textContent = 'Change the light';
  const losing = document.createElement('button');
  losing.textContent = 'Lose the context';
  controls?.append(turning, changing, losing);
  for (const select of [scene, size, by, bands]) {
    select.addEventListener('change', () => {
      location.search = new URLSearchParams({ scene: scene.value, size: size.value, by: by.value, bands: bands.value }).toString();
    });
  }
  const wide = Math.min(960, document.documentElement.clientWidth - 24);
  const fit = pictureSize(wide, Math.round((wide * 9) / 16), devicePixelRatio, phone ? 640 * 360 : 1280 * 720);
  const [width, height] = size.value === 'device' ? [fit.width, fit.height] : size.value.split('x').map(Number);
  if (!width || !height) throw new Error('No such size');
  if (report) report.textContent = 'Making the scene ready…';
  await frameShown();
  const began = performance.now();
  const { camera, scene: loaded } = await load(scene.value, query.get('camera') ?? '');
  const triangles = loaded.instances.reduce((sum, { mesh }) => sum + (loaded.meshes[mesh]?.indices?.length ?? (loaded.meshes[mesh]?.positions.length ?? 0) / 3) / 3, 0);
  const ready = performance.now() - began;
  // Each renderer with its canvas: WebGL2 first, WebGPU beside it. A frame of one is drawn after the other's is
  // done, so each one's time is its own.
  const drawns: { name: string; drawn: Drawn; times: number[]; first: number; samples: number; stoodAt: number; each: number[] }[] = [];
  const add = (name: string, drawn: Drawn): number => drawns.push({ name, drawn, times: [], first: 0, samples: 0, stoodAt: performance.now(), each: [] });
  if (by.value !== 'webgpu') add('WebGL2', orThree(scene.value, drawnByGl(scene.value, width, height, Number(bands.value), 'picture'), width, height, 'picture'));
  if (by.value !== 'webgl2') add('WebGPU', await drawnByGpu(scene.value, width, height, by.value === 'both' ? 'beside' : 'picture'));
  if (by.value !== 'both') document.querySelector('#beside')?.remove();
  // The view: turned by dragging, nearer and further by the wheel or two fingers
  let [yaw, pitch, zoom, auto] = [0, 0, 1, false];
  const held = new Map<number, { x: number; y: number }>();
  window.addEventListener('pointerdown', (event) => {
    if (event.target instanceof HTMLCanvasElement) held.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });
  window.addEventListener('pointerup', (event) => held.delete(event.pointerId));
  window.addEventListener('pointercancel', (event) => held.delete(event.pointerId));
  window.addEventListener('pointermove', (event) => {
    const was = held.get(event.pointerId);
    if (!was) return;
    const others = [...held.entries()].filter(([id]) => id !== event.pointerId).map(([, at]) => at);
    const other = others[0];
    if (other) zoom = Math.max(0.2, Math.min(5, (zoom * Math.hypot(was.x - other.x, was.y - other.y)) / Math.max(1, Math.hypot(event.clientX - other.x, event.clientY - other.y))));
    else [yaw, pitch] = [yaw - (event.clientX - was.x) * 0.008, pitch + (event.clientY - was.y) * 0.008];
    held.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });
  window.addEventListener(
    'wheel',
    (event) => {
      if (!(event.target instanceof HTMLCanvasElement)) return;
      event.preventDefault();
      zoom = Math.max(0.2, Math.min(5, zoom * Math.exp(event.deltaY * 0.001)));
    },
    { passive: false }
  );
  turning.addEventListener('click', () => (auto = !auto));
  // The first light turned about the upright axis, or without lights the first material darker and lighter: each
  // frame another scene that differs by that alone
  let [alter, altered] = [false, 0];
  changing.addEventListener('click', () => (alter = !alter));
  const first = sceneOf(scene.value).scene;
  const change = (): void => {
    altered++;
    const one = sceneOf(scene.value);
    const [c, z] = [Math.cos(altered * 0.02), Math.sin(altered * 0.02)];
    const about = (v: readonly [number, number, number]): [number, number, number] => [c * v[0] + z * v[2], v[1], c * v[2] - z * v[0]];
    const light = first.lights?.[0];
    const material = first.materials[0];
    if (first.meshes.some((mesh) => mesh.rest)) {
      // (a mesh at rest somewhere: swayed sideways, more the higher a vertex is)
      one.scene = { ...first, meshes: first.meshes.map((mesh) => (mesh.rest ? { ...mesh, positions: mesh.rest.map((value, k) => (k % 3 === 0 ? value + 0.25 * z * (mesh.rest?.[k + 1] ?? 0) : value)) } : mesh)) };
    } else if (light) one.scene = { ...first, lights: [light.kind === 'point' ? { ...light, position: about(light.position) } : { ...light, direction: about(light.direction) }, ...(first.lights ?? []).slice(1)] };
    else if (material) one.scene = { ...first, materials: [{ ...material, baseColor: [material.baseColor[0] * (0.6 + 0.4 * c), material.baseColor[1] * (0.6 + 0.4 * c), material.baseColor[2] * (0.6 + 0.4 * c)] }, ...first.materials.slice(1)] };
  };
  losing.addEventListener('click', () => {
    const extension = gl?.gl.getExtension('WEBGL_lose_context');
    extension?.loseContext();
    setTimeout(() => extension?.restoreContext(), 1000);
  });
  const table = document.querySelector('#table');
  const cell = (text: string): HTMLTableCellElement => {
    const one = document.createElement('td');
    one.textContent = text;
    return one;
  };
  // What to send back: a line for each scene tried, kept from one scene to the next
  const send = document.querySelector('#send');
  const copy = document.querySelector('#copy');
  const sent = (): string => Object.keys(localStorage).filter((key) => key.startsWith('webgl2:')).sort().map((key) => localStorage.getItem(key) ?? '').join('\n');
  copy?.addEventListener('click', () => {
    if (!(send instanceof HTMLTextAreaElement)) return;
    send.select();
    // (a page that is not served securely has no clipboard to write to: the text stays selected for copying by hand)
    navigator.clipboard?.writeText(send.value).catch(() => {});
  });
  const moved = new Map<string, number[]>();
  const stood = new Map<string, number>();
  for (;;) {
    if (auto) yaw += 0.01;
    if (alter) change();
    const through = turned(camera, yaw, pitch, zoom);
    for (const one of drawns) {
      const from = performance.now();
      const samples = await one.drawn.frame(through);
      const took = performance.now() - from;
      if (one.first === 0) one.first = took;
      else one.times.push(took);
      if (one.times.length > 30) one.times.shift();
      if (samples === 0 && one.first !== took) moved.set(one.name, [...(moved.get(one.name) ?? []).slice(-60), took]);
      // (the samples five seconds after the picture last moved)
      if (samples > 0 && performance.now() - one.stoodAt >= 5000 && performance.now() - one.stoodAt < 6000) stood.set(one.name, samples);
      if (samples === 0) one.stoodAt = performance.now();
      // (the time a sample of the whole picture takes: from the frames that stand, which add samples to it)
      else if (samples > one.samples && one.samples > 0) one.each.push(took / (samples - one.samples));
      if (one.each.length > 30) one.each.shift();
      one.samples = samples;
    }
    const rows = [['', 'now', 'a frame', 'a sample, standing', 'first frame', ''], ...drawns.map((one) => [one.name, one.samples === 0 ? 'moving' : `standing ${((performance.now() - one.stoodAt) / 1000).toFixed(1)} s, ${one.samples} samples`, `${median(one.times).toFixed(1)} ms`, one.each.length > 0 ? `${median(one.each).toFixed(1)} ms` : '', `${(one.first / 1000).toFixed(2)} s`, one.drawn.note()])];
    table?.replaceChildren(
      ...rows.map((row) => {
        const line = document.createElement('tr');
        line.append(...row.map(cell));
        return line;
      })
    );
    if (report) report.textContent = `${scene.value}: ${triangles} triangles, ready in ${(ready / 1000).toFixed(2)} s; at most ${BOUNCES} bounces\n${navigator.userAgent}`;
    localStorage.setItem(
      `webgl2:${scene.value}`,
      `${scene.value} ${width}x${height}, ready ${(ready / 1000).toFixed(1)} s | ${drawns.map((one) => `${one.name}: moving ${median(moved.get(one.name) ?? []).toFixed(0)} ms a frame; 5 s after a stop ${(stood.get(one.name) ?? 0).toFixed(0)} samples; first frame ${(one.first / 1000).toFixed(1)} s; ${one.drawn.note()}`).join(' | ')}`
    );
    if (send instanceof HTMLTextAreaElement && document.activeElement !== send) send.value = `${navigator.userAgent}\n${sent()}`;
    await frameShown();
  }
}

if (!query.has('check')) {
  byHand().catch((error: unknown) => {
    if (report) report.textContent = `Failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
  });
}
