// Unpacks zstd (RFC 8878), which .blend files are packed with and browsers do not all unpack themselves. Without
// dictionaries, which no file names here; the checksum at a frame's end is passed over

/** The bytes unpacked, or what is wrong with them. No more than `most` are unpacked */
export function unzstd(src: Uint8Array, most: number): Uint8Array | string {
  try {
    return new Unpacker(src, most).run();
  } catch (e) {
    if (e instanceof Wrong) return e.message;
    throw e;
  }
}

class Wrong extends Error {}
const wrong = (): never => {
  throw new Wrong('it is packed, but not whole');
};

const MAGIC = 0xfd2fb528;
/** Frames that hold something else begin with any of the 16 numbers from this one on */
const SKIPPED = 0x184d2a50;
const MAX_BLOCK = 128 * 1024;
/** Up to so many bytes are faster copied one by one than by a call */
const FEW = 24;
/** Bytes of 0 before a stream that is read from its end, which may be read past its start: no sequence takes more bits */
const BEFORE = 16;
const START = BEFORE * 8;

/** A state machine's table: for each state its symbol, the bits to read for the next one and what they are added to */
interface Fse {
  log: number;
  symbol: Uint8Array;
  bits: Uint8Array;
  base: Uint16Array;
}
/** For what any `log` bits begin with: the symbol, and above it (from bit 8 on) the length of its code */
interface Huffman {
  log: number;
  codes: Uint16Array;
}

const log2 = (v: number): number => 31 - Math.clz32(v);

function fseOf(counts: readonly number[], log: number): Fse {
  const size = 1 << log;
  const symbol = new Uint8Array(size);
  const next = counts.map((n) => (n < 0 ? 1 : n));
  let high = size;
  // Those less likely than one state in all of them stand at the end
  counts.forEach((n, s) => {
    if (n < 0) symbol[--high] = s;
  });
  const step = (size >> 1) + (size >> 3) + 3;
  let at = 0;
  counts.forEach((n, s) => {
    for (let i = 0; i < n; i++) {
      symbol[at] = s;
      do at = (at + step) & (size - 1);
      while (at >= high);
    }
  });
  if (at !== 0) wrong();
  const bits = new Uint8Array(size);
  const base = new Uint16Array(size);
  for (let i = 0; i < size; i++) {
    const s = symbol[i] ?? 0;
    const n = next[s] ?? 1;
    next[s] = n + 1;
    const b = log - log2(n);
    bits[i] = b;
    base[i] = (n << b) - size;
  }
  return { log, symbol, bits, base };
}
/** One symbol, whatever comes */
const only = (s: number): Fse => ({ log: 0, symbol: Uint8Array.of(s), bits: new Uint8Array(1), base: new Uint16Array(1) });

/** What a code of a length or a distance stands for: a number, and how many bits to add to it */
const grown = (from: number, extra: readonly number[]): { base: Uint32Array; extra: Uint8Array } => {
  let v = from;
  return { base: Uint32Array.from(extra, (b) => (v += 1 << b) - (1 << b)), extra: Uint8Array.from(extra) };
};
const LITERALS = grown(0, [...Array<number>(16).fill(0), 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
const MATCHES = grown(3, [...Array<number>(32).fill(0), 1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

/** The tables of the three kinds of codes where a block brings none, and how fine one it brings may be */
const KINDS = {
  literals: { usual: fseOf([4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1], 6), most: 9, symbols: 36 },
  offsets: { usual: fseOf([1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1], 5), most: 8, symbols: 32 },
  matches: { usual: fseOf([1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1], 6), most: 9, symbols: 53 }
};
type Kind = keyof typeof KINDS;

/** Bits read from the end of a stream to its start, whose last byte says by its highest bit where they begin */
class Backward {
  private readonly bytes: Uint8Array;
  /** How many bits are left; under 0 once more were read than there are, which read as 0 */
  left: number;
  constructor(bytes: Uint8Array) {
    const last = bytes.at(-1) ?? 0;
    if (!last) wrong();
    this.bytes = bytes;
    this.left = (bytes.length - 1) * 8 + log2(last);
  }
  /** Up to 24 bits, without taking them */
  peek(n: number): number {
    const from = this.left - n;
    const at = from >> 3;
    const b = this.bytes;
    return ((((b[at] ?? 0) | ((b[at + 1] ?? 0) << 8) | ((b[at + 2] ?? 0) << 16) | ((b[at + 3] ?? 0) << 24)) >>> (from & 7)) & ((1 << n) - 1)) >>> 0;
  }
  read(n: number): number {
    if (n > 24) return this.read(n - 16) * 65536 + this.read(16);
    const v = this.peek(n);
    this.left -= n;
    return v;
  }
}

class Unpacker {
  private readonly src: Uint8Array;
  private readonly most: number;
  private at = 0;
  private out: Uint8Array;
  private size = 0;
  private huffman: Huffman | undefined;
  private tables: Partial<Record<Kind, Fse>> = {};
  private recent = [1, 4, 8];
  private readonly literals = new Uint8Array(MAX_BLOCK);
  /** The stream at hand, between bytes of 0 */
  private readonly stream = new Uint8Array(BEFORE + MAX_BLOCK + 8);
  private readonly view = new DataView(this.stream.buffer);

  constructor(src: Uint8Array, most: number) {
    this.src = src;
    this.most = most;
    this.out = new Uint8Array(Math.min(most, framesOf(src).reduce((n, f) => n + f.size, 0)));
  }

  run(): Uint8Array {
    if (!this.src.length) wrong();
    while (this.at < this.src.length) {
      const magic = this.number(4);
      if (magic === MAGIC) this.frame();
      else if (magic >= SKIPPED && magic < SKIPPED + 16) this.take(this.number(4));
      else wrong();
    }
    return this.out.subarray(0, this.size);
  }

  private take(n: number): Uint8Array {
    if (this.at + n > this.src.length) wrong();
    this.at += n;
    return this.src.subarray(this.at - n, this.at);
  }
  private number(bytes: number): number {
    return this.take(bytes).reduceRight((v, b) => v * 256 + b, 0);
  }
  /** Room for n more bytes */
  private room(n: number): void {
    const need = this.size + n;
    if (need > this.most) throw new Wrong(`it holds more than ${Math.floor(this.most / 2 ** 20)} MB unpacked`);
    if (need <= this.out.length) return;
    const more = new Uint8Array(Math.min(this.most, Math.max(need, this.out.length * 2)));
    more.set(this.out.subarray(0, this.size));
    this.out = more;
  }

  private frame(): void {
    const head = this.number(1);
    const single = (head >> 5) & 1;
    if (!single) this.take(1);
    if (this.number([0, 1, 2, 4][head & 3] ?? 0) !== 0) wrong();
    this.take([single, 2, 4, 8][head >> 6] ?? 0);
    this.huffman = undefined;
    this.tables = {};
    this.recent = [1, 4, 8];
    const start = this.size;
    for (let last = false; !last; ) {
      const block = this.number(3);
      last = (block & 1) === 1;
      const size = block >> 3;
      switch ((block >> 1) & 3) {
        case 0:
          this.room(size);
          this.out.set(this.take(size), this.size);
          this.size += size;
          break;
        case 1:
          this.room(size);
          this.out.fill(this.number(1), this.size, this.size + size);
          this.size += size;
          break;
        case 2:
          this.packed(this.take(size), start);
          break;
        default:
          wrong();
      }
    }
    if ((head >> 2) & 1) this.take(4);
  }

  /** start: where the frame's bytes begin, before which none are taken again */
  private packed(block: Uint8Array, start: number): void {
    if (block.length > MAX_BLOCK) wrong();
    const literals = this.literalsOf(block);
    this.sequences(block.subarray(literals.end), literals.bytes, start);
  }

  private literalsOf(b: Uint8Array): { bytes: Uint8Array; end: number } {
    const at = (i: number): number => b[i] ?? wrong();
    const kind = at(0) & 3;
    const form = (at(0) >> 2) & 3;
    if (kind < 2) {
      const [size, head] = form === 1 ? [(at(0) >> 4) | (at(1) << 4), 2] : form === 3 ? [(at(0) >> 4) | (at(1) << 4) | (at(2) << 12), 3] : [at(0) >> 3, 1];
      if (size > MAX_BLOCK) wrong();
      if (kind === 1) return { bytes: this.literals.fill(at(head), 0, size).subarray(0, size), end: head + 1 };
      if (head + size > b.length) wrong();
      return { bytes: b.subarray(head, head + size), end: head + size };
    }
    const head = form < 2 ? 3 : form + 2;
    const wide = [10, 10, 14, 18][form] ?? 10;
    const sizes = Array.from({ length: head }, (_, i) => at(i) * 256 ** i).reduce((x, y) => x + y, 0);
    const size = Math.floor(sizes / 16) % 2 ** wide;
    const end = head + (Math.floor(sizes / 2 ** (4 + wide)) % 2 ** wide);
    if (size > MAX_BLOCK || end > b.length) wrong();
    let from = head;
    if (kind === 2) {
      const made = huffmanOf(b.subarray(head, end));
      this.huffman = made.huffman;
      from += made.length;
    }
    const code = this.huffman ?? wrong();
    const out = this.literals.subarray(0, size);
    if (form === 0) this.decode(code, b, from, end, out, 0, size);
    else {
      // Four streams, the lengths of the first three before them, each a quarter of the bytes
      const each = (size + 3) >> 2;
      let next = from + 6;
      for (let i = 0; i < 4; i++) {
        const stop = i < 3 ? next + (at(from + i * 2) | (at(from + i * 2 + 1) << 8)) : end;
        if (stop > end || each * 3 > size) wrong();
        this.decode(code, b, next, stop, out, each * i, i < 3 ? each * (i + 1) : size);
        next = stop;
      }
    }
    return { bytes: out, end };
  }

  private sequences(b: Uint8Array, literals: Uint8Array, start: number): void {
    const at = (i: number): number => b[i] ?? wrong();
    let count = at(0);
    let from = 1;
    if (count > 127) {
      [count, from] = count === 255 ? [at(1) + (at(2) << 8) + 0x7f00, 3] : [((count - 128) << 8) + at(1), 2];
    }
    if (!count) return this.add(literals);
    const modes = at(from++);
    const table = (kind: Kind, mode: number): Fse => {
      const { usual, most, symbols } = KINDS[kind];
      let made = this.tables[kind];
      if (mode === 0) made = usual;
      else if (mode === 1) {
        if (at(from) >= symbols) wrong();
        made = only(at(from++));
      } else if (mode === 2) {
        const read = readFse(b.subarray(from), most, symbols);
        made = read.fse;
        from += read.length;
      }
      return (this.tables[kind] = made ?? wrong());
    };
    const [ll, of, ml] = [table('literals', modes >> 6), table('offsets', (modes >> 4) & 3), table('matches', (modes >> 2) & 3)];
    // From here on all in locals: this loop is most of the work
    let left = this.streamOf(b, from);
    const { view } = this;
    const { log: ll0, symbol: lSymbol, bits: lBits, base: lBase } = ll;
    const { log: of0, symbol: oSymbol, bits: oBits, base: oBase } = of;
    const { log: ml0, symbol: mSymbol, bits: mBits, base: mBase } = ml;
    const { base: plainBase, extra: plainExtra } = LITERALS;
    const { base: matchBase, extra: matchExtra } = MATCHES;
    /** Up to 25 bits */
    const read = (n: number): number => {
      left -= n;
      return (view.getInt32(left >> 3, true) >>> (left & 7)) & ((1 << n) - 1);
    };
    let l = read(ll0);
    let o = read(of0);
    let m = read(ml0);
    let [r1 = 1, r2 = 4, r3 = 8] = this.recent;
    let { out, size } = this;
    let used = 0;
    const end = literals.length;
    for (let i = 0; i < count; i++) {
      const far = oSymbol[o] ?? 0;
      const v = far > 24 ? 2 ** far + read(far - 16) * 65536 + read(16) : (1 << far) + read(far);
      const mc = mSymbol[m] ?? 0;
      const length = (matchBase[mc] ?? 0) + read(matchExtra[mc] ?? 0);
      const lc = lSymbol[l] ?? 0;
      const plain = (plainBase[lc] ?? 0) + read(plainExtra[lc] ?? 0);
      if (i + 1 < count) {
        l = (lBase[l] ?? 0) + read(lBits[l] ?? 0);
        m = (mBase[m] ?? 0) + read(mBits[m] ?? 0);
        o = (oBase[o] ?? 0) + read(oBits[o] ?? 0);
      }
      // How far back the match lies: 1 to 3 name one of the three latest, moved by one where no literals came before
      let distance = r1;
      const which = v > 3 ? 3 : v - (plain ? 1 : 0);
      if (which) {
        distance = v > 3 ? v - 3 : which === 1 ? r2 : which === 2 ? r3 : r1 - 1;
        if (which > 1) r3 = r2;
        r2 = r1;
        r1 = distance;
      }
      if (left < START || used + plain > end || distance < 1 || size + plain - distance < start) wrong();
      if (size + plain + length > out.length) {
        this.size = size;
        this.room(plain + length);
        out = this.out;
      }
      if (plain > FEW) {
        out.set(literals.subarray(used, used + plain), size);
        size += plain;
        used += plain;
      } else for (let k = 0; k < plain; k++) out[size++] = literals[used++] ?? 0;
      let back = size - distance;
      if (length > FEW && distance >= length) {
        out.copyWithin(size, back, back + length);
        size += length;
      } else for (const stop = size + length; size < stop; ) out[size++] = out[back++] ?? 0;
    }
    if (left !== START) wrong();
    this.size = size;
    this.recent = [r1, r2, r3];
    this.add(literals.subarray(used));
  }

  /** Puts a stream that is read from its end into `stream`: gives the bit it is read from, down to START */
  private streamOf(b: Uint8Array, from: number, to = b.length): number {
    const last = b[to - 1];
    if (from >= to || !last) return wrong();
    this.stream.set(b.subarray(from, to), BEFORE);
    this.stream.fill(0, BEFORE + to - from, BEFORE + to - from + 4);
    return START + (to - from - 1) * 8 + log2(last);
  }

  private decode({ log, codes }: Huffman, b: Uint8Array, from: number, to: number, out: Uint8Array, at: number, end: number): void {
    let left = this.streamOf(b, from, to) - log;
    const { view } = this;
    const mask = (1 << log) - 1;
    let i = at;
    // Two codes of up to 11 bits are in any 25
    for (; i + 1 < end && left >= START + log; i += 2) {
      const bits = view.getInt32((left - log) >> 3, true) >>> ((left - log) & 7);
      const one = codes[(bits >>> log) & mask] ?? 0;
      const two = codes[(bits >>> (log - (one >> 8))) & mask] ?? 0;
      out[i] = one;
      out[i + 1] = two;
      left -= (one >> 8) + (two >> 8);
    }
    for (; i < end; i++) {
      if (left < START - log) wrong();
      const one = codes[(view.getInt32(left >> 3, true) >>> (left & 7)) & mask] ?? 0;
      out[i] = one;
      left -= one >> 8;
    }
    if (left + log !== START) wrong();
  }

  private add(bytes: Uint8Array): void {
    this.room(bytes.length);
    this.out.set(bytes, this.size);
    this.size += bytes.length;
  }
}

/** A table as a block brings it: how likely each symbol is, in bits from the first byte on */
function readFse(b: Uint8Array, most: number, symbols: number): { fse: Fse; length: number } {
  let pos = 0;
  const read = (n: number): number => {
    let v = 0;
    for (let i = 0; i < n; i++, pos++) v |= (((b[pos >> 3] ?? wrong()) >> (pos & 7)) & 1) << i;
    return v;
  };
  const log = read(4) + 5;
  if (log > most) wrong();
  const counts: number[] = [];
  let left = 1 << log;
  while (left > 0) {
    if (counts.length >= symbols) wrong();
    // A number up to left + 1, the lowest ones in a bit less
    const wide = log2(left + 1) + 1;
    const short = (1 << wide) - 1 - (left + 1);
    let v = read(wide - 1);
    if (v >= short) {
      v |= read(1) << (wide - 1);
      if (v >= 1 << (wide - 1)) v -= short;
    }
    counts.push(v - 1);
    left -= Math.abs(v - 1);
    if (v === 1) {
      let more = 3;
      while (more === 3) {
        more = read(2);
        for (let i = 0; i < more; i++) counts.push(0);
      }
    }
  }
  if (left < 0 || counts.length > symbols) wrong();
  return { fse: fseOf(counts, log), length: (pos + 7) >> 3 };
}

/** The code of the literals, from how long each byte's is; length: the bytes it was read from */
function huffmanOf(b: Uint8Array): { huffman: Huffman; length: number } {
  const head = b[0] ?? wrong();
  const weights: number[] = [];
  let length = 1;
  if (head < 128) {
    length += head;
    if (length > b.length) wrong();
    const read = readFse(b.subarray(1, length), 6, 256);
    const { fse } = read;
    const bits = new Backward(b.subarray(1 + read.length, length));
    // Two states take turns until the bits end
    let [x, y] = [bits.read(fse.log), bits.read(fse.log)];
    for (;;) {
      weights.push(fse.symbol[x] ?? 0);
      const next = (fse.base[x] ?? 0) + bits.read(fse.bits[x] ?? 0);
      if (bits.left < 0) {
        weights.push(fse.symbol[y] ?? 0);
        break;
      }
      [x, y] = [y, next];
      if (weights.length > 254) wrong();
    }
  } else {
    const n = head - 127;
    length += (n + 1) >> 1;
    for (let i = 0; i < n; i++) weights.push(((b[1 + (i >> 1)] ?? wrong()) >> (i & 1 ? 0 : 4)) & 15);
  }
  // The last one is what is left to a whole
  const sum = weights.reduce((v, w) => v + (w && 1 << (w - 1)), 0);
  if (!sum) wrong();
  const log = log2(sum) + 1;
  const left = (1 << log) - sum;
  if (log > 11 || (left & (left - 1)) !== 0) wrong();
  weights.push(log2(left) + 1);
  const codes = new Uint16Array(1 << log);
  let at = 0;
  for (let w = 1; w <= log; w++)
    weights.forEach((x, s) => {
      if (x !== w) return;
      const end = at + (1 << (w - 1));
      codes.fill(s | ((log + 1 - w) << 8), at, end);
      at = end;
    });
  return { huffman: { log, codes }, length };
}

/** A frame in packed bytes: where it lies, and how many it says it holds, no more than its blocks can. What is not so, reading it finds */
export interface Frame {
  from: number;
  to: number;
  size: number;
}
export function framesOf(src: Uint8Array): Frame[] {
  const number = (at: number, bytes: number): number => src.subarray(at, at + bytes).reduceRight((v, b) => v * 256 + b, 0);
  const all: Frame[] = [];
  for (let at = 0; at + 8 < src.length; ) {
    const from = at;
    if (number(at, 4) !== MAGIC) {
      at += 8 + number(at + 4, 4);
      continue;
    }
    const head = src[at + 4] ?? 0;
    const single = (head >> 5) & 1;
    at += 6 - single + ([0, 1, 2, 4][head & 3] ?? 0);
    const wide = [single, 2, 4, 8][head >> 6] ?? 0;
    const said = wide ? number(at, wide) + (wide === 2 ? 256 : 0) : Infinity;
    at += wide;
    let most = 0;
    for (let last = false; !last && at < src.length; ) {
      const block = number(at, 3);
      const kind = (block >> 1) & 3;
      last = (block & 1) === 1;
      most += kind === 2 ? MAX_BLOCK : block >> 3;
      at += 3 + (kind === 1 ? 1 : block >> 3);
    }
    if ((head >> 2) & 1) at += 4;
    all.push({ from, to: at, size: Math.min(said, most) });
  }
  return all;
}
