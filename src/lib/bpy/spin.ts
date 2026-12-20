// bmesh.ops.spin: extrudes or duplicates geometry around an axis in steps
import type { Session, OpArgs } from './api';
import type { BMesh } from './bmesh';
import { unsupported } from './scene';

export function spin(_s: Session, _bm: BMesh, _a: OpArgs): never {
  throw unsupported('bmesh.ops.spin', 'Build the revolved shape with verts.new and faces.new in a loop.');
}
