import { describe, expect, it } from 'vitest';
import type { VideoJob } from './shell';
import { parseVideo } from './view-3d.on-use';

const job: VideoJob = { title: '', path: 'a.glb', files: {}, out: '/user/a.mp4', width: 64, height: 32, samples: 16, from: 5, to: 7, fps: 24, still: [] };
const data = new Blob(['abcdef']);
const told = { frames: [[3, 0, true], [2, 2, false], [1, 1, false]], description: btoa('avcC'), color: { primaries: 'bt709', transfer: 3, fullRange: true }, poster: `data:image/webp;base64,${btoa('p')}` };
const parsed = (o: object = {}) => parseVideo(JSON.stringify({ ...told, ...o }), data, job);

describe('the encoded video the 3D view sends back', () => {
  it('is taken with its size and rate as asked, whatever the view says of them', () => {
    expect(parsed({ width: 9000 })?.encoded).toEqual({
      width: 64,
      height: 32,
      fps: 24,
      description: new Uint8Array([97, 118, 99, 67]),
      color: { primaries: 'bt709', transfer: '', matrix: '', fullRange: true },
      frames: [{ bytes: 3, shown: 0, key: true }, { bytes: 2, shown: 2, key: false }, { bytes: 1, shown: 1, key: false }],
      data
    });
    expect(parsed({ poster: 'https://x.example/a.png' })?.poster).toBeUndefined();
    expect(parsed({ rasterized: 'no WebGPU' })?.rasterized).toBe('no WebGPU');
  });

  it('is none where a frame is missing, there twice or out of range, or their sizes are not those of the data', () => {
    for (const frames of [[[3, 0, true], [3, 1, false]], [[3, 0, true], [2, 1, false], [1, 1, false]], [[3, 0, true], [2, 1, false], [1, 3, false]], [[3, 0, true], [2, 1, false], [2, 2, false]], [[3, 0, true], [4, 1, false], [-1, 2, false]]])
      expect(parsed({ frames }), JSON.stringify(frames)).toBeUndefined();
    expect(parsed({ description: '<x>' })).toBeUndefined();
    expect(parseVideo('', data, job)).toBeUndefined();
  });
});
