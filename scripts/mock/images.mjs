// Image bytes for the mocks: a tiny PNG encoder (solid colour with a diagonal stripe; optional transparent corners), and the
// size of an image sent
import zlib from 'node:zlib';

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunkPng(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
export function makePng(w, h, [r, g, b], transparentCorners = false) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 4 + 1) + 1 + x * 4;
      const stripe = Math.abs(x - y * (w / h)) < w / 12;
      const corner = transparentCorners && (x < w / 5 || x > (w * 4) / 5) && (y < h / 5 || y > (h * 4) / 5);
      raw[o] = stripe ? 255 - r : r;
      raw[o + 1] = stripe ? 255 - g : g;
      raw[o + 2] = stripe ? 255 - b : b;
      raw[o + 3] = corner ? 0 : 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunkPng('IHDR', ihdr), chunkPng('IDAT', zlib.deflateSync(raw)), chunkPng('IEND', Buffer.alloc(0))]);
}
export const colourFor = (seed) => [(seed * 97) % 256, (seed * 53 + 80) % 256, (seed * 29 + 160) % 256];

/** The type and size of a PNG or WebP image in a data: URL, or null when it is neither */
export function imageSize(url) {
  const m = /^data:(image\/(?:png|webp));base64,(.+)$/.exec(url);
  if (!m) return null;
  const b = Buffer.from(m[2], 'base64');
  if (m[1] === 'image/png' && b.toString('ascii', 1, 4) === 'PNG') return { mime: m[1], width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (m[1] !== 'image/webp' || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = b.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') return { mime: m[1], width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') {
    const bits = b.readUInt32LE(21);
    return { mime: m[1], width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') return { mime: m[1], width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  return null;
}
