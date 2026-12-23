import { describe, expect, it } from 'vitest';
import { filmWith, reachFor } from './film.ts';
import type { Camera, RenderOptions, Scene } from './scene.ts';
import { cornell } from './test-scenes.ts';

const { scene, camera } = cornell();
const picture = { width: 1, height: 1, samples: 16, bounces: 4 };

/** A renderer whose frame n is the picture [n + 1, 0, 0, 1] over a first surface of colour 0.48, and what it was asked */
function renderer() {
  const asked: { options: RenderOptions; scene: Scene }[] = [];
  let frame = 0;
  return {
    asked,
    device: { lost: new Promise<GPUDeviceLostInfo>(() => {}) },
    render(given: Scene, _camera: Camera, options: RenderOptions) {
      frame = asked.length;
      asked.push({ options, scene: given });
      return Promise.resolve({ done: true, passes: 0, dispatches: 0, dropped: 0, cutoff: 0 });
    },
    read: () => Promise.resolve(new Float32Array([frame + 1, 0, 0, 1])),
    guides: () => Promise.resolve({ albedo: new Float32Array([0.48, 0.48, 0.48, 1]), normal: new Float32Array([0, 0, 1, 1]) }),
    // (what stands for a frame's surfaces: its number)
    surfaces: () => Promise.resolve(frame)
  };
}

/** What joins frames, as the mean of a frame's light and that of the frames it is given, and what it holds */
function joining(reach: number) {
  const held = new Set<number>();
  const joins: number[][] = [];
  const lights = new Map<number, Float32Array>();
  return {
    reach,
    held,
    joins,
    keep(frame: number, light: Float32Array): number {
      held.add(frame);
      lights.set(frame, light.slice());
      return frame;
    },
    drop(frame: number) {
      held.delete(frame);
    },
    join(frame: number, before: number[], after: number[]) {
      const all = [frame, ...before, ...after];
      joins.push([...before.toReversed(), frame, ...after]);
      const sum = all.reduce((s, n) => s + (lights.get(n)?.[0] ?? 0), 0);
      return Promise.resolve(new Float32Array([sum / all.length, 0, 0, all.length]));
    }
  };
}

const denoise = (noisy: { pixels: Float32Array }) => Promise.resolve(noisy.pixels.slice());
const reds = (frames: Float32Array[]): number[] => frames.map((pixels) => Math.round((pixels[0] ?? 0) * 1000) / 1000);

describe('a film', () => {
  it('gives a frame once the frames after it are drawn, joined with those around it, and the last ones at its end', async () => {
    const frames = joining(2);
    const made = filmWith(renderer(), picture, denoise, frames);
    const given: number[][] = [];
    for (let i = 0; i < 5; i++) given.push(reds(await made.add(scene, camera)));
    // Frame n is n + 1: the mean of what is around it
    expect(given).toEqual([[], [], [2], [2.5], [3]]);
    expect(reds(await made.end())).toEqual([3.5, 4]);
    expect(frames.joins).toEqual([[0, 1, 2], [0, 1, 2, 3], [0, 1, 2, 3, 4], [1, 2, 3, 4], [2, 3, 4]]);
  });

  it('gives each pixel 1 as its fourth, and its light by the colour of its first surface again', async () => {
    const made = filmWith(renderer(), picture, denoise, joining(1));
    await made.add(scene, camera);
    const [first] = await made.end();
    expect(Array.from(first ?? [], (x) => Math.round(x * 1000) / 1000)).toEqual([1, 0, 0, 1]);
  });

  it('draws each frame with all its samples, with one seed while the camera stands still and another for each frame it has moved', async () => {
    const tracer = renderer();
    const made = filmWith(tracer, picture, denoise, joining(1));
    const moved = { ...camera, position: [camera.position[0] + 1, camera.position[1], camera.position[2]] satisfies Camera['position'] };
    for (const through of [camera, camera, moved, moved, camera]) await made.add(scene, through);
    expect(tracer.asked.map(({ options }) => [options.samples, options.seed, options.frame])).toEqual([[16, 1, 0], [16, 1, 0], [16, 1, 1], [16, 1, 1], [16, 1, 2]]);
  });

  it('holds no frame that no later frame reaches, and none after it is closed', async () => {
    const frames = joining(2);
    const made = filmWith(renderer(), picture, denoise, frames);
    for (let i = 0; i < 8; i++) await made.add(scene, camera);
    // Frames 0 to 5 are given; 6 and 7 wait, and reach back to 4
    expect([...frames.held]).toEqual([4, 5, 6, 7]);
    made.close();
    expect(frames.held.size).toBe(0);
  });

  it('tells a mesh that has moved where it was in the first frame, and leaves one that has not as it is', async () => {
    const tracer = renderer();
    const made = filmWith(tracer, picture, denoise, joining(1));
    const [mesh] = scene.meshes;
    if (!mesh) throw new Error('unreachable');
    const moved = { ...scene, meshes: [{ ...mesh, positions: mesh.positions.map((x) => x + 1) }, ...scene.meshes.slice(1)] };
    await made.add(scene, camera);
    await made.add(moved, camera);
    await made.add(scene, camera);
    expect(tracer.asked[0]?.scene).toBe(scene);
    expect(tracer.asked[1]?.scene.meshes[0]?.rest).toBe(mesh.positions);
    expect(tracer.asked[1]?.scene.meshes[1]).toBe(scene.meshes[1]);
    expect(tracer.asked[2]?.scene).toBe(scene);
  });

  it('ends with an error when the device is lost', async () => {
    const tracer = renderer();
    let lose: (info: GPUDeviceLostInfo) => void = () => {};
    const lost = new Promise<GPUDeviceLostInfo>((resolve) => (lose = resolve));
    const made = filmWith({ ...tracer, device: { lost }, render: () => new Promise(() => {}) }, picture, denoise, joining(1));
    const frame = made.add(scene, camera);
    lose({ message: 'gone', reason: 'unknown' });
    await expect(frame).rejects.toThrow('The GPU was lost: gone');
  });
});

describe("a film's reach", () => {
  it('is three frames on each side at 1280 × 720, and fewer where the frames would take more memory than a film may', () => {
    expect(reachFor(1280 * 720)).toBe(3);
    expect(reachFor(1920 * 1080)).toBe(3);
    expect(reachFor(2048 * 2048)).toBe(1);
  });
});
