// An MP4 file of one H.264 video track, from what WebCodecs' VideoEncoder gives (ISO/IEC 14496-12 and -15): what says
// how to play it (moov) before the frames (mdat), so that it plays while it loads.

/** The encoded frames of a video, in the order they are decoded, end to end in `data` */
export interface EncodedVideo {
  width: number;
  height: number;
  /** Frames a second */
  fps: number;
  /** The decoder's configuration (avcC: VideoDecoderConfig.description) */
  description: Uint8Array;
  /** Its colours, by WebCodecs' names ('' for what is not said) */
  color: { primaries: string; transfer: string; matrix: string; fullRange: boolean };
  /** Each frame's bytes, the number of its picture in the order shown (from 0), and whether it is decoded without others */
  frames: { bytes: number; shown: number; key: boolean }[];
  data: Blob;
}

type Bytes = number[] | Uint8Array;
const u16 = (n: number): number[] => [(n >>> 8) & 255, n & 255];
const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const ascii = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));

function box(type: string, ...content: Bytes[]): Uint8Array {
  const size = content.reduce((n, c) => n + c.length, 8);
  const out = new Uint8Array(size);
  out.set([...u32(size), ...ascii(type)]);
  let at = 8;
  for (const c of content) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
/** A box with a version and flags */
const full = (type: string, version: number, flags: number, ...content: Bytes[]) => box(type, u32((version << 24) | flags), ...content);
/** A table of a sample table: how many rows, then the rows */
const table = (type: string, rows: number[][], version = 0) => full(type, version, 0, u32(rows.length), Uint8Array.from(rows.flat()));

const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap(u32);
/** The numbers of a colour space's parts (ISO/IEC 23091-2), of those WebCodecs names for video in 8 bits; 2: not said */
const PRIMARIES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6 };
const TRANSFER: Record<string, number> = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 };
const COEFFICIENTS: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6 };
const numberOf = (names: Record<string, number>, name: string) => names[name] ?? 2;

export function mp4Of(v: EncodedVideo): Blob {
  // A frame is 1000 units long, so that a rate such as 23.976 is kept
  const unit = 1000;
  const scale = Math.round(v.fps * unit);
  const length = v.frames.length * unit;
  const c = v.color;
  const entry = box(
    'avc1',
    [...Array.from({ length: 6 }, () => 0), ...u16(1), ...Array.from({ length: 16 }, () => 0)],
    [...u16(v.width), ...u16(v.height), ...u32(0x480000), ...u32(0x480000), ...u32(0), ...u16(1), ...Array.from({ length: 32 }, () => 0), ...u16(24), 0xff, 0xff],
    box('avcC', v.description),
    box('colr', ascii('nclx'), u16(numberOf(PRIMARIES, c.primaries)), u16(numberOf(TRANSFER, c.transfer)), u16(numberOf(COEFFICIENTS, c.matrix)), [c.fullRange ? 0x80 : 0])
  );
  /** With the frames from byte `start` of the file on */
  const moov = (start: number) =>
    box(
      'moov',
      full('mvhd', 0, 0, [...u32(0), ...u32(0), ...u32(scale), ...u32(length), ...u32(0x10000), ...u16(0x100), ...Array.from({ length: 10 }, () => 0), ...MATRIX, ...Array.from({ length: 24 }, () => 0), ...u32(2)]),
      box(
        'trak',
        // 3: enabled, and in the movie
        full('tkhd', 0, 3, [...u32(0), ...u32(0), ...u32(1), ...u32(0), ...u32(length), ...Array.from({ length: 16 }, () => 0), ...MATRIX, ...u32(v.width << 16), ...u32(v.height << 16)]),
        box(
          'mdia',
          // 0x55c4: no language
          full('mdhd', 0, 0, [...u32(0), ...u32(0), ...u32(scale), ...u32(length), ...u16(0x55c4), ...u16(0)]),
          full('hdlr', 0, 0, [...u32(0), ...ascii('vide'), ...Array.from({ length: 12 }, () => 0), ...ascii('Video'), 0]),
          box(
            'minf',
            full('vmhd', 0, 1, Array.from({ length: 8 }, () => 0)),
            box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
            box(
              'stbl',
              full('stsd', 0, 0, u32(1), entry),
              table('stts', [[...u32(v.frames.length), ...u32(unit)]]),
              // How much later each is shown than decoded, where the encoder put them in another order
              ...(v.frames.some((f, i) => f.shown !== i) ? [table('ctts', v.frames.map((f, i) => [...u32(1), ...u32((f.shown - i) * unit)]), 1)] : []),
              table('stss', v.frames.flatMap((f, i) => (f.key ? [u32(i + 1)] : []))),
              // All in one chunk
              table('stsc', [[...u32(1), ...u32(v.frames.length), ...u32(1)]]),
              full('stsz', 0, 0, u32(0), u32(v.frames.length), Uint8Array.from(v.frames.flatMap((f) => u32(f.bytes)))),
              table('stco', [u32(start)])
            )
          )
        )
      )
    );
  const ftyp = box('ftyp', ascii('isom'), u32(0x200), ascii('isomiso2avc1mp41'));
  const head = moov(ftyp.length + moov(0).length + 8);
  return new Blob([ftyp.slice().buffer, head.slice().buffer, new Uint8Array([...u32(v.data.size + 8), ...ascii('mdat')]), v.data], { type: 'video/mp4' });
}
