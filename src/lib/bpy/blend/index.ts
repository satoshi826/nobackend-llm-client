// .blend files for a session: opening one, and saving over it or anew. This part is loaded only when a run has to do with one
import { BpyError, pack, unpack, VectorFont, type Blend, type ID, type ImageFile } from './core';
import { BrokenFile } from './bytes';
import { setFace } from './curve';
import { writeBlend } from './file';
import { setPicture } from './image';
import { saveOver } from './keep';
import { readBlendFile } from './read';
import { writeBlendFile, type Written } from './write';
import type { Known } from './writer';

/** The file a session was opened from or saved to last: what bpy has no place for is still in it */
export interface Origin {
  bytes: Uint8Array;
  known: Known;
}
export interface Opened {
  blend: Blend;
  origin: Origin;
  /** What bpy did not take of the file */
  left: string[];
  /** The files beside it that its images and fonts name, as they name them (`//textures/wood.png`) */
  beside: string[];
  /** Gives them those that were there; tells which are still missing */
  give(files: Map<string, Uint8Array>): string[];
}

const wrong = (e: unknown): string => (e instanceof BrokenFile ? e.message : `its parts do not fit together (${e instanceof Error ? e.message : String(e)})`);
/** The most bytes a file may hold unpacked: a small one can be made to hold any number */
const MOST = 256 * 1024 * 1024;

const isRaw = (bytes: Uint8Array): boolean => bytes[0] === 'B'.charCodeAt(0);
function unpacked(bytes: Uint8Array): Uint8Array {
  const out = unpack(bytes, MOST);
  if (typeof out === 'string') throw new BrokenFile(out);
  return out;
}

export function openBlend(path: string, packed: Uint8Array): Opened {
  try {
    const bytes = isRaw(packed) ? packed : unpacked(packed);
    const { blend, known, left, files } = readBlendFile(bytes);
    const beside = new Map<ID, ImageFile | Uint8Array>();
    return {
      blend, left, origin: { bytes, known: { ...known, beside } }, beside: [...new Set(files.map((i) => i.path).filter(Boolean))],
      give: (found) => files.flatMap((i) => {
        if (i instanceof VectorFont) {
          if (!setFace(i, found.get(i.path), false) || !i.bytes) return [`the font ${i.name} (${i.path}), whose texts are drawn in the built-in one`];
          beside.set(i, i.bytes);
          return [];
        }
        if (!setPicture(i, found.get(i.path), false) || !i.file) return [`the picture of the image ${i.name}${i.path && ` (${i.path})`}`];
        beside.set(i, i.file);
        return [];
      })
    };
  } catch (e) {
    throw Object.assign(new BpyError('RuntimeError', `Error: Cannot read file "${path}": ${wrong(e)}`), { cause: e });
  }
}

/** moved: the file goes to another folder than its origin is in, where the files beside that are not */
export function saveBlend(blend: Blend, { compress, origin, moved }: { compress: boolean; origin?: Origin; moved: boolean }): { bytes: Uint8Array; origin?: Origin; left: string[] } {
  // Made anew it has nothing that bpy does not, and the next time it is made anew again
  const { file, known, left } = origin ? over(origin, blend, moved) : writeBlendFile(blend);
  const bytes = writeBlend(file);
  return { bytes: compress ? pack(bytes) : bytes, ...(origin && { origin: { bytes, known } }), left };
}
function over({ bytes, known }: Origin, blend: Blend, moved: boolean): Written {
  try {
    return saveOver(bytes, blend, { ...known, ...(moved && { beside: new Map() }) });
  } catch (e) {
    throw new BpyError('RuntimeError', `Error: Cannot save over the .blend file that was opened: ${wrong(e)}`);
  }
}
/** This part, as a session is given it */
export interface BlendPart {
  openBlend: typeof openBlend;
  saveBlend: typeof saveBlend;
}
