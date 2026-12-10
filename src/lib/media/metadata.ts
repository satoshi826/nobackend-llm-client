// How an image was made, written into a copy of its file in the form AUTOMATIC1111's web UI writes it, which image
// tools and sites (its PNG Info, ComfyUI, Civitai, …) read: the text under "parameters" in a PNG, and the EXIF
// UserComment in a JPEG or a WebP. Only the metadata is added or replaced; the image data stays byte for byte.
import { crc32 } from '../crc32';

/** What is known of how an image was made */
export interface ImageParameters {
  /** The prompt as it was sent */
  prompt: string;
  negativePrompt?: string;
  /** Denoising steps and CFG scale, when the request set them */
  steps?: number;
  guidance?: number;
  seed?: number;
  width?: number;
  height?: number;
  model: string;
  provider: string;
}

/** A value in the settings line, quoted the way the web UI quotes one that would break the line */
const quote = (v: string) => (/[,:\n]/.test(v) ? JSON.stringify(v) : v);

/** The text: the prompt, its negative prompt, then one line of settings ("Steps: 30, CFG scale: 7, Seed: 1, Size: 1024x1024, Model: …") */
export function parametersText(p: ImageParameters): string {
  const settings: [string, string | number | undefined][] = [
    ['Steps', p.steps],
    ['CFG scale', p.guidance],
    ['Seed', p.seed],
    ['Size', p.width && p.height ? `${p.width}x${p.height}` : undefined],
    ['Model', p.model],
    ['Provider', p.provider]
  ];
  const line = settings.flatMap(([k, v]) => (v === undefined || v === '' ? [] : [`${k}: ${quote(String(v))}`])).join(', ');
  return [p.prompt, p.negativePrompt && `Negative prompt: ${p.negativePrompt}`, line].filter(Boolean).join('\n');
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const KEYWORD = 'parameters';
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const utf8 = (s: string) => new TextEncoder().encode(s);
const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);
const fourcc = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The copy of an image with the text written in; null for a format it does not write (or bytes it cannot read) */
export function withParameters(image: Uint8Array, text: string): Uint8Array<ArrayBuffer> | null {
  try {
    if (startsWith(image, PNG)) return pngWith(image, text);
    if (image[0] === 0xff && image[1] === 0xd8) return jpegWith(image, text);
    if (fourcc(image, 0) === 'RIFF' && fourcc(image, 8) === 'WEBP') return webpWith(image, text);
  } catch {
    // Truncated or malformed: downloaded as it is
  }
  return null;
}

// ---- PNG: a text chunk after IHDR ----
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  out.set(ascii(type), 4);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)) >>> 0);
  return out;
}

/** tEXt holds Latin-1 only; other text goes in iTXt (UTF-8, uncompressed), which the same readers read */
function textChunk(text: string): Uint8Array {
  if ([...text].every((c) => c.charCodeAt(0) < 0x100)) return pngChunk('tEXt', concat([ascii(KEYWORD), new Uint8Array(1), ascii(text)]));
  // Keyword, NUL, no compression (flag and method), empty language tag and translated keyword (each ended by NUL)
  return pngChunk('iTXt', concat([ascii(KEYWORD), new Uint8Array(5), utf8(text)]));
}

/** Whether a text chunk is under the keyword (its data starts with "parameters\0") */
const isParameters = (b: Uint8Array, data: number) => startsWith(b, [...ascii(KEYWORD), 0], data);

function pngWith(b: Uint8Array, text: string): Uint8Array<ArrayBuffer> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const kept: Uint8Array[] = [b.subarray(0, 8)];
  for (let at = 8; at < b.length; ) {
    const end = at + 12 + v.getUint32(at);
    if (end > b.length) throw new RangeError('truncated chunk');
    const type = fourcc(b, at + 4);
    // An earlier "parameters" goes: the copy carries one
    if (!(/^(tEXt|iTXt|zTXt)$/.test(type) && isParameters(b, at + 8))) kept.push(b.subarray(at, end));
    if (type === 'IHDR') kept.push(textChunk(text));
    at = end;
  }
  return concat(kept);
}

// ---- EXIF: a TIFF block holding only the UserComment ----
/** Big-endian TIFF: IFD0 points to the Exif IFD, whose one entry is the UserComment, UNICODE (UTF-16 in the TIFF's order) */
function exifTiff(text: string): Uint8Array {
  const comment = new Uint8Array(8 + text.length * 2);
  comment.set(ascii('UNICODE\0'));
  const cv = new DataView(comment.buffer);
  for (let i = 0; i < text.length; i++) cv.setUint16(8 + i * 2, text.charCodeAt(i));
  const ifd0 = 8;
  const exifIfd = ifd0 + 18;
  const data = exifIfd + 18;
  const out = new Uint8Array(data + comment.length);
  const v = new DataView(out.buffer);
  out.set(ascii('MM'));
  v.setUint16(2, 42);
  v.setUint32(4, ifd0);
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    v.setUint16(at, 1);
    v.setUint16(at + 2, tag);
    v.setUint16(at + 4, type);
    v.setUint32(at + 6, count);
    v.setUint32(at + 10, value);
    // Next IFD: none
    v.setUint32(at + 14, 0);
  };
  // ExifIFDPointer (LONG), then UserComment (UNDEFINED)
  entry(ifd0, 0x8769, 4, 1, exifIfd);
  entry(exifIfd, 0x9286, 7, comment.length, data);
  out.set(comment, data);
  return out;
}

// ---- JPEG: an Exif APP1 segment after SOI (and JFIF's APP0) ----
const EXIF_HEADER = ascii('Exif\0\0');

function jpegWith(b: Uint8Array, text: string): Uint8Array<ArrayBuffer> | null {
  const tiff = exifTiff(text);
  // A segment holds at most 64 KB
  const length = 2 + EXIF_HEADER.length + tiff.length;
  if (length > 0xffff) return null;
  const app1 = concat([new Uint8Array([0xff, 0xe1, length >> 8, length & 0xff]), EXIF_HEADER, tiff]);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const kept: Uint8Array[] = [b.subarray(0, 2)];
  let at = 2;
  let placed = false;
  // Segments up to the image data (SOS): an earlier Exif goes, ours follows APP0 when there is one
  while (at + 4 <= b.length && b[at] === 0xff && b[at + 1] !== 0xda) {
    const end = at + 2 + v.getUint16(at + 2);
    if (end > b.length) throw new RangeError('truncated segment');
    const marker = b[at + 1];
    if (!placed && marker !== 0xe0) {
      kept.push(app1);
      placed = true;
    }
    if (!(marker === 0xe1 && startsWith(b, [...EXIF_HEADER], at + 4))) kept.push(b.subarray(at, end));
    at = end;
  }
  if (!placed) kept.push(app1);
  kept.push(b.subarray(at));
  return concat(kept);
}

// ---- WebP: an EXIF chunk, in the extended format (VP8X) ----
function riffChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + data.length + (data.length & 1));
  out.set(ascii(type));
  new DataView(out.buffer).setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}

/** VP8X for a simple WebP (one VP8 or VP8L chunk): its canvas size, and alpha when VP8L says it has some */
function vp8xFor(b: Uint8Array, at: number, type: 'VP8 ' | 'VP8L'): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let width: number;
  let height: number;
  let alpha = false;
  if (type === 'VP8 ') {
    // Frame tag (3 bytes), start code (3), then 14-bit width and height
    width = v.getUint16(at + 14, true) & 0x3fff;
    height = v.getUint16(at + 16, true) & 0x3fff;
  } else {
    // Signature 0x2f, then width - 1 and height - 1 (14 bits each) and the alpha bit
    const bits = v.getUint32(at + 9, true);
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
    alpha = !!((bits >>> 28) & 1);
  }
  const data = new Uint8Array(10);
  data[0] = alpha ? 0x10 : 0;
  const put24 = (i: number, n: number) => data.set([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff], i);
  put24(4, width - 1);
  put24(7, height - 1);
  return riffChunk('VP8X', data);
}

function webpWith(b: Uint8Array, text: string): Uint8Array<ArrayBuffer> | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const chunks: { type: string; bytes: Uint8Array }[] = [];
  for (let at = 12; at + 8 <= b.length; ) {
    const size = v.getUint32(at + 4, true);
    const end = at + 8 + size + (size & 1);
    if (at + 8 + size > b.length) throw new RangeError('truncated chunk');
    const type = fourcc(b, at);
    if (!chunks.length && type !== 'VP8X') {
      if (type !== 'VP8 ' && type !== 'VP8L') return null;
      chunks.push({ type: 'VP8X', bytes: vp8xFor(b, at, type) });
    }
    // An earlier EXIF goes: the copy carries one
    if (type !== 'EXIF') chunks.push({ type, bytes: b.subarray(at, Math.min(end, b.length)) });
    at = end;
  }
  const vp8x = chunks[0];
  if (!vp8x) return null;
  // The EXIF flag, on a copy of the VP8X chunk
  vp8x.bytes = vp8x.bytes.slice();
  // (A chunk too short to hold the flags is left as it is, as a write past a typed array's end does nothing)
  vp8x.bytes[8] = (vp8x.bytes[8] ?? 0) | 0x08;
  // EXIF comes after the image data and before XMP
  const xmp = chunks.findIndex((c) => c.type === 'XMP ');
  chunks.splice(xmp < 0 ? chunks.length : xmp, 0, { type: 'EXIF', bytes: riffChunk('EXIF', exifTiff(text)) });
  const body = concat(chunks.map((c) => c.bytes));
  const header = new Uint8Array(12);
  header.set(ascii('RIFF'));
  new DataView(header.buffer).setUint32(4, 4 + body.length, true);
  header.set(ascii('WEBP'), 8);
  return concat([header, body]);
}
