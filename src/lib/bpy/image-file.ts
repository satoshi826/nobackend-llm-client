// A picture's file: what its first bytes say of it, the pixels of a PNG, and a file made of pixels
import { at } from './math';
import { crc32, inflate, png } from './png';
import { toByte, unsupported, type Image, type ImageFile } from './scene';

const text = (b: Uint8Array, from: number, to: number): string => String.fromCharCode(...b.subarray(from, to));
const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** The size and kind of a PNG, JPEG or WebP; nothing for another file */
export function readImage(bytes: Uint8Array): { file: ImageFile; width: number; height: number; alpha: boolean } | undefined {
  const v = view(bytes);
  const made = (format: ImageFile['format'], width: number, height: number, alpha: boolean, depth = alpha ? 32 : 24) => ({ file: { format, bytes, depth, crc: crc32(bytes) }, width, height, alpha });
  if (bytes.length > 32 && text(bytes, 1, 4) === 'PNG' && text(bytes, 12, 16) === 'IHDR') {
    const { channels, bits, clear } = pngParts(bytes);
    const shown = channels + (clear && channels % 2 ? 1 : 0);
    return made('PNG', v.getUint32(16), v.getUint32(20), shown % 2 === 0, shown * (bits === 16 ? 32 : 8));
  }
  if (bytes.length > 4 && v.getUint16(0) === 0xffd8) {
    for (let i = 2; i + 9 < bytes.length && bytes[i] === 0xff; i += 2 + v.getUint16(i + 2)) {
      const marker = at(bytes, i + 1);
      // A frame's header, whichever its coding; C4, C8 and CC are other things
      if (marker === 0xc0 || (marker > 0xc0 && marker <= 0xcf && marker % 4)) return made('JPEG', v.getUint16(i + 7), v.getUint16(i + 5), false);
    }
  }
  if (bytes.length > 30 && text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 12) === 'WEBP') {
    const kind = text(bytes, 12, 16);
    if (kind === 'VP8 ') return made('WEBP', v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff, false);
    if (kind === 'VP8L') return made('WEBP', (v.getUint32(21, true) & 0x3fff) + 1, ((v.getUint32(21, true) >> 14) & 0x3fff) + 1, ((v.getUint32(21, true) >> 28) & 1) === 1);
    if (kind === 'VP8X') return made('WEBP', (v.getUint32(24, true) & 0xffffff) + 1, (v.getUint32(26, true) >>> 8) + 1, (at(bytes, 20) & 16) !== 0);
  }
  return undefined;
}

/** What a PNG holds beside its size. Channels: gray, gray and alpha, RGB (a palette's too) or RGBA */
function pngParts(bytes: Uint8Array): { channels: number; bits: number; palette?: Uint8Array; clear?: Uint8Array; data: Uint8Array[] } {
  const v = view(bytes);
  const type = at(bytes, 25);
  const data: Uint8Array[] = [];
  let palette: Uint8Array | undefined;
  let clear: Uint8Array | undefined;
  for (let i = 8; i + 12 <= bytes.length; i += 12 + v.getUint32(i)) {
    const part = bytes.subarray(i + 8, i + 8 + v.getUint32(i));
    const name = text(bytes, i + 4, i + 8);
    if (name === 'PLTE') palette = part;
    else if (name === 'tRNS') clear = part;
    else if (name === 'IDAT') data.push(part);
  }
  return { channels: [1, 0, 3, 3, 2, 0, 4][type] ?? 0, bits: at(bytes, 24), ...(palette && { palette }), ...(clear && { clear }), data };
}

const decoded = new WeakMap<Uint8Array, Uint8Array>();
/** An image's pixels, read from its file when that is as it was: four bytes each, the bottom row first */
export function pixelsOf(image: Image): Uint8Array {
  const { pixels, file } = image;
  if (file && !pixels.length) return pixelsIn(file);
  return pixels instanceof Float32Array ? Uint8Array.from(pixels, toByte) : pixels;
}
function pixelsIn({ format, bytes }: ImageFile): Uint8Array {
  const have = decoded.get(bytes);
  if (have) return have;
  const CONVERT = "Convert it with Pillow first: from PIL import Image; Image.open(path).convert('RGBA').save('picture.png').";
  if (format !== 'PNG') throw unsupported(`Reading the pixels of a ${format} image`, CONVERT);
  const v = view(bytes);
  const [width, height] = [v.getUint32(16), v.getUint32(20)];
  const { channels, bits, palette, clear, data } = pngParts(bytes);
  if (bits === 16 || at(bytes, 28)) throw unsupported(`Reading the pixels of ${bits === 16 ? 'a PNG with 16 bits a channel' : 'an interlaced PNG'}`, CONVERT);
  const packed = new Uint8Array(data.reduce((n, d) => n + d.length, 0));
  data.reduce((n, d) => (packed.set(d, n), n + d.length), 0);
  const raw = inflate(packed);
  // What a pixel is stored as: its channels, or its place in the palette
  const parts = palette ? 1 : channels;
  const step = Math.max(1, (parts * bits) >> 3);
  const stride = Math.ceil((width * parts * bits) / 8);
  const out = new Uint8Array(width * height * 4);
  let above = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1) + 1;
    const filter = raw[start - 1];
    const row = raw.slice(start, start + stride);
    if (filter) for (let i = 0; i < stride; i++) {
      const a = row[i - step] ?? 0;
      const b = above[i] ?? 0;
      const c = above[i - step] ?? 0;
      const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
      row[i] = (row[i] ?? 0) + (filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
    }
    above = row;
    const to = (height - 1 - y) * width * 4;
    for (let x = 0; x < width; x++) {
      const [r = 0, g = 0, b = 0, a = 255] = pixel(row, x);
      out.set([r, g, b, a], to + x * 4);
    }
  }
  decoded.set(bytes, out);
  return out;

  function pixel(row: Uint8Array, x: number): number[] {
    const most = (1 << bits) - 1;
    const value = (k: number): number => {
      const i = (x * parts + k) * bits;
      return (at(row, i >> 3) >> (8 - bits - (i & 7))) & most;
    };
    if (palette) return [...palette.subarray(value(0) * 3, value(0) * 3 + 3), clear?.[value(0)] ?? 255];
    // The one color that is clear
    const gone = clear && Array.from({ length: parts }, (_, k) => k).every((k) => value(k) === ((at(clear, k * 2) << 8) | at(clear, k * 2 + 1)));
    const shown = (k: number): number => Math.round((value(k) * 255) / most);
    return parts < 3 ? [shown(0), shown(0), shown(0), parts === 2 ? shown(1) : gone ? 0 : 255] : [shown(0), shown(1), shown(2), parts === 4 ? shown(3) : gone ? 0 : 255];
  }
}

/** Makes a JPEG from RGBA rows asked for from the top (sandbox/jpeg.ts); quality: 0 to 1. subsample: the color kept at half the size */
export type EncodeJpeg = (read: (y: number, rows: number) => Uint8ClampedArray, width: number, height: number, quality: number, subsample: boolean) => Uint8Array;
let encodeJpeg: EncodeJpeg | undefined;
export function setJpeg(encode: EncodeJpeg | undefined): void {
  encodeJpeg = encode;
}

/** A channel of a file to be made: which one of what pixels, the bottom row first; without pixels it is full */
interface Channel {
  pixels?: Uint8Array;
  from: number;
}
/** A PNG of three or four channels, or a JPEG of the first three */
export function encodePicture(width: number, height: number, channels: Channel[], jpeg?: { quality: number }): { format: 'PNG' | 'JPEG'; bytes: Uint8Array } {
  /** Rows from the top, so many numbers a pixel */
  const rows = <T extends Uint8Array | Uint8ClampedArray>(out: T, y0: number, size: number): T => {
    out.fill(255);
    channels.forEach(({ pixels, from }, c) => {
      if (pixels) for (let i = 0; i < out.length / size; i++) out[i * size + c] = pixels[((height - 1 - y0 - Math.floor(i / width)) * width + (i % width)) * 4 + from] ?? 0;
    });
    return out;
  };
  if (jpeg) {
    channels = channels.slice(0, 3);
    if (!encodeJpeg) throw unsupported('Writing a JPEG', "Write a PNG: export_image_format='AUTO', image.file_format = 'PNG'.");
    // Blender keeps the color at half the size whatever the quality
    return { format: 'JPEG', bytes: encodeJpeg((y, n) => rows(new Uint8ClampedArray(n * width * 4), y, 4), width, height, jpeg.quality, true) };
  }
  const size = channels.length === 4 ? 4 : 3;
  return { format: 'PNG', bytes: png(width, height, size, rows(new Uint8Array(width * height * size), 0, size)) };
}
/** An image's channels as Blender writes them to a file */
export function channelsOf(image: Image): Channel[] {
  const pixels = image.pixels.length ? image.written() : pixelsOf(image);
  return Array.from({ length: image.alpha ? 4 : 3 }, (_, from) => ({ pixels, from }));
}
/** Blender's quality of a JPEG, up to 100, as 0 to 1: below 2 it takes 90 */
export const jpegQuality = (quality: number): number => (quality < 2 ? 90 : quality) / 100;
