// OpenEXR's DWAA and DWAB: colors through a cosine transform of 8 × 8 blocks, as a JPEG, of halves; alpha run-length
// coded. After the reference library (BSD-3-Clause, © Contributors to the OpenEXR Project) and three.js's EXRLoader (MIT,
// © three.js authors)
import { inflate } from '../png';
import { fromHalf, toHalf } from './exr-b44';
import { unhuffman } from './exr-huffman';
import { broken, viewOf } from './picture';

/** A channel of a block: its name, the type of its values (0 uint, 1 half, 2 float) and where they go */
export interface Lossy {
  name: string;
  type: number;
  out: Float32Array;
}

const [DCT, RLE] = [1, 2];
const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];

/** The runs OpenEXR's own RLE writes: a count below zero is bytes as they are, else one byte again and again */
export function unrle(data: Uint8Array, out: Uint8Array): void {
  let to = 0;
  for (let i = 0; i < data.length && to < out.length; ) {
    const n = ((data[i++] ?? 0) << 24) >> 24;
    if (n < 0) {
      out.set(data.subarray(i, i + Math.min(-n, out.length - to)), to);
      i -= n;
      to -= n;
    } else {
      out.fill(data[i++] ?? 0, to, to + n + 1);
      to += n + 1;
    }
  }
}

/** Fills the channels' values */
export function undwa(data: Uint8Array, channels: Lossy[], width: number, lines: number): void {
  const view = viewOf(data);
  const header = Array.from({ length: 11 }, (_, i) => Number(view.getBigUint64(i * 8, true)));
  const [version = 0, , unknownSize = 0, acSize = 0, dcSize = 0, rleSize = 0, rleRaw = 0, rleTotal = 0, acCount = 0, dcCount = 0, acKind = 0] = header;
  // What each channel's name says is done with it
  if (version !== 2) broken('A DWA of a version that is not read');
  const rules: { name: string; coding: number; color: number; type: number }[] = [];
  let p = 90;
  const end = 88 + view.getUint16(88, true);
  while (p < end) {
    const zero = data.indexOf(0, p);
    if (zero < 0) broken();
    const about = data[zero + 1] ?? 0;
    rules.push({ name: String.fromCharCode(...data.subarray(p, zero)), coding: (about >> 2) & 3, color: (about >> 4) - 1, type: data[zero + 2] ?? 0 });
    p = zero + 3;
  }
  const part = (size: number): Uint8Array => data.subarray(p, (p += size));
  p += unknownSize;
  const blocks = Math.ceil(width / 8) * Math.ceil(lines / 8);
  const most = blocks * 64 * channels.length;
  if (acCount > most || dcCount > most || rleTotal > width * lines * 4 * channels.length || rleRaw > width * lines * 8 * channels.length) broken();
  const ac = new Uint16Array(acCount);
  const packedAc = part(acSize);
  if (acSize) {
    if (acKind === 0) unhuffman(packedAc, ac);
    else words(inflate(packedAc), ac);
  }
  const dc = new Uint16Array(dcCount);
  const packedDc = part(dcSize);
  if (dcSize) words(unzipped(inflate(packedDc)), dc);
  const rle = new Uint8Array(rleTotal);
  if (rleRaw) unrle(inflate(part(rleSize)), rle);

  const ruled = channels.map((c) => {
    const suffix = c.name.slice(c.name.lastIndexOf('.') + 1);
    const rule = rules.find((r) => r.name === suffix && r.type === c.type);
    return { c, coding: rule?.coding, color: rule?.color ?? -1 };
  });
  let [atAc, atDc, atRle] = [0, 0, 0];
  const lossy = ruled.filter((x) => x.coding === DCT);
  // Red, green and blue first and together, as luma and two chromas; then each other by itself
  const colors = [0, 1, 2].flatMap((i) => lossy.filter((x) => x.color === i).slice(0, 1));
  const groups = [...(colors.length === 3 ? [colors] : []), ...lossy.filter((x) => colors.length !== 3 || !colors.includes(x)).map((x) => [x])];
  for (const group of groups) {
    const dcStart = atDc;
    atDc += blocks * group.length;
    const spaces = group.map(() => new Float32Array(64));
    const halves = new Uint16Array(64);
    for (let b = 0; b < blocks; b++) {
      group.forEach((_, k) => {
        halves.fill(0);
        halves[0] = dc[dcStart + k * blocks + b] ?? 0;
        for (let i = 1; i < 64 && atAc < ac.length; ) {
          const v = ac[atAc++] ?? 0;
          // 0xff00 ends a block, 0xffnn is that many zeros
          if (v === 0xff00) break;
          if (v >> 8 === 0xff) i += v & 255;
          else halves[i++] = v;
        }
        const space = spaces[k] ?? broken();
        for (let i = 0; i < 64; i++) space[ZIGZAG[i] ?? 0] = fromHalf(halves[i] ?? 0);
        for (let i = 0; i < 64; i += 8) inverse(space, i, 1);
        for (let i = 0; i < 8; i++) inverse(space, i, 8);
      });
      const [y, cb, cr] = spaces;
      if (group.length === 3 && y && cb && cr)
        for (let i = 0; i < 64; i++) {
          const [l, u, v] = [y[i] ?? 0, cb[i] ?? 0, cr[i] ?? 0];
          y[i] = l + 1.5747 * v;
          cb[i] = l - 0.1873 * u - 0.4682 * v;
          cr[i] = l + 1.8556 * u;
        }
      const [bx, by] = [(b % Math.ceil(width / 8)) * 8, Math.floor(b / Math.ceil(width / 8)) * 8];
      group.forEach(({ c }, k) => {
        for (let i = 0; i < 64; i++) {
          const [x, line] = [bx + (i & 7), by + (i >> 3)];
          if (x < width && line < lines) c.out[line * width + x] = linear(toHalf(spaces[k]?.[i] ?? 0));
        }
      });
    }
  }
  // The others' bytes, every value's first then every value's second
  for (const { c, coding } of ruled) {
    if (coding !== RLE) continue;
    const n = width * lines;
    const size = c.type === 1 ? 2 : 4;
    const value = new DataView(new ArrayBuffer(4));
    for (let i = 0; i < n; i++) {
      for (let b = 0; b < size; b++) value.setUint8(b, rle[atRle + b * n + i] ?? 0);
      c.out[i] = c.type === 1 ? fromHalf(value.getUint16(0, true)) : c.type === 2 ? value.getFloat32(0, true) : value.getUint32(0, true);
    }
    atRle += n * size;
  }
}

const words = (bytes: Uint8Array, out: Uint16Array): void => {
  for (let i = 0; i < out.length; i++) out[i] = (bytes[i * 2] ?? 0) | ((bytes[i * 2 + 1] ?? 0) << 8);
};

/** What ZIP does to bytes before deflating them, undone: differences, and every other byte in the second half */
export function unzipped(data: Uint8Array): Uint8Array {
  for (let i = 1; i < data.length; i++) data[i] = (data[i - 1] ?? 0) + (data[i] ?? 0) - 128;
  const out = new Uint8Array(data.length);
  const half = (data.length + 1) >> 1;
  for (let i = 0; i < data.length; i++) out[i] = data[i & 1 ? half + (i >> 1) : i >> 1] ?? 0;
  return out;
}

// With π as short as OpenEXR has it, so that the values come out as its own
const COS = Array.from({ length: 32 }, (_, i) => Math.cos((i * 3.14159) / 16) / 2);

const v = new Float64Array(8);
function inverse(d: Float32Array, at: number, step: number): void {
  for (let i = 0; i < 8; i++) v[i] = d[at + i * step] ?? 0;
  for (let x = 0; x < 8; x++) {
    let sum = (v[0] ?? 0) * (COS[4] ?? 0);
    for (let u = 1; u < 8; u++) sum += (v[u] ?? 0) * (COS[((2 * x + 1) * u) % 32] ?? 0);
    d[at + x * step] = sum;
  }
}

/** The colors were transformed as a screen shows them (to the power 1/2.2, and a logarithm above 1) */
function linear(half: number): number {
  if ((half & 0x7c00) === 0x7c00) return 0;
  const h = fromHalf(half);
  const v = Math.abs(h);
  return fromHalf(toHalf(Math.sign(h) * (v <= 1 ? v ** 2.2 : Math.E ** (2.2 * (v - 1)))));
}
