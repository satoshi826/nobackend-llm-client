// A .blend file as a model the app's views show (sandbox/blend-view.js), and what of it that model is without. Read in the
// sandbox, on a page that reaches no address, in a worker of its own: the file is someone else's, and one made to take
// all the time or memory there is takes the page's, which is then removed. Loaded only when a .blend is first shown
// oxlint-disable-next-line import/default -- with ?raw, its text
import view from '../../../sandbox/blend-view.js?raw';
import { fromBase64, toBase64 } from '../base64';
import { isOneOf, isRecord, listOf } from '../parse';
import { BPY_FILES } from '../../../sandbox/shell-protocol';
import { inspectPage } from './inspect';
import { pythonFile } from './python';

/** What a model can be without (src/lib/bpy/shown.ts) */
const LOST = ['modifier', 'nodes', 'material', 'object', 'motion', 'constraint', 'physics', 'picture', 'font', 'world'] as const;
export type Lost = { kind: (typeof LOST)[number]; name: string };
/** Why there is none: a Blender too old saved the file, it is broken (how, in English), or it took too long or too much */
export type NoModel = { why: 'old'; version: string } | { why: 'broken'; detail: string } | { why: 'heavy' };
export type BlendModel = { glb: Blob; lost: Lost[] } | NoModel;

const MOST_LOST = 200;
/** How long one may take, in ms: scenes of 1,500 objects take one to three seconds */
const MODEL_MS = 60_000;
/** How much longer the page is waited for: one whose process ended, out of memory, answers no more, and its clock stands */
const GONE_MS = 10_000;
/** The largest model taken from the sandbox */
const MOST_BYTES = 300 * 1024 * 1024;
const page = (changes: string, plain: boolean): string => `<!doctype html><meta charset="utf-8"><title>.blend</title><script type="module">import { start } from './blend-view.js';\nstart(${changes}, ${plain});</script>`;
const SCRIPT = 'for (let i = 0; i < 400 && !window.blendShown; i++) await new Promise((r) => setTimeout(r, 5));\nreturn window.blendShown ? await window.blendShown : JSON.stringify({ error: "the page did not start" });';

/** A picture or a font a file names by where it lies from it ('tex/wood.png', '../wood.png'), where it is there */
type Beside = (path: string) => Promise<Blob | undefined>;

/** Runs the page with a file; made: what came of it, told: what was said of that. plain: for another program, not for the app's views */
async function run(file: Blob, beside: Beside, changes: Record<string, Blob>, first?: (glb: Blob) => void, plain = false): Promise<{ made: Blob | undefined; told: string; no: string | undefined }> {
  const parts = await Promise.all(Object.values(BPY_FILES).map(async (name) => [name, await pythonFile(name)] as const));
  let told = '';
  const api = {
    files: {
      list: async () => [],
      read: async (name: string) => {
        // One it names by its place on its maker's machine is not here
        const found = name.startsWith('//') ? await beside(name.slice(2).replaceAll('\\', '/')) : undefined;
        return found ? toBase64(new Uint8Array(await found.arrayBuffer())) : null;
      },
      async write(name: string, text: string) {
        if (name === 'lost.json') told = text;
        else first?.(new Blob([fromBase64(text)], { type: 'model/gltf-binary' }));
      }
    }
  };
  const files = { 'blend-view.js': view, 'file.blend': file, ...changes, ...Object.fromEntries(parts.flatMap(([name, blob]) => (blob ? [[name, blob]] : []))) };
  const r = await inspectPage(page(JSON.stringify(Object.keys(changes)), plain), { path: 'index.html', files, api }, { waitMs: 0, script: SCRIPT, scriptMs: MODEL_MS, scriptAlone: true, reach: 'none', signal: AbortSignal.timeout(MODEL_MS + GONE_MS) });
  return { made: r.scriptBytes, told, no: r.scriptResult };
}

/** first: is given the model with its materials in one color each, when drawing the pictures that some take is still to come */
export async function blendModel(file: Blob, beside: Beside, first?: (glb: Blob) => void): Promise<BlendModel> {
  const { made, told, no } = await run(file, beside, {}, first);
  if (made) return made.size > MOST_BYTES ? { why: 'heavy' } : { glb: made, lost: parseLost(told) };
  return parseNoModel(no);
}

/** The file as a .glb for another program: without what only the app's views read of a model (src/lib/bpy/shown.ts exported) */
export async function exportedBlend(file: Blob, beside: Beside): Promise<Blob | NoModel> {
  const { made, no } = await run(file, beside, {}, undefined, true);
  if (made) return made.size > MOST_BYTES ? { why: 'heavy' } : made;
  return parseNoModel(no);
}

/** What was changed and the file does not take (src/lib/bpy/outside.ts) */
const UNTAKEN = ['mesh', 'added', 'copy', 'place', 'material', 'motion'] as const;
export type Untaken = { what: (typeof UNTAKEN)[number]; name: string };

/** A .blend file with what was changed in the model that shows it: that model's GLB before and after */
export async function editedBlend(file: Blob, beside: Beside, was: Blob, now: Blob): Promise<{ file: Blob; untaken: Untaken[] } | NoModel> {
  const { made, told, no } = await run(file, beside, { 'was.glb': was, 'now.glb': now });
  return made ? { file: made, untaken: parseUntaken(told) } : parseNoModel(no);
}

function parsed(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return undefined;
  }
}
/** What the page told, taken only in its shape */
export const parseLost = (text: string): Lost[] =>
  listOf(parsed(text)).slice(0, MOST_LOST).flatMap((x) => (isRecord(x) && isOneOf(LOST, x.kind) && typeof x.name === 'string' ? [{ kind: x.kind, name: x.name.slice(0, 200) }] : []));
export const parseUntaken = (text: string): Untaken[] =>
  listOf(parsed(text)).slice(0, MOST_LOST).flatMap((x) => (isRecord(x) && isOneOf(UNTAKEN, x.what) && typeof x.name === 'string' ? [{ what: x.what, name: x.name.slice(0, 200) }] : []));
export function parseNoModel(text: string | undefined): NoModel {
  const v = parsed(text);
  if (!isRecord(v) || v.why === 'heavy') return { why: 'heavy' };
  if (v.why === 'old' && typeof v.version === 'string' && /^\d+\.\d+$/.test(v.version)) return { why: 'old', version: v.version };
  const detail = typeof v.detail === 'string' ? v.detail : typeof v.error === 'string' ? v.error : '';
  return { why: 'broken', detail: detail.slice(0, 300) };
}

/** What the model is without, for an LLM that looks at it: none, or one line */
export function lostSaid(lost: readonly Lost[]): string {
  const names = (kind: Lost['kind']) => lost.flatMap((x) => (x.kind === kind ? [x.name] : []));
  const some = LOST.flatMap((kind) => {
    const all = names(kind);
    return all.length ? [`${SAID[kind]}: ${all.slice(0, MOST_SAID).join(', ')}${all.length > MOST_SAID ? ` and ${all.length - MOST_SAID} more` : ''}`] : [];
  });
  return some.length ? `Not shown of the .blend, which Blender shows: ${some.join('; ')}.` : '';
}
const MOST_SAID = 12;
const SAID: Record<Lost['kind'], string> = {
  modifier: 'modifiers',
  nodes: 'geometry nodes',
  material: "materials' nodes",
  object: 'objects',
  motion: 'movement',
  constraint: 'constraints',
  physics: 'physics',
  picture: 'pictures not found',
  font: 'fonts not found',
  world: "the world's sky"
};

/** Why there is no model, for an LLM */
export function noModelSaid(no: NoModel): string {
  if (no.why === 'old') return `Blender ${no.version} saved this .blend, and only files of Blender 5.0 and later can be read here: opened and saved again in Blender 5, it can be`;
  if (no.why === 'heavy') return 'this .blend takes too long or too much memory to show here';
  return `this .blend could not be read${no.detail && `: ${no.detail}`}`;
}
