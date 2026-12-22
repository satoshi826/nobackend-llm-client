// Node's Pyodide for the tests that run Python, a new one for each run as the app starts one. Starting takes about a
// second, so a test file starts one and the rest begin from the memory it had once started (Pyodide's snapshot):
// nothing of one run is there in the next.
import { loadPyodide, type PyodideAPI } from 'pyodide';

/** The memory of a Pyodide just started, by the lock file it was started with ('' for the package's own) */
const started = new Map<string, Promise<Uint8Array>>();

export async function freshPython(lockFileContents?: string): Promise<PyodideAPI> {
  const lock = lockFileContents === undefined ? {} : { lockFileContents };
  const key = lockFileContents ?? '';
  let memory = started.get(key);
  if (!memory) {
    memory = loadPyodide({ ...lock, _makeSnapshot: true }).then((py) => py.makeMemorySnapshot());
    started.set(key, memory);
  }
  return loadPyodide({ ...lock, _loadSnapshot: await memory });
}
