// Pyodide's files, which the app ships (the package `pyodide`, hashed into assets/ by the build), and the Python
// worker's script, for the shell's python3 in the sandbox: loaded when python3 first runs, never at startup, and kept
// for the next. The sandbox has no origin and the app's files are its own (CORP), so the app fetches them and hands
// them over as Blobs. So too the wheels of the Python packages the app ships (python-packages.ts), each when a Python
// loads it: its lock file names them among the files handed over.
// The linter reads these as the modules themselves; with ?url each is its file's address
/* oxlint-disable import/default */
import mjsUrl from 'pyodide/pyodide.mjs?url';
import asmUrl from 'pyodide/pyodide.asm.mjs?url';
import wasmUrl from 'pyodide/pyodide.asm.wasm?url';
import stdlibUrl from 'pyodide/python_stdlib.zip?url';
import lockUrl from 'pyodide/pyodide-lock.json?url';
/* oxlint-enable import/default */
import { PYODIDE_FILES, type PyodideFiles } from '../../../sandbox/shell-protocol';

/** A file of the app's, as a Blob of this type */
export async function fetchBlob(url: string, type: string): Promise<Blob> {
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
      fetchBlob(mjsUrl, 'text/javascript'),
      fetchBlob(asmUrl, 'text/javascript'),
      fetchBlob(wasmUrl, 'application/wasm'),
      fetchBlob(stdlibUrl, 'application/zip'),
      Promise.all([fetchBlob(lockUrl, 'application/json').then((b) => b.text()), import('./python-packages')]).then(([text, { withPythonPackages }]) => withPythonPackages(text, PYODIDE_FILES))
    ]);
    return { worker, mjs, asm, wasm, stdlib, lock };
  })();
  // A failed load is tried again next time
  files.catch(() => (files = undefined));
  return files;
}

const wheels = new Map<string, Promise<Blob>>();
/** The wheel of a Python package the app ships, by its file name, for a Python that loads it; kept for the next */
export function pythonWheel(name: string): Promise<Blob> {
  let wheel = wheels.get(name);
  if (!wheel) {
    wheel = import('virtual:python-packages').then(({ default: urls }) => {
      const url = Object.hasOwn(urls, name) ? urls[name] : undefined;
      if (url === undefined) throw new Error(`${name} is not among the Python packages the app ships`);
      return fetchBlob(url, 'application/zip');
    });
    wheels.set(name, wheel);
    // A failed load is tried again next time
    wheel.catch(() => wheels.delete(name));
  }
  return wheel;
}
