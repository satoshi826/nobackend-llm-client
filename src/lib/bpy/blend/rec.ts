// One struct in the bytes of a block, read and written by the names of its fields, and what its pointers lead to
import { BrokenFile } from './bytes';
import type { Block, BlendFile } from './file';
import { Sdna, type Field, type Struct } from './sdna';

/** What a field is given: a number, a pointer, a text, several of these, or the fields of the struct it is */
export type Value = number | bigint | boolean | string | ArrayLike<number> | bigint[] | Fields | Fields[];
export interface Fields {
  [field: string]: Value | undefined;
}
export const isFields = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v) && !ArrayBuffer.isView(v);

/** How much is read of a file before it is taken for a broken one: a sound one has each part read a few times */
const LEAST_READS = 2 ** 21;
const BYTES_A_READ = 4;

/** Finds blocks by what pointers to them hold. An ID's data comes before that of others: files before Blender 5 use an address again */
export class Records {
  readonly ids: Rec[] = [];
  readonly dna: Sdna;
  private readonly idAt = new Map<bigint, Rec>();
  private readonly treeAt = new Map<bigint, Rec>();
  /** What a struct of Blender 5.3 holds when new: for a field that the file, of another version, lacks */
  readonly fresh: (struct: string) => Rec | undefined;
  private left: number;
  private readonly codes = new Map<Rec, string>();
  constructor({ blocks, sdna }: Pick<BlendFile, 'blocks' | 'sdna'>, fresh: (struct: string) => Rec | undefined = () => undefined) {
    this.dna = sdna;
    this.fresh = fresh;
    this.left = LEAST_READS + blocks.reduce((n, b) => n + b.data.length, 0) / BYTES_A_READ;
    let own = new Map<bigint, Block>();
    for (const b of blocks) {
      if (b.code === 'DATA') {
        own.set(b.address, b);
        const struct = sdna.structs[b.struct];
        if (struct?.name === 'bNodeTree' && b.data.length >= struct.size) this.treeAt.set(b.address, new Rec(sdna, struct, b.data, 0, { all: this, own }, b.address));
        continue;
      }
      own = new Map();
      const struct = sdna.structs[b.struct];
      if (!struct?.size || b.data.length < struct.size) continue;
      const rec = new Rec(sdna, struct, b.data, 0, { all: this, own }, b.address);
      this.ids.push(rec);
      // GLOB comes with an address another block may have too
      if (b.code !== 'GLOB') this.idAt.set(b.address, rec);
      this.codes.set(rec, b.code);
    }
  }
  codeOf(rec: Rec): string {
    return this.codes.get(rec) ?? '';
  }
  id(address: bigint): Rec | undefined {
    return this.idAt.get(address);
  }
  /** The nodes that lie in another ID's data, as those of a material do */
  nodesAt(address: bigint): Rec | undefined {
    return this.treeAt.get(address);
  }
  /** Counts what is read: lists that lead back into themselves, or counts of things that are not there, would never end */
  spend(n: number): void {
    this.left -= n;
    if (!(this.left > 0 && n >= 0)) throw new BrokenFile('its parts lead round in a circle, or say they hold more than they do');
  }
  /** An ID by its address, or what there is one of in a file by its code */
  of(code: string, address: bigint): Rec | undefined {
    return code === 'GLOB' ? this.ids.find((r) => this.codeOf(r) === code) : this.id(address);
  }
}
/** The data of one ID, and the others */
interface Near {
  all: Records;
  own: Map<bigint, Block>;
}

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
export class Rec {
  readonly struct: Struct;
  readonly data: Uint8Array;
  /** What pointers to it hold; 0 for a struct in another, or in a row with others */
  readonly home: bigint;
  private readonly dna: Sdna;
  private readonly at: number;
  private readonly near: Near | undefined;
  private readonly view: DataView;
  constructor(dna: Sdna, struct: Struct, data: Uint8Array, at = 0, near?: Near, home = 0n) {
    this.dna = dna;
    this.struct = struct;
    this.data = data;
    this.at = at;
    this.near = near;
    this.home = home;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  /** This struct when new, for a field the file does not have */
  private fresh(name: string): Rec {
    const r = this.near?.all.fresh(this.struct.name);
    if (!r?.has(name)) this.find(name);
    return r ?? this;
  }
  private find(name: string): Field {
    const f = this.struct.fields.get(name);
    if (!f) throw new Error(`${this.struct.name} has no field ${name}`);
    return f;
  }
  has(name: string): boolean {
    return this.struct.fields.has(name);
  }
  /** The struct a field is, or the i-th of several */
  inner(name: string, i = 0): Rec {
    if (this.near && !this.has(name)) return this.fresh(name).inner(name, i);
    const f = this.find(name);
    const struct = f.pointer ? undefined : this.dna.byName.get(f.type);
    if (!struct) throw new Error(`${this.struct.name}.${name} is no struct`);
    return new Rec(this.dna, struct, this.data, this.at + f.offset + i * f.size, this.near);
  }
  /** The struct that has the field a path ends in (`r.xsch`), and the field's name */
  walk(path: string): [Rec, string] {
    const parts = path.split('.');
    const last = parts.pop() ?? '';
    return [parts.reduce((r: Rec, p) => r.inner(p), this), last];
  }

  // Reading ------------------------------------------------------------------------------------------------------
  num(name: string, i = 0): number {
    const f = this.struct.fields.get(name);
    if (!f) return this.fresh(name).num(name, i);
    const at = this.at + f.offset + i * f.size;
    switch (f.type) {
      case 'float':
        return this.view.getFloat32(at, true);
      case 'double':
        return this.view.getFloat64(at, true);
      case 'int':
        return this.view.getInt32(at, true);
      case 'short':
        return this.view.getInt16(at, true);
      case 'ushort':
        return this.view.getUint16(at, true);
      case 'uchar':
        return this.view.getUint8(at);
      case 'int64_t':
      case 'uint64_t':
        return Number(this.view.getBigInt64(at, true));
      default:
        return this.view.getInt8(at);
    }
  }
  nums(name: string): number[] {
    const f = this.struct.fields.get(name);
    return f ? Array.from({ length: f.count }, (_, i) => this.num(name, i)) : this.fresh(name).nums(name);
  }
  text(name: string): string {
    const f = this.struct.fields.get(name);
    if (!f) return this.fresh(name).text(name);
    const bytes = this.data.subarray(this.at + f.offset, this.at + f.offset + f.count);
    const end = bytes.indexOf(0);
    return DECODER.decode(end < 0 ? bytes : bytes.subarray(0, end));
  }
  pointer(name: string, i = 0): bigint {
    if (!this.has(name)) return this.fresh(name).pointer(name, i);
    return this.view.getBigUint64(this.at + this.find(name).offset + i * 8, true);
  }
  /** The block of this ID's data at an address */
  block(address: bigint): Block | undefined {
    return address ? this.near?.own.get(address) : undefined;
  }
  /** The structs a pointer's block holds: none where it points at nothing in the file */
  private records(address: bigint): Rec[] {
    const b = this.block(address);
    const struct = b && this.dna.structs[b.struct];
    if (!b || !struct?.size) return [];
    const count = Math.min(b.count, Math.floor(b.data.length / struct.size));
    this.near?.all.spend(count);
    return Array.from({ length: count }, (_, i) => new Rec(this.dna, struct, b.data, i * struct.size, this.near, b.count === 1 ? address : 0n));
  }
  many(name: string): Rec[] {
    return this.records(this.pointer(name));
  }
  to(name: string): Rec | undefined {
    return this.many(name)[0];
  }
  /** What the pointers in the array a field leads to lead to */
  each(name: string): Rec[] {
    const b = this.block(this.pointer(name));
    this.near?.all.spend((b?.data.length ?? 0) / 8);
    return b ? Array.from(new BigUint64Array(b.data.slice().buffer), (p) => this.records(p)[0]).flatMap((r) => r ?? []) : [];
  }
  /** See Records */
  spend(n: number): void {
    this.near?.all.spend(n);
  }
  /** The IDs that the pointers in the array a field leads to lead to; undefined for one that leads to none */
  ids(name: string): (Rec | undefined)[] {
    return Array.from(new BigUint64Array(this.raw(name).slice().buffer), (p) => this.near?.all.id(p));
  }
  /** The bytes of a field, and of the whole struct */
  bytes(name: string): Uint8Array {
    const f = this.find(name);
    return this.data.subarray(this.at + f.offset, this.at + f.offset + f.size * f.count);
  }
  whole(): Uint8Array {
    return this.data.subarray(this.at, this.at + this.struct.size);
  }
  /** The bytes a pointer leads to */
  raw(name: string): Uint8Array {
    return this.block(this.pointer(name))?.data ?? new Uint8Array();
  }
  /** The text a pointer leads to */
  line(name: string): string {
    const bytes = this.raw(name);
    const end = bytes.indexOf(0);
    return DECODER.decode(end < 0 ? bytes : bytes.subarray(0, end));
  }
  /** The struct with what links a list: itself, or the one it begins with, as every modifier begins with a ModifierData */
  link(): Rec {
    const [first = ''] = this.struct.fields.keys();
    return this.has('next') ? this : this.inner(first).link();
  }
  list(name: string): Rec[] {
    const out: Rec[] = [];
    for (let r = this.inner(name).to('first'); r; r = r.link().to('next')) out.push(r);
    return out;
  }
  id(name: string): Rec | undefined {
    return this.near?.all.id(this.pointer(name));
  }
  /** An ID, or the nodes of one */
  idOrNodes(name: string): Rec | undefined {
    return this.id(name) ?? this.near?.all.nodesAt(this.pointer(name));
  }

  // Writing ------------------------------------------------------------------------------------------------------
  /** Fills fields; a name the struct lacks is a mistake */
  set(fields: Fields): this {
    for (const name in fields) {
      const value = fields[name];
      if (value !== undefined) this.put(name, value);
    }
    return this;
  }
  setPointer(name: string, address: bigint): void {
    this.view.setBigUint64(this.at + this.find(name).offset, address, true);
  }
  /** Takes a field, or all this one has too, from the same struct as another Blender may have it */
  copy(from: Rec, only?: string): void {
    for (const f of only ? [this.find(only)] : this.struct.fields.values()) {
      const other = from.struct.fields.get(f.name);
      if (!other || !f.pointer !== !other.pointer) continue;
      const count = Math.min(f.count, other.count);
      // An address, whatever the struct it leads to is called in each
      if (f.pointer) this.bytes(f.name).set(from.bytes(f.name).subarray(0, count * f.size));
      else if (this.dna.byName.has(f.type)) for (let i = 0; i < count; i++) this.inner(f.name, i).copy(from.inner(f.name, i));
      else if (f.type === other.type && f.count === other.count) this.bytes(f.name).set(from.bytes(f.name));
      else this.set({ [f.name]: f.type === 'char' && f.count > 1 ? from.text(f.name) : from.nums(f.name).slice(0, f.count) });
    }
  }
  /** Fills one field */
  put(name: string, value: Value): void {
    const f = this.find(name);
    if (typeof value !== 'object' && typeof value !== 'string' && (f.pointer || !this.dna.byName.has(f.type))) this.setNumber(this.at + f.offset, f, value);
    else if (typeof value === 'string') {
      const room = this.data.subarray(this.at + f.offset, this.at + f.offset + f.count);
      room.fill(0);
      ENCODER.encodeInto(value, room.subarray(0, -1));
    } else if (!f.pointer && this.dna.byName.has(f.type)) {
      (Array.isArray(value) ? value : [value]).forEach((v: unknown, i) => {
        if (!isFields(v)) throw new Error(`${this.struct.name}.${name} is a ${f.type}`);
        this.inner(name, i).set(v);
      });
    } else {
      if (isFields(value)) throw new Error(`${this.struct.name}.${name} is no struct`);
      const all: ArrayLike<unknown> = typeof value === 'object' ? value : [value];
      if (all.length > f.count) throw new Error(`${this.struct.name}.${name} holds ${f.count}, not ${all.length}`);
      for (let i = 0; i < all.length; i++) this.setNumber(this.at + f.offset + i * f.size, f, all[i]);
    }
  }
  private setNumber(at: number, { pointer, type }: Field, v: unknown): void {
    const n = Number(v);
    switch (pointer ? 'uint64_t' : type) {
      case 'uint64_t':
      case 'int64_t':
        this.view.setBigUint64(at, BigInt.asUintN(64, typeof v === 'bigint' ? v : BigInt(n)), true);
        break;
      case 'float':
        this.view.setFloat32(at, n, true);
        break;
      case 'double':
        this.view.setFloat64(at, n, true);
        break;
      case 'int':
        this.view.setInt32(at, n, true);
        break;
      case 'short':
      case 'ushort':
        this.view.setInt16(at, n, true);
        break;
      default:
        this.view.setInt8(at, n);
    }
  }
}
