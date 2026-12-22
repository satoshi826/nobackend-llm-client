// The skeletons of a scene: which objects are bones (the joints of a skinned mesh), and whose
import { reachable, type SceneState } from './model';

/** Every object that is a bone of a mesh in the scene */
export const bonesIn = (state: SceneState): Set<string> => new Set(reachable(state).flatMap((id) => state.objects[id]?.skin?.joints ?? []));

const under = (state: SceneState, ids: readonly string[]): Set<string> => new Set(reachable({ ...state, roots: ids }));

/** The bones of the skeletons that objects are of: those a selected mesh hangs on, or a selected group holds, and all beside a selected bone */
export function skeletonOf(state: SceneState, ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  const held = under(state, ids);
  const bones = new Set<string>();
  for (const id of reachable(state)) {
    const joints = state.objects[id]?.skin?.joints ?? [];
    if (held.has(id) || joints.some((j) => held.has(j))) joints.forEach((j) => state.objects[j] && bones.add(j));
  }
  return [...bones];
}

/** The nearest bones under a bone, past what is between them */
export function bonesUnder(state: SceneState, bones: ReadonlySet<string>, id: string): string[] {
  return (state.objects[id]?.children ?? []).flatMap((c) => (bones.has(c) ? [c] : bonesUnder(state, bones, c)));
}

/** The objects of `ids` that are under no other of them: moving those moves the rest */
export function topmost(state: SceneState, ids: readonly string[]): string[] {
  const carried = (id: string): boolean => {
    const up = state.objects[id]?.parent;
    return !!up && (ids.includes(up) || carried(up));
  };
  return ids.filter((id) => !carried(id));
}

/** Whether a mesh that stays would lose bones with the objects gone: what it is made of would no longer be in the file */
export function carriesMesh(state: SceneState, ids: readonly string[]): boolean {
  const gone = under(state, ids);
  return reachable(state).some((id) => !gone.has(id) && state.objects[id]?.skin?.joints.some((j) => gone.has(j)));
}
