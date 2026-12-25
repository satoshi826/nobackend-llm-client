// Smooth by Angle: the one modifier of geometry nodes that bpy has, which shade_auto_smooth adds. Its group of nodes goes
// into the file with it: dna.py put it together, with the names that the sockets of Blender's own group have
import { isRecord, plain, type Modifier } from './core';
import { groupOf, readProps, stringOf, T } from './props';
import type { Fields, Rec } from './rec';
import { smooth } from './tables';
import type { BlendWriter } from './writer';

const NAME = 'Smooth by Angle';
const [MESH, ANGLE, IGNORE] = ['Input_0', 'Input_1', 'Socket_1'];
/** Of an input whose value is given, not read from an attribute */
const GIVEN = 1;

/** The settings are there twice: as Blender 5.3 keeps them, and as those before it do */
export function writeSmooth(w: BlendWriter, m: Modifier): Rec {
  const [val] = new Int32Array(new Float32Array([Number(m.settings.get('angle'))]).buffer);
  const values: [string, Fields][] = [[ANGLE, { type: T.float, data: { val } }], [IGNORE, { type: T.boolean }]];
  const text = (name: string): Fields => stringOf(w, name, '');
  const kind = (is: number): Fields => ({ type: T.int, name: 'type', data: { val: is } });
  const inputs = [groupOf(w, MESH, [kind(0)]), ...values.map(([name, v]) => groupOf(w, name, [{ ...v, name: 'value' }, kind(GIVEN), text('attribute_name')]))];
  const before = values.flatMap(([name, v]) => [{ ...v, name }, { type: T.boolean, name: `${name}_use_attribute` }, text(`${name}_attribute_name`)]);
  return w.fill(w.one('NodesModifierData'), smooth.modifier).set({
    node_group: w.of(smooth),
    modifier: { system_properties: w.data('IDProperty', groupOf(w, 'NodesModifierProperties', [groupOf(w, 'inputs', inputs), groupOf(w, 'outputs', []), groupOf(w, 'panels', [])])) },
    settings: { properties: w.data('IDProperty', groupOf(w, 'Nodes Modifier Settings', before)) }
  });
}

/** The group of nodes itself, at the address of `smooth` */
export const smoothGroup = (w: BlendWriter): Rec => w.copied(smooth.group).set({ id: { name: `NT${NAME}` } });

/** The kinds of nodes in Blender's group, whichever version made it */
const NODES = new Set([...smooth.nodes, 'NodeReroute', 'NodeFrame']);
/** An ID's name; of one of another file, only that is there */
export const nameOf = (id: Rec): string => (id.has('id') ? id.inner('id') : id).text('name').slice(2);
export const isSmoothGroup = (id: Rec): boolean => nameOf(id).replace(/\.\d{3}$/, '') === NAME && !(id.has('nodes') && id.list('nodes').some((n) => !NODES.has(n.text('idname'))));
/** The angle of a modifier of geometry nodes, if it is this one: what bpy makes of it is what Blender does */
export function readSmooth(m: Rec): number | undefined {
  const group = m.id('node_group');
  if (!group || !isSmoothGroup(group)) return undefined;
  const now = readProps(m.inner('modifier').to('system_properties')).get('inputs');
  const before = Object.fromEntries(readProps(m.inner('settings').to('properties')));
  const values = [ANGLE, IGNORE].map((name) => {
    const input = isRecord(now) ? now[name] : undefined;
    return isRecord(input) ? { v: input.value, given: input.type === GIVEN } : { v: before[name], given: !before[`${name}_use_attribute`] };
  });
  const [angle, ignore] = values.map(({ v }) => plain(v));
  return values.every((x) => x.given) && typeof angle === 'number' && !ignore ? angle : undefined;
}
