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

/** A state machine's table: for each state its symbol, the bits to read for the next one and what they are added to */
interface Fse {
  log: number;
  symbol: Uint8Array;
  bits: Uint8Array;
  base: Uint16Array;
}
/** The symbol and the length of the code that any `log` bits begin with */
interface Huffman {
  log: number;
  symbol: Uint8Array;
  bits: Uint8Array;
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
const grown = (from: number, extra: readonly number[]): { base: number[]; extra: readonly number[] } => {
  let v = from;
  return { base: extra.map((b) => (v += 1 << b) - (1 << b)), extra };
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
  private out = new Uint8Array(1 << 16);
  private size = 0;
  private huffman: Huffman | undefined;
  private tables: Partial<Record<Kind, Fse>> = {};
  private recent = [1, 4, 8];
  private readonly literals = new Uint8Array(MAX_BLOCK);

  constructor(src: Uint8Array, most: number) {
    this.src = src;
    this.most = most;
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
    if (form === 0) decode(code, b.subarray(from, end), out);
    else {
      // Four streams, the lengths of the first three before them, each a quarter of the bytes
      const each = (size + 3) >> 2;
      let next = from + 6;
      for (let i = 0; i < 4; i++) {
        const stop = i < 3 ? next + (at(from + i * 2) | (at(from + i * 2 + 1) << 8)) : end;
        if (stop > end || each * 3 > size) wrong();
        decode(code, b.subarray(next, stop), out.subarray(each * i, i < 3 ? each * (i + 1) : size));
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
    const bits = new Backward(b.subarray(from));
    let [l, o, m] = [bits.read(ll.log), bits.read(of.log), bits.read(ml.log)];
    let used = 0;
    for (let i = 0; i < count; i++) {
      const far = of.symbol[o] ?? 0;
      const distance = 2 ** far + bits.read(far);
      const mc = ml.symbol[m] ?? 0;
      const length = (MATCHES.base[mc] ?? 0) + bits.read(MATCHES.extra[mc] ?? 0);
      const lc = ll.symbol[l] ?? 0;
      const plain = (LITERALS.base[lc] ?? 0) + bits.read(LITERALS.extra[lc] ?? 0);
      if (i + 1 < count) {
        l = (ll.base[l] ?? 0) + bits.read(ll.bits[l] ?? 0);
        m = (ml.base[m] ?? 0) + bits.read(ml.bits[m] ?? 0);
        o = (of.base[o] ?? 0) + bits.read(of.bits[o] ?? 0);
      }
      if (used + plain > literals.length) wrong();
      this.add(literals.subarray(used, used + plain));
      used += plain;
      this.again(this.distance(distance, plain === 0), length, start);
    }
    if (bits.left !== 0) wrong();
    this.add(literals.subarray(used));
  }

  private add(bytes: Uint8Array): void {
    this.room(bytes.length);
    this.out.set(bytes, this.size);
    this.size += bytes.length;
  }
  /** How far back a match lies: 1 to 3 name one of the three latest, moved by one where no literals came before */
  private distance(v: number, moved: boolean): number {
    const [a = 1, b = 1, c = 1] = this.recent;
    if (v > 3) {
      this.recent = [v - 3, a, b];
      return v - 3;
    }
    const which = v - 1 + (moved ? 1 : 0);
    if (which === 0) return a;
    const d = which === 1 ? b : which === 2 ? c : a - 1;
    this.recent = which === 1 ? [b, a, c] : [d, a, b];
    return d;
  }
  private again(distance: number, length: number, start: number): void {
    const from = this.size - distance;
    if (distance < 1 || from < start) wrong();
    this.room(length);
    const { out, size } = this;
    if (distance >= length) out.copyWithin(size, from, from + length);
    else for (let i = 0; i < length; i++) out[size + i] = out[from + i] ?? 0;
    this.size += length;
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
  const symbol = new Uint8Array(1 << log);
  const bits = new Uint8Array(1 << log);
  let at = 0;
  for (let w = 1; w <= log; w++)
    weights.forEach((x, s) => {
      if (x !== w) return;
      const end = at + (1 << (w - 1));
      symbol.fill(s, at, end);
      bits.fill(log + 1 - w, at, end);
      at = end;
    });
  return { huffman: { log, symbol, bits }, length };
}

function decode({ log, symbol, bits }: Huffman, stream: Uint8Array, out: Uint8Array): void {
  const from = new Backward(stream);
  for (let i = 0; i < out.length; i++) {
    const code = from.peek(log);
    out[i] = symbol[code] ?? 0;
    from.left -= bits[code] ?? 0;
  }
  if (from.left !== 0) wrong();
}
