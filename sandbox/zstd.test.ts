// zstd unpacked, against what Node's own packs
import { unzstd } from './zstd';
import { constants, zstdCompressSync } from 'node:zlib';
import { expect, test } from 'vitest';

let seed = 7;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const same = (a: Uint8Array | string, b: Uint8Array) => typeof a !== 'string' && Buffer.compare(a, b) === 0;
const MB = 2 ** 20;

/** Bytes of many kinds: none, one, the same ones, text, numbers, noise, and what comes again far back */
const samples: Record<string, Uint8Array> = {
  none: new Uint8Array(),
  one: Uint8Array.of(7),
  same: new Uint8Array(300_000).fill(9),
  text: Buffer.from(Array.from({ length: 20_000 }, () => ['mesh', 'vertex', 'face', 'a', 'of the', '\n'][Math.floor(random() * 6)]).join(' ')),
  floats: new Uint8Array(Float32Array.from({ length: 200_000 }, (_, i) => Math.sin(i / 50) * (1 + random() / 100)).buffer),
  noise: Uint8Array.from({ length: 200_000 }, () => random() * 256),
  skewed: Uint8Array.from({ length: 400_000 }, () => random() ** 6 * 200),
  far: new Uint8Array(Uint32Array.from({ length: 700_000 }, (_, i) => (i % 150_000) * 2_654_435).buffer)
};

test('what zstd packs comes back the same, at every level', () => {
  const lost = Object.entries(samples).flatMap(([name, bytes]) => [-5, 1, 3, 9, 19].filter((level) => !same(unzstd(zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: level, [constants.ZSTD_c_checksumFlag]: level === 3 ? 1 : 0 } }), 8 * MB), bytes)).map((level) => `${name} at ${level}`));
  expect(lost).toEqual([]);
});

test('frames one after another, with others between that hold something else', () => {
  const [a, b] = [samples.text ?? new Uint8Array(), samples.floats ?? new Uint8Array()];
  const skipped = Uint8Array.of(0x5e, 0x2a, 0x4d, 0x18, 3, 0, 0, 0, 1, 2, 3);
  expect(same(unzstd(Buffer.concat([zstdCompressSync(a), skipped, zstdCompressSync(b), skipped]), 8 * MB), Buffer.concat([a, b]))).toBe(true);
});

test('no more is unpacked than asked for, and a broken file ends with what is wrong', () => {
  expect(unzstd(zstdCompressSync(new Uint8Array(64 * MB)), 8 * MB)).toBe('it holds more than 8 MB unpacked');
  const packed = zstdCompressSync(samples.text ?? new Uint8Array());
  expect([unzstd(packed.subarray(0, 900), MB), unzstd(new Uint8Array(), MB), unzstd(Uint8Array.of(1, 2, 3, 4, 5), MB)]).toEqual(Array(3).fill('it is packed, but not whole'));
  // Changed anywhere, it ends, in an answer of either kind
  for (let i = 0; i < 400; i++) {
    const broken = Uint8Array.from(packed);
    broken[Math.floor(random() * broken.length)] = random() * 256;
    const out = unzstd(broken, MB);
    expect(typeof out === 'string' || out.length <= MB).toBe(true);
  }
});
