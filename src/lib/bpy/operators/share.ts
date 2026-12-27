// bpy.ops.object: what several objects share, made one's own or given from the active object to the others
import { copyInto, dataType, FONTS_OF_TEXT, isSurfaced, Obj, TextCurve, type Material } from '../scene';
import { copied } from './duplicate';
import { FINISHED, pollFailed, type OpFn } from './operator';

/** Gives an object materials in its slots: its own or its data's, as its first slot is. What it has in more slots stays */
function setSlots(o: Obj, materials: (Material | null)[]): void {
  if (!isSurfaced(o.data) || !materials.length) return;
  const { data } = o;
  const slots = Array.from({ length: Math.max(materials.length, data.materials.length) }, (_, i) => (i < materials.length ? (materials[i] ?? null) : o.slotMaterialAt(i)));
  if (o.slotLink[0] !== 'OBJECT') data.materials = slots;
  else {
    data.materials = slots.map((_, i) => data.materials[i] ?? null);
    o.slotLink = slots.map(() => 'OBJECT');
    o.slotMaterial = slots;
  }
}

export const SHARE_OPS: Record<string, OpFn> = {
  'object.make_single_user': (s, a) => {
    const { blend } = s;
    if (blend.mode !== 'OBJECT') throw pollFailed(a.op);
    const every = a.enum('type', ['SELECTED_OBJECTS', 'ALL'], 'SELECTED_OBJECTS') === 'ALL';
    // An object is in one scene here, and so has nothing to share
    a.any('object');
    const [obdata, material, animation, keys] = [a.bool('obdata', false), a.bool('material', false), a.bool('animation', false), a.bool('obdata_animation', false)];
    const objects = every ? blend.sceneObjects() : blend.selectedObjects();
    const own = (m: Material | null): Material | null => (m && blend.users(m) > 1 ? copyInto(m, blend.newMaterial(m.name)) : m);
    for (const o of objects) if (obdata && o.data && blend.users(o.data) > 1) o.data = copied(blend, o.data);
    for (const o of objects) if (material && isSurfaced(o.data)) {
      for (let i = 0; i < o.data.materials.length; i++) o.data.materials[i] = own(o.data.materials[i] ?? null);
      for (let i = 0; i < o.slotMaterial.length; i++) o.slotMaterial[i] = own(o.slotMaterial[i] ?? null);
    }
    for (const o of objects) for (const held of [animation && o.animation, keys && o.data && 'animation' in o.data && o.data.animation]) {
      if (held && held.action && blend.users(held.action) > 1) held.action = copyInto(held.action, blend.newAction(held.action.name));
    }
    return FINISHED;
  },
  'object.make_links_data': (s, a) => {
    const { blend } = s;
    const from = blend.viewLayer.active;
    if (!from || blend.mode !== 'OBJECT') throw pollFailed(a.op);
    const type = a.enum('type', ['OBDATA', 'MATERIAL', 'ANIMATION', 'GROUPS', 'DUPLICOLLECTION', 'FONTS', 'MODIFIERS', 'CONSTRAINTS', 'EFFECTS', 'LIGHT_LINKING', 'SHADOW_LINKING'], 'OBDATA', ['OBDATA', 'MATERIAL', 'ANIMATION', 'FONTS', 'MODIFIERS']);
    for (const o of blend.selectedObjects()) {
      if (o === from) continue;
      const alike = o.data && from.data && dataType(o.data) === dataType(from.data);
      if (type === 'OBDATA' && alike) o.data = from.data;
      if (type === 'MATERIAL') setSlots(o, Array.from({ length: from.slotCount }, (_, i) => from.slotMaterialAt(i)));
      if (type === 'FONTS' && o.data instanceof TextCurve && from.data instanceof TextCurve) for (const k of FONTS_OF_TEXT) o.data[k] = from.data[k];
      const copy = copyInto(from, new Obj(null));
      if (type === 'ANIMATION') o.animation = copy.animation;
      if (type === 'MODIFIERS' && alike) {
        for (const { settings } of copy.modifiers) for (const [k, v] of settings) if (v === copy) settings.set(k, from);
        o.modifiers = copy.modifiers;
      }
    }
    return FINISHED;
  }
};
