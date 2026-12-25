// The pixels of a JPEG (ITU T.81): baseline and progressive with Huffman codes, of one, three or four channels. Color
// kept at half the size is spread as libjpeg does, which Blender reads with
import { broken, sized, viewOf } from './picture';

const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
/** More than any encoder writes: each walks the whole picture */
const MOST_SCANS = 200;

/** For each length of code: the first code, how many, and where their symbols start */
interface Huffman {
  first: number[];
  count: number[];
  from: number[];
  symbols: Uint8Array;
}

interface Component {
  id: number;
  h: number;
  v: number;
  quant: number;
  /** Blocks across and down that its coefficients are kept for: whole units */
  across: number;
  down: number;
  blocks: Int16Array;
  /** Its own size in pixels */
  width: number;
  height: number;
  before: number;
}

export function decodeJpeg(bytes: Uint8Array): Uint8Array {
  const view = viewOf(bytes);
  const quants: Int32Array[] = [];
  const dcs: Huffman[] = [];
  const acs: Huffman[] = [];
  let parts: Component[] = [];
  let [width, height, hMost, vMost, restart, scans] = [0, 0, 1, 1, 0, 0];
  let progressive = false;
  let adobe: number | undefined;
  let at = 2;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) {
      at++;
      continue;
    }
    const marker = bytes[at + 1] ?? 0;
    at += 2;
    if (marker === 0xd9) break;
    if (marker === 0xff) at--;
    if (marker === 0xff || marker === 0 || (marker >= 0xd0 && marker <= 0xd8) || marker === 1) continue;
    if (at + 2 > bytes.length) break;
    const end = Math.min(bytes.length, at + view.getUint16(at));
    let p = at + 2;
    at = Math.max(p, end);
    if (marker === 0xdb) {
      while (p < end) {
        const [wide, id] = [(bytes[p] ?? 0) >> 4, (bytes[p] ?? 0) & 3];
        p++;
        const table = (quants[id] = new Int32Array(64));
        for (let i = 0; i < 64; i++, p += wide ? 2 : 1) table[ZIGZAG[i] ?? 0] = wide ? ((bytes[p] ?? 0) << 8) | (bytes[p + 1] ?? 0) : (bytes[p] ?? 0);
      }
    } else if (marker === 0xc4) {
      while (p + 17 <= end) {
        const [kind, id] = [(bytes[p] ?? 0) >> 4, (bytes[p] ?? 0) & 3];
        const table: Huffman = { first: [], count: [], from: [], symbols: new Uint8Array() };
        let [code, total] = [0, 0];
        for (let n = 1; n <= 16; n++) {
          const count = bytes[p + n] ?? 0;
          table.first[n] = code;
          table.count[n] = count;
          table.from[n] = total;
          code = (code + count) << 1;
          total += count;
        }
        table.symbols = bytes.slice(p + 17, p + 17 + total);
        (kind ? acs : dcs)[id] = table;
        p += 17 + total;
      }
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (parts.length || bytes[p] !== 8) broken('A JPEG of other than 8 bits');
      progressive = marker === 0xc2;
      [height, width] = [view.getUint16(p + 1), view.getUint16(p + 3)];
      const n = bytes[p + 5] ?? 0;
      if (!sized(width, height) || ![1, 3, 4].includes(n)) broken();
      parts = Array.from({ length: n }, (_, i): Component => {
        const [h, v] = [(bytes[p + 7 + i * 3] ?? 0) >> 4, (bytes[p + 7 + i * 3] ?? 0) & 15];
        if (!(h >= 1 && h <= 4 && v >= 1 && v <= 4)) broken();
        return { id: bytes[p + 6 + i * 3] ?? 0, h, v, quant: (bytes[p + 8 + i * 3] ?? 0) & 3, across: 0, down: 0, blocks: new Int16Array(), width: 0, height: 0, before: 0 };
      });
      hMost = Math.max(...parts.map((c) => c.h));
      vMost = Math.max(...parts.map((c) => c.v));
      for (const c of parts) {
        c.across = Math.ceil(width / (8 * hMost)) * c.h;
        c.down = Math.ceil(height / (8 * vMost)) * c.v;
        c.width = Math.ceil((width * c.h) / hMost);
        c.height = Math.ceil((height * c.v) / vMost);
        c.blocks = new Int16Array(c.across * c.down * 64);
      }
    } else if (marker > 0xc2 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc) broken('A JPEG of a coding that is not read');
    else if (marker === 0xdd) restart = view.getUint16(p);
    else if (marker === 0xee && String.fromCharCode(...bytes.subarray(p, p + 5)) === 'Adobe') adobe = bytes[p + 11];
    else if (marker === 0xda) {
      if (++scans > MOST_SCANS) break;
      const n = bytes[p] ?? 0;
      const scan = Array.from({ length: n }, (_, i) => {
        const c = parts.find((x) => x.id === bytes[p + 1 + i * 2]) ?? broken();
        const tables = bytes[p + 2 + i * 2] ?? 0;
        return { c, dc: dcs[tables >> 4], ac: acs[tables & 15] };
      });
      const [from, to, approx] = [bytes[p + 1 + n * 2] ?? 0, bytes[p + 2 + n * 2] ?? 0, bytes[p + 3 + n * 2] ?? 0];
      if (!n || from > to || to > 63) broken();
      at = entropy(at, scan, progressive ? from : 0, progressive ? to : 63, progressive ? approx >> 4 : 0, progressive ? approx & 15 : 0);
    }
  }
  if (!parts.length || !scans) broken();
  return colors(parts.map(plane));

  /** A scan's codes from `at`; gives where they end */
  function entropy(at: number, scan: { c: Component; dc: Huffman | undefined; ac: Huffman | undefined }[], from: number, to: number, high: number, low: number): number {
    let [held, left, run, past] = [0, 0, 0, 0];
    // Past the end of the codes, zeros: a file cut short shows what it has
    const bit = (): number => {
      if (!left) {
        let b = bytes[at] ?? 0;
        if (at >= bytes.length || (b === 0xff && bytes[at + 1] !== 0)) {
          b = 0;
          past++;
        } else at += b === 0xff ? 2 : 1;
        held = b;
        left = 8;
      }
      return (held >> --left) & 1;
    };
    const bits = (n: number): number => {
      let v = 0;
      for (let i = 0; i < n; i++) v = (v << 1) | bit();
      return v;
    };
    const symbol = (t: Huffman | undefined): number => {
      if (!t) broken();
      let code = 0;
      for (let n = 1; n <= 16; n++) {
        code = (code << 1) | bit();
        const i = code - (t.first[n] ?? 0);
        if (i < (t.count[n] ?? 0)) return t.symbols[(t.from[n] ?? 0) + i] ?? 0;
      }
      return 0;
    };
    const signed = (n: number): number => {
      const v = bits(n);
      return n && v < 1 << (n - 1) ? v - (1 << n) + 1 : v;
    };
    /** One more bit of a coefficient that is not zero */
    const refine = (blocks: Int16Array, i: number): void => {
      const v = blocks[i] ?? 0;
      if (bit() && !(v & (1 << low))) blocks[i] = v + (v > 0 ? 1 << low : -(1 << low));
    };
    const block = (s: (typeof scan)[number], start: number): void => {
      const { blocks } = s.c;
      let k = from;
      if (k === 0) {
        if (high) blocks[start] = (blocks[start] ?? 0) | (bit() << low);
        else {
          s.c.before += signed(symbol(s.dc) & 15);
          blocks[start] = s.c.before << low;
        }
        k = 1;
      }
      if (k > to) return;
      if (!high) {
        if (run) {
          run--;
          return;
        }
        for (; k <= to; k++) {
          const rs = symbol(s.ac);
          const [zeros, size] = [rs >> 4, rs & 15];
          if (size) {
            k += zeros;
            if (k <= to) blocks[start + (ZIGZAG[k] ?? 0)] = signed(size) << low;
          } else if (zeros === 15) k += 15;
          else {
            run = (1 << zeros) + bits(zeros) - 1;
            break;
          }
        }
        return;
      }
      if (!run) {
        for (; k <= to; k++) {
          const rs = symbol(s.ac);
          let zeros = rs >> 4;
          let value = 0;
          if (rs & 15) value = bit() ? 1 << low : -(1 << low);
          else if (zeros < 15) {
            run = (1 << zeros) + bits(zeros);
            break;
          }
          // So many zeros are passed over, and each other on the way takes a bit
          for (; k <= to; k++) {
            const i = start + (ZIGZAG[k] ?? 0);
            if (blocks[i]) refine(blocks, i);
            else if (--zeros < 0) break;
          }
          if (value && k <= to) blocks[start + (ZIGZAG[k] ?? 0)] = value;
        }
      }
      if (run) {
        for (; k <= to; k++) {
          const i = start + (ZIGZAG[k] ?? 0);
          if (blocks[i]) refine(blocks, i);
        }
        run--;
      }
    };
    // A scan of one channel goes over its own blocks alone, not whole units
    const [only] = scan.length === 1 ? scan : [];
    const across = only ? Math.ceil(only.c.width / 8) : Math.ceil(width / (8 * hMost));
    const down = only ? Math.ceil(only.c.height / 8) : Math.ceil(height / (8 * vMost));
    for (const s of scan) s.c.before = 0;
    // Far past the end there is no more to show, and a file can claim a great many blocks
    for (let unit = 0; unit < across * down && past < 64; unit++) {
      if (restart && unit && unit % restart === 0) {
        while (at < bytes.length && !(bytes[at] === 0xff && ((bytes[at + 1] ?? 0) & 0xf8) === 0xd0)) at++;
        at += 2;
        left = run = past = 0;
        for (const s of scan) s.c.before = 0;
      }
      const [x, y] = [unit % across, Math.floor(unit / across)];
      if (only) block(only, (y * only.c.across + x) * 64);
      else for (const s of scan) for (let v = 0; v < s.c.v; v++) for (let h = 0; h < s.c.h; h++) block(s, ((y * s.c.v + v) * s.c.across + x * s.c.h + h) * 64);
    }
    return at;
  }

  /** A channel's pixels at the picture's size */
  function plane(c: Component): Uint8ClampedArray {
    const quant = quants[c.quant] ?? broken();
    const stride = c.across * 8;
    const small = new Uint8ClampedArray(stride * c.down * 8);
    const block = new Float64Array(64);
    for (let by = 0; by < c.down; by++)
      for (let bx = 0; bx < c.across; bx++) {
        const start = (by * c.across + bx) * 64;
        for (let i = 0; i < 64; i++) block[i] = (c.blocks[start + i] ?? 0) * (quant[i] ?? 0);
        for (let i = 0; i < 8; i++) inverse(block, i, 8);
        for (let i = 0; i < 64; i += 8) inverse(block, i, 1);
        for (let i = 0; i < 64; i++) small[(by * 8 + (i >> 3)) * stride + bx * 8 + (i & 7)] = (block[i] ?? 0) + 128;
      }
    const [fx, fy] = [hMost / c.h, vMost / c.v];
    const out = new Uint8ClampedArray(width * height);
    // Where the factor is 2, three parts of the nearest sample and one of the next; else the nearest
    const row = new Int32Array(c.width);
    for (let y = 0; y < height; y++) {
      const near = Math.min(c.height - 1, Math.floor(y / fy));
      const far = fy === 2 ? Math.max(0, Math.min(c.height - 1, near + (y % 2 ? 1 : -1))) : near;
      for (let x = 0; x < c.width; x++) row[x] = 3 * (small[near * stride + x] ?? 0) + (small[far * stride + x] ?? 0);
      for (let x = 0; x < width; x++) {
        const i = Math.min(c.width - 1, Math.floor(x / fx));
        const here = row[i] ?? 0;
        if (fx !== 2) out[y * width + x] = (here + (y % 2 ? 2 : 1)) >> 2;
        else {
          const next = row[Math.max(0, Math.min(c.width - 1, i + (x % 2 ? 1 : -1)))] ?? 0;
          out[y * width + x] = fy === 2 ? (3 * here + next + (x % 2 ? 7 : 8)) >> 4 : (3 * here + next + (x % 2 ? 8 : 4)) >> 4;
        }
      }
    }
    return out;
  }

  function colors(planes: Uint8ClampedArray[]): Uint8Array {
    const n = planes.length;
    const out = new Uint8ClampedArray(width * height * 4);
    // Three channels are Y, Cb and Cr unless the file says they are not
    const ycc = n === 3 ? adobe !== 0 && String.fromCharCode(...parts.map((c) => c.id)) !== 'RGB' : adobe === 2;
    for (let i = 0; i < width * height; i++) {
      let [r = 0, g = r, b = r] = [planes[0]?.[i], planes[1]?.[i], planes[2]?.[i]];
      if (ycc) {
        const [y, cb, cr] = [r, g - 128, b - 128];
        [r, g, b] = [y + 1.402 * cr, y - 0.344136 * cb - 0.714136 * cr, y + 1.772 * cb];
      }
      if (n === 4) {
        // Inks: Adobe's files hold how little of each there is
        const k = planes[3]?.[i] ?? 0;
        const ink = (v: number): number => Math.max(0, Math.min(255, v));
        [r, g, b] = [ycc ? 255 - ink(r) : r, ycc ? 255 - ink(g) : g, ycc ? 255 - ink(b) : b];
        [r, g, b] = adobe === undefined ? [((255 - r) * (255 - k)) / 255, ((255 - g) * (255 - k)) / 255, ((255 - b) * (255 - k)) / 255] : [(r * k) / 255, (g * k) / 255, (b * k) / 255];
      }
      out[i * 4] = r;
      out[i * 4 + 1] = g;
      out[i * 4 + 2] = b;
      out[i * 4 + 3] = 255;
    }
    return new Uint8Array(out.buffer);
  }
}

/** cos of odd (and even) sixteenths of a turn's half, as the inverse transform takes them */
const COS = Array.from({ length: 32 }, (_, i) => Math.cos((i * Math.PI) / 16) / 2);
const HALF = Math.SQRT1_2 / 2;

/** The inverse transform of 8 values of d, `step` apart from `at`: the even ones and the odd ones, each making both halves */
function inverse(d: Float64Array, at: number, step: number): void {
  const [c1 = 0, c2 = 0, c3 = 0, c5 = 0, c6 = 0, c7 = 0] = [COS[1], COS[2], COS[3], COS[5], COS[6], COS[7]];
  const [a0, a1, a2, a3] = [d[at] ?? 0, d[at + step] ?? 0, d[at + 2 * step] ?? 0, d[at + 3 * step] ?? 0];
  const [a4, a5, a6, a7] = [d[at + 4 * step] ?? 0, d[at + 5 * step] ?? 0, d[at + 6 * step] ?? 0, d[at + 7 * step] ?? 0];
  const sum = (a0 + a4) * HALF;
  const diff = (a0 - a4) * HALF;
  const p = c2 * a2 + c6 * a6;
  const q = c6 * a2 - c2 * a6;
  const e0 = sum + p;
  const e1 = diff + q;
  const e2 = diff - q;
  const e3 = sum - p;
  const o0 = c1 * a1 + c3 * a3 + c5 * a5 + c7 * a7;
  const o1 = c3 * a1 - c7 * a3 - c1 * a5 - c5 * a7;
  const o2 = c5 * a1 - c1 * a3 + c7 * a5 + c3 * a7;
  const o3 = c7 * a1 - c5 * a3 + c3 * a5 - c1 * a7;
  d[at] = e0 + o0;
  d[at + step] = e1 + o1;
  d[at + 2 * step] = e2 + o2;
  d[at + 3 * step] = e3 + o3;
  d[at + 4 * step] = e3 - o3;
  d[at + 5 * step] = e2 - o2;
  d[at + 6 * step] = e1 - o1;
  d[at + 7 * step] = e0 - o0;
}
