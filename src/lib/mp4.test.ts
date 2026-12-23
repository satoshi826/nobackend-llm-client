import { describe, expect, it } from 'vitest';
import { mp4Of, type EncodedVideo } from './mp4';

const HOLDS = new Set(['moov', 'trak', 'mdia', 'minf', 'dinf', 'stbl']);
/** Every box of a file by its path, with its content */
function boxes(b: Uint8Array, at = ''): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 0;
  while (i < b.length) {
    const size = view.getUint32(i);
    const path = `${at}${String.fromCharCode(...b.subarray(i + 4, i + 8))}`;
    const content = b.subarray(i + 8, i + size);
    out.set(path, content);
    if (HOLDS.has(path.split('/').at(-1) ?? '')) for (const [k, v] of boxes(content, `${path}/`)) out.set(k, v);
    i += size;
  }
  expect(i, 'the boxes fill what holds them').toBe(b.length);
  return out;
}
const numbers = (b: Uint8Array | undefined) => {
  if (!b) throw new Error('no such box');
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return Array.from({ length: Math.floor(b.length / 4) }, (_, i) => view.getInt32(i * 4));
};

const video = (shown: number[]): EncodedVideo => ({
  width: 320,
  height: 180,
  fps: 24,
  description: new Uint8Array([1, 100, 0, 31]),
  color: { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: '', fullRange: true },
  frames: shown.map((n, i) => ({ bytes: i + 1, shown: n, key: i === 0 })),
  data: new Blob([Uint8Array.from({ length: (shown.length * (shown.length + 1)) / 2 }, (_, i) => i + 1)])
});

describe('an MP4 of encoded frames', () => {
  it('says how to play them before them: how long each is shown, their sizes, the key frames, and where the first is', async () => {
    const file = new Uint8Array(await mp4Of(video([0, 1, 2])).arrayBuffer());
    const all = boxes(file);
    expect([...all.keys()].filter((k) => !k.includes('/'))).toEqual(['ftyp', 'moov', 'mdat']);
    expect(all.get('mdat')).toEqual(Uint8Array.from([1, 2, 3, 4, 5, 6]));
    const stbl = 'moov/trak/mdia/minf/stbl/';
    expect(numbers(all.get(`${stbl}stts`))).toEqual([0, 1, 3, 1000]);
    expect(numbers(all.get(`${stbl}stsz`))).toEqual([0, 0, 3, 1, 2, 3]);
    expect(numbers(all.get(`${stbl}stss`))).toEqual([0, 1, 1]);
    expect(all.has(`${stbl}ctts`)).toBe(false);
    const [, , start = 0] = numbers(all.get(`${stbl}stco`));
    expect([...file.subarray(start, start + 6)]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(numbers(all.get('moov/trak/mdia/mdhd')).slice(3, 5)).toEqual([24_000, 3000]);
    const entry = String.fromCharCode(...(all.get(`${stbl}stsd`) ?? []));
    expect(entry).toContain('avcC\x01d\x00\x1f');
    expect(entry).toContain('colrnclx\x00\x01\x00\x0d\x00\x02\x80');
  });

  it('says when each is shown where the encoder put them in another order', async () => {
    const all = boxes(new Uint8Array(await mp4Of(video([0, 2, 1])).arrayBuffer()));
    expect(numbers(all.get('moov/trak/mdia/minf/stbl/ctts'))).toEqual([1 << 24, 3, 1, 0, 1, 1000, 1, -1000]);
  });
});
