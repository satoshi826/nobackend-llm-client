// The modifier of geometry nodes, with what it gives its group's inputs. Smooth by Angle, which has no group in bpy, is in smooth.ts
import { attributesOf, ID, inputsOf, isRecord, isSocketValue, NodeGroup, plain, type GroupSocket, type Modifier, type SocketAttribute, type SocketValue } from './core';
import { menuOf, nameIn } from './menus';
import { groupOf, readProps, stringOf, T } from './props';
import type { Fields, Rec } from './rec';
import { modifierKind } from './tables';
import type { BlendWriter } from './writer';

/** Where an input takes its value from: nowhere for one that has none, itself, or an attribute of the mesh */
const FROM = { none: 0, value: 1, attribute: 2 };
/** The types of input that an attribute can fill */
const BY_ATTRIBUTE = new Set(['VALUE', 'INT', 'BOOLEAN', 'VECTOR', 'RGBA', 'ROTATION']);
const OF_ID = new Set(['OBJECT', 'COLLECTION', 'MATERIAL', 'IMAGE', 'FONT', 'SOUND']);

function valueOf(w: BlendWriter, g: NodeGroup, s: GroupSocket, v: SocketValue): Fields | undefined {
  switch (s.t) {
    case 'VALUE':
      return { type: T.float, data: { val: new Int32Array(Float32Array.of(Number(v)).buffer)[0] ?? 0 } };
    case 'INT':
      return { type: T.int, data: { val: Number(v) } };
    case 'BOOLEAN':
      return { type: T.boolean, data: { val: Number(v) } };
    case 'VECTOR':
    case 'RGBA':
    case 'ROTATION': {
      const all = Array.isArray(v) ? v : Array.from({ length: s.t === 'RGBA' ? 4 : 3 }, () => Number(v));
      return { type: T.array, subtype: T.float, len: all.length, totallen: all.length, data: { pointer: w.raw(Float32Array.from(all)) } };
    }
    case 'STRING':
      return stringOf(w, '', typeof v === 'string' ? v : '');
    case 'MENU':
      return { type: T.int, data: { val: typeof v === 'string' ? (menuOf(g, s.id)?.get(v) ?? 0) : Number(v) } };
    default:
      return OF_ID.has(s.t) ? { type: T.id, data: { pointer: v instanceof ID ? w.of(v) : 0n } } : undefined;
  }
}

/** The inputs are there twice: as Blender 5.3 keeps them, and as those before it do */
export function writeNodes(w: BlendWriter, m: Modifier): Rec {
  const g = m.settings.get('node_group');
  const rec = w.fill(w.one('NodesModifierData'), modifierKind(m.type)?.data ?? {});
  if (!(g instanceof NodeGroup)) return rec;
  const given = inputsOf(m.settings);
  const attributes = attributesOf(m.settings);
  const all = g.inputs.map((s) => ({ s, value: () => valueOf(w, g, s, given.get(s.id) ?? s.d ?? null), ...(attributes.get(s.id) ?? { name: '', on: false }) }));
  const inputs = all.map(({ s, value, name, on }) => {
    const v = value();
    return groupOf(w, s.id, [
      ...(v ? [{ ...v, name: 'value' }] : []),
      { type: T.int, name: 'type', data: { val: !v ? FROM.none : on ? FROM.attribute : FROM.value } },
      ...(BY_ATTRIBUTE.has(s.t) ? [stringOf(w, 'attribute_name', name)] : []),
      ...(s.t === 'BOOLEAN' ? [stringOf(w, 'layer_name', '')] : [])
    ]);
  });
  const stored = g.outputs.flatMap((s) => (BY_ATTRIBUTE.has(s.t) ? [{ id: s.id, name: attributes.get(s.id)?.name ?? '' }] : []));
  const before = all.flatMap(({ s, value, name, on }) => {
    const v = value();
    return [...(v ? [{ ...v, name: s.id }] : []), { type: T.int, name: `${s.id}_use_attribute`, data: { val: Number(on) } }, ...(BY_ATTRIBUTE.has(s.t) ? [stringOf(w, `${s.id}_attribute_name`, name)] : [])];
  });
  return rec.set({
    node_group: w.of(g),
    modifier: { system_properties: w.data('IDProperty', groupOf(w, 'NodesModifierProperties', [groupOf(w, 'inputs', inputs), groupOf(w, 'outputs', stored.map(({ id, name }) => groupOf(w, id, [stringOf(w, 'attribute_name', name)]))), groupOf(w, 'panels', [])])) },
    settings: { properties: w.data('IDProperty', groupOf(w, 'Nodes Modifier Settings', [...before, ...stored.map(({ id, name }) => stringOf(w, `${id}_attribute_name`, name))])) }
  });
}

/** Its settings. The groups have their nodes later, and with them the names of menus' choices: nameChoices */
export function readNodes(m: Rec, idOf: (r: Rec | undefined) => ID | null): Map<string, unknown> {
  const g = idOf(m.id('node_group'));
  if (!(g instanceof NodeGroup)) return new Map([['node_group', null]]);
  const head = m.inner('modifier');
  const own = head.has('system_properties') ? readProps(head.to('system_properties'), idOf) : new Map<string, unknown>();
  const [now, out] = [own.get('inputs'), own.get('outputs')];
  const before = readProps(m.inner('settings').to('properties'), idOf);
  const inputs = new Map<string, SocketValue>();
  const attributes = new Map<string, SocketAttribute>();
  for (const s of g.inputs) {
    const input = isRecord(now) ? now[s.id] : undefined;
    const [v, by, name] = isRecord(input) ? [input.value, input.type === FROM.attribute, input.attribute_name] : [before.get(s.id), Boolean(before.get(`${s.id}_use_attribute`)), before.get(`${s.id}_attribute_name`)];
    const value = v === null || v instanceof ID ? v : plain(v);
    if (isSocketValue(value)) inputs.set(s.id, value);
    if (typeof name === 'string' && (by || name)) attributes.set(s.id, { name, on: by });
  }
  for (const s of g.outputs) {
    const output = isRecord(out) ? out[s.id] : undefined;
    const name = isRecord(output) ? output.attribute_name : before.get(`${s.id}_attribute_name`);
    if (typeof name === 'string' && name) attributes.set(s.id, { name, on: true });
  }
  return new Map<string, unknown>([['node_group', g], ['inputs', inputs], ...(attributes.size ? [['attributes', attributes] as const] : [])]);
}
export function nameChoices(m: Modifier): void {
  const [g, inputs] = [m.settings.get('node_group'), m.settings.get('inputs')];
  if (!(g instanceof NodeGroup) || !(inputs instanceof Map)) return;
  for (const s of g.inputs) {
    const name = s.t === 'MENU' ? nameIn(menuOf(g, s.id), inputs.get(s.id)) : undefined;
    if (name !== undefined) inputs.set(s.id, name);
  }
}
