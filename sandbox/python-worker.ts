// The Python worker's script: the app imports it bundled into one classic script (?sandbox-worker, vite.config.ts) and
// hands its text, with Pyodide's files, to the shell's python3 command; the sandbox page starts it, ahead of the command
// that takes it or for it, and gives it to one command. The page gives it Pyodide's files and what the page's network
// reaches, and it starts Pyodide from those files (never from the network); then the port to the command, which gives
// it what to run (python-runner.ts). Before that it imports the modules of Pyodide's packages the Python before it
// imported, when the page names them (a run of data work imports the same ones again). It loads the packages the code
// imports from Pyodide's CDN where the network reaches it, runs the code, and answers on the port: { started },
// { packages } as it loads them, { running }, then { result } or { failed }; and tells the page { imported }, the
// modules the run imported from packages, for the Python after it. The page stops it afterwards.
import type { loadPyodide as LoadPyodide, PyodideAPI } from 'pyodide';
import { importAhead, importedFromPackages, runPython, type PyResult, type PyRun } from './python-runner';
import { PYODIDE_CDN, type PyodideFiles } from './shell-protocol';

/** Where Pyodide looks for its files: never fetched, answered from the files given (fetch below) */
const INDEX = 'pyodide-files:/';
const CDN_HOST = new URL(PYODIDE_CDN).host;

/** What the page gives it first: Pyodide's files, what its network reaches, and the modules to import ahead */
interface Start {
  files: Omit<PyodideFiles, 'worker'>;
  network: { network: 'web' | 'allowlist' | 'none' };
  ahead: string[];
}
/** Then, when a command takes it: the port to the command */
interface Take {
  port: MessagePort;
}

// What the CSP blocks here is told to the page, which asks the app about a site the user may allow
addEventListener('securitypolicyviolation', (e) => postMessage({ blocked: e.blockedURI }));
// Pyodide refuses a classic worker that has importScripts (it probes with a data: URL, which the CSP blocks and reports)
(self as unknown as { importScripts: unknown }).importScripts = () => {
  throw new TypeError('importScripts is not available');
};

let given: Start['files'] | undefined;
const plainFetch = self.fetch.bind(self);
self.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.startsWith(INDEX)) return plainFetch(input, init);
  const name = url.slice(INDEX.length);
  const blob = name === 'pyodide.asm.wasm' ? given?.wasm : name === 'python_stdlib.zip' ? given?.stdlib : undefined;
  if (!blob) return Promise.reject(new TypeError(`${name} is not among Pyodide's files`));
  return Promise.resolve(new Response(blob, { headers: { 'content-type': name.endsWith('.wasm') ? 'application/wasm' : 'application/zip' } }));
};

async function start(files: Start['files']): Promise<PyodideAPI> {
  given = files;
  // Modules from blob: URLs, imported by this classic worker (a module worker cannot start from blob: in a page with no origin)
  const mjs = URL.createObjectURL(files.mjs);
  const asm = URL.createObjectURL(files.asm);
  try {
    const { loadPyodide } = (await import(/* @vite-ignore */ mjs)) as { loadPyodide: typeof LoadPyodide };
    const createPyodideModule = (await import(/* @vite-ignore */ asm)).default;
    return await loadPyodide({ indexURL: INDEX, stdLibURL: `${INDEX}python_stdlib.zip`, lockFileContents: files.lock, packageBaseUrl: PYODIDE_CDN, createPyodideModule, env: { HOME: '/home/pyodide' } });
  } finally {
    URL.revokeObjectURL(mjs);
    URL.revokeObjectURL(asm);
  }
}

const inWords = (names: string[]) => (names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Starts Pyodide, then imports ahead what it was asked to: a package that does not load is left to the run */
async function startAhead({ files, network, ahead }: Start): Promise<PyodideAPI> {
  const py = await start(files);
  if (ahead.length && network.network !== 'none')
    await importAhead(py, JSON.parse(files.lock), ahead, (names) => py.loadPackage(names, { messageCallback: () => {}, errorCallback: () => {} }).then(() => {})).catch(() => {});
  return py;
}

let begun: (Start & { started: Promise<PyodideAPI> }) | undefined;
onmessage = (e: MessageEvent<Start | Take>) => {
  if ('files' in e.data) {
    begun = { ...e.data, started: startAhead(e.data) };
    // A Python that did not start says so to the command that takes it
    begun.started.catch(() => {});
  } else if (begun) serve(e.data.port, begun);
};

function serve(port: MessagePort, { files, network, started }: NonNullable<typeof begun>) {
  const say = (m: object, transfer: Transferable[] = []) => {
    port.postMessage(m, transfer);
  };
  port.onmessage = async (m: MessageEvent<{ run: PyRun }>) => {
    let py: PyodideAPI;
    try {
      py = await started;
    } catch (err) {
      return say({ failed: `python3: Python did not start: ${(err as Error)?.message ?? err}` });
    }
    say({ started: true });
    let r: PyResult;
    try {
      r = await runPython(py, m.data.run, JSON.parse(files.lock), async (names) => {
        if (names.length) {
          // With the network off nothing is fetched: a request would only be refused. On the allowed sites, one not
          // on the list is blocked and the user asked about it
          if (network.network === 'none')
            return `python3: ${inWords(names)} ${names.length === 1 ? 'is' : 'are'} not in Python's standard library but among Pyodide's packages, which come from ${CDN_HOST}, and the sandbox's network is off (Settings → Running code). Use the standard library instead, or ask the user to turn the network on.`;
          say({ packages: names });
          const errors: string[] = [];
          try {
            await py.loadPackage(names, { messageCallback: () => {}, errorCallback: (msg) => errors.push(msg) });
          } catch (err) {
            errors.push(String((err as Error)?.message ?? err));
          }
          const missing = names.filter((n) => !(n in py.loadedPackages));
          if (missing.length) return `python3: could not load ${inWords(missing)} from ${PYODIDE_CDN}${errors.length ? `: ${errors.join('; ')}` : ''}`;
        }
        say({ running: true });
        return undefined;
      });
    } catch (err) {
      return say({ failed: `python3: ${(err as Error)?.message ?? err}` });
    }
    try {
      postMessage({ imported: importedFromPackages(py, JSON.parse(files.lock)) });
    } catch {
      // A Python the code left unusable names nothing
    }
    say({ result: r }, [r.stdout.buffer, r.stderr.buffer, ...r.edits.flatMap((x) => (x.op === 'write' ? [x.data.buffer] : []))]);
  };
}
