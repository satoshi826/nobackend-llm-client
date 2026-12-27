// What a picture's file is read as, and what the readers of its kinds share

/** Pixels as RGBA, the top row first: bytes, 16 bits a channel, or floats */
export type Samples = Uint8Array | Uint16Array | Float32Array;

export interface Picture {
  width: number;
  height: number;
  alpha: boolean;
  /** Bits a pixel, as Blender counts them: a channel of 16 bits or floats has 32 */
  depth: number;
  /** Throws for a file that is broken */
  decode(): Samples;
}

export const MOST_PIXELS = 2 ** 26;
export const sized = (width: number, height: number): boolean => width > 0 && height > 0 && width * height <= MOST_PIXELS;

export const viewOf = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

export function broken(why = 'The picture is broken'): never {
  throw new RangeError(why);
}

/** Pixels of so many channels of floats or whole numbers, to be filled: opaque black */
export function opaque<T extends Samples>(out: T, full: number): T {
  for (let i = 3; i < out.length; i += 4) out[i] = full;
  return out;
}

/** Runs as PackBits writes them, which TIFF and (with other counts) others use: fills `out` from `bytes` */
export function unpackBits(bytes: Uint8Array, out: Uint8Array): void {
  let to = 0;
  for (let i = 0; i < bytes.length && to < out.length; ) {
    const n = bytes[i++] ?? 0;
    if (n < 128) {
      out.set(bytes.subarray(i, i + Math.min(n + 1, out.length - to)), to);
      to += n + 1;
      i += n + 1;
    } else if (n > 128) {
      out.fill(bytes[i++] ?? 0, to, to + 257 - n);
      to += 257 - n;
    }
  }
}
