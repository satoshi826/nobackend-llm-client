// OpenEXR (openexr.com, "The OpenEXR File Layout"): one part, in scanlines or tiles (the first level), channels R, G,
// B and A, or Y, of halves, floats or whole numbers. The floats Blender packs into a .blend file itself are blend/exr.ts's
import { inflate } from '../png';
import { fromHalf, unb44 } from './exr-b44';
import { undwa, unrle, unzipped } from './exr-dwa';
import { unpiz } from './exr-piz';
import { broken, opaque, sized, viewOf, type Picture } from './picture';

const [UINT, HALF, FLOAT] = [0, 1, 2];
const [NONE, RLE, ZIPS, ZIP, PIZ, PXR24, B44, B44A, DWAA, DWAB] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const LINES = [1, 1, 1, 16, 32, 16, 32, 32, 32, 256];
const [TILED, LONG_NAMES] = [0x200, 0x400];

interface Channel {
  name: string;
  type: number;
  logarithmic: boolean;
}

export function readExr(bytes: Uint8Array): Picture | undefined {
  const view = viewOf(bytes);
  if (bytes.length < 9 || view.getUint32(0, true) !== 20000630) return undefined;
  const version = view.getUint32(4, true);
  // Deep and many-part files are not read
  if (version & ~(0xff | TILED | LONG_NAMES)) return undefined;
  let at = 8;
  const text = (): string => {
    const end = bytes.indexOf(0, at);
    if (end < 0 || end - at > 255) broken();
    const s = String.fromCharCode(...bytes.subarray(at, end));
    at = end + 1;
    return s;
  };
  const attributes = new Map<string, number>();
  while (bytes[at]) {
    const name = text();
    text();
    attributes.set(name, at + 4);
    at += 4 + view.getUint32(at, true);
  }
  const header = at + 1;
  const [list, packing, window, tiles] = ['channels', 'compression', 'dataWindow', 'tiles'].map((k) => attributes.get(k));
  if (list === undefined || packing === undefined || window === undefined) return undefined;
  const compression = bytes[packing] ?? 0;
  const [left = 0, top = 0, right = 0, bottom = 0] = [0, 4, 8, 12].map((i) => view.getInt32(window + i, true));
  const [width, height] = [right - left + 1, bottom - top + 1];
  if (!sized(width, height) || compression > DWAB) return undefined;
  const channels: Channel[] = [];
  at = list;
  while (bytes[at]) {
    const name = text();
    const [type, x, y] = [view.getInt32(at, true), view.getInt32(at + 8, true), view.getInt32(at + 12, true)];
    if (type > FLOAT || x !== 1 || y !== 1 || channels.length > 64) return undefined;
    channels.push({ name, type, logarithmic: bytes[at + 4] !== 0 });
    at += 16;
  }
  // The channels of the first layer that has a color
  const found = channels.find((c) => /(^|\.)[RY]$/.test(c.name));
  if (!found) return undefined;
  const layer = found.name.slice(0, -1);
  const of = (letter: string): number => channels.findIndex((c) => c.name === layer + letter);
  const picked = (found.name.endsWith('Y') ? ['Y', 'Y', 'Y', 'A'] : ['R', 'G', 'B', 'A']).map(of);
  const alpha = (picked[3] ?? -1) >= 0;
  const tiled = (version & TILED) !== 0;
  if (tiled && tiles === undefined) return undefined;
  const [tileWidth, tileHeight] = tiled ? [view.getUint32(tiles ?? 0, true), view.getUint32((tiles ?? 0) + 4, true)] : [width, LINES[compression] ?? 1];
  if (!sized(tileWidth, tileHeight)) return undefined;
  return {
    width,
    height,
    alpha,
    depth: alpha ? 128 : 96,
    decode() {
      const out = opaque(new Float32Array(width * height * 4), 1);
      const count = Math.ceil(width / tileWidth) * Math.ceil(height / tileHeight);
      // Where each block is may be left out (all zero): then they follow one another, after the table of the first level
      let next = header + count * 8;
      for (let i = 0; i < count; i++) {
        let p = header + i * 8 + 8 <= bytes.length ? Number(view.getBigUint64(header + i * 8, true)) : 0;
        if (!p) p = next;
        let x0 = 0;
        let y0: number;
        if (tiled) {
          x0 = view.getInt32(p, true) * tileWidth;
          y0 = view.getInt32(p + 4, true) * tileHeight;
          p += 16;
        } else {
          y0 = view.getInt32(p, true) - top;
          p += 4;
        }
        const size = view.getInt32(p, true);
        p += 4;
        next = p + size;
        if (x0 < 0 || y0 < 0 || x0 >= width || y0 >= height || size < 0 || p + size > bytes.length) broken();
        const [w, h] = [Math.min(tileWidth, width - x0), Math.min(tileHeight, height - y0)];
        const planes = block(bytes.subarray(p, p + size), w, h);
        picked.forEach((c, k) => {
          const plane = planes[c];
          if (plane) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[((y0 + y) * width + x0 + x) * 4 + k] = plane[y * w + x] ?? 0;
        });
      }
      return out;
    }
  };

  /** Each channel's values in a block of w × h */
  function block(data: Uint8Array, w: number, h: number): Float32Array[] {
    const planes = channels.map(() => new Float32Array(w * h));
    const sizes = channels.map((c) => (c.type === HALF ? 2 : 4));
    const total = sizes.reduce((n, s) => n + s * w * h, 0);
    /** Words of 16 bits, a channel's together, as PIZ, B44 and DWA give them */
    const fromWords = (of: (c: number) => Uint16Array): Float32Array[] => {
      planes.forEach((plane, c) => {
        const words = of(c);
        const type = channels[c]?.type;
        const pair = new DataView(new ArrayBuffer(4));
        for (let i = 0; i < w * h; i++) {
          if (type === HALF) plane[i] = fromHalf(words[i] ?? 0);
          else {
            pair.setUint16(0, words[i * 2] ?? 0, true);
            pair.setUint16(2, words[i * 2 + 1] ?? 0, true);
            plane[i] = type === UINT ? pair.getUint32(0, true) : pair.getFloat32(0, true);
          }
        }
      });
      return planes;
    };
    // A block that would not get smaller is left as it is
    const packed = data.length < total ? compression : NONE;
    if (packed === PIZ) {
      const words = unpiz(data, channels.map((_, c) => ({ width: w, size: (sizes[c] ?? 2) / 2 })), h);
      let start = 0;
      return fromWords((c) => words.subarray(start, (start += (w * h * (sizes[c] ?? 2)) / 2)));
    }
    if (packed === B44 || packed === B44A) {
      let p = 0;
      return fromWords((c) => {
        const out = new Uint16Array((w * h * (sizes[c] ?? 2)) / 2);
        const channel = channels[c];
        if (channel?.type === HALF) p = unb44(data, p, out, w, h, channel.logarithmic);
        else for (let i = 0; i < out.length; i++, p += 2) out[i] = (data[p] ?? 0) | ((data[p + 1] ?? 0) << 8);
        return out;
      });
    }
    if (packed === DWAA || packed === DWAB) {
      undwa(data, channels.map((c, i) => ({ name: c.name, type: c.type, out: planes[i] ?? broken() })), w, h);
      return planes;
    }
    // PXR24 keeps the first three bytes of a float
    const kept = sizes.map((s, c) => (packed === PXR24 && channels[c]?.type === FLOAT ? 3 : s));
    let raw = data;
    if (packed === RLE) {
      const runs = new Uint8Array(total);
      unrle(data, runs);
      raw = unzipped(runs);
    } else if (packed === ZIPS || packed === ZIP) raw = unzipped(inflate(data));
    else if (packed === PXR24) raw = inflate(data);
    if (raw.length < kept.reduce((n, s) => n + s * w * h, 0)) broken();
    const rv = viewOf(raw);
    let p = 0;
    for (let y = 0; y < h; y++)
      planes.forEach((plane, c) => {
        const type = channels[c]?.type;
        const size = kept[c] ?? 2;
        let before = 0;
        for (let x = 0; x < w; x++) {
          let v: number;
          if (packed === PXR24) {
            // A line's differences, the highest bytes of all first
            let d = 0;
            for (let b = 0; b < size; b++) d = d * 256 + (raw[p + b * w + x] ?? 0);
            before = (before + d * 256 ** ((sizes[c] ?? 2) - size)) % 256 ** (sizes[c] ?? 2);
            v = type === HALF ? fromHalf(before) : type === UINT ? before : float(before);
          } else v = type === HALF ? fromHalf(rv.getUint16(p + x * 2, true)) : type === UINT ? rv.getUint32(p + x * 4, true) : rv.getFloat32(p + x * 4, true);
          plane[y * w + x] = v;
        }
        p += w * size;
      });
    return planes;
  }
}

const bits = new DataView(new ArrayBuffer(4));
const float = (word: number): number => {
  bits.setUint32(0, word);
  return bits.getFloat32(0);
};
