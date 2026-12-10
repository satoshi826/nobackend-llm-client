import { crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { parametersText, withParameters } from './metadata';

// 3×2 images made with ImageMagick and cwebp, with no metadata
const SAMPLES = {
  png: 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACAQMAAACnuvRZAAAAA1BMVEUzZpk7I4HSAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC',
  jpeg: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJAAnHX/2Q==',
  /** Simple lossy (one VP8 chunk) */
  lossy: 'UklGRjgAAABXRUJQVlA4ICwAAADwAQCdASoDAAIAAUAmJaACdLoB+AAETAAA/u+9V/43bjDfgu/33oDeBgAAAA==',
  /** Simple lossless with alpha (one VP8L chunk) */
  lossless: 'UklGRh4AAABXRUJQVlA4TBEAAAAvAkAAEAdQssrUsoCBiOh/AAA=',
  /** Extended (VP8X, ALPH, VP8) */
  extended: 'UklGRloAAABXRUJQVlA4WAoAAAAQAAAAAgAAAQAAQUxQSAcAAAAAgICAgICAAFZQOCAsAAAA8AEAnQEqAwACAAFAJiWgAnS6AfgABEwAAP7wG9//G7cYb8F3++9AbwMAAAA='
};
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));
const text = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** PNG chunks, each CRC checked with node's own crc32 */
function pngChunks(b: Uint8Array) {
  const v = view(b);
  const out: { type: string; data: Uint8Array }[] = [];
  for (let at = 8; at < b.length; ) {
    const len = v.getUint32(at);
    const data = b.subarray(at + 8, at + 8 + len);
    expect(v.getUint32(at + 8 + len)).toBe(crc32(b.subarray(at + 4, at + 8 + len)));
    out.push({ type: text(b, at + 4, at + 8), data });
    at += 12 + len;
  }
  return out;
}

/** The UserComment of a TIFF block (either byte order), as text */
function userComment(tiff: Uint8Array): string {
  const v = view(tiff);
  const le = text(tiff, 0, 2) === 'II';
  expect(v.getUint16(2, le)).toBe(42);
  const find = (ifd: number, tag: number) => {
    const n = v.getUint16(ifd, le);
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (v.getUint16(e, le) === tag) return { count: v.getUint32(e + 4, le), value: v.getUint32(e + 8, le) };
    }
    throw new Error(`no tag ${tag.toString(16)}`);
  };
  const exif = find(v.getUint32(4, le), 0x8769).value;
  const c = find(exif, 0x9286);
  expect(text(tiff, c.value, c.value + 8)).toBe('UNICODE\0');
  return new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(tiff.subarray(c.value + 8, c.value + c.count));
}

/** JPEG segments before the image data, with their lengths checked, and the rest */
function jpegSegments(b: Uint8Array) {
  const v = view(b);
  expect([b[0], b[1]]).toEqual([0xff, 0xd8]);
  const segments: { marker: number; data: Uint8Array }[] = [];
  let at = 2;
  while (b[at + 1] !== 0xda) {
    expect(b[at]).toBe(0xff);
    const end = at + 2 + v.getUint16(at + 2);
    segments.push({ marker: b[at + 1]!, data: b.subarray(at + 4, end) });
    at = end;
  }
  return { segments, scan: b.subarray(at) };
}

/** WebP chunks, with the RIFF size and every chunk's size checked */
function webpChunks(b: Uint8Array) {
  const v = view(b);
  expect(text(b, 0, 4)).toBe('RIFF');
  expect(v.getUint32(4, true)).toBe(b.length - 8);
  const out: { type: string; data: Uint8Array }[] = [];
  for (let at = 12; at < b.length; ) {
    const size = v.getUint32(at + 4, true);
    out.push({ type: text(b, at, at + 4), data: b.subarray(at + 8, at + 8 + size) });
    at += 8 + size + (size & 1);
    expect(at).toBeLessThanOrEqual(b.length);
  }
  return out;
}

const PARAMS = 'masterpiece, a lighthouse at dawn\nNegative prompt: blurry\nSeed: 42, Size: 3x2, Model: flux-dev, Provider: Venice';
const JA = '夜明けの灯台, 油彩\nNegative prompt: ぼやけ\nSeed: 7, Model: m, Provider: Venice';

describe('parametersText', () => {
  it('writes the prompt, the negative prompt and the settings line', () => {
    expect(parametersText({ prompt: 'masterpiece, a lighthouse at dawn', negativePrompt: 'blurry', seed: 42, width: 3, height: 2, model: 'flux-dev', provider: 'Venice' })).toBe(PARAMS);
  });
  it('leaves out what is not known, and quotes a value that would break the line', () => {
    expect(parametersText({ prompt: 'cat', model: 'a/b:c', provider: 'OpenAI' })).toBe('cat\nModel: "a/b:c", Provider: OpenAI');
    expect(parametersText({ prompt: 'cat', steps: 30, guidance: 4.5, seed: 1, model: 'm', provider: 'NanoGPT' })).toBe('cat\nSteps: 30, CFG scale: 4.5, Seed: 1, Model: m, Provider: NanoGPT');
  });
});

describe('withParameters', () => {
  it('PNG: a tEXt chunk "parameters" after IHDR, the image chunks unchanged', () => {
    const src = bytes(SAMPLES.png);
    const out = withParameters(src, PARAMS)!;
    const chunks = pngChunks(out);
    expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'tEXt', ...pngChunks(src).slice(1).map((c) => c.type)]);
    expect(text(chunks[1]!.data, 0, chunks[1]!.data.length)).toBe(`parameters\0${PARAMS}`);
    expect(chunks.filter((c) => c.type !== 'tEXt')).toEqual(pngChunks(src));
  });
  it('PNG: text beyond Latin-1 goes in iTXt as UTF-8, and writing again replaces it', () => {
    const out = withParameters(withParameters(bytes(SAMPLES.png), PARAMS)!, JA)!;
    const texts = pngChunks(out).filter((c) => /^(tEXt|iTXt)$/.test(c.type));
    expect(texts.map((c) => c.type)).toEqual(['iTXt']);
    const d = texts[0]!.data;
    expect(text(d, 0, 15)).toBe('parameters\0\0\0\0\0');
    expect(new TextDecoder().decode(d.subarray(15))).toBe(JA);
  });
  it('JPEG: an Exif APP1 after JFIF with the UserComment, the rest unchanged; writing again replaces it', () => {
    const src = bytes(SAMPLES.jpeg);
    const out = withParameters(withParameters(src, JA)!, PARAMS)!;
    const { segments, scan } = jpegSegments(out);
    const before = jpegSegments(src);
    expect(segments.map((s) => s.marker)).toEqual([0xe0, 0xe1, ...before.segments.slice(1).map((s) => s.marker)]);
    const app1 = segments[1]!.data;
    expect(text(app1, 0, 6)).toBe('Exif\0\0');
    expect(userComment(app1.subarray(6))).toBe(PARAMS);
    expect(scan).toEqual(before.scan);
  });
  it('WebP: a simple file becomes extended, with its canvas size and alpha, and an EXIF chunk after the image', () => {
    for (const [sample, alpha] of [[SAMPLES.lossy, false], [SAMPLES.lossless, true]] as const) {
      const src = bytes(sample);
      const chunks = webpChunks(withParameters(src, JA)!);
      expect(chunks.map((c) => c.type)).toEqual(['VP8X', webpChunks(src)[0]!.type, 'EXIF']);
      const x = chunks[0]!.data;
      expect(x[0]).toBe(0x08 | (alpha ? 0x10 : 0));
      // Canvas width - 1 and height - 1, 24 bits each
      expect([x[4]! | (x[5]! << 8) | (x[6]! << 16), x[7]! | (x[8]! << 8) | (x[9]! << 16)]).toEqual([2, 1]);
      expect(chunks[1]!.data).toEqual(webpChunks(src)[0]!.data);
      expect(userComment(chunks[2]!.data)).toBe(JA);
    }
  });
  it('WebP: an extended file gets the EXIF flag and one EXIF chunk, its other chunks unchanged', () => {
    const src = bytes(SAMPLES.extended);
    const chunks = webpChunks(withParameters(withParameters(src, JA)!, PARAMS)!);
    expect(chunks.map((c) => c.type)).toEqual(['VP8X', 'ALPH', 'VP8 ', 'EXIF']);
    expect(chunks[0]!.data[0]).toBe(webpChunks(src)[0]!.data[0]! | 0x08);
    expect(chunks.slice(1, 3)).toEqual(webpChunks(src).slice(1));
    expect(userComment(chunks[3]!.data)).toBe(PARAMS);
  });
  it('leaves other formats and broken files alone', () => {
    expect(withParameters(new TextEncoder().encode('GIF89a...'), PARAMS)).toBeNull();
    expect(withParameters(bytes(SAMPLES.png).subarray(0, 40), PARAMS)).toBeNull();
    expect(withParameters(bytes(SAMPLES.lossy).subarray(0, 30), PARAMS)).toBeNull();
  });
});
