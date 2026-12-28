// Rename Attribute: a name, or the start of names, put in place of another
import { unsupported } from '../../scene';
import { fits, KNOWN } from '../known';
import type { NodeCall, NodeFn } from '../node';
import { attrsOf, readAttr, writeAttr, type Comp } from '../set';
import { changed, everywhere } from './util';

/** What a mesh is made of, which Blender keeps under these names and lets the node take away */
const MADE_OF = ['.edge_verts', '.corner_vert', '.corner_edge'];

/** Whether a part has an attribute. A mesh here always has a material index and sharp faces and edges: Blender has them
 * only once they were set, so all zeros count as none */
const has = (comp: Comp, name: string): boolean => attrsOf(comp).has(name) || name === 'position' || (readAttr(comp, name)?.a.some(Boolean) ?? false);

function removed(comp: Comp, name: string): void {
  attrsOf(comp).delete(name);
  if (comp.k === 'MESH') {
    const { me } = comp.mesh;
    if (name === 'material_index') me.materialIndex = new Int32Array(me.faceCount);
    if (name === 'sharp_face') me.sharpFace = new Uint8Array(me.faceCount);
    if (name === 'sharp_edge') me.sharpEdge = new Uint8Array(me.edges.length / 2);
  }
  // Curves of no type are Catmull-Rom ones
  if (comp.k === 'CURVE' && name === 'curve_type') writeAttr(comp, name, { t: 'INT', domain: 'CURVE', a: new Int32Array(comp.curves.curveCount), as: 'INT8' });
}

function moved(comp: Comp, from: string, to: string, over: boolean): void {
  const attr = has(comp, from) ? readAttr(comp, from) : undefined;
  if (!attr || from === to || from === 'position' || !to || (!over && has(comp, to))) return;
  if (!fits(comp.k, to, attr, attr.domain)) return;
  removed(comp, from);
  if (to !== 'position' || comp.k === 'MESH') attrsOf(comp).delete(to);
  writeAttr(comp, to, attr);
}

function renamed(c: NodeCall, comp: Comp): void {
  const [old, now, over, mode] = [c.text('Old'), c.text('New'), c.bool('Overwrite'), c.text('Mode')];
  if (!old || !mode) return;
  const whole = mode !== 'Prefix';
  if (comp.k === 'MESH' && MADE_OF.some((name) => (whole ? name === old : name.startsWith(old)))) throw unsupported(`The geometry node "${c.node.name}" with the name "${old}", which a mesh is made of`, 'Give the name of another attribute.');
  if (whole) return moved(comp, old, now, over);
  const names = new Set([...attrsOf(comp).keys(), ...Object.keys(KNOWN[comp.k])]);
  for (const name of names) if (name.startsWith(old)) moved(comp, name, now + name.slice(old.length), over);
}

export const RENAME_NODES: Record<string, NodeFn> = {
  // The attributes of instances themselves keep their names, as in Blender
  GeometryNodeRenameAttribute: (c) => ({ Geometry: () => everywhere(c, c.geo('Geometry'), (g) => changed(g, (comp) => renamed(c, comp))) })
};
