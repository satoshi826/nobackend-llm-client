// OpenEXR's PIZ: the values that are there numbered from 0, a wavelet transform, and Huffman codes. After the reference
// library (BSD-3-Clause, © Contributors to the OpenEXR Project) and three.js's EXRLoader (MIT, © three.js authors)
import { unhuffman } from './exr-huffman';
import { broken, viewOf } from './picture';

/** data: a block. planes: each channel's width, and words a value. Gives the words, each channel's together */
export function unpiz(data: Uint8Array, planes: { width: number; size: number }[], lines: number): Uint16Array {
  const view = viewOf(data);
  const [low, high] = [view.getUint16(0, true), view.getUint16(2, true)];
  if (high >= 8192) broken();
  const bitmap = new Uint8Array(8192);
  let p = 4;
  if (low <= high) {
    bitmap.set(data.subarray(p, p + high - low + 1), low);
    p += high - low + 1;
  }
  const values = new Uint16Array(65536);
  let k = 0;
  for (let i = 0; i < 65536; i++) if (!i || (bitmap[i >> 3] ?? 0) & (1 << (i & 7))) values[k++] = i;
  const length = view.getUint32(p, true);
  const words = new Uint16Array(planes.reduce((n, c) => n + c.width * c.size * lines, 0));
  unhuffman(data.subarray(p + 4, p + 4 + length), words);
  let start = 0;
  for (const { width, size } of planes) {
    for (let j = 0; j < size; j++) wavelet(words, start + j, width, size, lines, width * size, k - 1 < 1 << 14);
    start += width * size * lines;
  }
  for (let i = 0; i < words.length; i++) words[i] = values[words[i] ?? 0] ?? 0;
  return words;
}

/** Undoes the transform of nx × ny values, ox and oy words apart. small: they were below 2^14, and their sums fit */
function wavelet(d: Uint16Array, at: number, nx: number, ox: number, ny: number, oy: number, small: boolean): void {
  /** Two values from their mean and difference, written back */
  const pair = (i: number, j: number): void => {
    const [l, h] = [d[i] ?? 0, d[j] ?? 0];
    if (small) {
      const diff = (h << 16) >> 16;
      const a = ((l << 16) >> 16) + (diff & 1) + (diff >> 1);
      d[i] = a;
      d[j] = a - diff;
    } else {
      const b = (l - (h >> 1)) & 65535;
      d[j] = b;
      d[i] = h + b - 32768;
    }
  };
  let p = 1;
  while (p <= Math.min(nx, ny)) p <<= 1;
  let p2 = p >> 1;
  for (p = p2 >> 1; p >= 1; p2 = p, p >>= 1) {
    let y = 0;
    for (; y <= ny - p2; y += p2) {
      let x = 0;
      for (; x <= nx - p2; x += p2) {
        const i = at + y * oy + x * ox;
        const [right, under] = [p * ox, p * oy];
        pair(i, i + under);
        pair(i + right, i + under + right);
        pair(i, i + right);
        pair(i + under, i + under + right);
      }
      if (nx & p) pair(at + y * oy + x * ox, at + y * oy + x * ox + p * oy);
    }
    if (ny & p) for (let x = 0; x <= nx - p2; x += p2) pair(at + y * oy + x * ox, at + y * oy + x * ox + p * ox);
  }
}
