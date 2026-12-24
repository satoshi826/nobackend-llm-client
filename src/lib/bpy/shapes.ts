// Shape keys: other places for a mesh's vertices, each mixed in as much as its value says. The first is the one the
// others are told from
import { at, f32 } from './math';
import type { MeshData } from './mesh';
import { cut, numbered, type Blend, type Mesh } from './scene';

export interface ShapeKey {
  /** Its own in the mesh for good: what refers to it goes on doing so when it is renamed or another is removed */
  id: number;
  name: string;
  /** x, y, z per vertex */
  co: number[];
  value: number;
  sliderMin: number;
  sliderMax: number;
  mute: boolean;
  lockShape: boolean;
  /** The vertex group that says how much each vertex takes of it; '' for all in full */
  vertexGroup: string;
  /** The id of the key it is told from */
  relative: number;
}

/** Adds a key where the vertices are: at the first key, or as the keys are mixed now */
export function addShape(blend: Blend, mesh: Mesh, called: string, fromMix: boolean): ShapeKey {
  const me = mesh.data;
  const [first] = me.shapes;
  if (!first) {
    blend.nameKeys(mesh);
    mesh.animation = null;
  }
  const name = numbered(cut(called, 63), (n) => me.shapes.some((k) => k.name === n));
  const id = Math.max(0, ...me.shapes.map((k) => k.id)) + 1;
  const co = !first ? me.co.slice() : fromMix ? mixed(me) : first.co.slice();
  const key: ShapeKey = { id, name, co, value: 1, sliderMin: 0, sliderMax: 1, mute: false, lockShape: false, vertexGroup: '', relative: first?.id ?? id };
  me.shapes.push(key);
  return key;
}

/** Takes a key away: the mesh stands at its first key, which the others are told from when theirs is gone */
export function removeShape(me: MeshData, key: ShapeKey): void {
  me.shapes = me.shapes.filter((k) => k !== key);
  const [first] = me.shapes;
  if (!first) return;
  me.co = first.co.slice();
  for (const k of me.shapes) if (k.relative === key.id) k.relative = first.id;
}

const asSet = (k: ShapeKey): number => (k.mute ? 0 : k.value);

/** Where the vertices are with as much of each key as asked, or as the keys are set */
function mixed(me: MeshData, amount = asSet): number[] {
  const [first, ...rest] = me.shapes;
  const co = (first?.co ?? me.co).slice();
  for (const k of rest) {
    const value = amount(k);
    const from = me.shapes.find((x) => x.id === k.relative)?.co ?? co;
    const group = me.groups.find((g) => g.name === k.vertexGroup);
    if (value && from !== k.co) for (let i = 0; i < co.length; i++) {
      const w = group ? Math.max(0, at(group.w, Math.floor(i / 3))) : 1;
      co[i] = f32(at(co, i) + w * value * (at(k.co, i) - at(from, i)));
    }
  }
  return co;
}

/** The mesh as its keys shape it, with none of its own */
export function shaped(me: MeshData, amount = asSet): MeshData {
  const out = me.copy();
  if (me.shapes.length) out.co = mixed(me, amount);
  out.shapes = [];
  return out;
}

/** The mesh with its vertices at one of its keys, to edit that */
export function openedAt(me: MeshData, key: ShapeKey | undefined): MeshData {
  return key ? Object.assign(me.copy(), { co: key.co.slice() }) : me;
}

/**
 * Gives an edited mesh the keys of the one it came from. The edited places are those of the key it was opened at, the
 * first when none was, and the keys told from that one move along; out has the others' places as the edit left them
 */
export function settleShapes(out: MeshData, keys: ShapeKey[], opened = keys[0]?.name): void {
  const [first] = keys;
  const active = keys.find((k) => k.name === opened) ?? first;
  const left = (k: ShapeKey): number[] | undefined => out.shapes.find((x) => x.name === k.name)?.co;
  const from = active && left(active);
  const follows = (k: ShapeKey, over = keys.length): boolean => {
    const next = keys.find((x) => x.id === k.relative);
    return !!next && next !== k && over > 0 && (next === active || follows(next, over - 1));
  };
  const shapes = keys.map((k) => {
    const co = left(k);
    if (k === active || !co) return { ...k, co: out.co.slice() };
    return { ...k, co: from && follows(k) ? co.map((x, i) => f32(x + (at(out.co, i) - at(from, i)))) : co };
  });
  out.shapes = shapes;
  if (active !== first && shapes[0]) out.co = shapes[0].co.slice();
}
