// blender: Blender's command line, run in background on the sandbox's Python with bpy (src/lib/bpy). As Blender
// does, it takes its arguments in order: a .gltf, .glb or .blend opens as the main file (with no file, Blender's startup
// scene: Cube, Camera, Light), each --python script runs on what is open, --python-expr runs code.
// bpy.ops.wm.save_mainfile() writes the main file as what it is. A run ends with one line on the scene (not Blender's: docs/bpy.md), and
// with one more when its changes are in no file it was to leave them in.
import type { Command, CommandContext } from '../src/lib/shell/types';
import { resolvePath } from '../src/lib/shell/args';
import { stdinOf, toRun } from './code-command';
import { runInPython, type PythonHost } from './python-command';
import { PY_ENV } from './shell-protocol';

export const BLENDER_USAGE = 'blender -b [FILE.gltf|FILE.glb|FILE.blend] [--python SCRIPT.py | --python-expr CODE]... [--python-exit-code N] [-- ARGS...]';
const HELP = `usage: ${BLENDER_USAGE}
Blender 5.3 in background, with bpy, bmesh and mathutils as in Blender 5.3 (what is not supported says so).
  -b, --background          run without a window (required: there is no window here)
  FILE.gltf, .glb, .blend   open it as the main file; with none, Blender's startup scene (Cube, Camera, Light)
  -P, --python SCRIPT       run a Python script
  --python-expr CODE        run Python code
  --python-exit-code N      exit with N when a script raises (else Blender goes on and exits 0)
  --factory-startup         taken; the startup scene is always the factory one
  -v, --version             print the version
  --                        what follows goes to sys.argv
The main file is best a glTF: any glTF reader sees the evaluated meshes; bpy keeps the rest in its extras.
bpy.ops.wm.save_mainfile() saves it; bpy.ops.export_scene.gltf(filepath=...) writes a plain copy.
A .blend is for the user's own Blender: files saved by Blender 5.0 and later open here, and
save_as_mainfile(filepath="x.blend") writes one. What this bpy does not have it says, and leaves in the file.
`;

export type Action = { kind: 'open' | 'file' | 'expr'; value: string };

export function blenderCommand(host: PythonHost): Command {
  return { name: 'blender', summary: 'Blender 5.3 in background (-b): open a .gltf/.glb, run a bpy script on it (--python), save with bpy.ops.wm.save_mainfile()', usage: BLENDER_USAGE, ownHelp: true, run: (ctx) => blender(ctx, host) };
}

async function blender(ctx: CommandContext, host: PythonHost): Promise<number> {
  const argv = ctx.argv.slice(1);
  const actions: Action[] = [];
  let background = false;
  let exitCode: number | undefined;
  let rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs an argument`);
      return v;
    };
    try {
      if (a === '--') {
        rest = argv.slice(i + 1);
        break;
      } else if (a === '-b' || a === '--background') background = true;
      else if (a === '-P' || a === '--python') actions.push({ kind: 'file', value: resolvePath(ctx.cwd, next()) });
      else if (a === '--python-expr') actions.push({ kind: 'expr', value: next() });
      else if (a === '--python-exit-code') {
        const n = Number(next());
        if (!Number.isInteger(n) || n < 0 || n > 255) throw new Error('--python-exit-code takes a number from 0 to 255');
        exitCode = n;
      } else if (a === '--factory-startup' || a === '-noaudio' || a === '--noaudio' || a === '--disable-autoexec' || a === '-y' || a === '--enable-autoexec' || a === '-q' || a === '--quiet') continue;
      else if (a === '-v' || a === '--version') return ctx.stdout.write('Blender 5.3.0\n').then(() => 0);
      else if (a === '-h' || a === '--help') return ctx.stdout.write(HELP).then(() => 0);
      else if (a.startsWith('-')) throw new Error(`unknown option ${a} (see blender --help)`);
      else if (/\.(gltf|glb|blend)$/i.test(a)) actions.push({ kind: 'open', value: resolvePath(ctx.cwd, a) });
      else throw new Error(`${a}: not a file to open (.gltf, .glb, .blend) or an option (see blender --help)`);
    } catch (e) {
      await ctx.stderr.write(`blender: ${e instanceof Error ? e.message : String(e)}\n`);
      return 1;
    }
  }
  if (!background) {
    await ctx.stderr.write('blender: there is no window here; add -b to run in background\n');
    return 1;
  }
  const stdin = await stdinOf(ctx);
  if (!stdin) return 1;
  const scripts = actions.flatMap(({ kind, value }) => (kind === 'open' ? [] : [{ argv: ctx.argv, ...(kind === 'file' ? { kind, path: value } : { kind: 'code' as const, text: value }) }]));
  // With no script it only opens a file, which takes Python as well
  const given = await toRun(ctx, host, scripts.length ? scripts : [{ argv: ctx.argv, kind: 'code', text: '' }]);
  if (typeof given === 'number') return given;
  const valuesOf = (kind: Action['kind']) => actions.flatMap((a) => (a.kind === kind ? [a.value] : []));
  return runInPython(ctx, { ...host, pyodide: () => host.pyodide(true) }, {
    main: { kind: 'code', code: driver(actions, exitCode, ['blender', ...ctx.argv.slice(1)]), filename: '<string>' },
    runs: { paths: valuesOf('file'), codes: valuesOf('expr') },
    argv: ['blender', ...rest],
    cwd: ctx.cwd,
    env: { ...PY_ENV, ...Object.fromEntries(ctx.env) },
    isolated: false,
    stdin,
    ...given,
    max: ctx.maxBuffer
  });
}

/** The Python that does what Blender does with its arguments, in order */
export function driver(actions: Action[], exitCode: number | undefined, argv: string[]): string {
  return `import os, sys, runpy, traceback
import bpy
sys.argv = ${JSON.stringify(argv)}
print("Blender 5.3.0")
_exit = ${exitCode === undefined ? 'None' : String(exitCode)}
_failed = False
for _kind, _value, _what in ${JSON.stringify(actions.map((a) => [a.kind, a.value, /\.blend$/i.test(a.value) ? 'blend' : 'glTF']))}:
    try:
        if _kind == "open":
            bpy.ops.wm.open_mainfile(filepath=_value)
            print("Read " + _what + ": " + repr(_value))
        elif _kind == "file":
            runpy.run_path(_value, run_name="__main__")
        else:
            exec(compile(_value, "<string>", "exec"), {"__name__": "__main__"})
    except SystemExit:
        raise
    except BaseException:
        traceback.print_exc()
        _failed = True
        if _exit is not None:
            sys.exit(_exit)
import _bpy_rt
try:
    print(_bpy_rt.call("scene_summary"))
except NotImplementedError as _e:
    # A script that failed has most likely said the same
    if not _failed:
        print("blender: no summary of the scene: " + str(_e), file=sys.stderr)
# An export made after the last change has it all; with a main file open, only one over that file updates it
_exported = [os.path.abspath(p) for p in _bpy_rt.call("exported")]
if bpy.data.is_dirty and not (os.path.abspath(bpy.data.filepath) in _exported if bpy.data.filepath else _exported):
    if _failed:
        _next = "not saved, as the script stopped partway: correct it and run it again"
    elif bpy.data.filepath:
        _next = "not saved; bpy.ops.wm.save_mainfile() saves them to " + bpy.data.filepath
    elif os.path.exists("scene.gltf"):
        _next = "not saved, and no file was open: to change scene.gltf, name it (blender -b scene.gltf --python ...); to keep this as another scene, bpy.ops.wm.save_as_mainfile() with another name"
    else:
        _next = 'not saved; bpy.ops.wm.save_as_mainfile(filepath="scene.gltf") saves them'
    print("blender: the changes are " + _next, file=sys.stderr)
print()
print("Blender quit")
`;
}
