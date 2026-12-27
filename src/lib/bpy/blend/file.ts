// A .blend file as a row of blocks: each some structs of one kind, or bare numbers, under the address other blocks point
// to it by. Blender 5 writes a header of 17 bytes and blocks with 64-bit lengths; files before it are read too
import { BrokenFile, Reader } from './bytes';
import { Sdna } from './sdna';

export interface Block {
  /** `DATA`, or the two letters of the ID it starts: the DATA blocks after it are that ID's */
  code: string;
  /** What pointers to it hold: only told apart from others, never followed as an address */
  address: bigint;
  /** The number of its struct in the file's SDNA; 0 for bare numbers */
  struct: number;
  count: number;
  data: Uint8Array;
}
export interface BlendFile {
  /** As Blender counts it: 503 for 5.3 */
  version: number;
  sdna: Sdna;
  /** All but the SDNA and the end, in order */
  blocks: Block[];
  /** The bytes of the SDNA, to write as they were */
  dna: Uint8Array;
}

const LARGE = 'BLENDER17-01v';
const MOST_BLOCKS = 2 ** 22;
const codeOf = (four: string): string => four.replace(/\0+$/, '');

export function readBlend(bytes: Uint8Array): BlendFile {
  const r = new Reader(bytes);
  const head = r.text(12);
  const large = head === LARGE.slice(0, 12);
  if (!large && !/^BLENDER-v\d{3}$/.test(head)) throw new BrokenFile('it is not a .blend file, or one of a machine unlike those of today');
  if (large) r.text(1);
  const version = Number(large ? r.text(4) : head.slice(9));
  const blocks: Block[] = [];
  for (;;) {
    const code = codeOf(r.text(4));
    let length: number;
    let block: Omit<Block, 'data'>;
    if (large) {
      const struct = r.u32();
      const address = r.u64();
      length = Number(r.u64());
      block = { code, struct, address, count: Number(r.u64()) };
    } else {
      length = r.u32();
      const address = r.u64();
      block = { code, address, struct: r.u32(), count: r.u32() };
    }
    const data = r.take(length);
    if (blocks.length > MOST_BLOCKS) throw new BrokenFile('it has too many parts');
    if (code === 'DNA1') return { version, sdna: Sdna.parse(data), blocks, dna: data };
    if (code === 'ENDB' || r.at >= bytes.length) throw new BrokenFile('it ends early');
    blocks.push({ ...block, data });
  }
}

/** Writes a file as Blender 5 does */
export function writeBlend({ version, blocks, dna }: Omit<BlendFile, 'sdna'>): Uint8Array {
  const all: Block[] = [...blocks, { code: 'DNA1', address: 0n, struct: 0, count: 1, data: dna }, { code: 'ENDB', address: 0n, struct: 0, count: 0, data: new Uint8Array() }];
  const out = new Uint8Array(all.reduce((n, b) => n + 32 + b.data.length, LARGE.length + 4));
  const view = new DataView(out.buffer);
  const text = new TextEncoder();
  text.encodeInto(LARGE + String(version).padStart(4, '0'), out);
  let at = LARGE.length + 4;
  for (const b of all) {
    text.encodeInto(b.code, out.subarray(at));
    view.setUint32(at + 4, b.struct, true);
    view.setBigUint64(at + 8, b.address, true);
    view.setBigUint64(at + 16, BigInt(b.data.length), true);
    view.setBigUint64(at + 24, BigInt(b.count), true);
    out.set(b.data, at + 32);
    at += 32 + b.data.length;
  }
  return out;
}
