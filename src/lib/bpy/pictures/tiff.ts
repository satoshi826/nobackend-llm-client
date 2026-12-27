// TIFF 6.0, its first picture: gray, RGB or a palette, of 1 to 16 bits or floats, in strips or tiles, uncompressed or
// with LZW, deflate or PackBits
import { inflate } from '../png';
import { broken, sized, unpackBits, viewOf, type Picture } from './picture';

const [NONE, LZW, DEFLATE, PACKBITS, OLD_DEFLATE] = [1, 5, 8, 32773, 32946];
const [WHITE_ZERO, BLACK_ZERO, RGB, PALETTE] = [0, 1, 2, 3];

export function readTiff(bytes: Uint8Array): Picture | undefined {
  const little = bytes[0] === 0x49;
  if (bytes.length < 8 || (bytes[0] !== 0x49 && bytes[0] !== 0x4d) || bytes[1] !== bytes[0]) return undefined;
  const view = viewOf(bytes);
  const u16 = (p: number): number => view.getUint16(p, little);
  const u32 = (p: number): number => view.getUint32(p, little);
  if (u16(2) !== 42) return undefined;
  const tags = new Map<number, number[]>();
  /** Those read below */
  const wanted = new Set([256, 257, 258, 259, 262, 273, 277, 278, 279, 284, 317, 320, 322, 323, 324, 325, 338, 339]);
  const first = u32(4);
  for (let i = 0; i < u16(first); i++) {
    const at = first + 2 + i * 12;
    const [tag, type, count] = [u16(at), u16(at + 2), u32(at + 4)];
    // Whole numbers of 1, 2 or 4 bytes: the others say nothing needed here
    const size = type === 1 ? 1 : type === 3 ? 2 : type === 4 ? 4 : 0;
    // Once each: a file that names one again and again would have its values read as often
    if (!size || count > bytes.length / size || !wanted.has(tag) || tags.has(tag)) continue;
    const from = count * size > 4 ? u32(at + 8) : at + 8;
    if (from + count * size > bytes.length) continue;
    tags.set(tag, Array.from({ length: count }, (_, k) => (size === 1 ? (bytes[from + k] ?? 0) : size === 2 ? u16(from + k * 2) : u32(from + k * 4))));
  }
  const tag = (id: number, or = 0): number => tags.get(id)?.[0] ?? or;
  const [width, height, bits, compression, kind] = [tag(256), tag(257), tag(258, 1), tag(259, NONE), tag(262, BLACK_ZERO)];
  const [samples, planar, predictor, float] = [tag(277, 1), tag(284, 1), tag(317, 1), tag(339, 1) === 3];
  const colors = kind === RGB ? 3 : 1;
  if (!sized(width, height) || ![NONE, LZW, DEFLATE, PACKBITS, OLD_DEFLATE].includes(compression)) return undefined;
  if (![WHITE_ZERO, BLACK_ZERO, RGB, PALETTE].includes(kind) || samples < colors || samples > 8 || predictor > 3 || (predictor === 3 && !float)) return undefined;
  if (float ? bits !== 16 && bits !== 32 : ![1, 2, 4, 8, 16].includes(bits)) return undefined;
  const tiled = tags.has(322);
  const tileWidth = tiled ? tag(322) : width;
  const tileHeight = tiled ? tag(323) : Math.min(tag(278, height), height);
  const offsets = tags.get(tiled ? 324 : 273);
  const counts = tags.get(tiled ? 325 : 279);
  const pieces = Math.ceil(width / (tileWidth || 1)) * Math.ceil(height / (tileHeight || 1)) * (planar === 2 ? samples : 1);
  if (!sized(tileWidth, tileHeight) || !offsets || !counts || offsets.length < pieces || counts.length < pieces) return undefined;
  const alpha = samples > colors && kind !== PALETTE && (tags.has(338) || kind === RGB);
  const deep = float || bits === 16;
  const gray = colors === 1 && kind !== PALETTE && !alpha;
  return {
    width,
    height,
    alpha,
    depth: deep ? (alpha ? 128 : gray ? 32 : 96) : gray ? 8 : alpha ? 32 : 24,
    decode() {
      const out = float ? new Float32Array(width * height * 4) : deep ? new Uint16Array(width * height * 4) : new Uint8Array(width * height * 4);
      const full = float ? 1 : deep ? 65535 : 255;
      const palette = tags.get(320) ?? [];
      const most = 2 ** bits - 1;
      const planes = planar === 2 ? samples : 1;
      const apart = samples / planes;
      const stride = Math.ceil((tileWidth * apart * bits) / 8);
      const [across, down] = [Math.ceil(width / tileWidth), Math.ceil(height / tileHeight)];
      const values = Array.from({ length: samples }, () => new Float64Array(tileWidth * tileHeight));
      for (let t = 0; t < across * down; t++) {
        for (let plane = 0; plane < planes; plane++) {
          const i = plane * across * down + t;
          const data = bytes.subarray(offsets[i] ?? 0, (offsets[i] ?? 0) + (counts[i] ?? 0));
          const rows = tiled ? tileHeight : Math.min(tileHeight, height - t * tileHeight);
          let raw = new Uint8Array(stride * rows);
          if (compression === NONE) raw.set(data.subarray(0, raw.length));
          else if (compression === PACKBITS) unpackBits(data, raw);
          else if (compression === LZW) unlzw(data, raw);
          else raw.set(inflate(data).subarray(0, raw.length));
          for (let y = 0; y < rows; y++) {
            const row = raw.subarray(y * stride, (y + 1) * stride);
            if (predictor === 3) row.set(unfloat(row, apart, bits >> 3, little));
            const rv = viewOf(row);
            for (let x = 0; x < tileWidth * apart; x++) {
              let v: number;
              if (float) v = bits === 32 ? rv.getFloat32(x * 4, little) : half(rv.getUint16(x * 2, little));
              else if (bits === 16) v = rv.getUint16(x * 2, little);
              else v = ((row[(x * bits) >> 3] ?? 0) >> (8 - bits - ((x * bits) & 7))) & most;
              // Each sample was written as what it adds to the one of the pixel before
              if (predictor === 2 && x >= apart) v = (v + (values[planes > 1 ? plane : (x - apart) % apart]?.[y * tileWidth + Math.floor((x - apart) / apart)] ?? 0)) % (most + 1);
              const to = values[planes > 1 ? plane : x % apart];
              if (to) to[y * tileWidth + Math.floor(x / apart)] = v;
            }
          }
          raw = new Uint8Array();
        }
        const [left, top] = [(t % across) * tileWidth, Math.floor(t / across) * tileHeight];
        const scale = float ? 1 : full / most;
        for (let y = 0; y < Math.min(tileHeight, height - top); y++)
          for (let x = 0; x < Math.min(tileWidth, width - left); x++) {
            const i = y * tileWidth + x;
            const to = ((top + y) * width + left + x) * 4;
            const sample = (k: number): number => (values[k]?.[i] ?? 0) * scale;
            const a = alpha ? sample(colors) : full;
            for (let c = 0; c < 3; c++) {
              let v = sample(colors === 3 ? c : 0);
              if (kind === WHITE_ZERO) v = full - v;
              else if (kind === PALETTE) v = (palette[(values[0]?.[i] ?? 0) + c * (most + 1)] ?? 0) / 257;
              out[to + c] = v;
            }
            out[to + 3] = a;
          }
      }
      return out;
    }
  };
}

const half = (v: number): number => {
  const [sign, exponent, rest] = [v >> 15 ? -1 : 1, (v >> 10) & 31, v & 1023];
  return sign * (exponent === 31 ? (rest ? NaN : Infinity) : exponent ? 2 ** (exponent - 15) * (1 + rest / 1024) : 2 ** -24 * rest);
};

/** A row of floats as predictor 3 has it: differences of bytes, and the highest bytes of all first */
function unfloat(row: Uint8Array, apart: number, size: number, little: boolean): Uint8Array {
  for (let i = apart; i < row.length; i++) row[i] = (row[i] ?? 0) + (row[i - apart] ?? 0);
  const n = row.length / size;
  const out = new Uint8Array(row.length);
  for (let i = 0; i < n; i++) for (let b = 0; b < size; b++) out[i * size + (little ? size - 1 - b : b)] = row[b * n + i] ?? 0;
  return out;
}

/** TIFF's LZW: codes of 9 to 12 bits, the high bit first, growing one code early */
function unlzw(data: Uint8Array, out: Uint8Array): void {
  const [CLEAR, END] = [256, 257];
  // Each string is a place in what was written, and its length
  const from = new Int32Array(4096);
  const length = new Int32Array(4096);
  let [next, size, held, count, to] = [258, 9, 0, 0, 0];
  let before = -1;
  let beforeAt = 0;
  for (let i = 0; to < out.length; ) {
    while (count < size && i < data.length) {
      held = ((held << 8) | (data[i++] ?? 0)) & 0xffffff;
      count += 8;
    }
    if (count < size) break;
    count -= size;
    const code = (held >> count) & ((1 << size) - 1);
    if (code === END) break;
    if (code === CLEAR) {
      [next, size, before] = [258, 9, -1];
      continue;
    }
    const at = to;
    if (code < 256) out[to++] = code;
    else {
      // A code not yet known is the one before and its first byte again
      const known = code < next;
      if (!known && (code !== next || before < 0)) broken();
      const start = known ? (from[code] ?? 0) : beforeAt;
      const n = known ? (length[code] ?? 0) : at - beforeAt + 1;
      for (let k = 0; k < n; k++) out[to++] = out[start + k] ?? 0;
    }
    if (before >= 0 && next < 4096) {
      from[next] = beforeAt;
      length[next++] = at - beforeAt + 1;
      if (next === (1 << size) - 1 && size < 12) size++;
    }
    before = code;
    beforeAt = at;
  }
}
