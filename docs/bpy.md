# bpy

Rules for bpy, bmesh and mathutils in the sandbox's Python (`python3` and `blender -b`).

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

## Checks

- `npm run bpy-diff` runs the scripts in `scripts/bpy-diff/cases` in Blender 5.3 and in bpy, and compares the glTF files they write. A departure listed above may differ; every other difference is a bug.
- `src/lib/bpy/op-args.json` holds the argument names of each supported operator, as Blender 5.3 has them (`scripts/bpy-diff/op-args.py` writes them).
- `src/lib/bpy/rna.json` holds the names Blender 5.3 has, so that one missing here is told apart from a mistake (`scripts/bpy-diff/rna.py` writes it).
