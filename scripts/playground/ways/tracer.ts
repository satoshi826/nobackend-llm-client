// Our path tracer (src/lib/pathtracer) by its live picture (live.ts): frames that keep up while something moves; once
// nothing does, the samples of the same picture add up until it is finished.
//
// What stands still is taken out of three.js once; what moves, the sun and the sky are put beside it for each change, so
// that what did not move is not made ready again.
import { loadDenoiser } from 'oidn-webgpu';
import { Matrix4 } from 'three';
import weights from '../../../sandbox/denoiser/rt_hdr_alb_nrm_small.tza?url';
import { type Camera, type DenoiseOn, extractCamera, extractScene, type Live, live, type Look, GpuLost, Renderer, type Scene } from '../../../src/lib/pathtracer/index.ts';
import { FRAME_MS, MOVING_STEPS } from '../../../src/lib/pathtracer/live.ts';
import { APERTURE, type Drawing, type Frame, type MakeWorld, pixelsFor, type World } from './way.ts';

const MOST_PIXELS = 1_300_000;
const BOUNCES = 12;
/** The samples after which a picture is finished */
export const FINISHED = 2048;

/** The scene as the path tracer takes it, following the world: another object only where something changed */
function follower<S>({ scene, sun, movers, versions }: World<S>): () => Scene {
  const seen = { sun: -1, lamps: -1, places: -1 };
  /** Something of three.js's by itself, for extractScene */
  const alone = (what: Partial<Parameters<typeof extractScene>[0]>): Scene => extractScene({ matrixWorld: new Matrix4(), children: [], ...what }, [0, 0, 0]);
  let still = alone({});
  let own: { mesh: Scene['meshes'][number]; material: Scene['materials'][number] }[] = [];
  let sky: Pick<Scene, 'environment' | 'environmentMap'> = still;
  let whole = still;
  return () => {
    if (seen.sun === versions.sun && seen.lamps === versions.lamps && seen.places === versions.places) return whole;
    if (seen.lamps !== versions.lamps) {
      for (const mover of movers) mover.visible = false;
      const found = alone({ children: scene.children });
      for (const mover of movers) mover.visible = true;
      // Lamps change materials alone: the meshes stay the same objects, and are not made ready again
      still = seen.lamps < 0 ? found : { ...still, materials: found.materials };
      own = movers.map((mover, i) => {
        const { meshes, materials } = alone({ children: [Object.assign(mover.clone(false), { matrixWorld: new Matrix4() })] });
        const [mesh, material] = [meshes[0], materials[0]];
        if (!mesh || !material) throw new Error('What moves is not a mesh');
        // Its triangles name no material of their own: the instance does
        const { materials: _, ...shape } = mesh;
        return { mesh: own[i]?.mesh ?? shape, material };
      });
    }
    if (seen.sun !== versions.sun) sky = alone({ environment: scene.environment });
    Object.assign(seen, versions);
    whole = {
      ...still,
      environment: sky.environment,
      ...(sky.environmentMap ? { environmentMap: sky.environmentMap } : {}),
      lights: sun && sun.intensity > 0 ? alone({ children: [sun] }).lights : [],
      meshes: [...still.meshes, ...own.map(({ mesh }) => mesh)],
      materials: [...still.materials, ...own.map(({ material }) => material)],
      instances: [
        ...still.instances,
        ...movers.map(({ matrixWorld: { elements: e } }, i) => ({ mesh: still.meshes.length + i, material: still.materials.length + i, transform: new Float32Array([e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]]) }))
      ]
    };
    return whole;
  };
}

interface Engine {
  canvas: HTMLCanvasElement;
  resize(width: number, height: number): void;
  frame(frame: Frame): Promise<number>;
}

async function createEngine<S>(world: World<S>): Promise<Engine> {
  const canvas = document.createElement('canvas');
  const network = await (await fetch(weights)).arrayBuffer();
  // The picture shown last, to be put on the canvas once more
  let last: Parameters<Renderer['show']> | undefined;
  const gone = new WeakSet<GPUDevice>();
  // What lives on a device: made again on the same canvas once the device is lost
  const onDevice = async () => {
    const renderer = await Renderer.create(canvas);
    const { device } = renderer;
    void device.lost.then(() => gone.add(device));
    const denoiser = await loadDenoiser(network, { device, hdr: true });
    const denoise: DenoiseOn = async ({ width, height, light, albedo, normal }) => {
      const of = (data: GPUBuffer) => ({ data, width, height });
      const { output } = await denoiser.denoise({ color: of(light), albedo: of(albedo), normal: of(normal) }, { priority: 'throughput' });
      if (!(output.data instanceof GPUBuffer)) throw new Error('The denoiser gave no buffer on the device');
      return output.data;
    };
    const show = renderer.show.bind(renderer);
    renderer.show = (...given) => {
      last = given;
      show(...given);
    };
    return { renderer, device, denoise, show };
  };
  let { renderer, device, denoise, show } = await onDevice();
  const look: Look = { exposure: 1, neutral: true };
  const sceneFor = follower(world);
  let picture: Promise<Live> | undefined;
  // Without its caustics, light by mirrors and glass is what the paths from the eye find by themselves
  let caustics = true;
  const begin = (): void => {
    void picture?.then((old) => old.close());
    picture = live(renderer, { width: canvas.width, height: canvas.height, samples: 1, bounces: BOUNCES }, denoise, look, 'live', { steps: MOVING_STEPS, target: FRAME_MS, caustics });
  };
  return {
    canvas,
    resize(width, height) {
      const size = pixelsFor(width, height, MOST_PIXELS);
      if (picture && canvas.width === size.width && canvas.height === size.height) return;
      [canvas.width, canvas.height] = [size.width, size.height];
      begin();
    },
    async frame({ camera, exposure, effects, focus, drawn }) {
      if (picture && effects.caustics !== caustics) {
        caustics = effects.caustics;
        begin();
      }
      if (!picture) return 0;
      const brighter = look.exposure !== exposure;
      look.exposure = exposure;
      const through: Camera = extractCamera(camera);
      if (effects.lens) Object.assign(through, { lensRadius: APERTURE / 2, focusDistance: focus });
      try {
        const samples = await (await picture).frame(sceneFor(), through);
        if (last && (drawn || brighter)) show(...last);
        drawn?.(canvas);
        await device.queue.onSubmittedWorkDone();
        return samples;
      } catch (e) {
        // (what waits on the queue itself fails with the browser's own error)
        if (!(e instanceof GpuLost) && !gone.has(device)) throw e;
        // The GPU was lost: all of it anew, and the picture starts over
        last = undefined;
        picture = undefined;
        ({ renderer, device, denoise, show } = await onDevice());
        begin();
        return 0;
      }
    }
  };
}

export async function drawWithTracer<S>(create: MakeWorld<S>): Promise<Drawing<S>> {
  const world = create('glow');
  const engine = await createEngine(world);
  let samples = 0;
  let of = '';
  return {
    canvas: engine.canvas,
    world,
    has: { bloom: 'none', lens: 'switch', bounce: 'always', occlusion: 'always', contact: 'always', caustics: 'switch', fine: 'none' },
    resize(width, height) {
      samples = 0;
      engine.resize(width, height);
    },
    async draw(frame) {
      const { camera, exposure, effects, focus } = frame;
      const now = JSON.stringify([camera.matrixWorld.elements, camera.fov, exposure, effects.lens && focus, effects.caustics, world.versions]);
      if (samples >= FINISHED && of === now && !frame.drawn) return false;
      const [had, stood] = [samples, of === now];
      samples = await engine.frame(frame);
      of = now;
      return stood && samples === had && !frame.drawn ? 'working' : true;
    },
    note: () => (samples >= FINISHED ? `完成、${samples} サンプル` : samples > 0 ? `${samples} サンプル` : '追従中')
  };
}
