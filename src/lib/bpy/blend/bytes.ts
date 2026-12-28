// Reading and writing little-endian bytes one after another

/** What is wrong with a file, in words for the person whose it is */
export class BrokenFile extends Error {}
/** One of a Blender too old for this reader */
export class OldFile extends BrokenFile {
  readonly version: string;
  constructor(version: string, message: string) {
    super(message);
    this.version = version;
  }
}

export class Reader {
  at = 0;
  readonly bytes: Uint8Array;
  private readonly view: DataView;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  u16(): number {
    return this.view.getUint16((this.at += 2) - 2, true);
  }
  u32(): number {
    return this.view.getUint32((this.at += 4) - 4, true);
  }
  u64(): bigint {
    return this.view.getBigUint64((this.at += 8) - 8, true);
  }
  take(n: number): Uint8Array {
    if (this.at + n > this.bytes.length) throw new BrokenFile('it ends early');
    return this.bytes.subarray(this.at, (this.at += n));
  }
  text(n: number): string {
    return new TextDecoder().decode(this.take(n));
  }
  /** Text up to a zero byte */
  line(): string {
    const end = this.bytes.indexOf(0, this.at);
    if (end < 0) throw new BrokenFile('it ends early');
    const s = new TextDecoder().decode(this.bytes.subarray(this.at, end));
    this.at = end + 1;
    return s;
  }
  align(n: number): void {
    this.at = Math.ceil(this.at / n) * n;
  }
}

/** Takes many values as one array: as arguments of a call they would fill the small stack a browser's worker has */
export class Writer {
  private readonly out: number[] = [];
  text(s: string): this {
    for (const byte of new TextEncoder().encode(s)) this.out.push(byte);
    return this;
  }
  lines(list: string[]): this {
    return this.text(list.map((s) => `${s}\0`).join(''));
  }
  u16(values: number[]): this {
    for (const v of values) this.out.push(v & 255, v >> 8);
    return this;
  }
  u32(v: number): this {
    return this.u16([v & 65535, v >>> 16]);
  }
  align(n: number): this {
    while (this.out.length % n) this.out.push(0);
    return this;
  }
  bytes(): Uint8Array {
    return Uint8Array.from(this.out);
  }
}
