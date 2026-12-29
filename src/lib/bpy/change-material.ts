// What another tool changed in a glTF's material, put into the material it was made of, whose nodes stay: a value it can
// set is set, and what nodes work out is multiplied by as much as its factor in the glTF changed
import { constant, factor, linkTo, multiplied, shadersOf } from './gltf-material';
import { obj, type GltfFile, type Json } from './gltfread';
import { give, groupInput, materialAlone, OUTPUT_GROUP, READ, Tree } from './import-material';
import { at, f32 } from './math';
import { NodeGroup, type Blend, type Material, type ShaderNode } from './scene';

/** Inputs that glTF has as one value: when one is changed, each gets what the glTF makes of them */
const TOGETHER = [['Emission Color', 'Emission Strength'], ['Sheen Weight', 'Sheen Tint']];

const isGroup = (n: ShaderNode): boolean => {
  const tree = n.props.get('node_tree');
  return tree instanceof NodeGroup && tree.name === OUTPUT_GROUP;
};
const surfaceOf = (m: Material): ShaderNode | undefined => {
  const { bsdf, emission } = shadersOf(m);
  return bsdf ?? emission;
};
const solidOf = (m: Material): ShaderNode | undefined => {
  const from = m.output && linkTo(m, m.output, 'Volume')?.from;
  return from?.idname === 'ShaderNodeVolumeAbsorption' ? from : undefined;
};
/** What a node's inputs come to, by their ids: their own values, or what multiplies the textures that feed them */
function valuesOf(m: Material, node: ShaderNode | undefined): Map<string, number[]> {
  return new Map((node?.kind.inputs ?? []).flatMap(({ id, t }): [string, number[]][] => (node && (t === 'VALUE' || t === 'RGBA') ? [[id, constant(m, node, id) ?? factor(m, node, id) ?? [1, 1, 1, 1]]] : [])));
}
const alike = (a: number[], b: number[] = []): boolean => a.every((x, i) => f32(x) === f32(at(b, i)));

/** The names of what it has no place for */
export function changeMaterial(blend: Blend, file: GltfFile, m: Material, was: Json, now: Json): string[] {
  const [old, fresh] = [materialAlone(file, was), materialAlone(file, now)];
  const lacking: string[] = [];
  if (old.useBackfaceCulling !== fresh.useBackfaceCulling) m.useBackfaceCulling = fresh.useBackfaceCulling;
  if (old.surfaceRenderMethod !== fresh.surfaceRenderMethod) m.surfaceRenderMethod = fresh.surfaceRenderMethod;
  for (const [k, v] of fresh.props) if (JSON.stringify(old.props.get(k)) !== JSON.stringify(v)) m.props.set(k, v);
  const [extOld, extNow] = [obj(was.extensions), obj(now.extensions)];
  for (const k of new Set([...Object.keys(extOld), ...Object.keys(extNow)])) if (!READ.has(k) && JSON.stringify(extOld[k]) !== JSON.stringify(extNow[k])) lacking.push(k.replace(/^KHR_materials_/, '').replaceAll('_', ' '));

  const [surface, before, after] = [surfaceOf(m), surfaceOf(old), surfaceOf(fresh)];
  if (!after || before?.idname !== after.idname) return [...lacking, 'unlit'];
  if (surface?.idname !== after.idname || !m.nodes.includes(surface)) {
    const [a, b] = [valuesOf(old, before), valuesOf(fresh, after)];
    return [...lacking, ...[...b].flatMap(([id, v]) => (alike(v, a.get(id)) ? [] : [id]))];
  }
  const tree = new Tree(m);
  const change = (node: ShaderNode, id: string, from: number[], to: number[]): void => {
    if (!multiplyBy(tree, node, id, from, to)) lacking.push(id);
  };
  const [a, b] = [valuesOf(old, before), valuesOf(fresh, after)];
  const changed = new Set([...b].flatMap(([id, v]) => (alike(v, a.get(id)) ? [] : [id])));
  for (const all of TOGETHER) if (all.some((id) => changed.has(id)) && all.every((id) => !linkTo(m, surface, id))) for (const id of all) changed.add(id);
  for (const id of changed) change(surface, id, a.get(id) ?? [], b.get(id) ?? []);

  const [groupOld, groupNow] = [old, fresh].map((x) => x.nodes.find(isGroup));
  const [had, has] = [valuesOf(old, groupOld), valuesOf(fresh, groupNow)];
  for (const { id, n } of groupNow?.kind.inputs ?? []) {
    const [x = [0], y = [0]] = [had.get(id), has.get(id)];
    if (alike(y, x)) continue;
    const to = groupInput(blend, tree, n);
    change(to.node, to.id, x, y);
  }

  const [solidOld, solidNow] = [solidOf(old), solidOf(fresh)];
  if (solidNow && m.output) {
    const [x, y] = [valuesOf(old, solidOld), valuesOf(fresh, solidNow)];
    const others = [...y].filter(([id, v]) => !alike(v, x.get(id)));
    let mine = solidOf(m);
    if (others.length && !mine && !linkTo(m, m.output, 'Volume')) {
      mine = tree.node('ShaderNodeVolumeAbsorption');
      tree.link({ node: mine, id: 'Volume' }, { node: m.output, id: 'Volume' });
    }
    if (mine) for (const [id, v] of others) change(mine, id, x.get(id) ?? [], v);
    else if (others.length) lacking.push('Volume');
  }
  return lacking;
}

/** An input made what it was times to / from, or `to` where nothing feeds it; whether that could be done */
function multiplyBy(tree: Tree, node: ShaderNode, id: string, from: number[], to: number[]): boolean {
  const { m } = tree;
  const put = (x: ShaderNode, socket: string, v: number[]): void => void give({ node: x, id: socket }, typeof x.inputs.get(socket) === 'number' ? at(v, 0) : v);
  const link = linkTo(m, node, id);
  if (!link) {
    put(node, id, to);
    return true;
  }
  // From 0 there is no way back by multiplying
  const stuck = to.some((x, i) => at(from, i) === 0 && x !== 0);
  const share = to.map((x, i) => (at(from, i) === 0 ? 1 : x / at(from, i)));
  const free = m.links.filter((l) => l.from === link.from).length === 1 ? multiplied(link.from)?.find((s) => !linkTo(m, link.from, s)) : undefined;
  if (free) {
    const own = [link.from.inputs.get(free)].flat().map(Number);
    put(link.from, free, own.map((x, i) => (at(from, i) === 0 && x === 0 ? at(to, i) : x * at(share, i))));
    return true;
  }
  if (stuck) {
    if (!constant(m, node, id)) return false;
    m.links = m.links.filter((l) => l !== link);
    put(node, id, to);
    return true;
  }
  m.links = m.links.filter((l) => l !== link);
  const [a, b] = tree.multiply({ node, id }, 'Factor');
  a.node.location = [at(node.location, 0) - 200, at(node.location, 1)];
  tree.link({ node: link.from, id: link.fromSocket }, a);
  put(b.node, b.id, share);
  return true;
}
