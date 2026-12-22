// A baseline JPEG from pixels, at once and a band of rows at a time, for the reasons png.ts gives. The standard's own
// (ITU T.81 Annex K) quantization and Huffman tables. Transparent pixels come out on black, as node-canvas's and the browser's do.

const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const CHROMA = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, ...Array<number>(32).fill(99)];
// Each table: how many codes of 1 to 16 bits, and their symbols
const DC_L = { bits: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], vals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const DC_C = { bits: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], vals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const hex = (s: string) => (s.match(/../g) ?? []).map((h) => parseInt(h, 16));
const AC_L = {
  bits: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
  vals: hex('01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa')
};
const AC_C = {
  bits: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
  vals: hex('000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa')
};
type Table = { bits: number[]; vals: number[] };

/** Each symbol's code and length */
function codesOf({ bits, vals }: Table) {
  const code = new Uint16Array(256);
  const size = new Uint8Array(256);
  let next = 0;
  let k = 0;
  bits.forEach((n, i) => {
    for (let j = 0; j < n; j++) {
      const v = vals[k++] ?? 0;
      code[v] = next++;
      size[v] = i + 1;
    }
    next <<= 1;
  });
  return { code, size };
}

/** What the AAN transform below leaves each coefficient multiplied by, on one axis */
const AAN = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379];

/** The forward transform (Arai, Agui, Nakajima) of 8 values of d, `step` apart from `at` */
function dct(d: Float32Array, at: number, step: number) {
  const v = (i: number) => d[at + i * step] ?? 0;
  const [a0, a1, a2, a3, a4, a5, a6, a7] = [v(0), v(1), v(2), v(3), v(4), v(5), v(6), v(7)];
  const t0 = a0 + a7;
  const t7 = a0 - a7;
  const t1 = a1 + a6;
  const t6 = a1 - a6;
  const t2 = a2 + a5;
  const t5 = a2 - a5;
  const t3 = a3 + a4;
  const t4 = a3 - a4;
  const e0 = t0 + t3;
  const e3 = t0 - t3;
  const e1 = t1 + t2;
  const e2 = t1 - t2;
  d[at] = e0 + e1;
  d[at + 4 * step] = e0 - e1;
  const z1 = (e2 + e3) * 0.707106781;
  d[at + 2 * step] = e3 + z1;
  d[at + 6 * step] = e3 - z1;
  const o0 = t4 + t5;
  const o1 = t5 + t6;
  const o2 = t6 + t7;
  const z5 = (o0 - o2) * 0.382683433;
  const z2 = 0.5411961 * o0 + z5;
  const z4 = 1.306562965 * o2 + z5;
  const z3 = o1 * 0.707106781;
  const z11 = t7 + z3;
  const z13 = t7 - z3;
  d[at + 5 * step] = z13 + z2;
  d[at + 3 * step] = z13 - z2;
  d[at + step] = z11 + z4;
  d[at + 7 * step] = z11 - z4;
}

/** Rows a reader is asked for at once: a whole number of the units coded together */
export const BAND = 128;

/** read: the RGBA of `rows` rows from y. quality: 0 to 1. subsample: colour kept at half the width and height, as most photos have it */
export function encodeJpeg(read: (y: number, rows: number) => Uint8ClampedArray, width: number, height: number, quality: number, subsample: boolean): Uint8Array {
  const q = Math.max(1, Math.min(100, Math.round(quality * 100)));
  const scale = q < 50 ? 5000 / q : 200 - 2 * q;
  const quant = (t: number[]) => t.map((v) => Math.max(1, Math.min(255, Math.floor((v * scale + 50) / 100))));
  const [ql, qc] = [quant(LUMA), quant(CHROMA)];
  const divisors = (t: number[]) => Float32Array.from(t, (v, i) => 1 / (v * (AAN[i >> 3] ?? 1) * (AAN[i & 7] ?? 1) * 8));
  const [dl, dc] = [divisors(ql), divisors(qc)];

  let out = new Uint8Array(Math.max(4096, (width * height) >> 2));
  let n = 0;
  const byte = (b: number) => {
    if (n === out.length) {
      const more = new Uint8Array(out.length * 2);
      more.set(out);
      out = more;
    }
    out[n++] = b;
  };
  const bytes = (...b: number[]) => b.forEach(byte);
  const segment = (marker: number, body: number[]) => bytes(0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body);
  const s = subsample ? 2 : 1;
  bytes(0xff, 0xd8);
  segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  segment(0xdb, [0, ...ZIGZAG.map((i) => ql[i] ?? 1), 1, ...ZIGZAG.map((i) => qc[i] ?? 1)]);
  segment(0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, s * 17, 0, 2, 0x11, 1, 3, 0x11, 1]);
  segment(0xc4, [[0, DC_L], [0x10, AC_L], [1, DC_C], [0x11, AC_C]].flatMap(([id, t]) => (typeof t === 'object' && typeof id === 'number' ? [id, ...t.bits, ...t.vals] : [])));
  segment(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]);

  let held = 0;
  let count = 0;
  const put = (code: number, size: number) => {
    held = (held << size) | code;
    count += size;
    while (count >= 8) {
      count -= 8;
      const b = (held >> count) & 255;
      byte(b);
      if (b === 255) byte(0);
    }
    held &= (1 << count) - 1;
  };
  const tables = { l: { dc: codesOf(DC_L), ac: codesOf(AC_L), by: dl }, c: { dc: codesOf(DC_C), ac: codesOf(AC_C), by: dc } };
  const d = new Float32Array(64);
  const zz = new Int32Array(64);
  const bitsOf = (v: number) => 32 - Math.clz32(v < 0 ? -v : v);
  /** Codes the 8×8 block in d; the DC value it leaves for the next of its component */
  const block = (t: (typeof tables)['l'], before: number) => {
    for (let i = 0; i < 64; i += 8) dct(d, i, 1);
    for (let i = 0; i < 8; i++) dct(d, i, 8);
    for (let i = 0; i < 64; i++) {
      const at = ZIGZAG[i] ?? 0;
      zz[i] = Math.round((d[at] ?? 0) * (t.by[at] ?? 0));
    }
    const value = (v: number, size: number) => size && put(v < 0 ? v + (1 << size) - 1 : v, size);
    const dcv = zz[0] ?? 0;
    const diff = dcv - before;
    const ds = bitsOf(diff);
    put(t.dc.code[ds] ?? 0, t.dc.size[ds] ?? 0);
    value(diff, ds);
    let run = 0;
    for (let i = 1; i < 64; i++) {
      const v = zz[i] ?? 0;
      if (!v) {
        run++;
        continue;
      }
      for (; run > 15; run -= 16) put(t.ac.code[0xf0] ?? 0, t.ac.size[0xf0] ?? 0);
      const size = bitsOf(v);
      const sym = (run << 4) | size;
      put(t.ac.code[sym] ?? 0, t.ac.size[sym] ?? 0);
      value(v, size);
      run = 0;
    }
    if (run) put(t.ac.code[0] ?? 0, t.ac.size[0] ?? 0);
    return dcv;
  };

  // A unit's pixels in Y, Cb and Cr (16×16 with the colour at half size, else 8×8), the edge's repeated past it
  const side = 8 * s;
  const yy = new Float32Array(side * side);
  const cb = new Float32Array(64);
  const cr = new Float32Array(64);
  let [py, pb, pr] = [0, 0, 0];
  let rgba: Uint8ClampedArray = new Uint8ClampedArray();
  for (let my = 0; my < height; my += side) {
    const top = my - (my % BAND);
    if (my === top) rgba = read(top, Math.min(BAND, height - top));
    for (let mx = 0; mx < width; mx += side) {
      cb.fill(0);
      cr.fill(0);
      for (let y = 0; y < side; y++)
        for (let x = 0; x < side; x++) {
          const i = ((Math.min(my + y, height - 1) - top) * width + Math.min(mx + x, width - 1)) * 4;
          const a = (rgba[i + 3] ?? 255) / 255;
          const r = (rgba[i] ?? 0) * a;
          const g = (rgba[i + 1] ?? 0) * a;
          const b = (rgba[i + 2] ?? 0) * a;
          yy[y * side + x] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          const c = subsample ? (y >> 1) * 8 + (x >> 1) : y * 8 + x;
          cb[c] = (cb[c] ?? 0) + (-0.168736 * r - 0.331264 * g + 0.5 * b) / (s * s);
          cr[c] = (cr[c] ?? 0) + (0.5 * r - 0.418688 * g - 0.081312 * b) / (s * s);
        }
      for (let by = 0; by < s; by++)
        for (let bx = 0; bx < s; bx++) {
          for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) d[y * 8 + x] = yy[(by * 8 + y) * side + bx * 8 + x] ?? 0;
          py = block(tables.l, py);
        }
      d.set(cb);
      pb = block(tables.c, pb);
      d.set(cr);
      pr = block(tables.c, pr);
    }
  }
  if (count) put((1 << (8 - count)) - 1, 8 - count);
  bytes(0xff, 0xd9);
  return out.slice(0, n);
}
