// bpy.ops for going into pose mode, and for selecting the bones there
import { poseOf } from '../bones';
import { objectsInMode, switchMode } from '../mode';
import { Armature } from '../scene';
import { activeObject, FINISHED, PASS_THROUGH, pollFailed, type OpFn } from './operator';

export const POSE_OPS: Record<string, OpFn> = {
  'object.posemode_toggle': (s, a) => {
    const o = activeObject(s, a.op);
    if (o.hideViewport) throw pollFailed(a.op, 'Cannot edit hidden object');
    // What has no bones only leaves the mode it is in
    const posable = o.data instanceof Armature;
    switchMode(s.blend, o, posable && o.mode !== 'POSE' ? 'POSE' : 'OBJECT');
    return posable ? FINISHED : PASS_THROUGH;
  },
  'pose.select_all': (s, a) => {
    if (s.blend.mode !== 'POSE') throw pollFailed(a.op);
    const action = a.enum('action', ['TOGGLE', 'SELECT', 'DESELECT', 'INVERT'], 'TOGGLE');
    const poses = objectsInMode(s.blend).flatMap((o) => (o.data instanceof Armature ? o.data.bones.map((b) => poseOf(o.pose, b.id)) : []));
    const all = action === 'SELECT' || (action === 'TOGGLE' && !poses.some((p) => p.select));
    for (const p of poses) p.select = action === 'INVERT' ? !p.select : all;
    return FINISHED;
  }
};
