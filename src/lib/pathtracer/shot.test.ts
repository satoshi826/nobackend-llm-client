import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Camera, RenderOptions, Scene } from './scene.ts';
import { renderShot, SHOW_EVERY, type Shot } from './shot.ts';
import { cornell } from './test-scenes.ts';
import { awakeClock, type Clock } from '../../../sandbox/clock.js';

const { scene, camera } = cornell();
const picture = { width: 8, height: 6, samples: 64, bounces: 4 };

/** A renderer that takes `first` ms for a scene's first sample and `each` ms for every other, and can lose its device */
function renderer(first: number, each: number) {
  const asked: number[] = [];
  let done = 0;
  let lose: (info: GPUDeviceLostInfo) => void = () => {};
  const lost = new Promise<GPUDeviceLostInfo>((resolve) => (lose = resolve));
  return {
    asked,
    lose: (message: string) => lose({ message, reason: 'unknown' }),
    device: { lost },
    guides: () => Promise.resolve({ albedo: new Float32Array([0.5]), normal: new Float32Array([1]) }),
    async render(_scene: Scene, _camera: Camera, options: RenderOptions) {
      asked.push(options.samples);
      await new Promise((resolve) => setTimeout(resolve, done ? each * (options.samples - done) : first + each * (options.samples - 1)));
      done = options.samples;
      return { done: true, passes: 0, dispatches: 0, dropped: 0, cutoff: 0 };
    },
    read: () => Promise.resolve(new Float32Array([done]))
  };
}

/** The shot's end, with the clock run on until then */
async function ended<T>(shot: Promise<T>): Promise<T> {
  let settled = false;
  const watched = shot.finally(() => (settled = true));
  watched.catch(() => {});
  while (!settled) await vi.advanceTimersByTimeAsync(1);
  return watched;
}

describe('a shot', () => {
  let clock: Clock;
  beforeEach(() => {
    vi.useFakeTimers();
    clock = awakeClock();
  });
  afterEach(() => {
    clock.stop();
    vi.useRealTimers();
  });

  it('takes all the samples of the picture, a step at most as many again as it has', async () => {
    const tracer = renderer(500, 10);
    const shot = await ended(renderShot(tracer, scene, camera, picture));
    expect(tracer.asked).toEqual([1, 2, 4, 8, 16, 32, 64]);
    expect(shot).toEqual({ pixels: new Float32Array([64]), samples: 64, of: 64 });
  });

  it('ends when its share of the time is over, with the samples the pace of the last step said would fit', async () => {
    const tracer = renderer(500, 10);
    const start = Date.now();
    // Its first sample is there after 500 ms; half of the 500 ms left is this shot's
    const shot = await ended(renderShot(tracer, scene, camera, { ...picture, samples: 1000 }, { time: { clock, until: 1000, shots: 2 } }));
    expect(tracer.asked).toEqual([1, 2, 4, 8, 16, 26]);
    expect(shot.samples).toBe(26);
    expect(shot.of).toBe(1000);
    expect(Date.now() - start).toBeLessThanOrEqual(760);
  });

  it('takes as many samples in its time when the browser suspends the page for a minute in it', async () => {
    const taken = async (suspended: boolean) => {
      const clock = awakeClock();
      const tracer = renderer(500, 10);
      const shot = ended(renderShot(tracer, scene, camera, { ...picture, samples: 100000 }, { time: { clock, until: 10_000, shots: 1 } }));
      if (suspended) setTimeout(() => vi.setSystemTime(Date.now() + 60_000), 4000);
      const { samples } = await shot;
      clock.stop();
      return samples;
    };
    const all = await taken(false);
    expect(all).toBeGreaterThan(900);
    // (a second of it is taken for time the page ran)
    expect(await taken(true)).toBeGreaterThan(all - 110);
  });

  it('takes the noise out of the picture it ends with, given the first surfaces under the pixels, and says why where that failed', async () => {
    const tracer = renderer(100, 10);
    const given: unknown[] = [];
    const shot = await ended(
      renderShot(tracer, scene, camera, picture, {
        denoise(noisy) {
          given.push(noisy);
          return Promise.resolve(new Float32Array([7]));
        }
      })
    );
    expect(given).toEqual([{ width: 8, height: 6, pixels: new Float32Array([64]), albedo: new Float32Array([0.5]), normal: new Float32Array([1]) }]);
    expect(shot).toEqual({ pixels: new Float32Array([7]), samples: 64, of: 64 });
    const kept = await ended(renderShot(renderer(100, 10), scene, camera, picture, { denoise: () => Promise.reject(new Error('no room')) }));
    expect(kept).toEqual({ pixels: new Float32Array([64]), samples: 64, of: 64, denoiseFailed: 'no room' });
  });

  it('fails where its time allows no first sample, and where the device is lost', async () => {
    const slow = renderer(5000, 10);
    await expect(ended(renderShot(slow, scene, camera, picture, { time: { clock, until: 1000, shots: 1 } }))).rejects.toThrow(/no sample/);
    const tracer = renderer(100, 10);
    const shot = renderShot(tracer, scene, camera, picture);
    await vi.advanceTimersByTimeAsync(150);
    tracer.lose('gone');
    await expect(ended(shot)).rejects.toThrow('The GPU was lost: gone');
  });

  it('says that the device was lost where a call failed before that was said, in the denoising too, and not where it only failed', async () => {
    const failing = (says: string | undefined, denoised: boolean) => {
      const tracer = renderer(100, 10);
      const fail = async () => {
        if (says) setTimeout(() => tracer.lose(says), 20);
        throw new Error('A valid external Instance reference no longer exists.');
      };
      return ended(renderShot({ ...tracer, ...(denoised ? {} : { render: fail }) }, scene, camera, picture, { denoise: fail }));
    };
    const why = 'vkQueueSubmit failed with VK_ERROR_DEVICE_LOST';
    for (const denoised of [false, true]) await expect(failing(`${why}\n at CheckVkSuccessImpl`, denoised)).rejects.toMatchObject({ name: 'GpuLost', message: `The GPU was lost: ${why}` });
    await expect(failing(undefined, false)).rejects.toMatchObject({ name: 'Error', message: 'A valid external Instance reference no longer exists.' });
  });

  it('hands the picture on as it gathers, in steps no longer than the time between, and ends with what it has once aborted', async () => {
    const tracer = renderer(100, 20);
    const stop = new AbortController();
    const seen: Shot[] = [];
    const times: number[] = [];
    const shot = await ended(
      renderShot(
        tracer,
        scene,
        camera,
        { ...picture, samples: 10000 },
        {
          signal: stop.signal,
          shown(gathered) {
            seen.push(gathered);
            times.push(Date.now());
            if (seen.length === 4) stop.abort();
          }
        }
      )
    );
    // 20 ms a sample: a step of 12 samples at most
    expect(Math.max(...tracer.asked.map((samples, i) => samples - (tracer.asked[i - 1] ?? 0)))).toBe(Math.floor(SHOW_EVERY / 20));
    expect(seen).toHaveLength(4);
    for (const [i, time] of times.entries()) if (i > 0) expect(time - (times[i - 1] ?? 0)).toBeGreaterThanOrEqual(SHOW_EVERY);
    // The step that was under way when it was aborted is the last
    expect(tracer.asked.filter((samples) => samples > (seen[3]?.samples ?? 0))).toHaveLength(1);
    expect(shot.samples).toBe(tracer.asked.at(-1));
  });
});
