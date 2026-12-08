// Pyodide's files, which the app ships (the package `pyodide`, hashed into assets/ by the build), and the Python
// worker's script, for the shell's python3 in the sandbox: loaded when python3 first runs, never at startup, and kept
// for the next. The sandbox has no origin and the app's files are its own (CORP), so the app fetches them and hands
// them over as Blobs.
// The linter reads these as the modules themselves; with ?url each is its file's address
/* oxlint-disable import/default */
import mjsUrl from 'pyodide/pyodide.mjs?url';
import asmUrl from 'pyodide/pyodide.asm.mjs?url';
import wasmUrl from 'pyodide/pyodide.asm.wasm?url';
import stdlibUrl from 'pyodide/python_stdlib.zip?url';
import lockUrl from 'pyodide/pyodide-lock.json?url';
/* oxlint-enable import/default */
import type { PyodideFiles } from '../../../sandbox/shell-protocol';

async function get(url: string, type: string): Promise<Blob> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const b = await r.blob();
  return b.type === type ? b : new Blob([b], { type });
}

let files: Promise<PyodideFiles> | undefined;
export function pyodideFiles(): Promise<PyodideFiles> {
  files ??= (async () => {
    const [worker, mjs, asm, wasm, stdlib, lock] = await Promise.all([
      import('../../../sandbox/python-worker.ts?sandbox-worker').then((m) => m.default),
      get(mjsUrl, 'text/javascript'),
      get(asmUrl, 'text/javascript'),
      get(wasmUrl, 'application/wasm'),
      get(stdlibUrl, 'application/zip'),
      get(lockUrl, 'application/json').then((b) => b.text())
    ]);
    return { worker, mjs, asm, wasm, stdlib, lock };
  })();
  // A failed load is tried again next time
  files.catch(() => (files = undefined));
  return files;
}
