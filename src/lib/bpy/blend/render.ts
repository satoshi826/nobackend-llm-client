// The settings of baking, which the scene has fields for, and of Cycles, which are properties of it
import { plain, RENDER_RNA, type Obj, type Scene } from './core';
import { groupOf, readProps, T } from './props';
import type { Fields, Rec } from './rec';
import { cyclesChoices, getProps, rnaPlaces, setProps } from './tables';
import type { BlendWriter } from './writer';

const BAKE = 'BakeSettings';
const GROUP = 'cycles';
/** The axes that the colors of a baked normal stand for, in one field */
const AXES = ['normal_r', 'normal_g', 'normal_b'];
const DIRECTIONS = ['POS_X', 'POS_Y', 'POS_Z', 'NEG_X', 'NEG_Y', 'NEG_Z'];
const bakeOf = (scene: Rec): Rec => scene.inner('r').inner('bake');

export function writeRender(w: BlendWriter, scene: Rec, s: Scene): void {
  setProps([scene], rnaPlaces(BAKE), [...s.bake].filter(([k]) => !AXES.includes(k)));
  const bake = bakeOf(scene);
  const axes = bake.nums('normal_swizzle');
  bake.set({ normal_swizzle: AXES.map((k, i) => (s.bake.has(k) ? DIRECTIONS.indexOf(String(s.bake.get(k))) : (axes[i] ?? 0))), cage_object: w.of(s.bakeCage) });
  const all = [...s.cycles].flatMap(([k, v]): Fields[] => {
    const data = numberOf(k, plain(v));
    return data ? [{ name: k, ...data }] : [];
  });
  // Also when there are none, so that others the file has beside them stay
  scene.inner('id').set({ system_properties: w.data('IDProperty', groupOf(w, '', [groupOf(w, GROUP, all)])) });
}
function numberOf(name: string, v: unknown): Fields | undefined {
  const kind = RENDER_RNA.CyclesRenderSettings?.[name]?.t;
  if (kind === 'float') return { type: T.float, data: { val: new Int32Array(new Float32Array([Number(v)]).buffer)[0] ?? 0 } };
  if (kind === 'int' || kind === 'bool') return { type: T.int, data: { val: Number(v) } };
  const choice = kind === 'enum' ? cyclesChoices(name)[String(v)] : undefined;
  return typeof choice === 'number' ? { type: T.int, data: { val: choice } } : undefined;
}

export function readRender(r: Rec, s: Scene, objectOf: (r: Rec | undefined) => Obj | null): void {
  const bake = bakeOf(r);
  const axes = bake.nums('normal_swizzle');
  const now = new Map([...getProps([r], rnaPlaces(BAKE)), ...AXES.map((k, i): [string, unknown] => [k, DIRECTIONS[axes[i] ?? 0]])]);
  for (const [k, { d }] of Object.entries(RENDER_RNA[BAKE] ?? {})) if (now.get(k) !== undefined && now.get(k) !== d) s.bake.set(k, now.get(k));
  s.bakeCage = objectOf(bake.id('cage_object'));
  const cycles = readProps(r.inner('id').to('system_properties')).get(GROUP);
  for (const [k, v] of Object.entries(cycles ?? {})) {
    const kind = RENDER_RNA.CyclesRenderSettings?.[k]?.t;
    const x = plain(v);
    const value = kind === 'enum' ? Object.entries(cyclesChoices(k)).find(([, n]) => n === x)?.[0] : kind === 'bool' ? Boolean(x) : kind === 'int' ? x : kind === 'float' ? Number(x) : undefined;
    if (value !== undefined) s.cycles.set(k, value);
  }
}
