// gltf-transform: glTF-Transform's command line (sandbox/gltf-engine.ts), added to the shell's commands by its worker
// (shell-host.ts) as sqlite3 is; the shell itself knows nothing of it. Its module is the app's, asked for when a line
// first runs it, and kept for the rest of the line. It reads and writes through the shell's filesystem, so what it
// writes comes back as the line's changes; it runs no code of the model's and reaches no address.
import type { Command } from '../src/lib/shell/types';
import { errno, resolvePath } from '../src/lib/shell/args';
import type { gltfTransform } from './gltf-engine';

export type GltfEngine = { gltfTransform: typeof gltfTransform };

export function gltfCommand(engine: () => Promise<GltfEngine>): Command {
  return {
    name: 'gltf-transform',
    summary: 'inspect, center or copy a glTF model (.glb, .gltf)',
    usage: 'gltf-transform <inspect|center|copy> <input> [output] [--pivot center|above|below]',
    ownHelp: true,
    async run(ctx) {
      let e: GltfEngine;
      try {
        e = await engine();
      } catch (err) {
        await ctx.stderr.write(`gltf-transform: could not be loaded (${err instanceof Error ? err.message : String(err)})\n`);
        return 1;
      }
      const files = {
        read: (path: string) => ctx.fs.read(path),
        write: async (files: ReadonlyMap<string, Uint8Array>) => {
          const problem = await ctx.fs.problemOf(new Map([...files].map(([path, data]) => [path, data.length])));
          if (problem) throw new Error(`nothing is written: ${problem}`);
          for (const [path, data] of files)
            try {
              await ctx.fs.write(path, data);
            } catch (err) {
              throw new Error(`${path}: ${errno(err) ?? (err instanceof Error ? err.message : String(err))}`);
            }
        }
      };
      return e.gltfTransform(
        ctx.argv.slice(1),
        files,
        (p) => resolvePath(ctx.cwd, p),
        (s) => ctx.stdout.write(s),
        (s) => ctx.stderr.write(s)
      );
    }
  };
}

/** The engine from its module's Blob, as the app hands it over */
export async function loadGltfEngine(blob: Blob): Promise<GltfEngine> {
  const url = URL.createObjectURL(blob);
  try {
    return parseEngine(await import(/* @vite-ignore */ url));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A module imported by address is any: the one place the engine is taken on trust, once it has its function */
function parseEngine(m: unknown): GltfEngine {
  const f: unknown = m && typeof m === 'object' ? Reflect.get(m, 'gltfTransform') : undefined;
  if (typeof f !== 'function') throw new Error('the module has no gltfTransform');
  return { gltfTransform: (...args) => Promise.resolve(Reflect.apply(f, undefined, args)).then((code: unknown) => (typeof code === 'number' ? code : 1)) };
}
