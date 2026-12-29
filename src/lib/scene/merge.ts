// Two scenes compared value by value, and a scene written by one side (a model) merged with what the other side (the
// user) changed since the version both started from.
//
// Ids do not last from one read of a file to the next (`${asset}/n${i}`): objects are known by their names' path from
// the top (the second of two siblings of one name gets "#2"), materials by their names. Each value has a key (an
// object's translation, a material's roughness, the camera's field of view…), a form to compare and show, with ids
// turned into those names, and a way to put it into another scene.
import { exposureOf, focalLength, materialsUnder, reachable, withoutObject, type Quat, type SceneObject, type SceneState, type Track, type TrackTarget, type Vec3 } from './model';
import { numbered } from './named-parts';

/** Where an object or a material of a scene is, by its key, and the other way */
export interface Names {
  objects: Map<string, string>;
  materials: Map<string, string>;
  objectIds: Map<string, string>;
  materialIds: Map<string, string>;
}

/** What a value belongs to: an object (by its path of names, "Table/Leg"), a material (by name), or a part of the scene */
export interface Owner {
  kind: 'object' | 'material' | 'camera' | 'sun' | 'render' | 'environment' | 'background' | 'animation' | 'file';
  name?: string;
}

/** A value of a scene: what it is, its form to compare and show, and how to put it into a scene */
export interface SceneValue {
  key: string;
  /** Whose value, and which ("all" for a part changed as a whole) */
  of: Owner;
  field: string;
  shown: unknown;
  put(into: SceneState, names: Names): SceneState;
}

/** A value one side changed: from what, to what */
export interface ValueChange {
  of: Owner;
  field: string;
  from: unknown;
  to: unknown;
}

/** A change of the model's not made because the user changed the same value (or object): the user's, and the model's */
export interface Declined {
  of: Owner;
  field: string;
  mine: unknown;
  theirs: unknown;
  /** Puts the model's value in, where it can be put (not for an object one side removed) */
  value?: SceneValue;
}

/** Each object's and material's key, and back */
export function namesOf(scene: SceneState): Names {
  const objects = new Map<string, string>();
  const visit = (ids: readonly string[], above: string) => {
    const seen = new Map<string, number>();
    for (const id of ids) {
      const o = scene.objects[id];
      if (!o) continue;
      const n = (seen.get(o.name) ?? 0) + 1;
      seen.set(o.name, n);
      const path = `${above}${numbered(o.name, n)}`;
      objects.set(id, path);
      visit(o.children, `${path}/`);
    }
  };
  visit(scene.roots, '');
  const materials = new Map<string, string>();
  const seen = new Map<string, number>();
  for (const [id, m] of Object.entries(scene.materials)) {
    const n = (seen.get(m.name) ?? 0) + 1;
    seen.set(m.name, n);
    materials.set(id, numbered(m.name, n));
  }
  const back = (m: Map<string, string>) => new Map([...m].map(([id, k]) => [k, id]));
  return { objects, materials, objectIds: back(objects), materialIds: back(materials) };
}

/** The tracks with what they animate called otherwise (names for ids, or back); those whose object or material has no other name left out */
const renamed = (tracks: readonly Track[], objects: ReadonlyMap<string, string>, materials: ReadonlyMap<string, string>): Track[] =>
  tracks.flatMap((t) => {
    const { target } = t;
    const to = (): TrackTarget | undefined => {
      if ('object' in target) {
        const object = objects.get(target.object);
        return object === undefined ? undefined : { ...target, object };
      }
      if (!('material' in target)) return target;
      const material = materials.get(target.material);
      return material === undefined ? undefined : { ...target, material };
    };
    const now = to();
    return now ? [{ ...t, target: now }] : [];
  });

/** A record's own fields, typed */
const fieldsOf = <T extends object>(o: T): (keyof T & string)[] => Object.keys(o).filter((k): k is keyof T & string => k in o);
/** A record with one field set */
const withField = <T extends object, K extends keyof T>(o: T, k: K, v: T[K]): T => ({ ...o, [k]: v });

/** A value the editor only shows stays with the scene whose file holds it */
const stays: SceneValue['put'] = (s) => s;

/** Every value of the scene, by key */
export function valuesOf(scene: SceneState, names = namesOf(scene)): Map<string, SceneValue> {
  const out = new Map<string, SceneValue>();
  const add = (of: Owner, field: string, shown: unknown, put: SceneValue['put']) => out.set(keyOf(of, field), { key: keyOf(of, field), of, field, shown, put });
  for (const [id, path] of names.objects) {
    const o = scene.objects[id];
    if (!o) continue;
    const owner: Owner = { kind: 'object', name: path };
    const at = (n: Names) => n.objectIds.get(path);
    const put = (change: (there: SceneObject) => SceneObject): SceneValue['put'] => (s, n) => {
      const there = at(n);
      const object = there === undefined ? undefined : s.objects[there];
      return there === undefined || !object ? s : { ...s, objects: { ...s.objects, [there]: change(object) } };
    };
    for (const field of ['translation', 'rotation', 'scale', 'visible', 'weights'] as const) add(owner, field, o[field], put((there) => ({ ...there, [field]: o[field] })));
    const { light, lens } = o;
    // What kind of light or camera one is, or none, is the file's; its values are put on one of the same kind
    add(owner, 'light', light?.kind ?? null, stays);
    if (light) for (const field of fieldsOf(light).filter((f) => f !== 'kind')) add(owner, `light.${field}`, light[field], put((there) => (there.light ? { ...there, light: withField(there.light, field, light[field]) } : there)));
    add(owner, 'lens', lens?.kind ?? null, stays);
    if (lens)
      for (const [field, value] of Object.entries(lens).filter(([f]) => f !== 'kind'))
        add(owner, `lens.${field}`, value, put((there) => (there.lens?.kind === lens.kind ? { ...there, lens: { ...there.lens, [field]: value } } : there)));
    add(owner, 'fixedTo', o.fixedTo, stays);
    add(owner, 'morphs', o.morphs, stays);
    add(owner, 'skin', o.skin && { ...o.skin, joints: o.skin.joints.map((j) => names.objects.get(j) ?? j) }, stays);
    add(owner, 'facts', o.facts, stays);
    const mats = o.materials.map((m) => names.materials.get(m) ?? m);
    add(owner, 'materials', mats, (s, n) => {
      const there = at(n);
      const object = there === undefined ? undefined : s.objects[there];
      const ids = mats.map((m) => n.materialIds.get(m));
      if (there === undefined || !object || ids.some((m) => m === undefined)) return s;
      return { ...s, objects: { ...s.objects, [there]: { ...object, materials: ids.flatMap((m) => (m === undefined ? [] : [m])) } } };
    });
  }
  for (const [id, name] of names.materials) {
    const m = scene.materials[id];
    if (!m) continue;
    for (const field of fieldsOf(m).filter((f) => f !== 'name'))
      add({ kind: 'material', name }, field, m[field], field === 'textures' || field === 'facts' ? stays : (s, n) => {
        const there = n.materialIds.get(name);
        const into = there === undefined ? undefined : s.materials[there];
        return there === undefined || !into ? s : { ...s, materials: { ...s.materials, [there]: withField(into, field, m[field]) } };
      });
  }
  const focus = scene.camera.focusOn;
  const { camera, sun, render } = scene;
  for (const field of fieldsOf(camera)) {
    if (field === 'focusOn') {
      const named = focus === null ? null : (names.objects.get(focus) ?? null);
      add({ kind: 'camera' }, field, named, (s, n) => ({ ...s, camera: { ...s.camera, focusOn: named === null ? null : (n.objectIds.get(named) ?? null) } }));
    } else add({ kind: 'camera' }, field, camera[field], (s) => ({ ...s, camera: withField(s.camera, field, camera[field]) }));
  }
  for (const field of fieldsOf(sun)) add({ kind: 'sun' }, field, sun[field], (s) => ({ ...s, sun: withField(s.sun, field, sun[field]) }));
  // The exposure is shown as the pictures have it: one the scene leaves to its light changes with that light
  for (const field of fieldsOf(render)) add({ kind: 'render' }, field, field === 'exposure' ? exposureOf(scene) : render[field], (s) => ({ ...s, render: withField(s.render, field, render[field]) }));
  add({ kind: 'environment' }, 'all', scene.environment, (s) => ({ ...s, environment: scene.environment }));
  add({ kind: 'background' }, 'all', scene.background, (s) => ({ ...s, background: scene.background }));
  // Which tool wrote the file last changes with every version, and is no change of the scene
  const { file } = scene;
  for (const [of, field, shown] of [
    [{ kind: 'camera' }, 'facts', file.camera],
    [{ kind: 'sun' }, 'facts', file.sun],
    [{ kind: 'file' }, 'scenes', file.scenes],
    [{ kind: 'file' }, 'unused', file.unused],
    [{ kind: 'file' }, 'facts', file.facts.filter((f) => !f.name.startsWith('asset.'))]
  ] satisfies [Owner, string, unknown][])
    add(of, field, shown, stays);
  // Animation as a whole: its tracks by the names of what they animate
  const named = { ...scene.animation, clips: scene.animation.clips.map((c) => ({ ...c, tracks: renamed(c.tracks, names.objects, names.materials) })) };
  add({ kind: 'animation' }, 'all', named, (s, n) => ({
    ...s,
    animation: {
      ...named,
      clips: named.clips.map((c) => ({
        ...c,
        tracks: renamed(c.tracks, n.objectIds, n.materialIds),
        others: s.animation.clips.find((x) => x.name === c.name)?.others ?? []
      }))
    }
  }));
  return out;
}

/** Whether two shown values are the same (numbers within a millionth, as a file's floats come back) */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => same(Reflect.get(a, k), Reflect.get(b, k)));
  }
  return false;
}

const objectKeys = (names: Names) => new Set(names.objectIds.keys());
export const keyOf = (of: Owner, field: string) => `${of.kind}:${of.name ?? ''}|${field}`;
export const objectNamed = (path: string): Owner => ({ kind: 'object', name: path });

/** What changed from one scene to the other: objects added and removed (field "added", "removed"), then each value */
export function sceneChanges(before: SceneState, after: SceneState): ValueChange[] {
  const nb = namesOf(before);
  const na = namesOf(after);
  const kb = objectKeys(nb);
  const ka = objectKeys(na);
  const out: ValueChange[] = [];
  for (const k of ka) if (!kb.has(k)) out.push({ of: objectNamed(k), field: 'added', from: null, to: null });
  for (const k of kb) if (!ka.has(k)) out.push({ of: objectNamed(k), field: 'removed', from: null, to: null });
  const vb = valuesOf(before, nb);
  for (const [k, v] of valuesOf(after, na)) {
    const was = vb.get(k);
    if (was && !same(was.shown, v.shown)) out.push({ of: v.of, field: v.field, from: was.shown, to: v.shown });
  }
  return out;
}

/** Whether two scenes are the same: the same objects of the same files, and every value */
export function sameScene(a: SceneState, b: SceneState): boolean {
  if (a === b) return true;
  const [here, there] = [reachable(a), new Set(reachable(b))];
  return here.length === there.size && here.every((id) => there.has(id)) && sceneChanges(a, b).length === 0;
}

/** The object of `from` (and all under it, with their materials and assets) put into `into` under its parent there */
function carried(into: SceneState, from: SceneState, id: string, fromNames: Names): SceneState {
  const object = from.objects[id];
  if (!object) return into;
  const under = (at: string): string[] => [at, ...(from.objects[at]?.children ?? []).flatMap(under)];
  const ids = under(id);
  const objects = { ...into.objects };
  for (const x of ids) {
    const o = from.objects[x];
    if (o) objects[x] = o;
  }
  const materials = { ...into.materials };
  for (const m of materialsUnder(from, id)) {
    const values = from.materials[m];
    if (values && !materials[m]) materials[m] = values;
  }
  const assets = [...into.assets];
  for (const x of ids) {
    const asset = x.slice(0, x.lastIndexOf('/'));
    if (!assets.includes(asset)) assets.push(asset);
  }
  const parentPath = object.parent === null ? undefined : fromNames.objects.get(object.parent);
  const parent = parentPath === undefined ? undefined : namesOf(into).objectIds.get(parentPath);
  const above = parent === undefined ? undefined : objects[parent];
  if (parent !== undefined && above) {
    objects[parent] = { ...above, children: [...above.children, id] };
    objects[id] = { ...object, parent };
    return { ...into, objects, materials, assets };
  }
  objects[id] = { ...object, parent: null };
  return { ...into, objects, materials, assets, roots: [...into.roots, id] };
}

/**
 * The scene a model wrote (`theirs`) with what the user changed since `base` (in `ours`) put back in: the user's
 * objects added and removed, and their values. Where both changed one value, or the model changed an object the user
 * removed, or removed one the user changed, the user's stays and the model's is declined.
 */
export function mergeScenes(base: SceneState, ours: SceneState, theirs: SceneState): { scene: SceneState; declined: Declined[] } {
  const nb = namesOf(base);
  const nu = namesOf(ours);
  const nt = namesOf(theirs);
  const vb = valuesOf(base, nb);
  const vu = valuesOf(ours, nu);
  const vt = valuesOf(theirs, nt);
  const kb = objectKeys(nb);
  const ku = objectKeys(nu);
  const kt = objectKeys(nt);
  const under = (v: SceneValue, path: string) => v.of.kind === 'object' && (v.of.name === path || v.of.name?.startsWith(`${path}/`));
  /** Whether a value of the object or of one under it differs in `a` from `from` (the base) */
  const changedUnder = (path: string, a: Map<string, SceneValue>, from = vb) => [...from.values()].some((v) => under(v, path) && !same(v.shown, a.get(v.key)?.shown));
  const declined: Declined[] = [];
  let scene = theirs;
  // The user's removals
  for (const path of kb) {
    if (ku.has(path) || !kt.has(path)) continue;
    if (changedUnder(path, vt)) declined.push({ of: objectNamed(path), field: 'removed', mine: 'removed', theirs: 'changed' });
    const id = namesOf(scene).objectIds.get(path);
    if (id !== undefined) scene = withoutObject(scene, id);
  }
  // The user's additions (beside any of the model's of the same name), and what the user changed that the model
  // removed: each carried whole, with what is under it
  const carriedPaths: string[] = [];
  for (const path of [...ku].sort((a, b) => a.split('/').length - b.split('/').length)) {
    const id = nu.objectIds.get(path);
    if (id === undefined || carriedPaths.some((c) => path.startsWith(`${c}/`))) continue;
    // Added by the user, and in the model's scene as it is in the user's: the model read it after it was written back
    const added = !kb.has(path) && !(kt.has(path) && !changedUnder(path, vt, vu));
    const kept = kb.has(path) && !kt.has(path) && changedUnder(path, vu);
    if (!added && !kept) continue;
    if (kept) declined.push({ of: objectNamed(path), field: 'removed', mine: 'kept', theirs: 'removed' });
    scene = carried(scene, ours, id, nu);
    carriedPaths.push(path);
  }
  // The user's values of what was there before (what the user added came with its values)
  const names = namesOf(scene);
  for (const [k, mine] of vu) {
    const was = vb.get(k);
    if (!was || same(was.shown, mine.shown)) continue;
    const model = vt.get(k);
    if (model && !same(model.shown, was.shown) && !same(model.shown, mine.shown)) declined.push({ of: mine.of, field: mine.field, mine: mine.shown, theirs: model.shown, value: model });
    scene = mine.put(scene, names);
  }
  return { scene, declined };
}

/** The scene with the model's declined values put in after all */
export function withDeclined(scene: SceneState, declined: readonly Declined[]): SceneState {
  const names = namesOf(scene);
  return declined.reduce((s, d) => (d.value ? d.value.put(s, names) : s), scene);
}

/** Objects by their paths of names ("Table/Vase"), as a model is told of them; those not in the scene left out */
export function objectPaths(scene: SceneState, ids: readonly string[]): string[] {
  const names = namesOf(scene).objects;
  return ids.flatMap((id) => names.get(id) ?? []);
}

/** The ids of `from` as the same objects' ids in `to` (by their names), where it has them */
export function sameObjects(from: SceneState, to: SceneState, ids: readonly string[]): string[] {
  const nf = namesOf(from);
  const nt = namesOf(to);
  return ids.flatMap((id) => {
    const path = nf.objects.get(id);
    const there = path === undefined ? undefined : nt.objectIds.get(path);
    return there === undefined ? [] : [there];
  });
}

const DEG = 180 / Math.PI;

/** A rotation as the editor's panel shows it: XYZ Euler angles in degrees (three.js's order) */
function eulerDegrees([x, y, z, w]: Quat): Vec3 {
  const m11 = 1 - 2 * (y * y + z * z);
  const m12 = 2 * (x * y - z * w);
  const m13 = 2 * (x * z + y * w);
  const m22 = 1 - 2 * (x * x + z * z);
  const m23 = 2 * (y * z - x * w);
  const m32 = 2 * (y * z + x * w);
  const m33 = 1 - 2 * (x * x + y * y);
  const ey = Math.asin(Math.min(1, Math.max(-1, m13)));
  if (Math.abs(m13) < 0.9999999) return [Math.atan2(-m23, m33) * DEG, ey * DEG, Math.atan2(-m12, m11) * DEG];
  return [Math.atan2(m32, m22) * DEG, ey * DEG, 0];
}

const rounded = (v: unknown, digits: number): unknown =>
  typeof v === 'number' ? Math.round(v * 10 ** digits) / 10 ** digits || 0 : Array.isArray(v) ? v.map((x) => rounded(x, digits)) : v;

const isQuat = (v: unknown): v is Quat => Array.isArray(v) && v.length === 4 && v.every((x) => typeof x === 'number');

/**
 * A value as the editor's panels show it, so a person or a model reads what the user saw: a rotation in degrees (to a
 * tenth), the camera's field of view as a focal length in whole mm, other numbers to three places; and its unit
 */
export function displayed(of: Owner, field: string, v: unknown): { value: unknown; unit?: '°' | 'mm' } {
  if (of.kind === 'object' && field === 'rotation' && isQuat(v)) return { value: rounded(eulerDegrees(v), 1), unit: '°' };
  if (of.kind === 'camera' && field === 'fovY' && typeof v === 'number') return { value: Math.round(focalLength(v)), unit: 'mm' };
  return { value: rounded(v, 3) };
}

/** Changes listed in a note at most: the rest are counted */
const NOTE_CHANGES = 30;

/** Whose value it is, as a note names it */
const ownerText = (of: Owner) => (of.name === undefined ? of.kind : `${of.kind} ${JSON.stringify(of.name)}`);

/** A field as a note names it: the camera's field of view as the focal length the panel shows */
const fieldText = (of: Owner, field: string) => (of.kind === 'camera' && field === 'fovY' ? 'focal length' : field);

/** A value as a note gives it: as the panel shows it, with its unit */
function noteValue(of: Owner, field: string, v: unknown): string {
  const { value, unit } = displayed(of, field, v);
  const text = (x: unknown): string => (typeof x === 'number' ? String(x) : Array.isArray(x) ? `[${x.map(text).join(', ')}]` : typeof x === 'string' ? x : JSON.stringify(x));
  return `${text(value)}${unit === 'mm' ? ' mm' : (unit ?? '')}`;
}

/**
 * What the user changed in a scene in the editor since the model last knew it (`before`), as the model is told with
 * the next message: each change as the panels show it, and what is selected (the ids of `after`'s objects); '' when
 * nothing changed. name: the file, as the model names it; tookBack: the user took back what the last answer changed
 * (lib/scene/turn.ts), so the changes are not wishes of their own
 */
export function changesNote(name: string, before: SceneState, after: SceneState, selected: readonly string[], tookBack = false): string {
  const changes = sceneChanges(before, after);
  if (!changes.length) return '';
  const lines = changes
    .slice(0, NOTE_CHANGES)
    .map((c) => `- ${ownerText(c.of)}: ${c.field === 'added' || c.field === 'removed' ? c.field : `${fieldText(c.of, c.field)} ${noteValue(c.of, c.field, c.from)} → ${noteValue(c.of, c.field, c.to)}`}`);
  if (changes.length > NOTE_CHANGES) lines.push(`- and ${changes.length - NOTE_CHANGES} more changes`);
  const chosen = objectPaths(after, selected).map((path) => JSON.stringify(path));
  return [
    tookBack
      ? `The user took back what your last answer changed in ${name} in the editor. What differs from what you last read or wrote:`
      : `The user changed ${name} in the editor since you last read or wrote it:`,
    ...lines,
    ...(chosen.length ? [`Selected in the editor: ${chosen.length === 1 ? 'object' : 'objects'} ${chosen.join(', ')}.`] : []),
    "Read the file again before changing it. Where you and the user change the same value, the user's value stays."
  ].join('\n');
}
