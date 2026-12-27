// What a file says of the things bpy does have, that bpy has no place for and that shows: it is told when the file is
// opened, as the kinds and the modifiers bpy lacks are
import { nameOf } from './smooth';
import type { Rec } from './rec';

/** An object that a ray of some kind passes by, that cuts a hole or only takes shadows; and those of a light, which are so from the start */
const SEEN = 0x7f8;
export const LIGHT_SEEN = 0x408;
const LIGHT = 10;
const PROFILE = 2;
/** A light's own nodes: these two and the link between them */
const LIGHT_NODES = ['ShaderNodeEmission', 'ShaderNodeOutputLight'];
const DOF = 1;
const TRANSPARENT = 1;
const MOTION_BLUR = 1 << 14;
/** Where the picture of an image is not one file */
const SOURCES: Record<number, string | undefined> = { 2: 'the sequence of pictures', 3: 'the movie', 6: 'the tiles (UDIM)' };
/** How Blender shows a new scene */
const LOOK = [['view_transform', 'AgX'], ['look', 'None']] as const;
const LIGHTNESS = [['exposure', 0], ['gamma', 1]] as const;
const BUILT_IN = '<builtin>';

/** code: the two letters the ID's kind goes by */
export function beyond(r: Rec, code: string): string[] {
  const name = nameOf(r);
  const say = (when: boolean, what: string): string[] => (when ? [`${what} ${name}`] : []);
  switch (code) {
    case 'OB': {
      const usual = r.num('type') === LIGHT ? LIGHT_SEEN : 0;
      return [
        ...say(!!r.to('rigidbody_object'), 'the rigid body of'), ...say((r.to('pd')?.num('forcefield') ?? 0) > 0, 'the force field of'), ...say((r.num('restrictflag') & SEEN) !== usual, 'which rays see'),
        ...say(!!r.to('light_linking'), 'which objects are lit by')
      ];
    }
    case 'CU': {
      const font = r.id('vfont');
      return [
        ...say(r.num('bevel_mode') === PROFILE, 'the bevel profile of'),
        ...say((font?.text('name') ?? BUILT_IN) !== BUILT_IN, `the font ${font ? nameOf(font) : ''} of the text`)
      ];
    }
    case 'AR': return say(bones(r).some((b) => b.num('segments') > 1), 'the bending bones of');
    case 'LA': {
      const nodes = r.to('nodetree')?.list('nodes') ?? [];
      const plain = nodes.every((n) => LIGHT_NODES.includes(n.text('idname')) && n.list('inputs').every((s) => s.pointer('link') === 0n || s.text('identifier') === 'Surface') && strength(n) === 1);
      return say(!plain, 'the nodes of the light');
    }
    case 'CA': return say((r.inner('dof').num('flag') & DOF) !== 0, 'the depth of field of the camera');
    case 'IM': return say(SOURCES[r.num('source')] !== undefined, `${SOURCES[r.num('source')] ?? ''} of the image`);
    case 'SC': {
      const view = r.inner('view_settings');
      const set = [...LOOK.filter(([f, v]) => view.text(f) !== v).map(([f]) => view.text(f)), ...LIGHTNESS.filter(([f, v]) => view.num(f) !== v).map(([f]) => `${f} ${Number(view.num(f).toFixed(3))}`)];
      return [
        ...say(set.length > 0, `the look (${set.join(', ')}) of`), ...say(!!r.id('compositing_node_group') || (r.has('nodetree') && r.num('use_nodes') !== 0 && !!r.to('nodetree')), 'the compositing of'), ...say((r.to('ed')?.list('seqbase').length ?? 0) > 0, 'the video edit of'),
        ...say(r.inner('r').num('alphamode') === TRANSPARENT, 'the transparent background of'), ...say((r.inner('r').num('mode') & MOTION_BLUR) !== 0, 'the motion blur of')
      ];
    }
    default: return [];
  }
}

/** The IDs whose keys bpy has */
const MOVED = ['OB', 'CU', 'KE'];
const [CYCLES, REPLACE] = [4, 0];
const [CONSTANT, LINEAR, BEZIER] = [0, 1, 2];
const [AUTO, CLAMPED] = [1, 4];
/** What moves it that bpy does not work out: its drivers, its keys where bpy has none on its kind, how its strips go over each other */
export function beyondMoves(r: Rec, code: string): string[] {
  const name = nameOf(r);
  const own = r.has('adt') ? r.to('adt') : undefined;
  const nodes = r.has('nodetree') ? r.to('nodetree')?.to('adt') : undefined;
  const has = (a: Rec) => a.pointer('action') !== 0n || a.list('nla_tracks').some((t) => t.list('strips').length > 0);
  const blends = (own?.list('nla_tracks') ?? []).some((t) => t.list('strips').some((s) => s.num('blendmode') !== REPLACE || s.num('blendin') || s.num('blendout') || (s.num('flag') & (REVERSED | OWN_INFLUENCE | OWN_TIME)) !== 0 || s.num('type') !== 0));
  return [
    ...([own, nodes].some((a) => a?.list('drivers').length) ? [`the drivers of ${name}`] : []),
    ...((own && !MOVED.includes(code) && has(own)) || (nodes && has(nodes)) ? [`the animation of the ${KIND[code] ?? 'data'} ${name}`] : []),
    ...(own && MOVED.includes(code) && blends ? [`how the NLA strips of ${name} blend`] : []),
    ...(code === 'AC' ? beyondKeys(r).map((what) => `${what} of the action ${name}`) : [])
  ];
}
const KIND: Record<string, string | undefined> = { MA: 'material', LA: 'light', CA: 'camera', WO: 'world', SC: 'scene', AR: 'armature', NT: 'group of nodes', ME: 'mesh', MB: 'metaball', LT: 'lattice', TE: 'texture' };
const [REVERSED, OWN_INFLUENCE, OWN_TIME] = [16, 32, 64];
function beyondKeys(r: Rec): string[] {
  const curves = r.each('strip_keyframe_data_array').flatMap((d) => d.each('channelbag_array')).flatMap((b) => b.each('fcurve_array'));
  const keys = curves.flatMap((c) => c.many('bezt'));
  return [
    ...(curves.some((c) => c.list('modifiers').some((m) => m.num('type') !== CYCLES)) ? ['the modifiers (but Cycles) on the curves'] : []),
    ...(curves.some((c) => c.num('extend') !== 0) ? ['the straight way on beyond the keys'] : []),
    ...(keys.some((k) => ![CONSTANT, LINEAR, BEZIER].includes(k.num('ipo'))) ? ['the easing between keys (they go on as BEZIER)'] : []),
    ...(keys.some((k) => k.num('ipo') === BEZIER && ['h1', 'h2'].some((h) => ![AUTO, CLAMPED].includes(k.num(h)))) ? ['the handles set by hand on the keys'] : [])
  ];
}
const strength = (node: Rec): number => node.list('inputs').find((s) => s.text('identifier') === 'Strength')?.to('default_value')?.num('value') ?? 1;
const bones = (r: Rec): Rec[] => {
  const all = (list: Rec[]): Rec[] => list.flatMap((b) => [b, ...all(b.list('childbase'))]);
  return all(r.list('bonebase'));
};
