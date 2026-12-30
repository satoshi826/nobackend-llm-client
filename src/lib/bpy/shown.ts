// A .blend file as the glTF model that shows it, and what of it that model is without; and the file with what was changed
// in that model. For where no script runs, and so without a Python
import { Session } from './api';
import type { BlendPart } from './blend/index';
import { takeMotion } from './change-motion';
import { evalNotes } from './eval-notes';
import { exportGltf } from './gltf';
import { evaluatedShapes, evaluatedSurface } from './modifiers';
import { readGltf } from './gltfread';
import { givePictures, isBlend, openBlendFile, picturesBeside, saveBlendFile } from './operators/blend-file';
import { fingerprints, takeChanges, type Untaken } from './outside';
import type { MeshData } from './mesh';
import { AS_IT_STANDS } from './roundtrip';
import { BpyError, type Blend, Mesh, type Obj } from './scene';
import type { OwnScene } from './own';
import { tellLight } from './shown-light';
import { ShownMaterials } from './shown-materials';
import { isRecord } from './values';

/** What a model of a file can be without */
export const LOST = ['modifier', 'nodes', 'material', 'object', 'motion', 'constraint', 'physics', 'picture', 'font', 'world'] as const;
export type Lost = { kind: (typeof LOST)[number]; name: string };
export interface Shown {
  glb: Uint8Array;
  lost: Lost[];
}
/** Why a file cannot be shown: saved by a Blender too old for this one, too large, or broken (what is wrong with it, in English) */
export type NotShown = { why: 'old'; version: string } | { why: 'heavy' } | { why: 'broken'; detail: string };

/**
 * How what bpy says it left out is told where a file is only looked at: which kind it is, and its name. What shows in
 * no view (a sound, a text, how a render is finished) is not told
 */
const TOLD: [RegExp, Lost['kind']][] = [
  [/^.*?\bmodifiers? (.+?)(?: of (.+))?$/, 'modifier'],
  [/^the sculpted detail .*? of the mesh (.+)$/, 'modifier'],
  [/^(?:the geometry nodes? .+? of|the group of nodes|the node .+? of|nodes of the type) (.+)$/, 'nodes'],
  [/^the constraint (.+?) of (.+)$/, 'constraint'],
  [/^(?:the rigid body of|the force field of|the particles) (.+)$/, 'physics'],
  [/^(?:the picture of|the sequence of pictures of|the movie of|the tiles \(UDIM\) of) the image (.+?)(?: \(.*\))?$/, 'picture'],
  [/^the font (.+?) \(.*$/, 'font'],
  [/^(?:the animation of (?:the mesh|the nodes of the light)|the NLA strips of|the drivers of|the movement of .+? of|the old noise .+? of the action|the i\w+ .*?of|the bending bones of) (.+?)(?: that are no plain ones.*| \(.*\))?$/, 'motion'],
  [/^(?:the drawing|the surface|the hair|the point cloud|the volume|from another file,|what the object|the bevel profile of) (.+?)(?: shows)?$/, 'object']
];
const toldOf = (left: string): Lost[] => {
  for (const [what, kind] of TOLD) {
    const m = what.exec(left);
    if (m?.[1]) return [{ kind, name: m[2] ? `${m[2]} (${m[1]})` : m[1] }];
  }
  return [];
};
/** The modifiers that were not worked out, as evaluating them noted */
const unworked = (note: string): Lost[] => {
  const m = /^Warning: (?:this bpy does not work out .*?modifier "(.+?)" \(\w+\) of "(.+?)"|the modifier "(.+?)" of "(.+?)" is not worked out)/.exec(note);
  return m ? [{ kind: 'modifier', name: `${m[2] ?? m[4]} (${m[1] ?? m[3]})` }] : [];
};
/** Nodes of a world that light with a picture or a sky */
const SKIES = new Set(['ShaderNodeTexEnvironment', 'ShaderNodeTexSky', 'ShaderNodeTexImage']);

const PATH = '/file.blend';
/** How long the pictures of materials may take, in ms */
const DRAW_MS = 8000;

/** Whether one mesh cuts another in it, which takes Manifold (mod-boolean.ts) */
const cuts = (blend: Blend): boolean => blend.objects.some((o) => o.modifiers.some((m) => m.type === 'BOOLEAN')) || blend.node_groups.some((g) => g.nodes.some((n) => n.idname === 'GeometryNodeMeshBoolean'));

/**
 * beside: gives those of the pictures and fonts that lie beside the file, by the names it has for them. first: is given
 * the model as it is before what its materials draw is worked out, which takes longer than all the rest, if there is any.
 * manifold: loads it (givenParts), for a file that needs it
 */
export const shown = (part: BlendPart, file: Uint8Array, beside: Beside, first?: (glb: Uint8Array) => void, manifold?: () => Promise<void>): Promise<Shown | NotShown> => model(part, file, beside, true, first, manifold);

/**
 * The file as a .glb for another program: as shown() has it, but with nothing of what only this app's views read (its
 * light and finish in the scene's extras, area lights, how wide a lamp is, the light under a surface: own in gltf.ts)
 */
export const exported = async (part: BlendPart, file: Uint8Array, beside: Beside, manifold?: () => Promise<void>): Promise<Uint8Array | NotShown> => {
  const made = await model(part, file, beside, false, undefined, manifold);
  return 'glb' in made ? made.glb : made;
};

type Beside = (names: string[]) => Promise<Map<string, Uint8Array>>;

async function model(part: BlendPart, file: Uint8Array, beside: Beside, own: boolean, first?: (glb: Uint8Array) => void, manifold?: () => Promise<void>): Promise<Shown | NotShown> {
  if (!isBlend(file)) return { why: 'broken', detail: 'it is no .blend file' };
  const s = new Session(Infinity, part);
  try {
    openBlendFile(s, PATH, file);
  } catch (e) {
    if (!(e instanceof BpyError)) throw e;
    // As unpacking says of one that holds too much
    if (/ more than \d+ MB unpacked$/.test(e.message)) return { why: 'heavy' };
    return isRecord(e.cause) && typeof e.cause.version === 'string' ? { why: 'old', version: e.cause.version } : { why: 'broken', detail: e.message };
  }
  const names = picturesBeside(s);
  givePictures(s, names.length ? await beside(names) : new Map<string, Uint8Array>());
  const { blend } = s;
  if (manifold && cuts(blend)) await manifold();
  // What a render leaves out does not belong to what the file shows either
  for (const c of blend.collections) if (c.hideRender) c.hideViewport = true;
  for (const o of blend.objects) if (o.hideRender) o.hidden = true;
  // Its light, its picture's size and finish and how fast it runs, told as this app's own scenes tell them
  const { scene } = blend;
  const worldLost = own && tellLight(blend).worldLost;
  const animation = scene.props.get('animation');
  if (own) scene.props.set('animation', { fps: scene.fps / scene.fpsBase, ...(isRecord(animation) && animation) } satisfies OwnScene['animation']);
  evalNotes.clear();
  const meshes = new Map<Obj, MeshData>();
  const evaluate: typeof evaluatedSurface = (o, d, posed) => {
    const made = meshes.get(o) ?? (d instanceof Mesh ? evaluatedShapes(o, d, posed) : undefined) ?? evaluatedSurface(o, d, posed);
    meshes.set(o, made);
    return made;
  };
  const materials = new ShownMaterials(Date.now);
  const made = (): Uint8Array => exportGltf(blend, { ...AS_IT_STANDS, useVisible: true, extras: true, own }, '', evaluate, undefined, materials)[0]?.bytes ?? new Uint8Array();
  let glb = made();
  if (materials.waits) {
    first?.(glb);
    materials.draw(Date.now() + DRAW_MS);
    glb = made();
  }
  const lost = [
    ...(s.openBlend?.left ?? []).flatMap(toldOf),
    ...[...evalNotes].flatMap(unworked),
    ...[...materials.lost].map(([name, what]): Lost => ({ kind: 'material', name: what.size ? `${name} (${[...what].join(', ')})` : name })),
    ...(worldLost && scene.world?.nodes.some((n) => SKIES.has(n.idname)) ? [{ kind: 'world', name: scene.world.name } as const] : [])
  ];
  evalNotes.clear();
  return { glb, lost: [...new Map(lost.map((x) => [`${x.kind} ${x.name}`, x])).values()] };
}

/** A .blend file with what was changed in the model of it, and what of that it did not take */
export interface Edited {
  file: Uint8Array;
  untaken: Untaken[];
}
/**
 * was: the GLB that shows the file, as a tool wrote it before it changed anything; now: the one it wrote after. All else in the file stays as it is
 */
export async function edited(part: BlendPart, file: Uint8Array, beside: (names: string[]) => Promise<Map<string, Uint8Array>>, was: Uint8Array, now: Uint8Array): Promise<Edited> {
  const s = new Session(Infinity, part);
  openBlendFile(s, PATH, file, true);
  const names = picturesBeside(s);
  givePictures(s, names.length ? await beside(names) : new Map<string, Uint8Array>());
  const [before, after] = [was, now].map((glb) => readGltf('/a.glb', new Map([['/a.glb', glb]])));
  if (!before || !after) throw new Error('no model');
  const untaken = [...takeChanges(s.blend, after, fingerprints(before, { meshes: false }), { sized: true }), ...takeMotion(s.blend, before, after)];
  saveBlendFile(s, PATH, file[0] !== PLAIN, false);
  const [out] = s.takeFiles();
  if (!out) throw new Error('no file was written');
  return { file: out.bytes, untaken };
}
/** The first byte of a file that is not packed: B, of BLENDER */
const PLAIN = 0x42;
