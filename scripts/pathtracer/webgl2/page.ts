// The page that tries the WebGL2 path tracer by hand (index.html; serve.ts serves it): a test scene, turned by
// dragging, drawn by the WebGL2 renderer or, with "webgpu", by the WebGPU one, with the time a frame takes and the
// samples the picture has. check.ts drives the same page (window.webgl2) for the numbers.
import { renderCpu } from '../../../src/lib/pathtracer/cpu/render.ts';
import { live as liveGl, type GlLive } from '../../../src/lib/pathtracer/gl/live.ts';
import { GlRenderer, type GlLook } from '../../../src/lib/pathtracer/gl/renderer.ts';
import { missing } from '../../../src/lib/pathtracer/gl/scene.ts';
import { prepareScene, type PreparedScene } from '../../../src/lib/pathtracer/prepare.ts';
import type { Camera, Scene } from '../../../src/lib/pathtracer/scene.ts';
import { RR_START, SEED } from '../../../src/lib/pathtracer/shot.ts';
import { testScene } from '../scenes.ts';

const SCENES = ['cornell', 'textured', 'materials', 'conductor_lit'];
const SIZES: [number, number][] = [
  [640, 360],
  [960, 540],
  [480, 270],
  [320, 180]
];
/** The most surfaces a path scatters at (?bounces=) */
const BOUNCES = Number(new URLSearchParams(location.search).get('bounces') ?? 12);
const LOOK: GlLook = { exposure: 1, neutral: true };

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
  prepared: PreparedScene;
  camera: Camera;
}
const made = new Map<string, Made>();
function sceneOf(name: string): Made {
  let one = made.get(name);
  if (!one) {
    const { scene, camera } = testScene(name);
    one = { scene, prepared: prepareScene(scene), camera };
    made.set(name, one);
  }
  return one;
}

/** A canvas of that size in place of the page's */
function canvasOf(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.id = 'picture';
  [canvas.width, canvas.height] = [width, height];
  document.querySelector('#picture')?.replaceWith(canvas);
  return canvas;
}

let gl: GlRenderer | undefined;

function drawnByGl(name: string, width: number, height: number, bands = 1): Drawn & { renderer: GlRenderer; live: GlLive } {
  const { prepared, camera: first } = sceneOf(name);
  const renderer = GlRenderer.create(canvasOf(width, height));
  gl = renderer;
  const built = renderer.build(prepared, first);
  const live = liveGl(renderer, { width, height, samples: 1, bounces: BOUNCES }, LOOK, { target: 33, steps: [2, 3, 4], bands });
  const lacks = missing(prepared);
  return {
    renderer,
    live,
    frame: (camera) => live.frame(prepared, camera),
    shown() {
      renderer.show(LOOK);
      return pixelsOf(renderer.gl.canvas instanceof HTMLCanvasElement ? renderer.gl.canvas : canvasOf(width, height));
    },
    note: () => `WebGL2: shaders built in ${built.toFixed(0)} ms (this call; the driver may go on in the first frame), ${(renderer.bytes / 2 ** 20).toFixed(1)} MB on the device, moving at 1/${live.state().step} size with ${live.state().each} samples a frame, context lost ${renderer.losses} times${lacks ? `, not drawn yet: features ${lacks.toString(2)}` : ''}`,
    close: () => renderer.close()
  };
}

async function drawnByGpu(name: string, width: number, height: number): Promise<Drawn> {
  const { scene } = sceneOf(name);
  const canvas = canvasOf(width, height);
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
    LOOK
  );
  return {
    async frame(camera) {
      const samples = await picture.frame(scene, camera);
      await renderer.device.queue.onSubmittedWorkDone();
      return samples;
    },
    shown() {
      if (last) renderer.show(last, width, height, LOOK);
      return pixelsOf(canvas);
    },
    note: () => 'WebGPU, with Open Image Denoise',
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
async function speed(name: string, width: number, height: number, samples: number, by: 'gl' | 'gl-sobol' | 'gpu' | 'gpu-plain'): Promise<{ ms: number; first: number }> {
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
    for (let run = 0; run < 4; run++) {
      const began = performance.now();
      renderer.begin(prepared, camera, { ...options, frame: run, sampler: by === 'gl-sobol' ? 'sobol' : 'independent' });
      for (let k = 0; k < samples; k++) renderer.add(1);
      await renderer.done();
      runs.push((performance.now() - began) / samples);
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
  const { prepared, camera } = sceneOf(name);
  const canvas = canvasOf(width, height);
  const renderer = GlRenderer.create(canvas);
  renderer.begin(prepared, camera, { width, height, maxBounces: BOUNCES, rrStart: RR_START, seed: 7, frame: 99 });
  for (let k = 0; k < samples; k += 8) {
    renderer.add(8);
    await renderer.done();
  }
  renderer.show(LOOK, true);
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

const api = { against, beside, speed, reference, settle, lose, picture };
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
  const scene = choice('Scene', SCENES, query.get('scene') ?? 'cornell');
  const size = choice('Size', SIZES.map(([w, h]) => `${w}x${h}`), query.get('size') ?? '640x360');
  const by = choice('Renderer', ['webgl2', 'webgpu'], query.get('by') ?? 'webgl2');
  const bands = choice('Draws a frame', ['1', '4', '16'], query.get('bands') ?? '1');
  const turning = document.createElement('button');
  turning.textContent = 'Turn';
  const losing = document.createElement('button');
  losing.textContent = 'Lose the context';
  controls?.append(turning, losing);
  for (const select of [scene, size, by, bands]) {
    select.addEventListener('change', () => {
      location.search = new URLSearchParams({ scene: scene.value, size: size.value, by: by.value, bands: bands.value }).toString();
    });
  }
  const [width, height] = size.value.split('x').map(Number);
  if (!width || !height) throw new Error('No such size');
  const drawn = by.value === 'webgpu' ? await drawnByGpu(scene.value, width, height) : drawnByGl(scene.value, width, height, Number(bands.value));
  const canvas = document.querySelector('#picture');
  // The view: turned by dragging, nearer and further by the wheel or two fingers
  let [yaw, pitch, zoom, auto] = [0, 0, 1, false];
  const held = new Map<number, { x: number; y: number }>();
  canvas?.addEventListener('pointerdown', (event) => {
    if (event instanceof PointerEvent) held.set(event.pointerId, { x: event.clientX, y: event.clientY });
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
  canvas?.addEventListener('wheel', (event) => {
    if (!(event instanceof WheelEvent)) return;
    event.preventDefault();
    zoom = Math.max(0.2, Math.min(5, zoom * Math.exp(event.deltaY * 0.001)));
  });
  turning.addEventListener('click', () => (auto = !auto));
  losing.addEventListener('click', () => {
    const extension = gl?.gl.getExtension('WEBGL_lose_context');
    extension?.loseContext();
    setTimeout(() => extension?.restoreContext(), 1000);
  });
  const { camera } = sceneOf(scene.value);
  const times: number[] = [];
  let stoodAt = performance.now();
  let stoodFor = 0;
  for (;;) {
    if (auto) yaw += 0.01;
    const began = performance.now();
    const samples = await drawn.frame(turned(camera, yaw, pitch, zoom));
    times.push(performance.now() - began);
    if (times.length > 30) times.shift();
    if (samples === 0) stoodAt = performance.now();
    else stoodFor = (performance.now() - stoodAt) / 1000;
    if (report) report.textContent = `${samples === 0 ? 'moving' : `standing for ${stoodFor.toFixed(1)} s: ${samples} samples`}\na frame: ${median(times).toFixed(1)} ms (${(1000 / Math.max(median(times), 1)).toFixed(0)} a second at most)\n${drawn.note()}\n${navigator.userAgent}`;
    await frameShown();
  }
}

if (!query.has('check')) {
  byHand().catch((error: unknown) => {
    if (report) report.textContent = `Failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
  });
}
