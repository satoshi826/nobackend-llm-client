// Rows of numbers told apart by what is in them, for what runs over every corner or edge of a mesh: a Map would need a
// text or a large number for each

/** Rows of 32-bit numbers, each kept once. A row is known by its number, from 0 in the order they came */
export class Rows {
  readonly width: number;
  count = 0;
  /** The rows one after another, as whole numbers and as floats in the same memory: another one after keep. The next row is filled in at `next` before keep or find */
  ints: Int32Array;
  floats: Float32Array;
  /** The number of a row, plus 1, at the first free place from where its hash says */
  private table: Int32Array;

  constructor(width: number, room = 32) {
    this.width = width;
    this.table = new Int32Array(2 ** Math.ceil(Math.log2(room * 2 + 2)));
    // With room for one to fill in
    this.ints = new Int32Array((this.table.length / 2) * width);
    this.floats = new Float32Array(this.ints.buffer);
  }

  get next(): number {
    return this.count * this.width;
  }
  /** The number of the row filled in: a new one, unless there was the same */
  keep(): number {
    const place = this.placeOf(this.next);
    const have = this.table[place] ?? 0;
    if (have) return have - 1;
    const row = this.count++;
    this.table[place] = row + 1;
    if (this.count * 2 >= this.table.length) this.grow();
    return row;
  }
  /** The number of the row that is the same as the one filled in; -1 for none */
  find(): number {
    return (this.table[this.placeOf(this.next)] ?? 0) - 1;
  }
  /** Some of the numbers of every row, as floats */
  part(from: number, size: number): Float32Array {
    const out = new Float32Array(this.count * size);
    for (let row = 0; row < this.count; row++) for (let k = 0; k < size; k++) out[row * size + k] = this.floats[row * this.width + from + k] ?? 0;
    return out;
  }

  private placeOf(at: number): number {
    const { ints, table, width } = this;
    let hash = 0;
    for (let i = at; i < at + width; i++) {
      hash = Math.imul(hash ^ plain(ints[i] ?? 0), 0x9e3779b1);
      hash ^= hash >>> 15;
    }
    for (let place = hash & (table.length - 1); ; place = (place + 1) & (table.length - 1)) {
      const row = (table[place] ?? 0) - 1;
      if (row < 0) return place;
      let i = 0;
      while (i < width && plain(ints[row * width + i] ?? 0) === plain(ints[at + i] ?? 0)) i++;
      if (i === width) return place;
    }
  }
  private grow(): void {
    const { ints } = this;
    this.table = new Int32Array(this.table.length * 2);
    this.ints = new Int32Array((this.table.length / 2) * this.width);
    this.ints.set(ints.subarray(0, this.next));
    this.floats = new Float32Array(this.ints.buffer);
    for (let row = 0; row < this.count; row++) this.table[this.placeOf(row * this.width)] = row + 1;
  }
}
/** A float's bits, those of 0 for the −0 it equals */
const plain = (bits: number): number => (bits === -0x80000000 ? 0 : bits);

/** The edges between two vertices, whichever comes first */
export class Edges extends Rows {
  constructor(room?: number) {
    super(2, room);
  }
  private fill(a: number, b: number): void {
    const { next } = this;
    this.ints[next] = a < b ? a : b;
    this.ints[next + 1] = a < b ? b : a;
  }
  /** The number of an edge, a new one when it is not there */
  of(a: number, b: number): number {
    this.fill(a, b);
    return this.keep();
  }
  /** The number of an edge, -1 when it is not there */
  at(a: number, b: number): number {
    this.fill(a, b);
    return this.find();
  }
  has(a: number, b: number): boolean {
    return this.at(a, b) >= 0;
  }
  /** The two vertices of each edge, the lower first */
  get ends(): [number, number][] {
    return Array.from({ length: this.count }, (_, e) => [this.ints[e * 2] ?? 0, this.ints[e * 2 + 1] ?? 0]);
  }
}

/** What belongs to the edges between two vertices, whichever comes first */
export class EdgeMap<T> {
  readonly edges: Edges;
  /** In the order the edges came */
  readonly values: T[] = [];
  constructor(room?: number) {
    this.edges = new Edges(room);
  }
  get(a: number, b: number): T | undefined {
    const e = this.edges.at(a, b);
    return e < 0 ? undefined : this.values[e];
  }
  set(a: number, b: number, value: T): this {
    this.values[this.edges.of(a, b)] = value;
    return this;
  }
}
