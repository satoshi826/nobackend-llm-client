// What packZstd packs, unpacked by Node's own zstd and by ours
import { unzstd } from './zstd';
import { packZstd } from './zstd-pack';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { expect, test } from 'vitest';

let seed = 7;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const below = (n: number) => Math.floor(random() * n);
const bytes = (length: number, of: (i: number) => number) => Uint8Array.from({ length }, (_, i) => of(i));
const BLOCK = 128 * 1024;

/** What is wrong with these bytes packed and unpacked, if anything is */
function lost(src: Uint8Array): string | undefined {
  const packed = packZstd(src);
  const ours = unzstd(packed, 2 ** 24);
  if (typeof ours === 'string') return ours;
  if (Buffer.compare(ours, src) !== 0) return 'other bytes from unzstd';
  try {
    return Buffer.compare(zstdDecompressSync(packed), src) === 0 ? undefined : 'other bytes from Node';
  } catch (e) {
    return String(e);
  }
}
const allLost = (samples: Record<string, Uint8Array>) => Object.entries(samples).flatMap(([name, src]) => {
    const what = lost(src);
    return what ? [`${name}: ${what}`] : [];
  });

const text = Buffer.from(Array.from({ length: 60_000 }, () => ['mesh', 'vertex', 'face', 'a', 'of the', '\n'][below(6)]).join(' '));
const noise = bytes(5 * 2 ** 20, () => below(256));
const samples: Record<string, Uint8Array> = {
  none: new Uint8Array(),
  one: Uint8Array.of(7),
  same: new Uint8Array(300_000).fill(9),
  text,
  floats: new Uint8Array(Float32Array.from({ length: 200_000 }, (_, i) => Math.sin(i / 50) * (1 + random() / 100)).buffer),
  noise: noise.subarray(0, 300_000),
  skewed: bytes(400_000, () => random() ** 6 * 200),
  // Codes longer than may be, if each byte had the length that fits it best
  steep: bytes(400_000, () => Math.min(40, -Math.log2(random()))),
  // Two bytes only, whose codes' lengths have nothing to pack
  bits: bytes(100_000, () => below(2)),
  far: new Uint8Array(Uint32Array.from({ length: 700_000 }, (_, i) => (i % 150_000) * 2_654_435).buffer),
  // Again from within the window, and from before it
  window: Buffer.concat([noise.subarray(0, 3_000_000), noise.subarray(0, 100_000), noise.subarray(3_000_000), noise.subarray(0, 200_000)]),
  // Blocks of every kind, one after another: what a stored one holds must not change how the next is read
  mixed: Buffer.concat([text.subarray(0, BLOCK), noise.subarray(0, BLOCK), text.subarray(0, BLOCK), new Uint8Array(BLOCK), text.subarray(5, BLOCK), noise.subarray(0, 2 * BLOCK), text])
};

test('bytes of all kinds come back the same', () => {
  expect(allLost(samples)).toEqual([]);
});

test('sizes around the limits of blocks and of the forms literals and sequences take', () => {
  const sizes = [31, 32, 33, 1023, 1024, 1025, 4095, 4096, 16383, 16384, 16385, BLOCK, 2 * BLOCK].flatMap((n) => [n - 1, n, n + 1]);
  const cut = Object.entries(samples).flatMap(([name, src]) => sizes.map((n) => [`${name} ${n}`, src.subarray(0, n)] as const));
  expect(allLost(Object.fromEntries(cut))).toEqual([]);
});

test('small ones at random, of few and of many different bytes', () => {
  const small = Array.from({ length: 600 }, (_, i) => {
    const kinds = 1 + below(i % 2 ? 6 : 256);
    const src = bytes(below(i % 5 ? 300 : 6000), () => below(kinds));
    // Some of it again, at places of its own
    for (let n = below(8); n > 0; n--) src.copyWithin(below(src.length), below(src.length), below(src.length));
    return [String(i), src] as const;
  });
  expect(allLost(Object.fromEntries(small))).toEqual([]);
});

test('it is packed, not only stored, and never grows by more than its heads', () => {
  const most = { same: 0.001, text: 1.25, floats: 1.25, skewed: 1.25, bits: 1.25, far: 1.25 };
  for (const [name, times] of Object.entries(most)) {
    const src = samples[name] ?? new Uint8Array();
    const limit = name === 'same' ? src.length : zstdCompressSync(src).length;
    expect(packZstd(src).length, name).toBeLessThan(limit * times);
  }
  expect(packZstd(noise).length).toBe(10 + noise.length + 3 * Math.ceil(noise.length / BLOCK));
});
