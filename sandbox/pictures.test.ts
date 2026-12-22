// What the pictures of the shell's node and rsvg-convert rest on and can be tested without a browser
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { encodeJpeg } from './jpeg';
import { blurPixels, colourPixels, parseFilter } from './canvas-filter';
import { pngWriter } from './png';
import { argsOf, rowsNext } from './svg-command';

describe('pngWriter', () => {
  it('writes rows given in bands as RGBA, and gives the pixels back', () => {
    const px = Uint8ClampedArray.from({ length: 7 * 5 * 4 }, (_, i) => (i * 37) % 256);
    const writer = pngWriter(7, 5);
    // The bands share a buffer, which is written again after each
    const band = new Uint8ClampedArray(2 * 28);
    for (let y = 0; y < 5; y += 2) {
      band.fill(0);
      band.set(px.subarray(y * 28, (y + 2) * 28));
      writer.add(band.subarray(0, Math.min(2, 5 - y) * 28));
    }
    const png = Buffer.from(writer.end());
    expect([png.readUInt32BE(16), png.readUInt32BE(20), png[25]]).toEqual([7, 5, 6]);
    const data: Buffer[] = [];
    for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
    const rows = inflateSync(Buffer.concat(data));
    const out = new Uint8Array(7 * 5 * 4);
    const at = (y: number, i: number) => (y < 0 || i < 0 ? 0 : (out[y * 28 + i] ?? 0));
    for (let y = 0; y < 5; y++)
      for (let i = 0; i < 28; i++) {
        const [a, b, c] = [at(y, i - 4), at(y - 1, i), i < 4 ? 0 : at(y - 1, i - 4)];
        const p = [a, b, c].map((v) => Math.abs(a + b - c - v));
        const paeth = p[0]! <= p[1]! && p[0]! <= p[2]! ? a : p[1]! <= p[2]! ? b : c;
        out[y * 28 + i] = rows[y * 29 + 1 + i]! + [0, a, b, 0, paeth][rows[y * 29]!]!;
      }
    expect([...out]).toEqual([...px]);
  });
});

describe('encodeJpeg', () => {
  it('writes a JPEG of the size given, read in bands, larger at a higher quality', () => {
    const px = Uint8ClampedArray.from({ length: 40 * 300 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 7919) % 256));
    const read = (y: number, rows: number) => px.subarray(y * 160, (y + rows) * 160);
    const [low, high] = [0.2, 0.95].map((q) => Buffer.from(encodeJpeg(read, 40, 300, q, true)));
    expect(high!.length).toBeGreaterThan(low!.length);
    const sof = high!.indexOf(Buffer.from([0xff, 0xc0]));
    expect([high!.readUInt16BE(0), high!.readUInt16BE(sof + 5), high!.readUInt16BE(sof + 7), high!.readUInt16BE(high!.length - 2)]).toEqual([0xffd8, 300, 40, 0xffd9]);
  });
});

describe('rsvg-convert', () => {
  it('reads its options as librsvg does, joined, long and apart', () => {
    expect(argsOf(['-w', '800', '-h400', '--output=a.png', '-a', 'in.svg'])).toEqual({ width: 800, height: 400, out: 'a.png', keep: true, zoomX: 1, zoomY: 1, file: 'in.svg' });
    expect(argsOf(['-f', 'pdf', 'in.svg'])).toContain('only png');
    expect(argsOf(['--dpi-x', '90', 'in.svg'])).toContain('--dpi-x is not here');
  });

  it('asks for parts that take about 30 ms, and for longer ones where each part takes a fixed time', () => {
    // 1 ms a row, nothing fixed; then 200 ms a part whatever its rows
    expect(rowsNext({ rows: 4, ms: 4 }, { rows: 16, ms: 16 })).toBe(30);
    expect(rowsNext({ rows: 4, ms: 204 }, { rows: 1000, ms: 1200 })).toBe(200);
    expect(rowsNext({ rows: 4, ms: 0 }, { rows: 16, ms: 0 })).toBe(32);
    expect(rowsNext({ rows: 4, ms: 400 }, { rows: 16, ms: 1600 })).toBe(1);
  });
});

describe('the filters Safari lacks', () => {
  const isColour = (s: string) => /^(red|black|rgba\(0, 0, 0, \.5\))$/.test(s);
  it('reads the functions CSS has, and nothing else', () => {
    expect(parseFilter('blur(4px)', isColour)).toEqual([{ blur: 4 }]);
    expect(parseFilter('drop-shadow(rgba(0, 0, 0, .5) 2px -3px 4px) blur(1in)', isColour)).toEqual([{ shadow: { x: 2, y: -3, blur: 4, colour: 'rgba(0, 0, 0, .5)' } }, { blur: 96 }]);
    expect(parseFilter('grayscale() saturate(150%)', isColour)).toHaveLength(2);
    for (const bad of ['blur(4)', 'blur(-1px)', 'blurr(1px)', 'blur(1px) x', 'drop-shadow(1px)', 'drop-shadow(1px 1px nocolour)', 'brightness(-1)', 'hue-rotate(9)', 'constructor(1)', '']) expect(parseFilter(bad, isColour), bad).toBeUndefined();
  });

  it('changes colours as CSS defines, leaving alpha', () => {
    const run = (filter: string) => {
      const px = Uint8ClampedArray.of(200, 100, 50, 128);
      for (const s of parseFilter(filter, isColour) ?? []) if ('matrix' in s) colourPixels(px, s);
      return [...px];
    };
    expect(run('grayscale(1)')).toEqual([118, 118, 118, 128]);
    expect(run('invert(1)')).toEqual([55, 155, 205, 128]);
    expect(run('brightness(50%) opacity(.5)')).toEqual([100, 50, 25, 64]);
    expect(run('saturate(1) contrast(1) sepia(0) hue-rotate(360deg)')).toEqual([200, 100, 50, 128]);
  });

  it('blurs evenly to all sides, keeping what there is and its colour', () => {
    for (const sigma of [1, 3, 4]) {
      const n = 41;
      const px = new Uint8ClampedArray(n * n * 4);
      for (let y = 15; y < 26; y++) for (let x = 15; x < 26; x++) px.set([250, 40, 0, 255], (y * n + x) * 4);
      blurPixels(px, n, n, sigma);
      const alpha = (x: number, y: number) => px[(y * n + x) * 4 + 3]!;
      expect([alpha(14, 20), alpha(20, 14), alpha(20, 26)]).toEqual(Array(3).fill(alpha(26, 20)));
      expect(alpha(14, 20)).toBeGreaterThan(60);
      expect(alpha(14, 20)).toBeLessThan(128);
      let sum = 0;
      for (let i = 3; i < px.length; i += 4) sum += px[i]!;
      expect(Math.abs(sum / (121 * 255) - 1)).toBeLessThan(0.02);
      expect(Math.abs(px[(20 * n + 14) * 4]! - 250)).toBeLessThan(4);
    }
  });
});
