// A picture's file: what its first bytes say of it, its pixels (pictures/ reads each kind), and a file made of pixels
import { at } from './math';
import { readBmp } from './pictures/bmp';
import { readExr } from './pictures/exr';
import { readHdr } from './pictures/hdr';
import { decodeJpeg } from './pictures/jpeg';
import { broken, viewOf, type Samples } from './pictures/picture';
import { decodePng, pngParts, writeDeepPng } from './pictures/png';
import { readTga } from './pictures/tga';
import { readTiff } from './pictures/tiff';
import { crc32, png } from './png';
import { Image, toByte, unsupported, type ImageFile } from './scene';

const text = (b: Uint8Array, from: number, to: number): string => String.fromCharCode(...b.subarray(from, to));

const READERS = { TARGA: readTga, BMP: readBmp, TIFF: readTiff, HDR: readHdr, OPEN_EXR: readExr };
type Read = { file: ImageFile; width: number; height: number; alpha: boolean; float?: true; colorspace?: 'Linear Rec.709' };

/** The size and kind of a picture's file; nothing for one of another kind */
export function readImage(bytes: Uint8Array): Read | undefined {
  try {
    return headerOf(bytes);
  } catch {
    // A header that leads past the file's end
    return undefined;
  }
}
function headerOf(bytes: Uint8Array): Read | undefined {
  const v = viewOf(bytes);
  const made = (format: ImageFile['format'], width: number, height: number, alpha: boolean, depth = alpha ? 32 : 24): Read => ({ file: { format, bytes, depth, crc: crc32(bytes) }, width, height, alpha });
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
  // TGA last: it has no mark of its own
  for (const format of ['OPEN_EXR', 'HDR', 'TIFF', 'BMP', 'TARGA'] as const) {
    const got = READERS[format](bytes);
    if (!got) continue;
    const { width, height, alpha, depth } = got;
    // Floats of light are linear, as Blender takes them
    return { ...made(format, width, height, alpha, depth), ...((format === 'HDR' || format === 'OPEN_EXR') && { float: true, colorspace: 'Linear Rec.709' }) };
  }
  return undefined;
}

/** A file's pixels, the top row first, as they are in it */
function samplesOf({ format, bytes }: ImageFile): { width: number; height: number; samples: Samples } {
  const CONVERT = "Convert it with Pillow first: from PIL import Image; Image.open(path).convert('RGBA').save('picture.png').";
  if (format === 'WEBP') throw unsupported('Reading the pixels of a WEBP image', CONVERT);
  try {
    if (format === 'PNG') return { width: viewOf(bytes).getUint32(16), height: viewOf(bytes).getUint32(20), samples: decodePng(bytes) };
    const read = readImage(bytes);
    if (!read) throw new RangeError('not read');
    return { width: read.width, height: read.height, samples: format === 'JPEG' ? decodeJpeg(bytes) : (READERS[format](bytes)?.decode() ?? broken()) };
  } catch (e) {
    throw unsupported(`Reading the pixels of a ${format} image that is broken or of a rare kind (${e instanceof Error ? e.message : String(e)})`, CONVERT);
  }
}

const decoded = new WeakMap<Uint8Array, Uint8Array>();
/** An image's pixels from 0 to 1 and, with float, beyond: the bottom row first */
export function floatsOf(image: Image): Float32Array {
  const { pixels, file, float } = image;
  if (pixels instanceof Float32Array) return pixels.slice();
  if (!float || !file) {
    // Not Float32Array.from(): it lists all of them first, too many of a picture of 4096 pixels a side
    const bytes = pixelsOf(image);
    const out = new Float32Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) out[i] = (bytes[i] ?? 0) / 255;
    return out;
  }
  const { width, height, samples } = samplesOf(file);
  const out = new Float32Array(samples.length);
  for (let y = 0; y < height; y++) out.set(samples.subarray(y * width * 4, (y + 1) * width * 4), (height - 1 - y) * width * 4);
  return out;
}
/** An image's pixels, read from its file when that is as it was: four bytes each, the bottom row first */
export function pixelsOf(image: Image): Uint8Array {
  const { pixels, file } = image;
  if (file && !pixels.length) return pixelsIn(file);
  return pixels instanceof Float32Array ? Uint8Array.from(pixels, toByte) : pixels;
}
function pixelsIn(file: ImageFile): Uint8Array {
  const have = decoded.get(file.bytes) ?? bytesIn(file);
  decoded.set(file.bytes, have);
  return have;
}
function bytesIn(file: ImageFile): Uint8Array {
  const { width, height, samples } = samplesOf(file);
  const out = new Uint8Array(width * height * 4);
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    const row = samples.subarray(y * stride, (y + 1) * stride);
    const to = (height - 1 - y) * stride;
    if (row instanceof Uint8Array) out.set(row, to);
    else for (let i = 0; i < stride; i++) out[to + i] = row instanceof Float32Array ? toByte(row[i] ?? 0) : Math.round((row[i] ?? 0) / 257);
  }
  return out;
}
/** An image no side of which is longer than `most`, each pixel the mean of those it is in place of; the pixels of a larger one are not kept */
export function atMost(image: Image, most: number): Image {
  const { width: w, height: h, file, float } = image;
  const by = Math.max(w, h) / most;
  if (by <= 1) return image;
  const [width, height] = [Math.max(1, Math.round(w / by)), Math.max(1, Math.round(h / by))];
  const from = float ? floatsOf(image) : file && !image.pixels.length ? bytesIn(file) : pixelsOf(image);
  const pixels = from instanceof Uint8Array ? new Uint8Array(width * height * 4) : new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const [y0, y1] = [Math.floor((y * h) / height), Math.max(Math.floor((y * h) / height) + 1, Math.floor(((y + 1) * h) / height))];
    for (let x = 0; x < width; x++) {
      const [x0, x1] = [Math.floor((x * w) / width), Math.max(Math.floor((x * w) / width) + 1, Math.floor(((x + 1) * w) / width))];
      for (let k = 0; k < 4; k++) {
        let sum = 0;
        for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) sum += from[(j * w + i) * 4 + k] ?? 0;
        const mean = sum / ((y1 - y0) * (x1 - x0));
        pixels[(y * width + x) * 4 + k] = float ? mean : Math.round(mean);
      }
    }
  }
  return Object.assign(new Image(), { name: image.name, width, height, float, alpha: image.alpha, alphaMode: image.alphaMode, colorspace: image.colorspace, pixels, dirty: true });
}

/**
 * A file that glTF cannot hold as a PNG that keeps what a PNG of 8-bit colors would lose, as Blender's exporter writes
 * it: 16 bits a channel of one with more than 8, its floats as they are from 0 to 1, and grays of a gray one
 */
export function pngOfFile(file: ImageFile, alpha: boolean): Uint8Array | undefined {
  const { format, depth } = file;
  // Gray: of 8 bits, or of 16 in a TIFF, which Blender counts as 32
  const gray = depth === 8 || (depth === 32 && format === 'TIFF' && !alpha);
  if (format === 'PNG' || format === 'JPEG' || format === 'WEBP' || (depth <= 32 && !gray)) return undefined;
  const { width, height, samples } = samplesOf(file);
  const deep = samples instanceof Float32Array ? Uint16Array.from(samples, (x) => Math.round(Math.min(1, Math.max(0, x || 0)) * 65535)) : samples;
  return writeDeepPng(width, height, gray ? 1 : alpha ? 4 : 3, deep);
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
