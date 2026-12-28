// bpy.ops.object: gives the selected meshes what the active one has where they are nearest to it (weights, normals, UV
// maps, colors), and makes the layers that a Data Transfer modifier fills
import { attributeNames } from '../attributes';
import { identity, invert, mul } from '../math';
import { UvLayer } from '../columns';
import type { MeshData } from '../mesh';
import { LAYERS, transferred } from '../mod-data-transfer';
import { evalContext, MODIFIER_RNA, Settings } from '../modifiers';
import { Mesh, numbered, Obj, unsupported } from '../scene';
import { defaultSettings } from '../settings';
import type { OpArgs } from './args';
import { FINISHED, pollFailed, type OpFn } from './operator';

const KINDS = ['VGROUP_WEIGHTS', 'BEVEL_WEIGHT_VERT', 'COLOR_VERTEX', 'SHARP_EDGE', 'SEAM', 'CREASE', 'BEVEL_WEIGHT_EDGE', 'FREESTYLE_EDGE', 'CUSTOM_NORMAL', 'COLOR_CORNER', 'UV', 'SMOOTH', 'FREESTYLE_FACE'] as const;
const HERE = ['VGROUP_WEIGHTS', 'COLOR_VERTEX', 'CUSTOM_NORMAL', 'COLOR_CORNER', 'UV'] as const;
type Layers = keyof typeof LAYERS;
const isLayers = (kind: string): kind is Layers => kind in LAYERS;
const ON_VERTS = ['VGROUP_WEIGHTS', 'COLOR_VERTEX'];

/** The layers of a kind that a mesh lacks to take another's, made empty: those of the same names or as many, or one where it has none */
function addLayers(me: MeshData, from: MeshData, kind: Layers, which: unknown, where: unknown): void {
  // One that is there already
  if (typeof where === 'number') return;
  const chosen = <T>(all: T[], active: number) => (which === 'ACTIVE' ? all.slice(Math.max(0, active), active + 1) : typeof which === 'number' ? all.slice(which, which + 1) : all);
  if (kind === 'VGROUP_WEIGHTS') {
    const [theirs, own] = [from, me].map((m) => m.groups.flatMap((g) => (g.name === undefined ? [] : [{ id: g.id, name: g.name }])));
    if (!theirs || !own) return;
    const given = chosen(theirs, theirs.findIndex((g) => g.id === from.activeGroup));
    const names = own.map((g) => g.name);
    const lacks = where === 'INDEX' ? given.slice(names.length).map(() => 'Group') : where === 'ACTIVE' ? given.slice(0, names.length ? 0 : 1).map((g) => g.name) : given.map((g) => g.name).filter((n) => !names.includes(n));
    for (const n of lacks) {
      const name = numbered(n, (x) => names.includes(x));
      names.push(name);
      me.activeGroup = me.addGroup(name).id;
    }
    return;
  }
  const domain = kind === 'COLOR_VERTEX' ? 'POINT' : 'CORNER';
  const of = (m: MeshData): { name: string }[] => (kind === 'UV' ? m.uvLayers : m.colors.filter((c) => c.domain === domain));
  const [active, render] = kind === 'UV' ? [from.uvLayers[from.activeUv]?.name, from.uvLayers[from.renderUv]?.name] : [from.colors[from.activeColor]?.name, from.colors[from.renderColor]?.name];
  const all = of(from);
  const given = chosen(all, all.findIndex((l) => l.name === active));
  const had = [...of(me)];
  const lacks = where === 'INDEX' ? given.slice(had.length) : where === 'ACTIVE' ? given.slice(0, had.length ? 0 : 1) : given.filter((l) => !had.some((x) => x.name === l.name));
  // Blender goes through them from the last to the first
  for (const l of lacks.reverse()) {
    const name = numbered(l.name, (x) => attributeNames(me).includes(x));
    if (kind === 'UV') me.uvLayers.push(new UvLayer(name, new Float32Array(2 * me.loopCount)));
    else me.colors.push({ name, type: from.colors.find((c) => c.name === l.name)?.type ?? 'FLOAT_COLOR', domain, v: Array.from({ length: 4 * (domain === 'POINT' ? me.vertCount : me.loopCount) }, () => 0) });
  }
  if (had.length) return;
  const place = (all: { name: string }[], name: string | undefined) => Math.max(0, all.findIndex((l) => l.name === name));
  if (kind === 'UV') [me.activeUv, me.renderUv] = [place(me.uvLayers, active), place(me.uvLayers, render)];
  else [me.activeColor, me.renderColor] = [place(me.colors, active), place(me.colors, render)];
}

function layerArgs(a: OpArgs): [which: string, where: string] {
  return [a.enum('layers_select_src', ['ACTIVE', 'ALL', 'BONE_SELECT', 'BONE_DEFORM'], 'ACTIVE', ['ACTIVE', 'ALL']), a.enum('layers_select_dst', ['ACTIVE', 'NAME', 'INDEX'], 'ACTIVE')];
}

export const TRANSFER_OPS: Record<string, OpFn> = {
  'object.data_transfer': (s, a) => {
    const from = s.blend.viewLayer.active;
    if (!from || !(from.data instanceof Mesh) || s.blend.mode !== 'OBJECT') throw pollFailed(a.op);
    a.onlyDefault('use_reverse_transfer', false, 'Make the mesh to take from the active object, and select the others.');
    a.any('use_freeze');
    a.onlyDefault('use_auto_transform', false, 'Put the objects where they fit each other.');
    a.onlyDefault('ray_radius', 0, 'Leave it 0.');
    for (const k of ['edge_mapping', 'poly_mapping', 'islands_precision']) a.any(k);
    const kind = a.enum('data_type', KINDS, 'VGROUP_WEIGHTS', HERE);
    const create = a.bool('use_create', true);
    const [which, where] = layerArgs(a);
    const part = ON_VERTS.includes(kind) ? 'vert' : 'loop';
    const rna = MODIFIER_RNA.DATA_TRANSFER ?? {};
    const settings = defaultSettings(rna);
    const pick = (k: string) => settings.set(k, a.enum(k, rna[k]?.items ?? [], String(rna[k]?.d)));
    for (const k of ['vert_mapping', 'loop_mapping', 'mix_mode']) pick(k);
    settings.set('mix_factor', a.num('mix_factor', 1, 0, 1)).set('use_max_distance', a.bool('use_max_distance', false)).set('max_distance', a.num('max_distance', 1, 0));
    settings.set(`use_${part}_data`, true).set(`data_types_${part}s`, [kind]);
    if (isLayers(kind)) settings.set(`layers_${LAYERS[kind]}_select_src`, which).set(`layers_${LAYERS[kind]}_select_dst`, where);
    const world = a.bool('use_object_transform', true);
    for (const o of s.blend.selectedObjects()) {
      if (o === from || !(o.data instanceof Mesh)) continue;
      const given = evalContext(o).ownMeshOf(from);
      if (!given) continue;
      if (create && isLayers(kind)) addLayers(o.data.data, given, kind, which, where);
      o.data.data = transferred(o.data.data, given, world ? mul(invert(from.matrixWorld), o.matrixWorld) : identity(), new Settings(settings));
    }
    return FINISHED;
  },
  'object.datalayout_transfer': (s, a) => {
    const o = s.blend.viewLayer.active;
    if (!o || !(o.data instanceof Mesh)) throw pollFailed(a.op);
    const name = a.str('modifier', '');
    const m = o.modifiers.find((x) => x.name === name && x.type === 'DATA_TRANSFER');
    if (!m) throw unsupported(`${a.op} without modifier=`, 'Name a Data Transfer modifier of the active object, or use bpy.ops.object.data_transfer.');
    a.onlyDefault('use_delete', false, 'Remove the layers that are too many yourself.');
    a.any('data_type');
    layerArgs(a);
    const settings = new Settings(m.settings);
    const other = settings.get('object');
    const given = other instanceof Obj && other !== o ? evalContext(o).ownMeshOf(other) : null;
    if (!given) return FINISHED;
    for (const part of ['vert', 'loop']) {
      const kinds = settings.get(`data_types_${part}s`);
      if (settings.bool(`use_${part}_data`) && Array.isArray(kinds)) for (const kind of kinds.map(String)) {
        if (isLayers(kind)) addLayers(o.data.data, given, kind, settings.get(`layers_${LAYERS[kind]}_select_src`), settings.get(`layers_${LAYERS[kind]}_select_dst`));
      }
    }
    return FINISHED;
  }
};
