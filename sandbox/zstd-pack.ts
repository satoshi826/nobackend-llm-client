// Packs with zstd (RFC 8878), as Blender packs its own .blend files. Written after the RFC, for speed and little code
// before the last percent of size: every block brings its own tables, and none takes up those of the one before
import { framesOf, unzstd } from './zstd';

/** How much goes into a frame: a small change later leaves the others as they are */
const MAX_FRAME = 2 ** 21;
const MAX_BLOCK = 128 * 1024;
/** The bytes before the first block */
const HEAD = 10;
/** How far back a match may lie. The RFC has unpackers take windows of 8 MB, not more */
const WINDOW_LOG = 22;
const HASH_LOG = 17;
/** The longest code of a literal, in bits */
const MAX_CODE = 11;

/** The latest three offsets, which have short names of their own */
type Recent = readonly [number, number, number];

const log2 = (v: number): number => 31 - Math.clz32(v);

/** After so many frames in a row that are found no more, the rest is taken for new */
const MOST_LOST = 4;

/**
 * Bytes packed, in frames. was: what an earlier state of them was packed to, whose frames are kept where the same bytes
 * still are: as far from the start as they were, or as far from the end
 */
export function packZstd(src: Uint8Array, was: Uint8Array = new Uint8Array()): Uint8Array {
  const out: Uint8Array[] = [];
  let done = 0;
  const fresh = (to: number): void => {
    while (done < to) out.push(frameOf(src.subarray(done, (done = Math.min(done + MAX_FRAME, to)))));
  };
  const frames = framesOf(was);
  const longer = src.length - frames.reduce((n, f) => n + f.size, 0);
  let at = 0;
  let lost = 0;
  for (const { from, to, size } of frames) {
    const places = [at, at + longer].filter((p) => p >= done && p + size <= src.length);
    at += size;
    if (lost >= MOST_LOST || !size || size > 2 * MAX_FRAME || !places.length) continue;
    const held = unzstd(was.subarray(from, to), size);
    const place = typeof held === 'string' || held.length !== size ? undefined : places.find((p) => same(held, src, p));
    lost = place === undefined ? lost + 1 : 0;
    if (place === undefined) continue;
    fresh(place);
    out.push(was.subarray(from, to));
    done += size;
  }
  fresh(src.length);
  if (!out.length) out.push(frameOf(src));
  const all = new Uint8Array(out.reduce((n, b) => n + b.length, 0));
  out.reduce((n, b) => (all.set(b, n), n + b.length), 0);
  return all;
}
function same(a: Uint8Array, b: Uint8Array, at: number): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[at + i]) return false;
  return true;
}

/** One frame with src in it */
function frameOf(src: Uint8Array): Uint8Array {
  // Room for every block stored as it is, and the head of the literals in one that turns out no smaller
  const out = new Uint8Array(HEAD + src.length + 3 * Math.ceil(src.length / MAX_BLOCK) + 8);
  const head = new DataView(out.buffer);
  head.setUint32(0, 0xfd2fb528, true);
  // The window's size, then src's in 4 bytes
  head.setUint8(4, 2 << 6);
  head.setUint8(5, (WINDOW_LOG - 10) << 3);
  head.setUint32(6, src.length, true);
  let at = HEAD;
  const parts = finder(src);
  let recent: Recent = [1, 4, 8];
  let start = 0;
  do {
    const end = Math.min(start + MAX_BLOCK, src.length);
    const block = src.subarray(start, end);
    let kind = 1;
    let size = 1;
    if (block.length && alike(block)) out[at + 3] = block[0] ?? 0;
    else {
      const found = parts(start, end, recent);
      const bits = new Bits(out, at + 3);
      putLiterals(bits, found.literals);
      putSequences(bits, found);
      size = bits.at - at - 3;
      if (size < block.length) {
        kind = 2;
        // An unpacker learns them from packed blocks only
        recent = found.after;
      } else {
        kind = 0;
        size = block.length;
        out.set(block, at + 3);
      }
    }
    new Bits(out, at).put((end === src.length ? 1 : 0) | (kind << 1) | ((kind === 1 ? block.length : size) << 3), 24);
    at += 3 + size;
    start = end;
  } while (start < src.length);
  return out.slice(0, at);
}

function alike(block: Uint8Array): boolean {
  for (let i = 1; i < block.length; i++) if (block[i] !== block[0]) return false;
  return true;
}

/** Bits put one after another, from the lowest of the first byte on. Those past the end of `bytes` are dropped: only a
 *  block that is then stored as it is gets so long */
class Bits {
  readonly bytes: Uint8Array;
  at: number;
  private hold = 0;
  private held = 0;
  constructor(bytes: Uint8Array, at: number) {
    this.bytes = bytes;
    this.at = at;
  }
  /** Up to 24 bits */
  put(v: number, n: number): void {
    this.hold |= v << this.held;
    this.held += n;
    while (this.held >= 8) {
      this.bytes[this.at++] = this.hold;
      this.hold >>>= 8;
      this.held -= 8;
    }
  }
  putBytes(bytes: ArrayLike<number>): void {
    for (let i = 0; i < bytes.length; i++) this.put(bytes[i] ?? 0, 8);
  }
  /** Fills up the last byte */
  fill(): void {
    if (this.held) this.put(0, 8 - this.held);
  }
  /** Ends a stream that is read from its end, where the highest bit says where it begins */
  close(): void {
    this.put(1, 1);
    this.fill();
  }
}

interface Parts {
  literals: Uint8Array;
  /** The three numbers of each sequence: how many literals, the offset as it is written, the match's length less 3 */
  plains: Uint32Array;
  offsets: Uint32Array;
  matches: Uint32Array;
  /** The latest offsets after the block */
  after: Recent;
}

/** Finds what came before in src, for one block after another */
function finder(src: Uint8Array): (start: number, end: number, recent: Recent) => Parts {
  const view = new DataView(src.buffer, src.byteOffset, src.length);
  const four = (i: number): number => view.getInt32(i, true);
  /** Where the 5 bytes of a hash were last */
  const last = new Int32Array(1 << HASH_LOG);
  const hash = (i: number): number => Math.imul(Math.imul(four(i), 0x2545f491) ^ (src[i + 4] ?? 0), 0x5bd1f3a7) >>> (32 - HASH_LOG);
  /** Whether the bytes from i on are the same as so far back */
  const again = (i: number, offset: number): boolean => i >= offset && four(i - offset) === four(i);
  const literals = new Uint8Array(MAX_BLOCK);
  // A match has 4 bytes or more
  const plains = new Uint32Array(MAX_BLOCK / 4);
  const offsets = new Uint32Array(MAX_BLOCK / 4);
  const matches = new Uint32Array(MAX_BLOCK / 4);

  return (start, end, recent) => {
    let [a, b, c] = recent;
    let size = 0;
    let count = 0;
    /** Up to where the bytes are in a sequence */
    let done = start;
    const literal = (to: number): void => {
      for (let i = done; i < to; i++) literals[size++] = src[i] ?? 0;
    };
    for (let i = start; i + 5 <= end; ) {
      const h = hash(i);
      let from = last[h] ?? 0;
      last[h] = i;
      let at = i;
      // The latest offsets go first, as their names cost so little. The very latest is tried a byte on: right after its
      // own match it cannot go on
      if (again(i, b)) from = i - b;
      else if (again(i, c)) from = i - c;
      else if (again(i + 1, a)) [at, from] = [i + 1, i + 1 - a];
      else if (from >= i || i - from > 1 << WINDOW_LOG || four(from) !== four(i)) {
        // The faster the longer nothing came again
        i += 1 + ((i - done) >> 8);
        continue;
      }
      const offset = at - from;
      let stop = at + 4;
      while (stop < end && src[stop] === src[stop - offset]) stop++;
      while (at > done && at > offset && src[at - 1] === src[at - 1 - offset]) at--;
      // Right after a match the latest offset would have made that one longer: the names 1 to 3 begin with the second
      const moved = at === done;
      const names = moved ? [b, c, a - 1] : [a, b, c];
      offsets[count] = names.indexOf(offset) + 1 || offset + 3;
      if (moved || offset !== a) [a, b, c] = [offset, a, offset === b ? c : b];
      literal(at);
      plains[count] = at - done;
      matches[count++] = stop - at - 3;
      i = done = stop;
      if (i + 3 <= end) for (const p of [at + 1, i - 2]) last[hash(p)] = p;
    }
    literal(end);
    return { literals: literals.subarray(0, size), plains: plains.subarray(0, count), offsets: offsets.subarray(0, count), matches: matches.subarray(0, count), after: [a, b, c] };
  };
}

/** How often each number under `most` comes */
function often(numbers: Uint8Array, most: number): number[] {
  const counts = new Uint32Array(most);
  for (let i = 0; i < numbers.length; i++) counts[numbers[i] ?? 0] = (counts[numbers[i] ?? 0] ?? 0) + 1;
  return [...counts];
}

/** A state machine's table to write with. A state is a number from 1 << log to under twice that. Symbol s goes on from
 *  one with its highest bits, as many as give a number x from counts[s] to under twice that, to states[from[s] + x] */
interface Fse {
  log: number;
  counts: readonly number[];
  from: readonly number[];
  states: Uint16Array;
  /** What says the table in the block */
  head: Uint8Array;
}

/** The table for symbols that come so often, of 1 << most states at most */
function fseOf(seen: readonly number[], most: number): Fse {
  const total = seen.reduce((a, b) => a + b, 0);
  const used = seen.filter((n) => n > 0).length;
  // A symbol alone needs one state only, and its number says it
  const log = used === 1 ? 0 : Math.min(most, Math.max(5, log2(used) + 1, log2(total) - 1));
  const size = 1 << log;
  const counts = seen.map((n) => n && Math.max(1, Math.round((n * size) / total)));
  // What rounding left over or took too much goes to the most frequent one, which it changes least
  for (let over = counts.reduce((a, b) => a + b, 0) - size; over; over -= Math.sign(over)) {
    const top = counts.indexOf(Math.max(...counts));
    counts[top] = (counts[top] ?? 0) - Math.sign(over);
  }
  let sum = 0;
  const from = counts.map((n) => (sum += n) - 2 * n);
  // The order of the states is the RFC's: each symbol's a step apart
  const symbol = new Uint8Array(size);
  let at = 0;
  counts.forEach((n, s) => {
    for (let i = 0; i < n; i++, at = (at + (size >> 1) + (size >> 3) + 3) & (size - 1)) symbol[at] = s;
  });
  const next = counts.map((n, s) => n + (from[s] ?? 0));
  const states = new Uint16Array(size);
  symbol.forEach((s, i) => {
    states[next[s] ?? 0] = size + i;
    next[s] = (next[s] ?? 0) + 1;
  });
  return { log, counts, from, states, head: log ? headOf(counts, log) : symbol };
}
function headOf(counts: readonly number[], log: number): Uint8Array {
  const bits = new Bits(new Uint8Array(128), 0);
  bits.put(log - 5, 4);
  let left = 1 << log;
  for (let s = 0; left; s++) {
    const v = (counts[s] ?? 0) + 1;
    // A number up to left + 1, the lowest ones in a bit less
    const wide = log2(left + 1) + 1;
    const short = (1 << wide) - 2 - left;
    bits.put(v < short || v < 1 << (wide - 1) ? v : v + short, v < short ? wide - 1 : wide);
    left -= v - 1;
    if (v > 1) continue;
    // After a symbol that never comes, how many more do not, by threes
    let more = 0;
    for (; !counts[s + 1]; s++) more++;
    for (; more >= 3; more -= 3) bits.put(3, 2);
    bits.put(more, 2);
  }
  bits.fill();
  return bits.bytes.subarray(0, bits.at);
}
/** The state after symbol s was written. The last symbol comes first, from state 0, and writes nothing */
function step(bits: Bits, { log, counts, from, states }: Fse, s: number, state: number): number {
  const n = counts[s] ?? 0;
  if (!state) return states[(from[s] ?? 0) + n] ?? 0;
  let low = log - log2(n);
  if (state >> low < n) low--;
  bits.put(state & ((1 << low) - 1), low);
  return states[(from[s] ?? 0) + (state >> low)] ?? 0;
}

const putState = (bits: Bits, { log }: Fse, state: number): void => bits.put(state - (1 << log), log);

function putLiterals(bits: Bits, bytes: Uint8Array): void {
  const size = bytes.length;
  const seen = often(bytes, 256);
  const same = size > 1 && seen.includes(size);
  if (!same && size > 32 && putCoded(bits, bytes, seen)) return;
  bits.put(same ? 1 : 0, 2);
  if (size < 32) bits.put(size << 1, 6);
  else if (size < 4096) bits.put(1 | (size << 2), 14);
  else bits.put(3 | (size << 2), 22);
  bits.putBytes(same ? bytes.subarray(0, 1) : bytes);
}

/** The literals in Huffman's codes; false, and nothing put, where that saves nothing */
function putCoded(bits: Bits, bytes: Uint8Array, seen: readonly number[]): boolean {
  const size = bytes.length;
  const long = codeLengths(seen);
  const top = Math.max(...long);
  const weights = long.map((n) => n && top + 1 - n);
  // The last weight is what the others leave to a whole, and is not said
  const said = weightsSaid(Uint8Array.from(weights.slice(0, weights.findLastIndex((w) => w > 0))));
  // The heads and the streams' ends take up to 15 bytes more
  if (!said || said.length + seen.reduce((sum, n, s) => sum + n * (long[s] ?? 0), 0) / 8 + 15 > size) return false;
  // Numbers from the longest codes up, among those as long by the byte
  const codes = new Uint16Array(256);
  for (let w = 1, next = 0; w <= top; w++, next >>= 1) weights.forEach((x, s) => x === w && (codes[s] = next++));
  const lengths = Uint8Array.from(long);

  // One stream or four, and how wide the sizes are for it
  const [form, wide] = size < 1024 ? [0, 10] : size < 1 << 14 ? [2, 14] : [3, 18];
  const head = new Bits(bits.bytes, bits.at);
  bits.at += (4 + 2 * wide) >> 3;
  const from = bits.at;
  bits.putBytes(said);
  // Before four streams stand the lengths of the first three
  const sizes = new Bits(bits.bytes, bits.at);
  if (form) bits.at += 6;
  const each = form ? (size + 3) >> 2 : size;
  for (let start = 0; start < size; start += each) {
    const begin = bits.at;
    for (let i = Math.min(start + each, size) - 1; i >= start; i--) bits.put(codes[bytes[i] ?? 0] ?? 0, lengths[bytes[i] ?? 0] ?? 0);
    bits.close();
    if (start + each < size) sizes.put(bits.at - begin, 16);
  }
  head.put(2 | (form << 2), 4);
  head.put(size, wide);
  head.put(bits.at - from, wide);
  return true;
}

/** How long each byte's code is: the two that come least often become one, again and again until one is left */
function codeLengths(seen: readonly number[]): number[] {
  const used = [...seen.keys()].filter((s) => seen[s]).sort((x, y) => (seen[x] ?? 0) - (seen[y] ?? 0));
  const sums = used.map((s) => seen[s] ?? 0);
  const parent: number[] = [];
  // Bytes and sums both stand in order, so the least is the next of either
  let [leaf, node] = [0, used.length];
  const least = (): number => (leaf < used.length && (sums[leaf] ?? 0) <= (sums[node] ?? Infinity) ? leaf++ : node++);
  while (sums.length < 2 * used.length - 1) {
    const [x, y] = [least(), least()];
    parent[x] = parent[y] = sums.length;
    sums.push((sums[x] ?? 0) + (sums[y] ?? 0));
  }
  const deep = sums.map(() => 0);
  for (let i = sums.length - 2; i >= 0; i--) deep[i] = (deep[parent[i] ?? 0] ?? 0) + 1;
  // Too long a code comes from too rare a byte: halved, the numbers lie closer together
  if ((deep[0] ?? 0) > MAX_CODE) return codeLengths(seen.map((n) => (n + 1) >> 1));
  const long = seen.map(() => 0);
  used.forEach((s, i) => (long[s] = deep[i] ?? 0));
  return long;
}

/** Weights as a block brings them: packed, or in half a byte each; nothing where they are too many for both */
function weightsSaid(weights: Uint8Array): Uint8Array | undefined {
  const n = weights.length;
  const table = fseOf(often(weights, MAX_CODE + 1), 6);
  if (table.log) {
    const bits = new Bits(new Uint8Array(256), 1);
    bits.putBytes(table.head);
    // Two states take turns
    const states = [0, 0];
    for (let i = n - 1; i >= 0; i--) states[i & 1] = step(bits, table, weights[i] ?? 0, states[i & 1] ?? 0);
    for (const state of states.toReversed()) putState(bits, table, state);
    bits.close();
    bits.bytes[0] = bits.at - 1;
    if (bits.at <= 128) return bits.bytes.subarray(0, bits.at);
  }
  if (n > 128) return undefined;
  return Uint8Array.from({ length: 1 + ((n + 1) >> 1) }, (_, i) => (i ? ((weights[2 * i - 2] ?? 0) << 4) | (weights[2 * i - 1] ?? 0) : 127 + n));
}

/** A number of a sequence is a code and `extra` bits of it: up to a power of two the code is looked up, from there on
 *  each power of two has one. most: how fine a table may be */
type Kind = ReturnType<typeof lengthKind>;
function lengthKind(...extra: number[]) {
  const small = Uint8Array.from(extra.flatMap((bits, code) => Array<number>(1 << bits).fill(code)));
  const from = log2(small.length);
  return { extra: [...extra, ...Array.from({ length: 17 - from }, (_, i) => from + i)], small, above: extra.length - from, most: 9 };
}
const PLAINS = lengthKind(...Array<number>(16).fill(0), 1, 1, 1, 1, 2, 2, 3, 3, 4);
const OFFSETS: Kind = { extra: [...Array(WINDOW_LOG + 1).keys()], small: new Uint8Array(), above: 0, most: 8 };
const MATCHES = lengthKind(...Array<number>(32).fill(0), 1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5);

function coded({ extra, small, above, most }: Kind, values: Uint32Array) {
  const codes = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? 0;
    codes[i] = v < small.length ? (small[v] ?? 0) : log2(v) + above;
  }
  return { values, codes, extra, table: fseOf(often(codes, 53), most) };
}

function putSequences(bits: Bits, found: Parts): void {
  const count = found.plains.length;
  bits.putBytes(count < 128 ? [count] : count < 0x7f00 ? [128 + (count >> 8), count & 255] : [255, (count - 0x7f00) & 255, (count - 0x7f00) >> 8]);
  if (!count) return;
  const [plains, offsets, matches] = [coded(PLAINS, found.plains), coded(OFFSETS, found.offsets), coded(MATCHES, found.matches)];
  const tables = [plains.table, offsets.table, matches.table];
  // Each table packed, or the one symbol it has
  bits.put(tables.reduce((v, { log }) => (v << 2) | (log ? 2 : 1), 0) << 2, 8);
  for (const { head } of tables) bits.putBytes(head);
  const extra = ({ values, codes, extra: wide }: ReturnType<typeof coded>, i: number): void => {
    const n = wide[codes[i] ?? 0] ?? 0;
    bits.put((values[i] ?? 0) & ((1 << n) - 1), n);
  };
  // From the last one to the first, and in each what is read first last
  let [plain, offset, match] = [0, 0, 0];
  for (let i = count - 1; i >= 0; i--) {
    offset = step(bits, offsets.table, offsets.codes[i] ?? 0, offset);
    match = step(bits, matches.table, matches.codes[i] ?? 0, match);
    plain = step(bits, plains.table, plains.codes[i] ?? 0, plain);
    extra(plains, i);
    extra(matches, i);
    extra(offsets, i);
  }
  putState(bits, matches.table, match);
  putState(bits, offsets.table, offset);
  putState(bits, plains.table, plain);
  bits.close();
}
