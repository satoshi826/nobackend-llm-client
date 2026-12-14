// What the sandbox probe runs where it is put (a page's main thread or a worker): whether WebGPU is there, and one
// render of a test scene with its times and a hash of its bits. Bundled into one classic script by probe.ts.
import { Renderer } from '../../../src/lib/pathtracer/gpu/renderer.ts';
import { testScene } from '../scenes.ts';

interface Config {
  scene: string;
  width: number;
  height: number;
  samples: number;
}

/** FNV-1a over the bytes: crypto.subtle is not needed, so the hash does not depend on a secure context */
function hash(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Timer and frame callbacks that arrive in ms milliseconds: what a throttled frame would show */
async function clocks(ms: number): Promise<{ timeouts: number; frames: number }> {
  let timeouts = 0;
  let frames = 0;
  let going = true;
  const tick = (): void => {
    timeouts++;
    if (going) setTimeout(tick, 0);
  };
  setTimeout(tick, 0);
  const frame = (): void => {
    frames++;
    if (going) requestAnimationFrame(frame);
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(frame);
  // Not a timer of its own: a throttled one would stretch the window it measures
  const start = performance.now();
  const channel = new MessageChannel();
  await new Promise<void>((done) => {
    channel.port1.onmessage = () => {
      if (performance.now() - start >= ms) done();
      else channel.port2.postMessage(0);
    };
    channel.port2.postMessage(0);
  });
  going = false;
  return { timeouts, frames };
}

export async function probe(cfg: Config): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {
    thread: typeof document === 'undefined' ? 'worker' : 'main',
    origin: self.origin,
    secure: self.isSecureContext,
    gpu: 'gpu' in navigator && Boolean(navigator.gpu)
  };
  if (!out.gpu) return out;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    out.adapter = adapter ? `${adapter.info.vendor} ${adapter.info.architecture}`.trim() : null;
    if (!adapter) return out;
    const { scene, camera } = testScene(cfg.scene);
    let t = performance.now();
    const renderer = await Renderer.create();
    out.createMs = performance.now() - t;
    t = performance.now();
    const result = await renderer.render(scene, camera, { width: cfg.width, height: cfg.height, samples: cfg.samples, maxBounces: 8, rrStart: 3, seed: 1, frame: 0 });
    out.renderMs = performance.now() - t;
    t = performance.now();
    const pixels = await renderer.read();
    out.readMs = performance.now() - t;
    renderer.destroy();
    out.result = result;
    out.floats = pixels.length;
    out.hash = hash(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
    out.clocks = await clocks(1000);
  } catch (error) {
    out.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  }
  return out;
}
