// The pictures of floats that Blender packs into a file: OpenEXR, as it writes them, a float for each channel of each
// pixel and nothing compressed
const MAGIC = 20000630;
const VERSION = 2;
const [HALF, FLOAT] = [1, 2];
const LETTERS = 'RGBA';
const MOST_PIXELS = 2 ** 26;

/** pixels: the bottom row first, red, green, blue and alpha */
export interface Floats {
  width: number;
  height: number;
  alpha: boolean;
  pixels: Float32Array;
}

export function writeExr({ width, height, alpha, pixels }: Floats): Uint8Array {
  // In a file they are in the order of the alphabet
  const channels = alpha ? ['A', 'B', 'G', 'R'] : ['B', 'G', 'R'];
  const text = (s: string): number[] => [...new TextEncoder().encode(s), 0];
  const ints = (...v: number[]): number[] => [...new Uint8Array(Int32Array.from(v).buffer)];
  const floats = (...v: number[]): number[] => [...new Uint8Array(Float32Array.from(v).buffer)];
  const attribute = (name: string, type: string, value: number[]): number[] => [...text(name), ...text(type), ...ints(value.length), ...value];
  const head = [
    ...ints(MAGIC, VERSION),
    ...attribute('channels', 'chlist', [...channels.flatMap((c) => [...text(c), ...ints(FLOAT, 0, 1, 1)]), 0]),
    ...attribute('compression', 'compression', [0]),
    ...attribute('dataWindow', 'box2i', ints(0, 0, width - 1, height - 1)),
    ...attribute('displayWindow', 'box2i', ints(0, 0, width - 1, height - 1)),
    ...attribute('lineOrder', 'lineOrder', [0]),
    ...attribute('pixelAspectRatio', 'float', floats(1)),
    ...attribute('screenWindowCenter', 'v2f', floats(0, 0)),
    ...attribute('screenWindowWidth', 'float', floats(1)),
    0
  ];
  const row = width * channels.length * 4;
  const start = head.length + height * 8;
  const out = new Uint8Array(start + height * (8 + row));
  const view = new DataView(out.buffer);
  out.set(head);
  for (let y = 0; y < height; y++) {
    const at = start + y * (8 + row);
    view.setBigUint64(head.length + y * 8, BigInt(at), true);
    view.setInt32(at, y, true);
    view.setInt32(at + 4, row, true);
    const from = (height - 1 - y) * width * 4;
    channels.forEach((c, k) => {
      for (let x = 0; x < width; x++) view.setFloat32(at + 8 + (k * width + x) * 4, pixels[from + x * 4 + LETTERS.indexOf(c)] ?? 0, true);
    });
  }
  return out;
}

const half = (v: number): number => {
  const [sign, exponent, rest] = [v >> 15 ? -1 : 1, (v >> 10) & 31, v & 1023];
  return sign * (exponent === 31 ? (rest ? NaN : Infinity) : exponent ? 2 ** (exponent - 15) * (1 + rest / 1024) : 2 ** -24 * rest);
};

/** Gives undefined for a file of another kind, and for one that is compressed or in parts */
export function readExr(bytes: Uint8Array): Floats | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8 || view.getInt32(0, true) !== MAGIC || view.getInt32(4, true) & ~0x400 & ~0xff) return undefined;
  let at = 8;
  const text = (): string => {
    const end = bytes.indexOf(0, at);
    const s = String.fromCharCode(...bytes.subarray(at, Math.min(end, at + 255)));
    if (end < 0) throw new RangeError('A text without an end');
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
  const lines = at + 1;
  const [list, compression, window] = ['channels', 'compression', 'dataWindow'].map((k) => attributes.get(k));
  if (list === undefined || compression === undefined || window === undefined || bytes[compression] !== 0) return undefined;
  const [left = 0, top = 0, right = 0, bottom = 0] = [0, 4, 8, 12].map((i) => view.getInt32(window + i, true));
  const [width, height] = [right - left + 1, bottom - top + 1];
  if (!(width > 0 && height > 0 && width * height <= MOST_PIXELS)) return undefined;
  const channels: { letter: number; type: number }[] = [];
  at = list;
  while (bytes[at]) {
    channels.push({ letter: LETTERS.indexOf(text()), type: view.getInt32(at, true) });
    at += 16;
  }
  if (!channels.some((c) => c.letter === 0) || channels.some((c) => c.type !== HALF && c.type !== FLOAT)) return undefined;
  const pixels = new Float32Array(width * height * 4).map((_, i) => (i % 4 === 3 ? 1 : 0));
  // One after the other: where each is may be left out, as Blender does
  let p = lines + height * 8;
  for (let line = 0; line < height; line++) {
    const y = view.getInt32(p, true) - top;
    p += 8;
    for (const { letter, type } of channels) {
      const size = type === HALF ? 2 : 4;
      if (letter >= 0) for (let x = 0; x < width; x++) pixels[((height - 1 - y) * width + x) * 4 + letter] = type === HALF ? half(view.getUint16(p + x * size, true)) : view.getFloat32(p + x * size, true);
      p += width * size;
    }
  }
  return { width, height, alpha: channels.some((c) => c.letter === 3), pixels };
}
