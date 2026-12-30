// What was measured in Blender (dna.json, which scripts/bpy-diff/dna.py writes): its structs, what a new one of each
// holds, and the field each property of its interface is kept in
import { ID, isRecord } from './core';
import DNA from './dna.json';
import { isFields, Rec, type Fields, type Value } from './rec';
import { Sdna } from './sdna';

const fieldsOf = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
const rowOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Which field holds a property, of which of the structs given, and how */
interface Place {
  /** 0, or 1 for the struct beside the first: a node's storage, a constraint's data */
  of: number;
  path: string;
  how?: string;
  /** The number of each choice, or the bit of each switch */
  values: unknown;
  /** Bits that are on when the property is off, or the bits a choice takes up in a field with others, or which of a field's numbers it is */
  bits: number;
}
export type Places = Map<string, Place>;

const places = (table: unknown): Places =>
  new Map(Object.entries(fieldsOf(table)).flatMap(([name, row]): [string, Place][] => {
    const [where, how, values, bits] = rowOf(row);
    const [, of = '0', path = ''] = /^(?:(\d):)?(.+)$/.exec(String(where)) ?? [];
    return [[name, { of: Number(of), path, ...(typeof how === 'string' && { how }), values, bits: Number(bits ?? 0) }]];
  }));

const isValue = (v: unknown): v is Value => ['number', 'string', 'boolean'].includes(typeof v) || (Array.isArray(v) && v.every((x) => typeof x === 'number' || isRecord(x))) || isRecord(v);
/** Fields as JSON has them */
export const fields = (v: unknown): Fields => Object.fromEntries(Object.entries(fieldsOf(v)).flatMap(([k, x]): [string, Value][] => (isValue(x) ? [[k, x]] : [])));

export const VERSION: number = DNA.version;
let dna: Sdna | undefined;
/** The structs of Blender 5.3's own files */
export const blenderDna = (): Sdna => (dna ??= Sdna.of(DNA.structs));

const NEW = fieldsOf(DNA.new);
/** What a new one of a struct holds in Blender */
export const newOne = (struct: string): Fields => fields(NEW[struct]);

/** A new one of a struct: as bytes, and the fields that are not in these, as things hang on them */
interface Fresh {
  rec: Rec;
  hung: [string, Value][];
}
const ones = new Map<string, Fresh>();
export function newAs(name: string): Fresh | undefined {
  const known = ones.get(name);
  const struct = known ? undefined : blenderDna().byName.get(name);
  if (!struct) return known;
  const all = Object.entries(newOne(name)).flatMap(([k, v]): [string, Value][] => (v === undefined ? [] : [[k, v]]));
  const hung = all.filter(([, v]) => JSON.stringify(v).includes('"$"') || (Array.isArray(v) && v.some(isFields)));
  const made = { rec: new Rec(blenderDna(), struct, new Uint8Array(struct.size)).set(Object.fromEntries(all.filter((x) => !hung.includes(x)))), hung };
  ones.set(name, made);
  return made;
}
/** The same as a struct, without what hangs on it */
export const freshOne = (name: string): Rec | undefined => newAs(name)?.rec;

const cache = new Map<string, Places>();
const once = (key: string, table: () => unknown): Places => {
  const kept = cache.get(key) ?? places(table());
  cache.set(key, kept);
  return kept;
};
export const rnaPlaces = (type: keyof typeof DNA.rna): Places => once(type, () => DNA.rna[type]);

const isRna = (key: string): key is keyof typeof DNA.rna => key in DNA.rna;
/** Where a texture has its settings: those of all, and those of its type */
export const texturePlaces = (type: string): Places[] => {
  const key = `${type.split('_').map((x) => x.charAt(0) + x.slice(1).toLowerCase()).join('')}Texture`;
  return [rnaPlaces('Texture'), ...(isRna(key) ? [rnaPlaces(key)] : [])];
};

/** A type of node, modifier or constraint: its structs, what a new one holds, and where its settings are */
export interface Kind {
  /** What the node, modifier or constraint itself holds that others do not */
  own: Fields;
  /** The struct with its settings, and what that holds */
  struct: string;
  data: Fields;
  places: Places;
}
/** The same, worked out once for each text */
const memo = <T>(of: (text: string) => T) => {
  const kept = new Map<string, { made: T }>();
  return (text: string): T => {
    const known = kept.get(text) ?? { made: of(text) };
    kept.set(text, known);
    return known.made;
  };
};
const kindsOf = (table: unknown, kind: (row: Record<string, unknown>) => Omit<Kind, 'places'>) => memo((type): Kind | undefined => {
  const row = fieldsOf(table)[type];
  return isRecord(row) ? { ...kind(row), places: places(row.props) } : undefined;
});
export const nodeKind = kindsOf(DNA.nodes, ({ node, storage }) => ({ own: fields(node), struct: Array.isArray(storage) ? String(storage[0]) : '', data: fields(Array.isArray(storage) ? storage[1] : undefined) }));
export const modifierKind = kindsOf(DNA.modifiers, (row) => ({ own: {}, struct: String(row.struct), data: fields(row.new) }));
export const constraintKind = kindsOf(DNA.constraints, (row) => ({ own: fields(row.new), struct: String(row.struct), data: fields(row.data) }));
const typed = (kind: (type: string) => Kind | undefined, table: object, numberOf: (k: Kind) => unknown) => {
  const by = new Map(Object.keys(table).map((t) => [numberOf(kind(t) ?? { own: {}, struct: '', data: {}, places: new Map() }), t]));
  return (n: number): string | undefined => by.get(n);
};
/** The names of the types a file numbers */
export const modifierType = typed(modifierKind, DNA.modifiers, (k) => fieldsOf(k.data.modifier).type);
export const constraintType = typed(constraintKind, DNA.constraints, (k) => k.own.type);

/** The numbers of the choices of Cycles' settings */
export const cyclesChoices = (setting: string): Record<string, unknown> => fieldsOf(fieldsOf(DNA.cycles)[setting]);

/** The number and the struct of a socket's value, its type, and what more that struct holds, by the class of the socket */
export const socketKind = memo((idname): { type: number; struct?: string; t: string; own: Fields } => {
  // One bpy does not know is taken for the plain one its name begins with
  const known = fieldsOf(DNA.sockets);
  const [type, struct, t, own] = rowOf(known[idname] ?? known[Object.keys(known).find((k) => idname.startsWith(k)) ?? '']);
  return { type: Number(type ?? 0), ...(typeof struct === 'string' && { struct }), t: typeof t === 'string' ? t : 'CUSTOM', own: fields(own) };
});
/** The type of a socket by the number of it in a file */
export const socketType = (type: number): string => (types ??= new Map(Object.keys(DNA.sockets).map(socketKind).reverse().map((k) => [k.type, k.t]))).get(type) ?? 'CUSTOM';
let types: Map<number, string> | undefined;

/** A block as another file had it: its struct and what each of these held, where `{ '@': n }` points at the n-th block; or a text; or pointers */
export type Copied = [string, Fields[]] | [string] | [{ '@': number[] }];
const isCopied = (v: unknown): v is Copied => Array.isArray(v) && (typeof v[0] === 'string' || (isRecord(v[0]) && Array.isArray(v[0]['@'])));
const group = rowOf(DNA.smooth.group).filter(isCopied);
/** What the Smooth by Angle modifier holds, and its group of nodes */
export const smooth = { modifier: fields(DNA.smooth.modifier), group, nodes: group.flatMap(([name, all]) => (name === 'bNode' ? (all ?? []).flatMap((n) => (typeof n.idname === 'string' ? [n.idname] : [])) : [])) };

/** Puts properties of Blender's interface where they are kept. text: puts one in a block of its own */
export function setProps(recs: Rec[], table: Places, values: Iterable<[string, unknown]>, address: (id: ID) => bigint = () => 0n, text: (s: string) => bigint = () => 0n): void {
  for (const [name, v] of values) {
    const p = table.get(name);
    const rec = p && recs[p.of];
    if (!p || !rec) continue;
    const [r, field] = rec.walk(p.path);
    const now = r.has(field) && p.how && p.how !== 'id' && p.how !== 'text' ? r.num(field) : 0;
    const of = fieldsOf(p.values);
    switch (p.how) {
      case 'id':
        r.set({ [field]: v instanceof ID ? address(v) : 0n });
        break;
      case 'text':
        r.set({ [field]: typeof v === 'string' && v ? text(v) : 0n });
        break;
      case 'at': {
        const all = r.nums(field);
        all[Number(p.values)] = Number(v);
        r.set({ [field]: all });
        break;
      }
      case 'enum at': {
        const all = r.nums(field);
        all[p.bits] = typeof v === 'number' ? v : Number(of[String(v)] ?? all[p.bits]);
        r.set({ [field]: all });
        break;
      }
      case 'enum':
        r.set({ [field]: Number(of[String(v)] ?? now) });
        break;
      case 'masked':
        r.set({ [field]: (now & ~p.bits) | Number(of[String(v)] ?? now & p.bits) });
        break;
      case 'flags':
        // Without a mask the field has no others
        r.set({ [field]: (Array.isArray(v) ? v : []).reduce((n: number, x) => n | Number(of[String(x)] ?? 0), p.bits && now & ~p.bits) });
        break;
      case 'each':
        r.set({ [field]: (Array.isArray(v) ? v : []).map((x) => (Boolean(x) !== Boolean(p.bits) ? Number(p.values) : 0)) });
        break;
      case 'bits': {
        const all: unknown[] = Array.isArray(p.values) ? p.values : [p.values];
        const on: unknown[] = Array.isArray(v) ? v : [v];
        r.set({ [field]: all.reduce((n: number, bit, i) => (Boolean(on[i]) === !(p.bits & Number(bit)) ? n | Number(bit) : n & ~Number(bit)), now) });
        break;
      }
      case undefined:
      default:
        if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') r.set({ [field]: v });
        else if (Array.isArray(v)) r.set({ [field]: v.map(Number) });
    }
  }
}

/** Reads properties back: those whose fields the file has. of: whom a pointer leads to */
export function getProps(recs: Rec[], table: Places, id: (r: Rec, field: string) => ID | null = () => null): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [name, p] of table) {
    const rec = recs[p.of];
    const [r, field] = rec?.walk(p.path) ?? [];
    if (!r || !field || !r.has(field)) continue;
    const of = Object.entries(fieldsOf(p.values));
    const choice = (n: number) => of.find(([, x]) => x === n)?.[0];
    switch (p.how) {
      case 'id':
        out.set(name, id(r, field));
        break;
      case 'text':
        out.set(name, r.line(field));
        break;
      case 'some':
        out.set(name, r.nums(field).slice(0, r.num(String(p.values))));
        break;
      case 'at':
        out.set(name, r.num(field, Number(p.values)));
        break;
      case 'enum at':
        // A number for one of a list, such as a UV map
        out.set(name, choice(r.num(field, p.bits)) ?? r.num(field, p.bits));
        break;
      case 'enum':
        out.set(name, choice(r.num(field)));
        break;
      case 'masked':
        out.set(name, choice(r.num(field) & p.bits));
        break;
      case 'flags':
        out.set(name, of.filter(([, x]) => r.num(field) & Number(x)).map(([k]) => k).sort());
        break;
      case 'each':
        out.set(name, r.nums(field).map((x) => Boolean(x & Number(p.values)) !== Boolean(p.bits)));
        break;
      case 'bits': {
        const on = (bit: number) => Boolean(r.num(field) & bit) !== Boolean(p.bits & bit);
        out.set(name, Array.isArray(p.values) ? p.values.map((b) => on(Number(b))) : on(Number(p.values)));
        break;
      }
      case undefined:
      default: {
        const f = r.struct.fields.get(field);
        out.set(name, f?.type === 'char' && f.count > 1 ? r.text(field) : f && f.count > 1 ? r.nums(field) : r.num(field));
      }
    }
  }
  return out;
}
