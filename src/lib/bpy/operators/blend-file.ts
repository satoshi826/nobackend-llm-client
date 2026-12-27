// The session's side of .blend files: what reads and writes them (blend/) is a part of its own, there only in a run
// that names such a file
import { everyCurve } from '../animation';
import { held } from '../held';
import { beyondDrivers } from '../drivers';
import type { Session } from '../api';
import type { BlendPart, Opened, Origin } from '../blend/index';
import { settled } from '../bones';
import { BpyError } from '../scene';

/** The .blend file a session was opened from: what bpy has no place for stays in it */
export interface OpenBlend {
  path: string;
  origin: Origin;
  left: string[];
  /** Until its pictures were given, those that lie beside it */
  opened?: Opened;
}

/** How such a file begins: `BLENDER`, or that packed with zstd or gzip */
const STARTS = [[0x42, 0x4c, 0x45, 0x4e, 0x44, 0x45, 0x52], [0x28, 0xb5, 0x2f, 0xfd], [0x1f, 0x8b]];
/** By its first bytes, whatever its name. Files this bpy named so before it wrote them hold glTF */
export const isBlend = (bytes: Uint8Array | undefined): bytes is Uint8Array => bytes !== undefined && STARTS.some((start) => start.every((x, i) => bytes[i] === x));
export const isBlendName = (path: string): boolean => /\.blend$/i.test(path);

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);
const MOST_NAMED = 12;
const named = (all: string[]): string => all.slice(0, MOST_NAMED).join(', ') + (all.length > MOST_NAMED ? `, and ${all.length - MOST_NAMED} more` : '');
const partOf = (s: Session, what: string): BlendPart => {
  if (!s.blendPart) throw new BpyError('RuntimeError', `Error: ${what}: what works with .blend files was not loaded, as nothing in this run names one. Write the file's name in the script or among the arguments, with its .blend.`);
  return s.blendPart;
};

export function openBlendFile(s: Session, path: string, bytes: Uint8Array): void {
  const opened = partOf(s, `Cannot read file "${path}"`).openBlend(path, bytes);
  s.blend = opened.blend;
  s.openBlend = { path, origin: opened.origin, left: opened.left, opened };
}
/** The names of the pictures that lie beside the file just opened */
export const picturesBeside = (s: Session): string[] => s.openBlend?.opened?.beside ?? [];
/** What the file's keys and drivers move that this bpy has not */
const unmoved = (s: Session): string[] => s.blend.animated.flatMap((o) => {
  const paths = [...new Set(everyCurve(o).map((c) => c.path))].filter((path) => held(o, path)?.lacking);
  const drivers = beyondDrivers(o);
  return [...(drivers.length ? [`the drivers of ${o.name} (${drivers.join(', ')})`] : []), ...(paths.length ? [`the movement of ${paths.join(', ')} of ${o.name}`] : [])];
});
/** Takes those that were there, by these names, and tells the script what was not taken of the file */
export function givePictures(s: Session, files: Map<string, Uint8Array>): void {
  const open = s.openBlend;
  if (!open?.opened) return;
  open.left = [...open.left, ...open.opened.give(files), ...unmoved(s)];
  delete open.opened;
  if (open.left.length) s.messages.push(`Warning: this bpy does not have, and so did not take from "${nameOf(open.path)}": ${named(open.left)}. Saving to a .blend keeps them in the file.`);
}

export function saveBlendFile(s: Session, path: string, compress: boolean, copy: boolean): void {
  // Bones being edited are saved as they are now, and go on being edited
  for (const a of s.blend.armatures) if (a.editBones) a.bones = settled(a.editBones);
  const open = s.openBlend;
  const { bytes, origin, left } = partOf(s, `Cannot write "${path}"`).saveBlend(s.blend, { compress, ...(open && { origin: open.origin }), moved: folderOf(path) !== folderOf(open?.path ?? path) });
  s.write([{ path, bytes }]);
  if (left.length) s.messages.push(`Warning: not in "${nameOf(path)}": ${named(left)}.`);
  if (open && origin && !copy) s.openBlend = { ...open, path, origin };
}
/** What a glTF saved from a .blend is without */
export function lostFrom({ openBlend: open }: Session, path: string): string[] {
  return open?.left.length ? [`Warning: "${nameOf(path)}" is without what this bpy did not take from "${nameOf(open.path)}": ${named(open.left)}.`] : [];
}
