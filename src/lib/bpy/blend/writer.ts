// Making the blocks of a file: each ID, then the data that hangs on it
import { ID, type ImageFile } from './core';
import type { Block, BlendFile } from './file';
import { isFields, Rec, type Fields, type Value } from './rec';
import type { Sdna } from './sdna';
import { newAs, type Copied } from './tables';

const structOf = ({ $ }: Fields): string => (typeof $ === 'string' ? $ : '');

/** Whether a field is something that is to hang on the struct (see fill) */
const hangs = (v: unknown): v is Fields => isFields(v) && '$' in v;

export const listOf = (addresses: bigint[]): Fields => ({ first: addresses[0] ?? 0n, last: addresses.at(-1) ?? 0n });

/**
 * The addresses that IDs have in the file they came from, and the nodes of Smooth by Angle modifiers (`smooth` of
 * tables.ts); and of a mesh, its shape keys' too.
 * taken: all that the file uses, which nothing new may have
 */
export interface Known {
  ids: Map<object, bigint>;
  keys: Map<ID, bigint>;
  taken: ReadonlySet<bigint>;
  beside?: Beside;
  /** The nodes in it whose types bpy does not have */
  unknown?: ReadonlySet<object>;
  /** The addresses of the IDs that stay in it whether bpy knows a user of theirs or not */
  staying?: ReadonlySet<bigint>;
  /**
   * Where the addresses of each ID's data begin, by the ID's own. Two writes that share them write an ID that is the
   * same in both as the same bytes, whatever else is not
   */
  ranges?: Map<bigint, bigint>;
}

/** The addresses there are for the data of one ID, as a power of two */
export const RANGE = 36n;

/** The files that pictures and fonts were read from, which lie beside it: they stay there */
export type Beside = ReadonlyMap<ID, ImageFile | Uint8Array>;

export class BlendWriter {
  private readonly blocks: Block[] = [];
  /** The data of the ID that is being made, which comes after it */
  private waiting: Block[] = [];
  /** The last address given to what is in no range, and to the data of the ID being made */
  private readonly free = { last: 0x10000n };
  private here = this.free;
  private readonly ranges: Map<bigint, bigint> | undefined;
  private readonly dna: Sdna;
  private readonly number: Map<string, number>;
  private readonly known: Map<object, bigint>;
  private readonly keys: Map<ID, bigint>;
  private readonly taken: ReadonlySet<bigint>;
  readonly beside: Beside;
  readonly unknown: ReadonlySet<object>;
  private readonly used: ReadonlySet<ID>;
  private readonly staying: ReadonlySet<bigint>;
  /** What has a block of its own, among all that is pointed at */
  private readonly heads: Set<bigint>;
  /** used: the IDs that have a user in bpy */
  constructor(dna: Sdna, used: ReadonlySet<ID>, { ids, keys, taken, beside, unknown, staying, ranges }: Known = { ids: new Map(), keys: new Map(), taken: new Set() }) {
    this.beside = beside ?? new Map();
    this.unknown = unknown ?? new Set();
    this.used = used;
    this.staying = staying ?? new Set();
    this.heads = new Set(ids.values());
    this.ranges = ranges;
    this.dna = dna;
    this.known = new Map(ids);
    this.keys = new Map(keys);
    this.taken = taken;
    this.number = new Map(dna.structs.map((s, i) => [s.name, i]));
  }
  /** An address nothing else has */
  address(from = this.here): bigint {
    do from.last += 16n;
    while (this.taken.has(from.last));
    return from.last;
  }
  /** The data made next is that of the ID with this address */
  begin(id: bigint): void {
    if (!this.ranges) return;
    const range = this.ranges.get(id) ?? BigInt(this.ranges.size + 1);
    this.ranges.set(id, range);
    this.here = { last: range << RANGE };
  }
  /** Whether an ID goes into the file: one without users does not, as in Blender */
  saves = (id: ID): boolean => this.used.has(id) || this.staying.has(this.known.get(id) ?? 0n);
  /** The address of an ID, or of anything else that others point at, written yet or not; of an ID that is left out, nowhere */
  of = (o: object | null | undefined): bigint => (o && !(o instanceof ID && !this.saves(o)) ? this.addressOf(this.known, o) : 0n);
  has = (o: object): boolean => this.known.has(o);
  /** The address of the shape keys of a mesh */
  keysOf = (m: ID): bigint => this.addressOf(this.keys, m);
  private addressOf<K extends object>(all: Map<K, bigint>, o: K): bigint {
    const at = all.get(o) ?? this.address(this.free);
    all.set(o, at);
    return at;
  }

  /** So many new structs in a row, to be put in one block: each with what Blender gives a new one, then these fields */
  make(name: string, all: Fields[], here = 0n, holder = 0n): Rec[] {
    const struct = this.dna.byName.get(name);
    if (!struct) throw new Error(`No struct ${name}`);
    const data = new Uint8Array(struct.size * all.length);
    const fresh = newAs(name);
    return all.map((fields, i) => {
      const rec = new Rec(this.dna, struct, data, i * struct.size);
      if (fresh) data.set(fresh.rec.data, i * struct.size);
      // What is given in place of what hangs on a new one: that is not made
      if (fresh?.hung.length) this.fill(rec, Object.fromEntries(fresh.hung.filter(([k]) => !hangs(fields[k]))), here, holder);
      return this.fill(rec, fields, here, holder);
    });
  }
  /**
   * Fields with what hangs on them, in place of a pointer (dna.json): `{ $: struct, of: [fields] }`, `{ $: struct, list: [fields] }`,
   * `{ $: 'text', of }`, or `{ $: '^' }` for the block this one hangs on. here: the address of the block being filled, holder: of that one
   */
  fill(rec: Rec, fields: Fields, here = 0n, holder = 0n): Rec {
    for (const name in fields) {
      const v = fields[name];
      if (v === undefined) continue;
      if (typeof v !== 'object') rec.put(name, v);
      else if (isFields(v) && Array.isArray(v.list)) rec.put(name, this.listed(structOf(v), v.list.filter(isFields)));
      else if (hangs(v)) rec.put(name, v.$ === '^' ? holder : typeof v.of === 'string' ? this.raw(v.of) : this.data(structOf(v), Array.isArray(v.of) ? v.of.filter(isFields) : [], this.address(), here));
      else if (isFields(v)) this.fill(rec.inner(name), v, here, holder);
      else if (Array.isArray(v) && v.some(isFields)) v.forEach((x, i) => isFields(x) && this.fill(rec.inner(name, i), x, here, holder));
      else rec.put(name, v);
    }
    return rec;
  }
  private push(to: Block[], code: string, recs: Rec[], address: bigint): bigint {
    const [first] = recs;
    if (!first) return 0n;
    to.push({ code, address, struct: this.number.get(first.struct.name) ?? 0, count: recs.length, data: first.data });
    return address;
  }
  /** Puts structs of the ID being made into a block; gives its address. holder: of the block this one hangs on */
  data(struct: string | Rec[], all: Fields | Fields[] = {}, address = this.address(), holder = 0n): bigint {
    const recs = typeof struct === 'string' ? this.make(struct, [all].flat(), address, holder) : struct;
    return this.push(this.waiting, 'DATA', recs, address);
  }
  /** Bare numbers, or text */
  raw(values: ArrayBufferView | string, address = this.address()): bigint {
    const data = typeof values === 'string' ? new TextEncoder().encode(`${values}\0`) : new Uint8Array(values.buffer, values.byteOffset, values.byteLength).slice();
    if (!data.length) return 0n;
    this.waiting.push({ code: 'DATA', address, struct: 0, count: 1, data });
    return address;
  }
  pointers(addresses: bigint[]): bigint {
    return this.raw(BigUint64Array.from(addresses));
  }
  /** Links structs into a list, each in a block of its own; at: their addresses, for what points at them */
  list(recs: Rec[], at = recs.map(() => this.address())): Fields {
    recs.forEach((r, i) => {
      r.link().set({ next: at[i + 1] ?? 0n, prev: at[i - 1] ?? 0n });
      this.data([r], [], at[i]);
    });
    return listOf(at);
  }
  /** The same of a struct's plain fields */
  listed(struct: string, all: Fields[], at?: bigint[]): Fields {
    return this.list(all.map((f) => this.one(struct, f)), at);
  }
  one(struct: string, fields: Fields = {}): Rec {
    const [r] = this.make(struct, [fields]);
    if (!r) throw new Error(`No ${struct}`);
    return r;
  }
  /** Blocks as another file had them (Copied): gives the first, which is an ID; the others hang on it */
  copied(all: Copied[]): Rec {
    const at = all.map(() => this.address());
    const placed = (v: Value | undefined): Value | undefined => {
      if (Array.isArray(v)) return v.some(isFields) ? v.map((x) => (isFields(x) ? leading(x) : {})) : v;
      return isFields(v) ? (typeof v['@'] === 'number' ? at[v['@']] : leading(v)) : v;
    };
    const leading = (f: Fields): Fields => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, placed(v)]));
    const made = all.map(([is, of]) => {
      const struct = typeof is === 'string' && of ? this.dna.byName.get(is) : undefined;
      if (!struct || !of) return is;
      const data = new Uint8Array(struct.size * of.length);
      return of.map((f, i) => new Rec(this.dna, struct, data, i * struct.size).set(leading(f)));
    });
    made.slice(1).forEach((x, i) => {
      const address = at[i + 1];
      if (typeof x === 'string') this.raw(x, address);
      else if (Array.isArray(x)) this.data(x, [], address);
      else this.raw(BigUint64Array.from(x['@'], (n) => at[n] ?? 0n), address);
    });
    const [first] = made;
    if (!Array.isArray(first) || !first[0]) throw new Error('Blocks that begin with no struct');
    return first[0];
  }
  /** An ID, with the data made since the last one */
  id(code: string, rec: Rec, address = this.address()): void {
    this.push(this.blocks, code, [rec], address);
    this.heads.add(address);
    for (const b of this.waiting) this.blocks.push(b);
    this.waiting = [];
  }
  file(version: number): BlendFile {
    return { version, sdna: this.dna, blocks: this.blocks, dna: this.dna.encode() };
  }
  /** Where everything is, for the next time these are saved over this file */
  now(): Omit<Known, 'taken'> {
    return { ids: new Map([...this.known].filter(([, at]) => this.heads.has(at))), keys: this.keys, beside: this.beside, unknown: this.unknown };
  }
}
