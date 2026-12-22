// What a model changed in a scene during one turn (every version it wrote until the user's next message), held as two
// scenes: the one there would be without the model's changes, and the one its last change left. From these come what
// changed, as the user reads it, and taking the whole of it back while what the user did since stays (merge.ts, with
// the model's scene as the base and the scene without its changes as the other side).
import { keyOf, mergeScenes, namesOf, objectNamed, same, sceneChanges, valuesOf, type Owner, type ValueChange } from './merge';
import { reachable, type SceneState } from './model';

export interface Turn {
  /** The scene without the model's changes: as it was before the first, with what the user did between them */
  readonly without: SceneState;
  /** The scene as the model's last change left it */
  readonly after: SceneState;
  /** What differs between the two, an object of another shape among them (field "shape", its ids as the values) */
  readonly changes: readonly ValueChange[];
  /** Once taken back: the scene that made, and how many things the user had changed since and so stayed */
  readonly takenBack?: { readonly scene: SceneState; readonly kept: number };
}

/**
 * The turn once a version of the model's was merged into the user's scene (`ours`), giving `merged`; turn: what the
 * model changed before in the same turn. reshaped: whether two objects (by id) have different shapes
 */
export function nextTurn(turn: Turn | null, ours: SceneState, merged: SceneState, reshaped: (before: string, after: string) => boolean): Turn {
  const without = turn ? mergeScenes(turn.after, ours, turn.without).scene : ours;
  const [was, is] = [namesOf(without).objectIds, namesOf(merged).objectIds];
  const shapes = [...is].flatMap(([path, to]): ValueChange[] => {
    const from = was.get(path);
    return from === undefined || from === to || !reshaped(from, to) ? [] : [{ of: objectNamed(path), field: 'shape', from, to }];
  });
  return { without, after: merged, changes: [...sceneChanges(without, merged), ...shapes] };
}

const owners = (of: readonly { of: Owner }[]) => new Set(of.map((x) => keyOf(x.of, ''))).size;

/** The turn taken back from the scene as it is now: where the user changed the same thing since, theirs stays */
export function takeBack(turn: Turn, now: SceneState): Turn & Required<Pick<Turn, 'takenBack'>> {
  const { scene, declined } = mergeScenes(turn.after, now, turn.without);
  return { ...turn, takenBack: { scene, kept: owners(declined) } };
}

/** The turn's changes that still are as the model left them: not those the user changed again, undid or took back */
export function changesLeft(turn: Turn, now: SceneState): ValueChange[] {
  if (turn.takenBack) return [];
  if (now === turn.after) return [...turn.changes];
  const names = namesOf(now);
  const values = valuesOf(now, names);
  return turn.changes.filter((c) => {
    const id = names.objectIds.get(c.of.name ?? '');
    if (c.field === 'added') return id !== undefined;
    if (c.field === 'removed') return id === undefined;
    if (c.field === 'shape') return id === c.to;
    const value = values.get(keyOf(c.of, c.field));
    return !!value && same(value.shown, c.to);
  });
}

/** A change as the user reads it, one word each */
export type ChangeKind = 'added' | 'removed' | 'moved' | 'turned' | 'sized' | 'shape' | 'color' | 'material' | 'other';

const KINDS: Partial<Record<string, ChangeKind>> = { added: 'added', removed: 'removed', translation: 'moved', rotation: 'turned', scale: 'sized', shape: 'shape', morphs: 'shape', baseColor: 'color' };
const kindOf = (c: ValueChange): ChangeKind => KINDS[c.field] ?? (c.of.kind === 'material' || c.field === 'materials' ? 'material' : 'other');

/** One thing that changed (an object, a material, the camera…), with every way it did */
export interface Changed {
  of: Owner;
  kinds: ChangeKind[];
  /** A colour that changed, from what to what */
  color?: { from: unknown; to: unknown };
}

/** The changes by what they are of, in order; the parts of an object added or removed go with it */
export function changedThings(changes: readonly ValueChange[]): Changed[] {
  const whole = new Set(changes.filter((c) => c.field === 'added' || c.field === 'removed').map((c) => c.of.name ?? ''));
  const partOfWhole = (path: string) => path.split('/').some((_, i, parts) => i > 0 && whole.has(parts.slice(0, i).join('/')));
  const out = new Map<string, Changed>();
  for (const c of changes) {
    if (c.of.kind === 'object' && partOfWhole(c.of.name ?? '')) continue;
    const key = keyOf(c.of, '');
    const thing = out.get(key) ?? { of: c.of, kinds: [] };
    const kind = kindOf(c);
    if (!thing.kinds.includes(kind)) thing.kinds.push(kind);
    if (kind === 'color') thing.color = { from: c.from, to: c.to };
    out.set(key, thing);
  }
  return [...out.values()];
}

/** An object to mark in the view: where it is now, or where it was when it is no longer there */
export interface Mark {
  name: string;
  kinds: ChangeKind[];
  /** Its id in the scene now (null: removed) */
  now: string | null;
  /** Its id in the scene without the changes, for one that was elsewhere (moved, or removed) */
  was: string | null;
}

/** Objects marked at most: more would hide the scene, and the list names them all */
const MARKS = 40;

/** What changed as marks on objects: a material's change on each object made of it */
export function marksOf(turn: Turn, things: readonly Changed[], now: SceneState): Mark[] {
  const names = namesOf(now);
  const before = namesOf(turn.without);
  const marks = new Map<string, Mark>();
  const mark = (path: string, kinds: readonly ChangeKind[], was: string | null) => {
    const m = marks.get(path) ?? { name: path.slice(path.lastIndexOf('/') + 1), kinds: [], now: names.objectIds.get(path) ?? null, was };
    m.kinds.push(...kinds.filter((k) => !m.kinds.includes(k)));
    marks.set(path, m);
  };
  for (const { of, kinds } of things) {
    if (of.name === undefined) continue;
    if (of.kind === 'object') mark(of.name, kinds, kinds.includes('moved') || kinds.includes('removed') ? (before.objectIds.get(of.name) ?? null) : null);
    else {
      const material = names.materialIds.get(of.name);
      for (const id of reachable(now)) if (material !== undefined && now.objects[id]?.materials.includes(material)) mark(names.objects.get(id) ?? '', kinds, null);
    }
  }
  return [...marks.values()].slice(0, MARKS);
}
