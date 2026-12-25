// The pictures of floats that Blender packs into a file: OpenEXR, as it writes them, a float for each channel of each
// pixel and nothing compressed
const MAGIC = 20000630;
const VERSION = 2;
const FLOAT = 2;
const LETTERS = 'RGBA';

/** pixels: the bottom row first, red, green, blue and alpha */
interface Floats {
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
