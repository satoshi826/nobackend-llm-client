// SDNA: the description of Blender's structs that every .blend file holds (its DNA1 block). A file is read by the names
// in its own description, so a field that moved, or is not there, is told by it and not by the version
import { BrokenFile, Reader, Writer } from './bytes';

export interface Field {
  /** Its name alone: `loc` of `loc[3]`, `data` of `*data` */
  name: string;
  type: string;
  /** How many times it points; a pointer to a function counts as one */
  pointer: number;
  /** How many there are of it, in all dimensions */
  count: number;
  offset: number;
  /** The bytes of one of them */
  size: number;
  /** As SDNA declares it: `*data`, `loc[3]` */
  text: string;
}
export interface Struct {
  name: string;
  size: number;
  fields: Map<string, Field>;
}

const POINTER = 8;
/** The bytes a struct may have, and so the most a field can hold */
const LONGEST = 65535;
const BROKEN = 'the description of its own parts is broken';
/** The bytes of the numbers fields are made of, in the order Blender names them */
const SIZES: Record<string, number | undefined> = { char: 1, uchar: 1, short: 2, ushort: 2, int: 4, long: 4, ulong: 4, float: 4, double: 8, int64_t: 8, uint64_t: 8, void: 0, int8_t: 1 };

/** What a declaration as SDNA has it (`*next`, `mat[4][4]`, `(*func)()`) says of a field */
export function declared(text: string): Pick<Field, 'name' | 'pointer' | 'count'> {
  const [, stars = '', name = ''] = /^\(?(\**)(\w+)/.exec(text) ?? [];
  const count = [...text.matchAll(/\[(\d+)\]/g)].reduce((n, m) => n * Number(m[1]), 1);
  return { name, pointer: stars.length, count };
}

export class Sdna {
  /** By the number a block names its struct by */
  readonly structs: Struct[];
  readonly byName: Map<string, Struct>;
  constructor(structs: Struct[]) {
    this.structs = structs;
    this.byName = new Map(structs.map((s) => [s.name, s]));
  }

  /**
   * From each struct's fields as SDNA declares them, one after another: `float loc[3];ID *next`. A struct that is not
   * given has no length. The first is raw_data, which bare numbers go by
   */
  static of(structs: Record<string, string>): Sdna {
    const sizes = new Map(Object.entries(SIZES));
    const made = new Map<string, Struct>();
    const make = (name: string): number => {
      const known = sizes.get(name);
      if (known !== undefined) return known;
      const fields = new Map<string, Field>();
      let offset = 0;
      for (const line of (structs[name] ?? '').split(';').filter(Boolean)) {
        const [, type = '', text = ''] = /^(\S+) (.+)$/.exec(line) ?? [];
        const d = declared(text);
        const size = d.pointer ? POINTER : make(type);
        fields.set(d.name, { ...d, type, offset, size, text });
        offset += size * d.count;
      }
      sizes.set(name, offset);
      made.set(name, { name, size: offset, fields });
      return offset;
    };
    const names = Object.keys(structs);
    names.forEach(make);
    return new Sdna([{ name: 'raw_data', size: 0, fields: new Map() }, ...names.flatMap((n) => made.get(n) ?? [])]);
  }

  /** The bytes of its DNA1 block */
  encode(): Uint8Array {
    const names = new Index();
    const types = new Index([...Object.keys(SIZES), ...this.structs.map((s) => s.name)]);
    const parts = this.structs.map((s) => [types.of(s.name), s.fields.size, ...[...s.fields.values()].flatMap((f) => [types.of(f.type), names.of(f.text)])]);
    const lengths = types.list.map((t) => this.byName.get(t)?.size ?? SIZES[t] ?? 0);
    const w = new Writer();
    w.text('SDNANAME').u32(names.list.length).lines(names.list).align(4);
    w.text('TYPE').u32(types.list.length).lines(types.list).align(4);
    w.text('TLEN').u16(...lengths).align(4);
    w.text('STRC').u32(parts.length).u16(...parts.flat()).align(4);
    return w.bytes();
  }

  static parse(bytes: Uint8Array): Sdna {
    const r = new Reader(bytes);
    const part = (code: string): number => {
      r.align(4);
      if (r.text(4) !== code) throw new BrokenFile(BROKEN);
      return r.u32();
    };
    if (r.text(4) !== 'SDNA' || r.text(4) !== 'NAME') throw new BrokenFile(BROKEN);
    const names = Array.from({ length: r.u32() }, () => r.line());
    const types = Array.from({ length: part('TYPE') }, () => r.line());
    r.align(4);
    if (r.text(4) !== 'TLEN') throw new BrokenFile(BROKEN);
    const sizes = types.map(() => r.u16());
    return new Sdna(Array.from({ length: part('STRC') }, () => {
      const type = r.u16();
      const fields = new Map<string, Field>();
      let offset = 0;
      for (let i = r.u16(); i > 0; i--) {
        const of = r.u16();
        const text = names[r.u16()] ?? '';
        const d = declared(text);
        if (d.count > LONGEST) throw new BrokenFile(BROKEN);
        const size = d.pointer ? POINTER : (sizes[of] ?? 0);
        fields.set(d.name, { ...d, type: types[of] ?? '', offset, size, text });
        offset += size * d.count;
      }
      if (offset !== sizes[type]) throw new BrokenFile(BROKEN);
      return { name: types[type] ?? '', size: offset, fields };
    }));
  }
}

/** Texts by the number they were first asked for in */
class Index {
  private readonly numbers = new Map<string, number>();
  constructor(first: string[] = []) {
    first.forEach((x) => this.of(x));
  }
  of(text: string): number {
    const n = this.numbers.get(text) ?? this.numbers.size;
    this.numbers.set(text, n);
    return n;
  }
  get list(): string[] {
    return [...this.numbers.keys()];
  }
}
