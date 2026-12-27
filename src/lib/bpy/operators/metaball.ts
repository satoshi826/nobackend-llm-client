// The operators that add a metaball and turn metaballs into meshes
import type { Session } from '../api';
import { familyOf, metaMesh } from '../metaball';
import { copyInto, META_TYPES, MetaBall, newMetaElement } from '../scene';
import { addObject, type OpFn } from './operator';

export const METABALL_OPS: Record<string, OpFn> = {
  'object.metaball_add': (s, a) => {
    const e = newMetaElement(a.enum('type', [...META_TYPES], 'BALL'));
    const radius = a.num('radius', 2, 0);
    const data = s.blend.newMetaBall('Mball');
    data.elements.push(Object.assign(e, { radius }, e.type !== 'ELLIPSOID' && { sizeX: radius / 2, sizeY: radius / 2, sizeZ: radius / 2 }));
    return addObject(s, 'Mball', data, a);
  }
};

/** Each surface the selected metaballs have a part in becomes one new mesh object; the objects it was made of go, and the last new one is active for them */
export function convertMeta(s: Session): void {
  const b = s.blend;
  const { active } = b.viewLayer;
  for (const o of b.selectedObjects()) {
    if (!(o.data instanceof MetaBall) || o.removed) continue;
    const family = familyOf(o, b.sceneObjects());
    const [mother] = family;
    if (!(mother?.data instanceof MetaBall)) continue;
    const me = b.newMesh('Mesh');
    me.data = metaMesh(mother, b);
    me.data.deselect();
    me.materials = [...mother.data.materials];
    const made = b.newObject(mother.name, me);
    copyInto(mother, made).data = me;
    for (const c of b.usersCollection(mother)) b.link(c, made);
    for (const x of family) b.remove(x);
    b.select(made, true);
    if (active?.removed) b.viewLayer.active = made;
  }
}
