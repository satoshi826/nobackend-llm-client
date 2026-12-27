// three.js as it comes: its WebGPU renderer with antialiasing and filtered shadow maps. Nothing is added to make up for
// what it does not do (light from wall to wall, light from what glows): that difference is what the page is for.
import { NeutralToneMapping, PCFShadowMap } from 'three';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { convertToTexture, pass, uniform } from 'three/tsl';
import { type Camera, RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { withDevice } from './devices.ts';
import { LIGHT_PIXELS, APERTURE, bloomFor, type Drawing, type MakeWorld, pixelsFor } from './way.ts';

const MOST_PIXELS = 3_700_000;

export async function drawWithThree<S>(create: MakeWorld<S>): Promise<Drawing<S>> {
  const world = create('lamps');
  const { scene } = world;
  const renderer = new WebGPURenderer({ antialias: true });
  const [, device] = await withDevice(() => renderer.init());
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.toneMapping = NeutralToneMapping;
  // Where the page's glow or lens is switched on, a frame is drawn into a texture first, and three.js's own nodes over it
  const [strength, radius, threshold, focus, depth, spread] = [uniform(0), uniform(0), uniform(1), uniform(1), uniform(1), uniform(1)];
  let pipeline: { of: string; made: RenderPipeline } | null = null;
  const pipelineFor = (camera: Camera, glows: boolean, lens: boolean): RenderPipeline => {
    const of = `${glows} ${lens}`;
    if (pipeline?.of === of) return pipeline.made;
    pipeline?.made.dispose();
    const drawn = pass(scene, camera, { samples: 4 });
    const colour = drawn.getTextureNode('output');
    const sharp = lens ? convertToTexture(dof(colour, drawn.getViewZNode(), focus, depth, spread)) : colour;
    const made = new RenderPipeline(renderer, glows ? sharp.add(bloom(sharp, strength, radius, threshold)) : sharp);
    pipeline = { of, made };
    return made;
  };
  return {
    canvas: renderer.domElement,
    world,
    has: { bloom: 'switch', lens: 'switch', bounce: 'none', occlusion: 'none', contact: 'none', caustics: 'none', fine: 'switch' },
    resize(width, height, fine) {
      renderer.setPixelRatio(pixelsFor(width, height, fine ? MOST_PIXELS : LIGHT_PIXELS).ratio);
      renderer.setSize(width, height, false);
    },
    async draw({ camera, exposure, effects, focus: far, drawn }) {
      renderer.toneMappingExposure = exposure;
      if (effects.bloom || effects.lens) {
        const glow = bloomFor(exposure);
        [strength.value, radius.value, threshold.value] = [glow.strength, glow.radius, glow.threshold];
        // three.js's lens is told in its own terms: where it is sharp, over how long a way it blurs, how far at most
        [focus.value, depth.value, spread.value] = [far, far * 0.9, APERTURE * 45];
        pipelineFor(camera, effects.bloom, effects.lens).render();
      } else renderer.render(scene, camera);
      drawn?.(renderer.domElement);
      await device.queue.onSubmittedWorkDone();
      return true;
    },
    note: () => ''
  };
}
