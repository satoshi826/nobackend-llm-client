// The pixels of a PNG (W3C PNG, third edition), and a PNG of 16 bits a channel or of grays
import { crc32, deflate, inflate } from '../png';
import { broken, sized, viewOf } from './picture';

const text = (b: Uint8Array, from: number): string => String.fromCharCode(...b.subarray(from, from + 4));

/** What a PNG holds beside its size. Channels: gray, gray and alpha, RGB (a palette's too) or RGBA */
export function pngParts(bytes: Uint8Array): { channels: number; bits: number; palette?: Uint8Array; clear?: Uint8Array; data: Uint8Array[] } {
  const v = viewOf(bytes);
  const type = bytes[25] ?? 0;
  const data: Uint8Array[] = [];
  let palette: Uint8Array | undefined;
  let clear: Uint8Array | undefined;
  for (let i = 8; i + 12 <= bytes.length; i += 12 + v.getUint32(i)) {
    const part = bytes.subarray(i + 8, i + 8 + v.getUint32(i));
    const name = text(bytes, i + 4);
    if (name === 'PLTE') palette = part;
    else if (name === 'tRNS') clear = part;
    else if (name === 'IDAT') data.push(part);
  }
  return { channels: [1, 0, 3, 3, 2, 0, 4][type] ?? 0, bits: bytes[24] ?? 0, ...(palette && { palette }), ...(clear && { clear }), data };
}

/** Where each of the seven passes of an interlaced file starts, and its steps: x, y, dx, dy */
const PASSES = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

export function decodePng(bytes: Uint8Array): Uint8Array | Uint16Array {
  const v = viewOf(bytes);
  const [width, height] = [v.getUint32(16), v.getUint32(20)];
  const { channels, bits, palette, clear, data } = pngParts(bytes);
  if (!sized(width, height) || !channels || ![1, 2, 4, 8, 16].includes(bits)) broken();
  const packed = new Uint8Array(data.reduce((n, d) => n + d.length, 0));
  data.reduce((n, d) => (packed.set(d, n), n + d.length), 0);
  const raw = inflate(packed);
  // What a pixel is stored as: its channels, or its place in the palette
  const parts = bytes[25] === 3 ? 1 : channels;
  const step = Math.max(1, (parts * bits) >> 3);
  const out = bits === 16 ? new Uint16Array(width * height * 4) : new Uint8Array(width * height * 4);
  const full = bits === 16 ? 65535 : 255;
  const most = (1 << bits) - 1;
  const value = Array<number>(4).fill(0);
  // The one color that is clear
  const gone = clear && !palette ? Array.from({ length: parts }, (_, k) => ((clear[k * 2] ?? 0) << 8) | (clear[k * 2 + 1] ?? 0)) : undefined;
  let start = 0;
  for (const [x0 = 0, y0 = 0, dx = 1, dy = 1] of bytes[28] ? PASSES : [[0, 0, 1, 1]]) {
    const [w, h] = [Math.ceil((width - x0) / dx), Math.ceil((height - y0) / dy)];
    if (w <= 0 || h <= 0) continue;
    const stride = Math.ceil((w * parts * bits) / 8);
    if (raw.length < start + h * (stride + 1)) broken();
    let above = new Uint8Array(stride);
    for (let y = 0; y < h; y++, start += stride + 1) {
      const filter = raw[start];
      const row = raw.slice(start + 1, start + 1 + stride);
      if (filter) for (let i = 0; i < stride; i++) {
        const a = row[i - step] ?? 0;
        const b = above[i] ?? 0;
        const c = above[i - step] ?? 0;
        const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
        row[i] = (row[i] ?? 0) + (filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      above = row;
      for (let x = 0; x < w; x++) {
        for (let k = 0; k < parts; k++) {
          const i = (x * parts + k) * bits;
          value[k] = bits === 16 ? ((row[i >> 3] ?? 0) << 8) | (row[(i >> 3) + 1] ?? 0) : ((row[i >> 3] ?? 0) >> (8 - bits - (i & 7))) & most;
        }
        const to = ((y0 + y * dy) * width + x0 + x * dx) * 4;
        const [first = 0] = value;
        if (bytes[25] === 3) {
          for (let k = 0; k < 3; k++) out[to + k] = palette?.[first * 3 + k] ?? 0;
          out[to + 3] = clear?.[first] ?? 255;
          continue;
        }
        const shown = (k: number): number => Math.round(((value[k] ?? 0) * full) / most);
        const gray = parts < 3;
        out[to] = shown(0);
        out[to + 1] = shown(gray ? 0 : 1);
        out[to + 2] = shown(gray ? 0 : 2);
        out[to + 3] = parts % 2 === 0 ? shown(parts - 1) : gone?.every((g, k) => g === value[k]) ? 0 : full;
      }
    }
  }
  return out;
}

/** A PNG of RGBA rows, top first, keeping the first `channels` of them (1: gray), 8 or 16 bits as they are */
export function writeDeepPng(width: number, height: number, channels: 1 | 3 | 4, pixels: Uint8Array | Uint16Array): Uint8Array {
  const size = pixels instanceof Uint16Array ? 2 : 1;
  const step = channels * size;
  const stride = width * step;
  const rows = new Uint8Array(height * (stride + 1));
  const row = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++)
      for (let k = 0; k < channels; k++) {
        const v = pixels[(y * width + x) * 4 + k] ?? 0;
        if (size === 2) row.set([v >> 8, v & 255], x * step + k * 2);
        else row[x * step + k] = v;
      }
    // Each byte less the one a pixel before
    const to = y * (stride + 1);
    rows[to] = 1;
    for (let i = 0; i < stride; i++) rows[to + 1 + i] = (row[i] ?? 0) - (row[i - step] ?? 0);
  }
  const head = new Uint8Array(13);
  const dv = viewOf(head);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  head.set([size * 8, channels === 1 ? 0 : channels === 3 ? 2 : 6], 8);
  const parts = [Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10), chunk('IHDR', head), chunk('IDAT', deflate(rows)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = viewOf(out);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
