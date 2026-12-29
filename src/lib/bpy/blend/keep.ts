// Saving over a file Blender made without losing what bpy has no place for: geometry nodes, simulations, sculpted
// detail, the windows. The file is written by our writer twice, as it was read and as it is now; only where these two
// differ is the file's own data changed, and the rest stays in the bytes Blender wrote
import { Image, type Blend } from './core';
import { readBlend, type Block } from './file';
import { readBlendFile } from './read';
import { Rec, Records } from './rec';
import type { Field, Sdna, Struct } from './sdna';
import { takenIn, writeBlendFile, type Written } from './write';
import type { Known } from './writer';

/** Arrays of which the file may have more than bpy knows: what tells their elements apart, and the fields that count them */
const OPEN_ARRAYS: Record<string, { key: string; counts: string[] } | undefined> = {
  'AttributeStorage.dna_attributes': { key: 'name', counts: ['dna_attributes_num'] },
  'CustomData.layers': { key: 'type', counts: ['totlayer', 'maxlayer'] }
};
/** Data whose length is said beside it: Blender may have made the same thing longer than we do */
const LENGTHS: Record<string, string | undefined> = { 'PackedFile.data': 'size' };
/** What the members of a list are told apart by, the first of these they have */
const NAMES = ['name', 'identifier'];
const LEADS = ['ob', 'object', 'collection', 'tosock'];
/** What the node editor has open, one tree in the other: gone with the tree */
const OPEN_TREE = 'bNodeTreePath';
/** A member of a list, but also what the list of an ID's properties hangs on */
const PROPERTY = 'IDProperty';
const MESH_COUNTS = ['totvert', 'totedge', 'totpoly', 'totloop'];

/**
 * A blend read from a file, as that file with what has changed since. known: the address each ID had in it. What bpy
 * does not know of a mesh goes when the mesh has more or fewer elements than it had: it is one value for each
 */
export function saveOver(bytes: Uint8Array, blend: Blend, known: Known): Written {
  const file = readBlend(bytes.slice());
  const was = readBlendFile(bytes);
  const before = writeBlendFile(was.blend, { ...was.known, taken: known.taken, staying: new Set(was.known.ids.values()) }).file;
  const now = writeBlendFile(blend, { ...known, staying: usedElsewhere(file, before, was.known.ids) });
  const merge = new Merge(file, before, now.file);
  // One left out may be used again, and comes back to its address
  const taken = new Set([...takenIn(merge.blocks), ...now.known.ids.values(), ...now.known.keys.values()]);
  return { file: { ...file, blocks: merge.blocks }, known: { ...now.known, taken }, left: [...now.left, ...merge.lacks] };
}

type Data = { blocks: Block[]; sdna: Sdna };
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const addressesIn = (b: Block | undefined): BigUint64Array => new BigUint64Array(b?.data.slice().buffer ?? new ArrayBuffer(0));
/** Each ID with the data after it */
function groups(blocks: Block[]): { head: Block; all: Block[] }[] {
  const out: { head: Block; all: Block[] }[] = [];
  for (const b of blocks) {
    if (b.code === 'DATA') out.at(-1)?.all.push(b);
    else out.push({ head: b, all: [b] });
  }
  return out;
}
/** Where the pointers in a struct are */
function* pointers(dna: Sdna, struct: Struct, at = 0): Generator<[Field, number]> {
  for (const f of struct.fields.values()) {
    const inner = f.pointer ? undefined : dna.byName.get(f.type);
    for (let i = 0; i < f.count; i++) {
      if (f.pointer) yield [f, at + f.offset + i * f.size];
      else if (inner) yield* pointers(dna, inner, at + f.offset + i * f.size);
    }
  }
}
function eachPointer(dna: Sdna, blocks: Iterable<Block>, see: (view: DataView, at: number, f: Field) => void): void {
  for (const b of blocks) {
    const struct = dna.structs[b.struct];
    if (!struct?.size) continue;
    const view = new DataView(b.data.buffer, b.data.byteOffset, b.data.byteLength);
    const all = [...pointers(dna, struct)];
    for (let i = 0; i < b.count; i++) for (const [f, at] of all) see(view, i * struct.size + at, f);
  }
}

/** The window, whose editors are no users of what they show, but for an image; and the lists of a view layer, which are none either */
const WINDOW = new Set(['WM', 'SN', 'WS']);
const LISTS = new Set(['Base', 'LayerCollection']);
/** How often each address is pointed at, but for those lists */
function pointedAt(sdna: Sdna, blocks: Block[]): Map<bigint, number> {
  const at = new Map(blocks.map((b) => [b.address, b]));
  const times = new Map<bigint, number>();
  const see = (address: bigint) => times.set(address, (times.get(address) ?? 0) + 1);
  eachPointer(sdna, blocks.filter((b) => !LISTS.has(sdna.structs[b.struct]?.name ?? '')), (view, i, f) => {
    const address = view.getBigUint64(i, true);
    see(address);
    const to = f.pointer > 1 ? at.get(address) : undefined;
    if (to) addressesIn(to).forEach(see);
  });
  return times;
}
/** The IDs of a file that something bpy does not know uses (a brush, a particle system): more leads to them than our writer makes of it */
function usedElsewhere(file: Data, before: Data, ids: Known['ids']): Set<bigint> {
  const part = (ofWindow: boolean) => pointedAt(file.sdna, groups(file.blocks).flatMap((g) => (WINDOW.has(g.head.code) === ofWindow ? g.all : [])));
  const [window, rest] = [part(true), part(false)];
  const ours = pointedAt(before.sdna, before.blocks);
  return new Set([...ids].flatMap(([id, at]) => ((rest.get(at) ?? 0) > (ours.get(at) ?? 0) || (id instanceof Image && window.has(at)) ? [at] : [])));
}

class Merge {
  blocks: Block[];
  /** What the file has no struct for, being of an earlier Blender: it is left out */
  readonly lacks = new Set<string>();
  private readonly dna: Sdna;
  private readonly ourDna: Sdna;
  private readonly ours: Map<bigint, Block>;
  /** The addresses in the file of what our writer gave others, as it was and as it is */
  private readonly was = new Map<bigint, bigint>();
  private readonly now = new Map<bigint, bigint>();
  /** Data of ours that goes into the ID at hand, as the file has its structs; arrays: those that hold addresses */
  private added = new Map<bigint, Block>();
  private readonly arrays = new Set<Block>();
  /** Pointers to members of lists, which lead to the same member wherever it is now */
  private leading: { o: Rec; b: Rec; a: Rec; name: string }[] = [];
  /** The mesh at hand has other numbers of elements now */
  private resized = false;

  constructor(file: Data, before: Data, after: Data) {
    this.dna = file.sdna;
    this.ourDna = after.sdna;
    this.ours = new Map(after.blocks.map((b) => [b.address, b]));
    const [old, prior, next] = [new Records(file), new Records(before), new Records(after)];
    // GLOB leads to data of a scene
    const inOrder = groups(file.blocks).map((g, i) => ({ ...g, i })).sort((a, b) => Number(a.head.code === 'GLOB') - Number(b.head.code === 'GLOB'));
    const out: Block[][] = [];
    for (const { head, all, i } of inOrder) {
      const [o, b, a] = [old, prior, next].map((r) => r.of(head.code, head.address));
      if (!b || !o) out[i] = all;
      else if (a) out[i] = this.merged(all, o, b, a);
    }
    const there = new Set(groups(before.blocks).map((g) => g.head.address));
    const fresh: Block[][] = [];
    for (const { head } of groups(after.blocks)) {
      if (head.code === 'GLOB' || there.has(head.address)) continue;
      this.take(head.address);
      fresh.push([...this.added.values()]);
      this.added = new Map();
    }
    // All that comes after a library is taken for a part of it
    const library = inOrder.find((g) => g.head.code === 'LI')?.i ?? inOrder.length;
    this.blocks = out.slice(0, library).concat(fresh, out.slice(library)).flat();
    this.settle(file.blocks);
  }

  private merged(all: Block[], o: Rec, b: Rec, a: Rec): Block[] {
    const reached = this.reachable(all);
    this.resized = MESH_COUNTS.some((c) => a.has(c) && a.num(c) !== b.num(c));
    this.pair(o, b, a);
    for (const { o: from, b: x, a: y, name } of this.leading.splice(0)) {
      const to = this.now.get(y.pointer(name)) ?? y.pointer(name);
      if ((this.was.get(x.pointer(name)) ?? x.pointer(name)) !== to) from.setPointer(name, to);
    }
    const now = [...all, ...this.added.values()];
    this.added = new Map();
    this.turn(now);
    const still = this.reachable(now);
    return now.filter((x) => still.has(x) || (reached.size < all.length && all.includes(x) && !reached.has(x)));
  }
  /** Has pointers to data of ours that is in the file already lead there */
  private turn(blocks: Block[]): void {
    const to = (view: DataView, at: number) => {
      const old = this.now.get(view.getBigUint64(at, true));
      if (old !== undefined) view.setBigUint64(at, old, true);
    };
    eachPointer(this.dna, blocks, to);
    for (const b of blocks) if (this.arrays.has(b)) for (let i = 0; i < b.data.length; i += 8) to(new DataView(b.data.buffer, b.data.byteOffset), i);
  }
  /** What was deleted is no longer pointed at, and what only stood for it in a list is out of that list */
  private settle(file: Block[]): void {
    const there = new Set(this.blocks.map((b) => b.address));
    const gone = new Set(file.map((b) => b.address).filter((x) => !there.has(x)));
    if (!gone.size) return;
    const out = new Set<Block>();
    for (const { all } of groups(this.blocks)) {
      for (const b of all) {
        const struct = this.dna.structs[b.struct];
        const lead = struct?.name === OPEN_TREE ? 'nodetree' : LEADS.find((n) => struct?.fields.get(n)?.pointer);
        if (!struct?.fields.has('next') || !lead || b.count !== 1) continue;
        const r = new Rec(this.dna, struct, b.data);
        if (!gone.has(r.pointer(lead))) continue;
        const instead: Record<string, bigint | undefined> = { next: r.pointer('next'), first: r.pointer('next'), prev: r.pointer('prev'), last: r.pointer('prev') };
        eachPointer(this.dna, all, (view, at, f) => view.getBigUint64(at, true) === b.address && view.setBigUint64(at, instead[f.name] ?? 0n, true));
        out.add(b);
      }
    }
    this.blocks = this.blocks.filter((b) => !out.has(b));
    eachPointer(this.dna, this.blocks, (view, at) => gone.has(view.getBigUint64(at, true)) && view.setBigUint64(at, 0n, true));
  }
  /** The blocks of an ID that it leads to, itself the first */
  private reachable(all: Block[]): Set<Block> {
    const at = new Map(all.map((b) => [b.address, b]));
    const seen = new Set(all.slice(0, 1));
    for (let next = [...seen]; next.length; ) {
      const found: Block[] = [];
      const go = (address: bigint): Block | undefined => {
        const b = at.get(address);
        if (!b || seen.has(b)) return b;
        seen.add(b);
        found.push(b);
        return b;
      };
      eachPointer(this.dna, next, (view, i, f) => {
        const to = go(view.getBigUint64(i, true));
        if (f.pointer > 1 && to) addressesIn(to).forEach(go);
      });
      next = found;
    }
    return seen;
  }

  /** Takes a block of ours into the file with all that hangs on it, as the file has its structs */
  private take(address: bigint, array = false): Block | undefined {
    const from = this.ours.get(address);
    const known = this.added.get(address);
    if (!from || known || this.now.has(address)) return known;
    const struct = this.ourDna.structs[from.struct];
    const n = this.dna.structs.findIndex((s) => s.name === struct?.name);
    const to = this.dna.structs[n];
    if (!struct || !to) {
      this.lacks.add(`${struct?.name}, which the Blender that saved the file does not have`);
      return undefined;
    }
    const block = { ...from, struct: n, data: from.struct ? new Uint8Array(to.size * from.count) : from.data.slice() };
    this.added.set(address, block);
    if (from.struct) for (let i = 0; i < from.count; i++) new Rec(this.dna, to, block.data, i * to.size).copy(new Rec(this.ourDna, struct, from.data, i * struct.size));
    eachPointer(this.ourDna, [from], (view, at, f) => {
      const p = view.getBigUint64(at, true);
      if (this.ours.get(p)?.code === 'DATA') this.take(p, f.pointer > 1);
    });
    if (array) {
      this.arrays.add(block);
      for (const p of addressesIn(from)) if (this.ours.get(p)?.code === 'DATA') this.take(p);
    }
    return block;
  }

  /** o: a struct of the file; b and a: what our writer made of it as it was read, and as it is now */
  private pair(o: Rec, b: Rec, a: Rec): void {
    if (o.home && a.home) this.now.set(a.home, o.home);
    if (o.home && b.home) this.was.set(b.home, o.home);
    // What a struct leads to comes first: members of its lists may be told by it, as a layer of a scene by the collection it shows
    for (const f of [...a.struct.fields.values()].sort((x, y) => Number(!x.pointer) - Number(!y.pointer))) {
      const { name } = f;
      if (!o.has(name) || name === 'next' || name === 'prev') continue;
      if (f.pointer) this.pairPointer(o, b, a, f);
      else if (f.type === 'ListBase') this.pairList(o, b, a, name);
      else if (this.ourDna.byName.has(f.type)) for (let i = 0; i < f.count; i++) this.pair(o.inner(name, i), b.inner(name, i), a.inner(name, i));
      // Of properties the file has some that bpy does not know
      else if (name === 'len' && o.struct.name === PROPERTY) o.set({ len: o.num(name) + a.num(name) - b.num(name) });
      else if (!sameBytes(b.bytes(name), a.bytes(name))) {
        // Of a flag, only the bits that changed: bpy does not know them all
        if (name.endsWith('flag') && f.count === 1 && !this.ourDna.byName.has(f.type)) o.set({ [name]: o.num(name) ^ a.num(name) ^ b.num(name) });
        else o.copy(a, name);
      }
    }
  }
  private pairPointer(o: Rec, b: Rec, a: Rec, f: Field): void {
    const { name } = f;
    const [pb, pa] = [b.pointer(name), a.pointer(name)];
    const [bb, ba] = [b.block(pb), a.block(pa)];
    // Data of its own that was met already. An ID may have been too, and is led to all the same
    if (f.count > 1 || (this.now.has(pa) && (ba || bb))) return;
    const [os, bs, as] = [o, b, a].map((r) => (f.pointer > 1 ? r.each(name) : r.many(name)));
    if (!os || !bs || !as) return;
    const open = OPEN_ARRAYS[`${a.struct.name}.${name}`];
    if (open) this.pairOpen(o, b, a, name, open);
    // An ID, or a member of a list: not its own
    else if ((!ba && !bb) || (f.pointer === 1 && [...as, ...bs].some((r) => r.has('next') && r.struct.name !== PROPERTY))) this.leading.push({ o, b, a, name });
    else if (ba && as.length && os.length === as.length && bs.length === as.length && os[0]?.struct.name === as[0]?.struct.name) {
      this.now.set(pa, o.pointer(name));
      as.forEach((r, i) => {
        const [x, y] = [os[i], bs[i]];
        if (x && y) this.pair(x, y, r);
      });
    } else if (!ba || !bb || (as.length || bs.length ? as.length !== bs.length || as.some((r, i) => !this.same(bs[i], r)) : !sameBytes(bb.data, ba.data))) {
      this.point(o, name, pa, f.pointer > 1);
      const length = LENGTHS[`${a.struct.name}.${name}`];
      if (length) o.copy(a, length);
    }
  }
  private point(o: Rec, name: string, address: bigint, array = false): void {
    this.take(address, array);
    // An address of nothing in the file leads nowhere
    o.setPointer(name, this.added.has(address) || !this.ours.has(address) || this.now.has(address) ? address : 0n);
  }

  /** What bpy does not know stays before what it does, unless it is one value for each element of a mesh that has others now */
  private pairOpen(o: Rec, b: Rec, a: Rec, name: string, { key, counts }: { key: string; counts: string[] }): void {
    const [os, bs, as] = [o.many(name), b.many(name), a.many(name)];
    const id = (r: Rec) => (r.struct.fields.get(key)?.pointer ? r.line(key) : String(r.num(key)));
    if (!this.resized && as.length === bs.length && as.every((r, i) => id(r) === id(bs[i] ?? r))) {
      as.forEach((r, i) => {
        const [x, y] = [os.find((k) => id(k) === id(r)), bs[i]];
        if (x && y) this.pair(x, y, r);
      });
      return;
    }
    const known = new Set([...bs, ...as].map(id));
    const kept = this.resized ? [] : os.filter((r) => !known.has(id(r)));
    const [address, all] = [a.pointer(name), kept.length + as.length];
    const mine = this.take(address);
    if (mine && kept.length) {
      const data = new Uint8Array((mine.data.length / as.length) * all);
      kept.forEach((r, i) => data.set(r.whole(), i * r.struct.size));
      data.set(mine.data, data.length - mine.data.length);
      this.added.set(address, { ...mine, count: all, data });
    } else if (!mine && (kept.length || (address && !this.now.has(address)))) return;
    o.setPointer(name, address);
    for (const c of counts) o.set({ [c]: all });
  }

  private pairList(o: Rec, b: Rec, a: Rec, name: string): void {
    const [os, bs, as] = [o.list(name), b.list(name), a.list(name)];
    const [ko, kb, ka] = [this.keys(os), this.keys(bs, this.was), this.keys(as, this.now)];
    const members = as.flatMap((r, i): Rec[] => {
      const [x, y] = [os[ko.indexOf(ka[i] ?? '')], bs[kb.indexOf(ka[i] ?? '')]];
      if (x && y && x.struct.name === r.struct.name) {
        this.pair(x, y, r);
        return [x];
      }
      // The file had none, and that has not changed
      if (y && this.same(y, r)) return [];
      const block = this.take(r.home);
      const struct = block && this.dna.structs[block.struct];
      if (!struct) return [];
      return [new Rec(this.dna, struct, block.data, 0, undefined, r.home)];
    });
    // What was taken out, for what still leads to a part of it: a link to a socket of a node
    bs.forEach((y, i) => {
      const x = ka.includes(kb[i] ?? '') ? undefined : os[ko.indexOf(kb[i] ?? '')];
      if (x) this.remember(x, y);
    });
    // In the order the file has, which may be another than ours
    if (ka.join() === kb.join() && members.every((r) => os.includes(r))) return;
    // What bpy did not take stays behind what it stood behind
    os.forEach((r, i) => {
      if (kb.includes(ko[i] ?? '') || members.includes(r)) return;
      const behind = os[i - 1];
      members.splice(behind ? members.indexOf(behind) + 1 || members.length : 0, 0, r);
    });
    members.forEach((r, i) => r.link().set({ next: members[i + 1]?.home ?? 0n, prev: members[i - 1]?.home ?? 0n }));
    o.inner(name).set({ first: members[0]?.home ?? 0n, last: members.at(-1)?.home ?? 0n });
  }
  private remember(o: Rec, b: Rec): void {
    if (o.home && b.home) this.was.set(b.home, o.home);
    for (const { name, type, pointer } of b.struct.fields.values()) {
      if (pointer || type !== 'ListBase' || !o.has(name)) continue;
      const [os, bs] = [o.list(name), b.list(name)];
      const [ko, kb] = [this.keys(os), this.keys(bs, this.was)];
      bs.forEach((y, i) => {
        const x = os[ko.indexOf(kb[i] ?? '')];
        if (x) this.remember(x, y);
      });
    }
  }
  /** What tells the members of a list apart, as the file has it: the same for the same member in all three */
  private keys(members: Rec[], turned = new Map<bigint, bigint>()): string[] {
    const seen = new Map<string, number>();
    return members.map((r) => {
      const head = r.link();
      const name = NAMES.find((n) => head.has(n));
      const lead = LEADS.find((n) => head.has(n));
      const to = (n: string) => String(turned.get(head.pointer(n)) ?? head.pointer(n));
      // A socket may have links from several others
      const key = lead ? (head.has('fromsock') ? `${to('fromsock')} ` : '') + to(lead) : name ? (head.struct.fields.get(name)?.pointer ? head.line(name) : head.text(name)) : '';
      seen.set(key, (seen.get(key) ?? 0) + 1);
      return `${key} ${seen.get(key)}`;
    });
  }

  /** Whether two structs of ours are the same with all that hangs on them */
  private same(b: Rec | undefined, a: Rec, seen = new Set<string>()): boolean {
    if (!b) return false;
    const both = `${b.home} ${a.home}`;
    if (a.home && seen.has(both)) return true;
    seen.add(both);
    const all = (x: Rec[], y: Rec[]) => x.length === y.length && y.every((r, i) => this.same(x[i], r, seen));
    return [...a.struct.fields.values()].every((f) => {
      const { name } = f;
      if (name === 'next' || name === 'prev') return true;
      if (f.pointer) {
        const [bb, ba] = [b.block(b.pointer(name)), a.block(a.pointer(name))];
        if (!bb || !ba) return !bb && !ba && (this.was.get(b.pointer(name)) ?? b.pointer(name)) === (this.now.get(a.pointer(name)) ?? a.pointer(name));
        return f.pointer > 1 && a.each(name).length ? all(b.each(name), a.each(name)) : ba.struct ? all(b.many(name), a.many(name)) : sameBytes(bb.data, ba.data);
      }
      if (f.type === 'ListBase') return all(b.list(name), a.list(name));
      if (this.ourDna.byName.has(f.type)) return Array.from({ length: f.count }, (_, i) => this.same(b.inner(name, i), a.inner(name, i), seen)).every(Boolean);
      return sameBytes(b.bytes(name), a.bytes(name));
    });
  }
}
