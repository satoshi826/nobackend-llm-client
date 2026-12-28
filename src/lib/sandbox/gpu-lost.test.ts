import { Document, NodeIO } from '@gltf-transform/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageInspection } from './client';

/** The pages asked for, and what the view answers to each in turn */
const pages: string[] = [];
let answers: object[] = [];
vi.mock('./carried', () => ({ view3dSource: async () => '', pathtracerSource: async () => '', pathtracerWebgl2Source: async () => '', playSource: async () => '', denoiserFile: async () => new Blob([]) }));
vi.mock('./inspect', () => ({
  inspectPage: async (html: string): Promise<PageInspection> => {
    pages.push(html);
    return { logs: [], text: '', scriptResult: JSON.stringify(answers.shift()) };
  }
}));

const WHY = 'The GPU was lost: vkQueueSubmit failed with VK_ERROR_DEVICE_LOST';
const image = `data:image/png;base64,${btoa('p')}`;

/** The view's module as a page that was just opened has it, and a scene to draw */
async function opened() {
  vi.resetModules();
  const doc = new Document();
  doc.getRoot().setDefaultScene(doc.createScene());
  return { ...(await import('./view-3d.on-use')), scene: { path: 'a.glb', files: { 'a.glb': await new NodeIO().writeBinary(doc) }, width: 64, height: 32 } };
}

beforeEach(() => {
  pages.length = 0;
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({}) } });
  vi.stubGlobal('VideoEncoder', { isConfigSupported: async () => ({ supported: true }) });
});

describe('a GPU lost while the path tracer drew', () => {
  it('is not tried again until the app is reloaded, and the next picture says why', async () => {
    const { shotPictures, canTrace, scene } = await opened();
    answers = [{ shots: [{ image, rasterized: WHY }], lost: WHY }, { shots: [{ image, rasterized: '' }] }];
    const draw = () => shotPictures(scene, () => 60_000, new AbortController().signal);
    expect(await canTrace()).toBe(true);
    expect(await draw()).toMatchObject([{ rasterized: WHY }]);
    expect(await canTrace()).toBe(false);
    await draw();
    expect(pages.map((p) => p.includes('"tracer":"webgpu"'))).toEqual([true, false]);
    expect(pages[1]).toContain(`"lost":"${WHY} (path tracing an earlier picture; it is not tried again until the app is reloaded)"`);
  });

  it('partway through a video has three.js draw it from its start, once', async () => {
    const { sceneVideo, scene } = await opened();
    answers = [{ error: WHY, lost: WHY }, { error: 'no room' }];
    await expect(sceneVideo({ ...scene, from: 0, to: 3, fps: 24, samples: 4 }, () => {}, new AbortController().signal)).rejects.toThrow('no room');
    expect(pages.map((p) => p.includes('"tracer":"webgpu"'))).toEqual([true, false]);
  });

  it('is another thing than a scene it does not take, after which it is tried again', async () => {
    const { shotPictures, scene } = await opened();
    answers = [{ shots: [{ image, rasterized: 'too large' }] }, { shots: [{ image, samples: 4, of: 4 }] }];
    for (let i = 0; i < 2; i++) await shotPictures(scene, () => 60_000, new AbortController().signal);
    expect(pages.every((p) => p.includes('"tracer":"webgpu"'))).toBe(true);
  });
});

it('draws with three.js where the browser never says whether it has WebGPU', async () => {
  const { shotPictures, scene } = await opened();
  vi.stubGlobal('navigator', { gpu: { requestAdapter: () => new Promise(() => {}) } });
  answers = [{ shots: [{ image, rasterized: 'no WebGPU' }] }];
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  const drawn = shotPictures(scene, () => 10_000, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(5000);
  vi.useRealTimers();
  expect(await drawn).toMatchObject([{ rasterized: 'no WebGPU' }]);
  expect(pages[0]).not.toContain('"tracer"');
});

describe('a browser that says it has no WebGPU', () => {
  it.each([['no navigator.gpu', {}], ['no adapter', { gpu: { requestAdapter: async () => null } }]])('has the WebGL2 path tracer draw a still, and three.js a video: %s', async (_, navigator) => {
    const { shotPictures, sceneVideo, canTrace, scene } = await opened();
    vi.stubGlobal('navigator', navigator);
    answers = [{ shots: [{ image, samples: 64, of: 64, webgl2: ['caustics'] }] }, { error: 'no room' }];
    expect(await canTrace()).toBe(false);
    expect(await shotPictures(scene, () => 10_000, new AbortController().signal)).toMatchObject([{ samples: 64, webgl2: ['caustics'] }]);
    await expect(sceneVideo({ ...scene, from: 0, to: 3, fps: 24, samples: 4 }, () => {}, new AbortController().signal)).rejects.toThrow('no room');
    expect(pages.map((p) => /"tracer":"(\w+)"/.exec(p)?.[1])).toEqual(['webgl2', undefined]);
  });

  it('waits once for a picture WebGL2 gives up as too slow: it is tried again only with more time for each pixel', async () => {
    const { shotPictures, scene } = await opened();
    vi.stubGlobal('navigator', {});
    const slow = { shots: [{ image, rasterized: 'too few samples' }], slow: true };
    answers = [slow, { shots: [{ image, rasterized: '' }] }, { shots: [{ image, rasterized: '' }] }, slow];
    const draw = (ms: number, side = 1) => shotPictures({ ...scene, width: scene.width * side }, () => ms, new AbortController().signal);
    await draw(10_000);
    await draw(10_000);
    await draw(30_000, 4);
    await draw(30_000);
    expect(pages.map((p) => p.includes('"tracer":"webgl2"'))).toEqual([true, false, false, true]);
    expect(pages[1]).toContain('"slow":"too few samples (path tracing an earlier picture)"');
  });

  it('does not try WebGL2 again where the browser draws it without a GPU, whatever the time', async () => {
    const { shotPictures, scene } = await opened();
    vi.stubGlobal('navigator', {});
    answers = [{ shots: [{ image, rasterized: 'no GPU' }], slow: 'always' }, { shots: [{ image, rasterized: '' }] }];
    await shotPictures(scene, () => 10_000, new AbortController().signal);
    await shotPictures(scene, () => 600_000, new AbortController().signal);
    expect(pages.map((p) => p.includes('"tracer":"webgl2"'))).toEqual([true, false]);
    expect(pages[1]).toContain('"slow":"no GPU"');
  });

  it('has three.js draw after a lost GPU', async () => {
    const { shotPictures, scene } = await opened();
    vi.stubGlobal('navigator', {});
    answers = [{ shots: [{ image, rasterized: WHY }], lost: WHY }, { shots: [{ image, rasterized: '' }] }];
    for (let i = 0; i < 2; i++) await shotPictures(scene, () => 10_000, new AbortController().signal);
    expect(pages.map((p) => p.includes('"tracer"'))).toEqual([true, false]);
  });
});
