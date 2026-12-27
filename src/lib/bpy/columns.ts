// The numbers of a mesh's elements in a row, in as many bits as Blender gives them. A script that goes through them has
// them in Python's memory (lend): both sides read and write them there, and nothing crosses for each
export type Row = Float32Array | Float64Array | Int32Array | Uint8Array;
/** An array.array of Python's, as Pyodide hands it over */
export interface SharedArray<T extends Row> {
  copy(): SharedArray<T>;
  getBuffer(): { data: T; release(): void };
  destroy(): void;
}
/** What makes an array of so many zeros there, by array.array's code for the type */
export interface MakeArray {
  (code: 'f', n: number): SharedArray<Float32Array>;
  (code: 'i', n: number): SharedArray<Int32Array>;
  (code: 'B', n: number): SharedArray<Uint8Array>;
}
/** The type of a column's numbers, and how Python makes an array of it */
interface Kind<T extends Row> {
  row: {
    new (n: number): T;
    new (memory: ArrayBufferLike, from: number, n: number): T;
  };
  borrow?: (make: MakeArray, n: number) => SharedArray<T>;
}
export const FLOATS: Kind<Float32Array> = { row: Float32Array, borrow: (make, n) => make('f', n) };
export const INTS: Kind<Int32Array> = { row: Int32Array, borrow: (make, n) => make('i', n) };
export const FLAGS: Kind<Uint8Array> = { row: Uint8Array, borrow: (make, n) => make('B', n) };
/** What the core works with alone */
const DOUBLES: Kind<Float64Array> = { row: Float64Array };

/** Python's array as the core sees it. Pyodide's memory moves when it grows, which leaves the old view of it empty */
export class Shared<T extends Row> {
  readonly array: SharedArray<T>;
  private view: { data: T; release(): void };
  constructor(array: SharedArray<T>) {
    this.array = array;
    this.view = array.getBuffer();
  }
  get data(): T {
    if (!this.view.data.length) {
      this.view.release();
      this.view = this.array.getBuffer();
    }
    return this.view.data;
  }
  release(): void {
    this.view.release();
    this.array.destroy();
  }
}

/** One column of a mesh's data. It owns the room it takes, which is made larger as numbers are added */
export class Column<T extends Row> {
  private readonly kind: Kind<T>;
  private room: T;
  private size = 0;
  /** The part of the room that holds numbers, made when it is asked for */
  private shown: T | undefined;
  /** Where the numbers are while Python has them too */
  private shared: Shared<T> | undefined;
  constructor(kind: Kind<T>) {
    this.kind = kind;
    this.room = new kind.row(0);
  }
  /** The numbers, to read and to change where they are. Take it again after an add or a set, and in each call from Python: they may be elsewhere */
  get data(): T {
    return this.shared?.data ?? (this.shown ??= new this.kind.row(this.room.buffer, 0, this.size));
  }
  /** As many as there are go where those are, which Python goes on seeing */
  set(values: ArrayLike<number>): void {
    if (this.shared && values.length === this.size) {
      this.shared.data.set(values);
      return;
    }
    const room = new this.kind.row(values.length);
    room.set(values);
    this.move(room, values.length);
  }
  add(values: ArrayLike<number>): void {
    const n = this.size;
    this.fit(n + values.length);
    // One by one: `set` costs more than the few numbers of an element
    const { room } = this;
    for (let i = 0; i < values.length; i++) room[n + i] = values[i] ?? 0;
  }
  /** At least so many numbers: 0 for the new ones */
  fit(n: number): void {
    if (n <= this.size) return;
    if (this.shared || n > this.room.length) {
      const room = new this.kind.row(Math.max(n, this.room.length * 2));
      room.set(this.data);
      this.move(room, n);
    } else this.move(this.room, n);
  }
  private move(room: T, size: number): void {
    this.shared?.release();
    this.shared = this.shown = undefined;
    this.room = room;
    this.size = size;
  }

  get lent(): boolean {
    return this.shared !== undefined;
  }
  /** The same numbers in a column of their own, which Python does not have */
  copy(): Column<T> {
    const c = new Column(this.kind);
    c.set(this.data);
    return c;
  }
  /** Moves the numbers into an array of Python's, until they are more or fewer. None are not lent */
  lend(make: MakeArray): SharedArray<T> | undefined {
    if (!this.shared) {
      if (!this.size || !this.kind.borrow) return undefined;
      const shared = new Shared(this.kind.borrow(make, this.size));
      shared.data.set(this.data);
      this.shared = shared;
      this.shown = undefined;
      this.room = new this.kind.row(0);
    }
    // Pyodide destroys what a call returns once Python has it
    return this.shared.array.copy();
  }
  /** Moves them back: Python's array stays as it is for who holds it there */
  takeBack(): void {
    if (!this.shared) return;
    const room = new this.kind.row(this.size);
    room.set(this.data);
    this.move(room, this.size);
  }
}

/** Whether a layer of the corners is none of the UV maps but what else goes with them (carry.ts) */
export const isCarried = (layer: string): boolean => layer.startsWith('\0');
/** A UV map: two numbers per corner. What is carried beside the maps has 64 bits, which hold any whole number */
export class UvLayer {
  name: string;
  readonly column: Column<Float32Array> | Column<Float64Array>;
  constructor(name: string, uv: ArrayLike<number> = []) {
    this.name = name;
    this.column = isCarried(name) ? new Column(DOUBLES) : new Column(FLOATS);
    this.uv = uv;
  }
  get uv(): Float32Array | Float64Array {
    return this.column.data;
  }
  set uv(values: ArrayLike<number>) {
    this.column.set(values);
  }
  add(...uv: number[]): void {
    this.column.add(uv);
  }
}
