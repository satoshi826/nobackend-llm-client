// Objects with their modifiers and constraints
import { Armature, carries, CONSTRAINT_RNA, Curve, defaultSettings, falloffName, hookMatrix, hookVertices, isMapping, isObjectData, Material, Mesh, MetaBall, MODIFIER_RNA, newFalloff, NODES, Obj, isSmoothByAngle, type Constraint, type ConstraintTarget, type ID, type Modifier, type ObjectType, type PropRna } from './core';
import { readBind, writeBind } from './binds';
import { columns, fromColumns, readPose, three, writePose } from './armature';
import { LIGHT_SEEN } from './beyond';
import { isFields, type Fields, type Rec } from './rec';
import { mappingFields, readMapping } from './nodes';
import { readNodes, writeNodes } from './nodes-modifier';
import { readSmooth, writeSmooth } from './smooth';
import { constraintKind, constraintType, getProps, modifierKind, modifierType, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

const TYPES: Record<ObjectType, number> = { EMPTY: 0, MESH: 1, CURVE: 2, FONT: 4, META: 5, LATTICE: 22, LIGHT: 10, CAMERA: 11, ARMATURE: 25 };
/** What looks along its own -Z with Y up, for the constraints that track */
const LOOKING: ObjectType[] = ['CAMERA', 'LIGHT'];
/** What it says of the instances it shows, and its names in Blender */
const INSTANCES: [keyof Obj, string][] = [
  ['instanceType', 'instance_type'], ['instanceCollection', 'instance_collection'], ['useInstanceVerticesRotation', 'use_instance_vertices_rotation'], ['useInstanceFacesScale', 'use_instance_faces_scale'],
  ['instanceFacesScale', 'instance_faces_scale'], ['showInstancerForViewport', 'show_instancer_for_viewport'], ['showInstancerForRender', 'show_instancer_for_render']
];
const placeProps = (o: Obj): [string, unknown][] => [
  ['location', o.location], ['delta_location', o.deltaLocation], ['delta_rotation_euler', o.deltaRotationEuler], ['delta_rotation_quaternion', o.deltaRotationQuaternion], ['delta_scale', o.deltaScale], ['rotation_euler', o.rotationEuler], ['rotation_quaternion', o.rotationQuaternion], ['rotation_mode', o.rotationMode], ['scale', o.scale],
  ['hide_viewport', o.hideViewport], ['hide_render', o.hideRender], ['display_type', o.displayType], ['empty_display_type', o.emptyDisplayType], ['empty_display_size', o.emptyDisplaySize], ['color', o.color], ['pass_index', o.passIndex],
  ...INSTANCES.map(([k, name]): [string, unknown] => [name, o[k]])
];

const onVertices = (o: Obj): boolean => o.parentType === 'VERTEX' || o.parentType === 'VERTEX_3';

/** left: takes what cannot be written */
export function writeObject(w: BlendWriter, o: Obj, id: Fields, left: Set<string>): Rec {
  const [angle, ...axis] = o.rotationAxisAngle;
  const slots = Array.from({ length: o.slotCount }, (_, i) => i);
  const rec = w.one('Object', {
    id, type: TYPES[o.type], ...(LOOKING.includes(o.type) && { trackflag: 5, upflag: 1 }), ...(o.type === 'LIGHT' && { restrictflag: LIGHT_SEEN }), ...(o.type === 'EMPTY' && { ima_ofs: [-0.5, -0.5] }), data: w.of(o.data), parent: w.of(o.parent), parsubstr: o.parentBone, rotAxis: axis, rotAngle: angle, parentinv: columns(o.matrixParentInverse), shapenr: o.activeShape + (o.data instanceof Mesh && o.data.data.shapes.length ? 1 : 0),
    mat: w.pointers(slots.map((i) => (o.slotLink[i] === 'OBJECT' ? w.of(o.slotMaterial[i]) : 0n))), matbits: w.raw(Uint8Array.from(slots, (i) => Number(o.slotLink[i] === 'OBJECT'))), totcol: slots.length, actcol: slots.length ? o.activeMaterialIndex + 1 : 0,
    modifiers: w.list(o.modifiers.flatMap((m, i) => writeModifier(w, m, i + 1, left) ?? [])), constraints: constraintList(w, o.constraints.filter((c) => c.bone === undefined))
  });
  setProps([rec], rnaPlaces('Object'), placeProps(o), w.of);
  setProps([rec], rnaPlaces(onVertices(o) ? 'MeshChild' : 'Child'), [['parent_type', o.parentType]]);
  if (onVertices(o)) rec.set({ par1: o.parentVertices[0], par2: o.parentVertices[1], par3: o.parentVertices[2] });
  if (o.data instanceof Armature) rec.set({ pose: writePose(w, o, o.data, (b) => constraintList(w, o.constraints.filter((c) => c.bone === b.id))) });
  return rec;
}

/** Two settings of these are one field in Blender: the name that does not count */
function otherName({ type, settings }: Modifier): string | undefined {
  if (type === 'BEVEL') return settings.get('offset_type') === 'PERCENT' ? 'width' : 'width_pct';
  if (type === 'SIMPLE_DEFORM') return ['TWIST', 'BEND'].includes(String(settings.get('deform_method'))) ? 'factor' : 'angle';
  return undefined;
}
/** Where modifiers have the curve of their falloff */
const FALLOFFS = ['curfalloff', 'cmap_curve'];
/** The curve of a modifier's falloff, over what a new one has there */
function drawnOf(m: Modifier, data: Fields): Fields {
  const curve = m.settings.get(falloffName(m.type) ?? '');
  const field = FALLOFFS.find((f) => f in data);
  const start = field && data[field];
  if (!isMapping(curve) || !field || !isFields(start) || !Array.isArray(start.of)) return {};
  return { [field]: { ...start, of: start.of.filter(isFields).map((x) => ({ ...x, ...mappingFields(curve) })) } };
}
/** uid: what Blender tells the modifiers of an object apart by; not 0 */
function writeModifier(w: BlendWriter, m: Modifier, uid: number, left: Set<string>): Rec | undefined {
  if (m.type === NODES) return named(isSmoothByAngle(m) ? writeSmooth(w, m) : writeNodes(w, m), m, uid);
  const kind = modifierKind(m.type);
  if (!kind) {
    left.add(`the modifier ${m.name}`);
    return undefined;
  }
  const rec = w.fill(w.one(kind.struct), { ...kind.data, ...drawnOf(m, kind.data) });
  const other = otherName(m);
  setProps([rec], kind.places, [...m.settings].filter(([k]) => k !== other), w.of);
  if (m.type === 'HOOK') {
    const which = Int32Array.from(hookVertices(m.settings.get('vertex_indices')));
    rec.set({ parentinv: columns(hookMatrix(m.settings.get('matrix_inverse'))), indexar: w.raw(which), totindex: which.length });
  }
  writeBind(w, rec, m.settings.get('bound'));
  return named(rec, m, uid);
}
function named(rec: Rec, m: Modifier, uid: number): Rec {
  const head = rec.inner('modifier').set({ name: m.name, persistent_uid: uid });
  setProps([head], rnaPlaces('Modifier'), [['show_viewport', m.showViewport], ['show_render', m.showRender], ['use_apply_on_spline', m.onSpline]]);
  return rec;
}
/** The flag of a constraint that cannot do its work */
const INVALID = 4;
function constraintList(w: BlendWriter, all: Constraint[]): Fields {
  return w.list(all.flatMap((c) => {
    const kind = constraintKind(c.type);
    if (!kind) return [];
    const data = w.fill(w.one(kind.struct), kind.data);
    const rec = w.one('bConstraint', { ...kind.own, name: c.name });
    setProps([rec], rnaPlaces('Constraint'), [['mute', c.mute], ['influence', c.influence], ['owner_space', c.ownerSpace], ['target_space', c.targetSpace]]);
    setProps([rec, data], kind.places, c.settings, w.of);
    if (c.inverse) data.set({ invmat: columns(c.inverse) });
    if (c.targets) data.set({ targets: w.list(c.targets.map((t) => w.one('bConstraintTarget', { tar: t.target ? w.of(t.target) : 0n, subtarget: t.subtarget, weight: t.weight }))) });
    const [space, part] = [c.settings.get('space_object'), c.settings.get('space_subtarget')];
    rec.set({ space_object: space instanceof Obj ? w.of(space) : 0n, space_subtarget: typeof part === 'string' ? part : '' });
    // Blender works one out until it finds it has no place to take its space from, or a bone it lacks
    if ((!(space instanceof Obj) && [c.ownerSpace, c.targetSpace].includes('CUSTOM')) || (c.targets && !carries(c.targets))) rec.set({ flag: rec.num('flag') | INVALID });
    return [rec.set({ data: w.data([data]) })];
  }));
}

// Reading ----------------------------------------------------------------------------------------------------------

export function readObject(r: Rec, o: Obj, idOf: (r: Rec | undefined) => ID | null, left: Set<string>): void {
  const data = idOf(r.id('data'));
  if (isObjectData(data)) o.data = data;
  else if (r.num('type') !== TYPES.EMPTY) left.add(`what the object ${o.name} shows`);
  const props = getProps([r], rnaPlaces('Object'), (x, field) => idOf(x.id(field)));
  for (const [k, name] of INSTANCES) if (props.get(name) !== undefined) Reflect.set(o, k, props.get(name));
  o.location = three(r, 'loc');
  o.deltaLocation = three(r, 'dloc');
  o.deltaRotationEuler = three(r, 'drot');
  o.deltaRotationQuaternion = [r.num('dquat'), r.num('dquat', 1), r.num('dquat', 2), r.num('dquat', 3)];
  o.deltaScale = three(r, 'dscale');
  o.rotationEuler = three(r, 'rot');
  o.rotationQuaternion = [r.num('quat'), r.num('quat', 1), r.num('quat', 2), r.num('quat', 3)];
  o.rotationAxisAngle = [r.num('rotAngle'), ...three(r, 'rotAxis')];
  o.rotationMode = String(props.get('rotation_mode'));
  o.scale = three(r, 'size');
  o.hideViewport = props.get('hide_viewport') === true;
  o.hideRender = props.get('hide_render') === true;
  o.displayType = String(props.get('display_type'));
  Object.assign(o, { emptyDisplayType: props.get('empty_display_type') });
  o.emptyDisplaySize = r.num('empty_drawsize');
  o.color = r.nums('col');
  o.passIndex = r.num('index');
  const parent = idOf(r.id('parent'));
  o.parent = parent instanceof Obj ? parent : null;
  o.parentType = 'OBJECT';
  const on = idOf(r.id('parent')?.id('data')) instanceof Mesh ? getProps([r], rnaPlaces('MeshChild')).get('parent_type') : getProps([r], rnaPlaces('Child')).get('parent_type');
  if (on === 'BONE' || on === 'VERTEX' || on === 'VERTEX_3') o.parentType = on;
  o.parentVertices = [r.num('par1'), r.num('par2'), r.num('par3')];
  o.parentBone = o.parentType === 'BONE' ? r.text('parsubstr') : '';
  o.matrixParentInverse = fromColumns(r.nums('parentinv'));
  o.activeShape = Math.max(0, r.num('shapenr') - 1);
  o.activeMaterialIndex = Math.max(0, r.num('actcol') - 1);
  if (o.data instanceof Mesh || o.data instanceof Curve || o.data instanceof MetaBall) {
    const own = r.raw('matbits');
    if (own.some(Boolean)) {
      o.slotLink = Array.from(own, (x) => (x ? 'OBJECT' : 'DATA'));
      o.slotMaterial = r.ids('mat').map((m) => materialOf(idOf(m)));
    }
  }
  o.modifiers = r.list('modifiers').flatMap((m) => readModifier(m, idOf, left, o));
  const constraints = (list: Rec[], bone?: number) => o.constraints.push(...list.flatMap((c) => readConstraint(c, bone, idOf, left, o)));
  constraints(r.list('constraints'));
  const pose = r.to('pose');
  if (pose && o.data instanceof Armature) readPose(pose, o, o.data, constraints);
}
export const materialOf = (id: ID | null): Material | null => (id instanceof Material ? id : null);

const isKnown = (type: string, all: Record<string, object | undefined>): boolean => all[type] !== undefined;
/** A number as Blender lets one be set: what works with it relies on that */
function within(v: unknown, { t, d, min = -Infinity, max = Infinity }: PropRna): unknown {
  if (Array.isArray(v)) return v.map((x: unknown, i) => within(x, { t, d: Array.isArray(d) ? d[i] : d, min, max }));
  if (typeof v !== 'number') return v;
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;
}
/** The settings a new one has, with those of the file over them */
function settingsOf(rna: Record<string, PropRna> = {}, read: Map<string, unknown>): Map<string, unknown> {
  const all = defaultSettings(rna);
  for (const [k, v] of read) if (rna[k] && v !== undefined) all.set(k, within(v, rna[k]));
  return all;
}
function readModifier(m: Rec, idOf: (r: Rec | undefined) => ID | null, left: Set<string>, o: Obj): Modifier[] {
  const head = m.has('modifier') ? m.inner('modifier') : m;
  const shows = getProps([head], rnaPlaces('Modifier'));
  const common = { fromFile: true, name: head.text('name'), showViewport: shows.get('show_viewport') === true, showRender: shows.get('show_render') === true, onSpline: shows.get('use_apply_on_spline') === true };
  const angle = m.has('node_group') ? readSmooth(m) : undefined;
  if (angle !== undefined) return [{ ...common, type: NODES, settings: new Map([['angle', angle]]) }];
  if (m.has('node_group')) return [{ ...common, type: NODES, settings: readNodes(m, idOf) }];
  const type = modifierType(head.num('type'));
  const kind = type === undefined ? undefined : modifierKind(type);
  if (!kind || type === undefined || !isKnown(type, MODIFIER_RNA)) {
    left.add(`the modifier ${common.name} of ${o.name}`);
    return [];
  }
  const settings = settingsOf(MODIFIER_RNA[type], getProps([m], kind.places, (r, f) => idOf(r.id(f))));
  if (type === 'MULTIRES') settings.set('total_levels', m.num('totlvl'));
  if (type === 'HOOK') {
    settings.set('matrix_inverse', fromColumns(m.nums('parentinv')));
    const which = m.raw('indexar');
    settings.set('vertex_indices', [...new Int32Array(which.slice(0, which.length & ~3).buffer)].slice(0, m.num('totindex')));
  }
  const curve = falloffName(type);
  const field = FALLOFFS.find((f) => m.has(f));
  if (curve) settings.set(curve, ((r) => (r ? readMapping(r, newFalloff()) : newFalloff()))(field && m.to(field)));
  const { bound, told } = readBind(type, m);
  if (bound) settings.set('bound', bound);
  if (told) left.add(`${told} of the modifier ${common.name} of ${o.name}`);
  return [{ ...common, type, settings }];
}
function readConstraint(c: Rec, bone: number | undefined, idOf: (r: Rec | undefined) => ID | null, left: Set<string>, o: Obj): Constraint[] {
  const type = constraintType(c.num('type'));
  const kind = type === undefined ? undefined : constraintKind(type);
  const data = c.to('data');
  if (!kind || type === undefined || !data || !isKnown(type, CONSTRAINT_RNA)) {
    left.add(`the constraint ${c.text('name')} of ${o.name}`);
    return [];
  }
  const p = getProps([c], rnaPlaces('Constraint'));
  const settings = settingsOf(CONSTRAINT_RNA[type], getProps([c, data], kind.places, (r, f) => idOf(r.id(f))));
  const space = idOf(c.id('space_object'));
  if (space) settings.set('space_object', space);
  if (c.text('space_subtarget')) settings.set('space_subtarget', c.text('space_subtarget'));
  return [{
    name: c.text('name'), type, ...(bone !== undefined && { bone }), mute: p.get('mute') === true, influence: c.num('enforce'), ownerSpace: String(p.get('owner_space')), targetSpace: String(p.get('target_space')),
    settings, ...(data.has('invmat') && { inverse: fromColumns(data.nums('invmat')) }),
    ...(type === 'ARMATURE' && { targets: data.list('targets').map((t): ConstraintTarget => {
      const to = idOf(t.id('tar'));
      return { target: to instanceof Obj ? to : null, subtarget: t.text('subtarget'), weight: t.num('weight') };
    }) })
  }];
}
