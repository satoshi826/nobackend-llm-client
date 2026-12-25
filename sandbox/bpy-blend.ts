// What reads and writes .blend files for bpy (src/lib/bpy/blend), in a script of its own (?sandbox-part, vite.config.ts):
// a Python worker loads it when a run names such a file (python-runner.ts, loadBlend)
export { openBlend, saveBlend } from '../src/lib/bpy/blend/index';
