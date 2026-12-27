// The Action constraint: where the target stands on one channel, or eval_time, picks a frame of an action, and what the
// action holds there is mixed into the owner's place
import { moves } from './animation';
import { partsOf } from './held';
import { sampler } from './fcurve';
import { poseOf } from './bones';
import { combined, handIn, turnOf, type Task } from './constraints';
import { f32, matToEuler, type Mat4 } from './math';
import { placeOf, type Placed } from './placed';
import { Action, Armature } from './scene';

const CHANNELS = ['location', 'rotation_euler', 'rotation_quaternion', 'rotation_axis_angle', 'scale'];

/** What the target tells on the channel: a turn in degrees */
function told(channel: string, m: Mat4): number {
  const k = 'XYZ'.indexOf(channel.slice(-1));
  const column = (i: number): number => Math.hypot(m[i] ?? 0, m[4 + i] ?? 0, m[8 + i] ?? 0);
  if (channel.startsWith('LOCATION')) return m[4 * k + 3] ?? 0;
  if (channel.startsWith('SCALE')) return column(k);
  return ((matToEuler(turnOf(m), 'XYZ')[k] ?? 0) * 180) / Math.PI;
}

handIn('ACTION', ({ c, m, owner, target, aim, on, num }: Task) => {
  const action = c.settings.get('action');
  const slot = action instanceof Action ? action.slots.find((s) => s.handle === c.settings.get('action_slot_handle')) : undefined;
  const o = owner.obj;
  if (!slot || !o || (!aim && !on('use_eval_time'))) return m;
  const [low, high] = [num('min'), num('max')];
  const along = high === low ? 0 : (told(String(c.settings.get('transform_channel')), target) - low) / (high - low);
  const t = on('use_eval_time') ? num('eval_time') : Math.max(0, Math.min(1, along));
  const frame = num('frame_start') + t * (num('frame_end') - num('frame_start'));
  const bone = o.data instanceof Armature ? o.data.bones.find((b) => b.id === c.bone) : undefined;
  const mode = bone ? poseOf([...o.pose], bone.id).rotationMode : o.rotationMode;
  // What the action does not key is as if unmoved
  const at: Placed = { location: [0, 0, 0], rotationMode: mode, rotationEuler: [0, 0, 0], rotationQuaternion: [1, 0, 0, 0], rotationAxisAngle: [0, 0, 1, 0], scale: [1, 1, 1] };
  const values: number[][] = [at.location, at.rotationEuler, at.rotationQuaternion, at.rotationAxisAngle, at.scale];
  const of = on('use_bone_object_action') ? undefined : bone?.name;
  for (const curve of slot.curves ?? []) {
    const path = partsOf(curve.path);
    const to = values[CHANNELS.indexOf(path.prop)];
    if (to && path.bone === of && !path.shape && moves(curve)) to[curve.index] = f32(sampler(curve)(frame));
  }
  return combined(String(c.settings.get('mix_mode')), m, placeOf(at));
});
