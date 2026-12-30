// bpy, bmesh and mathutils for Pyodide: the Python facade (python/) over the core in this folder. The host gives a
// Pyodide; installBpy puts the Python modules in its filesystem and the core where they reach it (_bpy_core).
//
// Written for this project from what Blender 5.3 does when scripts run in it, with none of its GPL-licensed source code:
// docs/bpy.md, "How it is made", and NOTICE.txt
import { Session } from './api';
import type { BlendPart } from './blend/index';
import { Shared, type MakeArray, type SharedArray } from './columns';
import { setTell, setWhere } from './doing';
import type { Forget } from './loans';
import { noiseWays } from './mathutils-noise';
import { isManifoldLib, setManifold, type ManifoldLib } from './mod-boolean';
import { BPY_PATH } from './path';
import { setPacking, type Packing } from './png';
import { pythonPacking, type ZlibHost } from './python-packing';
import { setFont } from './text';
import { setJpeg, type EncodeJpeg } from './image-file';
import rt from './python/_bpy_rt.py?raw';
import elements from './python/_bpy_elements.py?raw';
import idprop from './python/_bpy_idprop.py?raw';
import pack from './python/_bpy_pack.py?raw';
import mathutils from './python/mathutils/__init__.py?raw';
import mathutilsVector from './python/mathutils/_vector.py?raw';
import mathutilsEuler from './python/mathutils/_euler.py?raw';
import mathutilsQuaternion from './python/mathutils/_quaternion.py?raw';
import mathutilsColor from './python/mathutils/_color.py?raw';
import mathutilsMatrix from './python/mathutils/_matrix.py?raw';
import mathutilsBvhtree from './python/mathutils/bvhtree.py?raw';
import mathutilsGeometry from './python/mathutils/geometry.py?raw';
import mathutilsInterpolate from './python/mathutils/interpolate.py?raw';
import mathutilsKdtree from './python/mathutils/kdtree.py?raw';
import mathutilsNoise from './python/mathutils/noise.py?raw';
import bpyInit from './python/bpy/__init__.py?raw';
import bpyApp from './python/bpy/app.py?raw';
import bpyOps from './python/bpy/ops.py?raw';
import bpyTypes from './python/bpy/types.py?raw';
import bpyUtils from './python/bpy/utils.py?raw';
import bpyProps from './python/bpy/props.py?raw';
import bpyExtras from './python/bpy_extras/__init__.py?raw';
import bpyExtrasAnim from './python/bpy_extras/anim_utils.py?raw';
import bmeshInit from './python/bmesh/__init__.py?raw';
import bmeshLayers from './python/bmesh/layers.py?raw';
import bmeshOps from './python/bmesh/ops.py?raw';
import bmeshTypes from './python/bmesh/types.py?raw';
import bmeshUtils from './python/bmesh/utils.py?raw';

export { BPY_PATH, Session };
export { edited, exported, shown, type Edited, type NotShown, type Shown } from './shown';
export type { Untaken } from './outside';

/** What installBpy needs of a Pyodide */
export interface PyodideLike extends ZlibHost {
  registerJsModule(name: string, module: object): void;
  FS: { mkdirTree(path: string): void; writeFile(path: string, data: string): void };
}

const FILES: [string, string][] = [
  ['_bpy_rt.py', rt],
  ['_bpy_elements.py', elements],
  ['_bpy_idprop.py', idprop],
  ['_bpy_pack.py', pack],
  ['mathutils/__init__.py', mathutils],
  ['mathutils/_vector.py', mathutilsVector],
  ['mathutils/_euler.py', mathutilsEuler],
  ['mathutils/_quaternion.py', mathutilsQuaternion],
  ['mathutils/_color.py', mathutilsColor],
  ['mathutils/_matrix.py', mathutilsMatrix],
  ['mathutils/bvhtree.py', mathutilsBvhtree],
  ['mathutils/geometry.py', mathutilsGeometry],
  ['mathutils/interpolate.py', mathutilsInterpolate],
  ['mathutils/kdtree.py', mathutilsKdtree],
  ['mathutils/noise.py', mathutilsNoise],
  ['bpy/__init__.py', bpyInit],
  ['bpy/app.py', bpyApp],
  ['bpy/ops.py', bpyOps],
  ['bpy/types.py', bpyTypes],
  ['bpy/utils.py', bpyUtils],
  ['bpy/props.py', bpyProps],
  ['bpy_extras/__init__.py', bpyExtras],
  ['bpy_extras/anim_utils.py', bpyExtrasAnim],
  ['bmesh/__init__.py', bmeshInit],
  ['bmesh/layers.py', bmeshLayers],
  ['bmesh/ops.py', bmeshOps],
  ['bmesh/types.py', bmeshTypes],
  ['bmesh/utils.py', bmeshUtils]
];

export { isManifoldLib };
export type { BlendPart, ManifoldLib };
export const isBlendPart = (m: unknown): m is BlendPart => typeof m === 'object' && m !== null && 'openBlend' in m && 'saveBlend' in m;

/** What the host loads for bpy. Without one, what needs it fails, saying so */
export interface BpyParts {
  /** manifold-3d's module, set up: the Boolean modifier runs on it */
  manifold?: ManifoldLib;
  /** The letters of text objects (src/lib/sandbox/bpy-letters.json) */
  font?: string;
  /** Makes a JPEG (sandbox/jpeg.ts) */
  jpeg?: EncodeJpeg;
  /** Told what the core begins that may take long, and what it is back at after it: nothing can stop it within */
  doing?: (what: string | undefined) => void;
  /** What reads and writes .blend files, for a run that names one */
  blend?: BlendPart;
  /** The most bytes the files a script has bpy write may hold together (none: any) */
  writeMax?: number;
}

/** Gives the core what it runs on */
export function givenParts({ manifold, font, jpeg }: Pick<BpyParts, 'manifold' | 'font' | 'jpeg'>, packing: Packing): void {
  if (manifold) setManifold(manifold);
  setFont(font);
  setJpeg(jpeg);
  setPacking(packing);
}

/** Installs the modules and a fresh session (Blender's startup scene); returns the session */
export function installBpy(py: PyodideLike, { doing, blend, writeMax, ...parts }: BpyParts): Session {
  givenParts(parts, pythonPacking(py));
  setTell(doing);
  const session = new Session(writeMax, blend);
  py.registerJsModule('_bpy_core', {
    call: (name: string, payload: string) => session.call(name, payload),
    quick: (floats: SharedArray<Float32Array>, ints: SharedArray<Int32Array>) => session.quick(floats, ints),
    lending: (wrote: SharedArray<Int32Array>, make: MakeArray & { copy(): MakeArray }, forget: Forget & { copy(): Forget }) => session.lending(wrote, make, forget),
    take_files: () => session.takeFiles(),
    settle_files: (written: boolean) => session.settleFiles(written),
    mathutils_noise: (tables: SharedArray<Uint8Array>, place: SharedArray<Float32Array>, given: SharedArray<Float64Array>) => {
      const view = tables.getBuffer();
      const made = noiseWays(view.data, new Shared(place.copy()), new Shared(given.copy()));
      view.release();
      return made;
    },
    where: (f: (() => string) & { copy(): () => string }) => setWhere(f.copy())
  });
  for (const dir of ['bpy', 'bmesh', 'mathutils', 'bpy_extras']) py.FS.mkdirTree(`${BPY_PATH}/${dir}`);
  for (const [path, text] of FILES) py.FS.writeFile(`${BPY_PATH}/${path}`, text);
  return session;
}
