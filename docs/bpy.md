# bpy

Rules for bpy, bmesh and mathutils in the sandbox's Python (`python3` and `blender -b`).

## How it is made

- bpy, bmesh and mathutils are written for this project, in TypeScript and Python. None of Blender's GPL-licensed source code is in them.
- **What Blender does is measured from outside.** A script runs in an installed Blender 5.3 and in bpy, and the results are compared (see Checks). What bpy does is written to match the results.
- **Names, arguments and defaults** come from what Blender's Python interface says of itself when a script asks it.
- **The layout of `.blend` files** comes from files that Blender saves: each one describes its own.
- **The code is compared with Blender's source.** It is written with AI models, which may have seen that source in training, so likeness is checked and not taken on trust. The comparison covered all of `src/lib/bpy` against Blender 5.3.0. What was alike without the results asking for it was written anew, from measurements.
- **Who writes code here does not open Blender's source, nor the Python scripts that come with it, and does not write from memory of them.** The comparison is done by others than the writers, who are told what a part is for and what to measure again, not how Blender does it. *Why:* this project is under the MIT License, and Blender is under the GPL.
- Likeness that stays is what the result asks for: published formulas, measured numbers, and the order in which vertices and faces are made.
- Some parts follow code under other licences: Blender's glTF add-on, its Cycles renderer, OpenVDB and a k-d tree in Blender's library. `src/lib/bpy/NOTICE.txt` says which.
- Blender is not part of the app, and this project is not affiliated with the Blender Foundation.

## Compatibility

- **Blender 5.3's interface by default.** A script written for Blender 5.3 runs here unchanged, with the same names, arguments, defaults and results. *Why:* models know Blender's API well, so they write working scripts without learning anything new.
- **Departures where they make the result better.** Compatibility is a means; the quality of what a script makes comes first. bpy departs from Blender when that gives a better result: information Blender does not print, checks Blender lacks, or a function of our own where Blender's cannot be reproduced. Each departure is stated in the docstring of what it changes and in the list below.
- **Never silently wrong.** What bpy supports gives Blender's result or a departure listed here. What it does not support fails at once, naming what to use instead. A wrong argument name fails before the operator acts, so it leaves the scene unchanged.

## Departures

- `mathutils.noise`: the functions, arguments and ranges are Blender's; the values are not (our own tables).
- `bpy.ops.uv.smart_project`: the arguments are Blender's; the islands and layout are our own. The aim is low stretch and a tight layout.
- A beveled curve's end caps: the same surface as Blender's, split into other triangles.
- `export_scene.gltf(export_format='GLTF_EMBEDDED')`: writes one `.gltf` with its buffer inline. Blender 5.3 offers it only after a preference is turned on.
- `export_scene.gltf` takes every argument Blender's does. One that would change the file but is not done here (Draco or meshopt compression, tangents, loose edges and points, a collection to export) prints a warning naming it instead of failing.
- `export_scene.gltf` and `import_scene.gltf`: `export_import_convert_lighting_mode` is `COMPAT` by default, Blender's is `SPEC`. In `SPEC` a sun of 3 is written as 2049 lux, which viewers without exposure control show as plain white. The main file uses `COMPAT` too.
- A wrong argument name: the error also names the closest argument the operator has.
- `export_scene.gltf` prints one warning line for each likely mistake, and nothing when there is none: modifiers left out without `export_apply`, meshes with no faces or with no material, nothing exported, faces whose normals disagree or point inward, edges shared by more than two faces, a modifier with widths stretched by an object's unapplied non-uniform scale, an object sunk a little below the ground, and a Boolean that failed or cut nothing.
- `blender -b` ends with a one-line summary of the scene: the objects, their bounds, and the files written.
- `bmesh.parts(bm, name)` gives the faces or edges of a part by name (`top`, `bottom`, `front`, `back`, `left`, `right`; `<side>_rim` for the edges around that side). Blender has no such function; scripts that do not call it are unaffected.

## Files

- The main file is glTF. `wm.save_mainfile` writes the evaluated meshes, which every glTF reader can open, and keeps all of `bpy.data` in the root's extras, so that opening the file again continues where the script left off.
- A `.blend` file is for the user's own Blender, both ways: `open_mainfile` (and `blender -b x.blend`) takes files saved by Blender 5.0 and later, and a save to a name ending in `.blend` writes one that Blender 5.3 opens.
- What a `.blend` has that bpy does not is named in the script's output, and stays in the file when it is saved to a `.blend` again. Only what the script changed is written over.
- A `.blend` holds the pictures of its images, also those Blender would lose or leave beside it. Pictures that lay beside the file that was opened stay there.
- A broken `.blend` gives an error that says what is wrong with it.

## Checks

- `npm run bpy-diff` runs the scripts in `scripts/bpy-diff/cases` in Blender 5.3 and in bpy, and compares the glTF files they write. A departure listed above may differ; every other difference is a bug.
- It also has Blender open bpy's `.blend` files: those of the cases, Blender's own read and written again, and those saved over Blender's. The differences that are known are in `scripts/bpy-diff/blend-known.ts`; any other is a bug.
- `scripts/bpy-diff/blend-check.ts` looks over every `.blend` file a test writes: Blender may crash on one with a fault.
- `src/lib/bpy/blend/dna.json` holds what `.blend` files are made of, as Blender 5.3 has it (`scripts/bpy-diff/dna.py` writes it). It comes from files Blender saves and from what its interface says, never from Blender's source, which is under the GPL.
- `src/lib/bpy/op-args.json` holds the argument names of each supported operator, as Blender 5.3 has them (`scripts/bpy-diff/op-args.py` writes them).
- `src/lib/bpy/rna.json` holds the names Blender 5.3 has, so that one missing here is told apart from a mistake (`scripts/bpy-diff/rna.py` writes it).
