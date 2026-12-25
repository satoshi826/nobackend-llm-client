// The parts of a glTF file by the names its objects go by, from its JSON alone: a part of a model is pointed at and told
// to a model so, without reading the whole file (merge.ts namesOf gives a scene's objects the same names)
import { fieldsOf, finiteOf, listOf, stringOf } from '../parse';

/** A thing's name among those beside it: the second of a name is told apart by its number */
export const numbered = (name: string, n: number) => (n === 1 ? name : `${name}#${n}`);

/** Something of a model there is to see: a mesh or a bone that moves one, or what holds such */
export interface ModelPart {
  /** Its node's index in the file */
  node: number;
  /** Its names from the top, as "Table/Vase" */
  path: string;
  /** How many parts hold it */
  depth: number;
}

/** The parts of a file's main scene, each before those it holds */
export function partsOf(json: { nodes?: unknown; meshes?: unknown; skins?: unknown; scenes?: unknown; scene?: unknown }): ModelPart[] {
  const nodes = listOf(json.nodes).map(fieldsOf);
  const meshes = listOf(json.meshes).map(fieldsOf);
  const bones = new Set(listOf(json.skins).flatMap((s) => listOf(fieldsOf(s).joints)));
  const top = listOf(fieldsOf(listOf(json.scenes)[finiteOf(json.scene) ?? 0]).nodes);
  const taken = new Set<number>();
  const under = (ids: readonly unknown[], above: string, depth: number): ModelPart[] => {
    const seen = new Map<string, number>();
    return ids.flatMap((id) => {
      const node = finiteOf(id);
      const x = node === undefined ? undefined : nodes[node];
      // A broken file may hold a node in itself
      if (node === undefined || !x || taken.has(node)) return [];
      taken.add(node);
      const mesh = finiteOf(x.mesh);
      const name = stringOf(x.name) || stringOf(meshes[mesh ?? -1]?.name) || `Object ${node + 1}`;
      const n = (seen.get(name) ?? 0) + 1;
      seen.set(name, n);
      const path = `${above}${numbered(name, n)}`;
      const held = under(listOf(x.children), `${path}/`, depth + 1);
      return mesh !== undefined || bones.has(node) || held.length ? [{ node, path, depth }, ...held] : [];
    });
  };
  return under(top, '', 0);
}
