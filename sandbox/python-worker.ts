// The Python worker's script: the app imports it bundled into one classic script (?sandbox-worker, vite.config.ts) and
// hands its text, with Pyodide's files, to the shell's python3 command; the sandbox page starts it, ahead of the command
// that takes it or for it, and gives it to one command. The page gives it Pyodide's files and what the page's network
// reaches, and it starts Pyodide from those files (never from the network); then the port to the command, which gives
// it what to run (python-run.ts, run by python-runner.ts). Before that it imports the modules of Pyodide's packages the Python before it
// imported, when the page names them (a run of data work imports the same ones again). It loads the packages the code
// imports, each wheel asked of the page first ({ file: { n, name } }), which asks the app and answers
// { file: { n, blob } } (one the user's Python keeps, or one the app ships), { file: { n, none } } or
// { file: { n, error } }, and so the files of bpy when the code imports it; one of Pyodide's the app does not keep yet comes from its CDN where the network reaches it,
// and goes to the page for the app to keep ({ keep: { name, blob } }). It runs the code, and answers on the port: { started },
// { packages } as it loads them, { running }, { out: { stream, bytes } } for each write as Python makes it, { doing } for
// what bpy begins that may take long, then { result } or { failed }; and tells the page { imported }, the
// modules the run imported from packages, for the Python after it. The page stops it afterwards.
import type { PyodideAPI } from 'pyodide';
import type * as BpyScript from './bpy';
import { beginsFromMemory, importPyodide, seedAnew } from './pyodide';
import { parsePyRun, type PyResult } from './python-run';
import { importBlob } from './import-blob';
import { fromCdn, importAhead, importedFromPackages, parseLock, runPython } from './python-runner';
import { isOneOf, isRecord, isStrings } from '../src/lib/parse';
import { BPY_FILES, parsePyodideFiles, PYODIDE_CDN, PYODIDE_FILES as INDEX, WRITE_MAX, type PyodideFiles } from './shell-protocol';

const CDN_HOST = new URL(PYODIDE_CDN).host;

/**
 * What the page gives it first: Pyodide's files, what its network reaches (webOff: none because the user turned off
 * models' use of the web), and the modules to import ahead
 */
interface Start {
  files: Omit<PyodideFiles, 'worker'>;
  network: { network: (typeof NETWORKS)[number]; webOff: boolean };
  ahead: string[];
}
/** Then, when a command takes it: the port to the command */
interface Take {
  port: MessagePort;
}
/** The page's answer to a file asked of it: the file, none (the app does not keep it), or why there is none */
interface FileAnswer {
  file: { n: number; blob: Blob } | { n: number; none: true } | { n: number; error: string };
}

const NETWORKS = ['web', 'allowlist', 'none'] as const;

/** A message from the page, or undefined when it is not exactly one */
function parseFromPage(v: unknown): Start | Take | FileAnswer | undefined {
  if (!isRecord(v)) return undefined;
  const { file, files, network, ahead, port } = v;
  if (isRecord(file)) {
    const { n, blob, error } = file;
    if (typeof n !== 'number') return undefined;
    if (blob instanceof Blob) return { file: { n, blob } };
    if (file.none === true) return { file: { n, none: true } };
    return typeof error === 'string' ? { file: { n, error } } : undefined;
  }
  if (port instanceof MessagePort) return { port };
  const given = parsePyodideFiles(files);
  const net = isRecord(network) ? network.network : undefined;
  const webOff = isRecord(network) && network.webOff === true;
  return given && isOneOf(NETWORKS, net) && isStrings(ahead) ? { files: given, network: { network: net, webOff }, ahead } : undefined;
}

// What the CSP blocks here is told to the page, which asks the app about a site the user may allow
addEventListener('securitypolicyviolation', (e) => postMessage({ blocked: e.blockedURI }));
// Pyodide refuses a classic worker that has importScripts (it probes with a data: URL, which the CSP blocks and reports)
const importScripts: unknown = Reflect.get(self, 'importScripts');
Reflect.set(self, 'importScripts', () => {
  throw new TypeError('importScripts is not available');
});

let given: Start['files'] | undefined;
let network: Start['network']['network'] = 'none';
/** Why the network is none: the user turned off models' use of the web, not the sandbox's network */
let webOff = false;
/** Files asked of the page, by number */
const asked = new Map<number, { resolve(b: Blob | undefined): void; reject(e: Error): void }>();
let lastAsked = 0;
const askPage = (name: string) =>
  new Promise<Blob | undefined>((resolve, reject) => {
    asked.set(++lastAsked, { resolve, reject });
    postMessage({ file: { n: lastAsked, name } });
  });
const response = (name: string, blob: Blob) => new Response(blob, { headers: { 'content-type': name.endsWith('.wasm') ? 'application/wasm' : 'application/zip' } });

let bpy: Promise<typeof BpyScript> | undefined;
/** bpy's script (bpy.ts), which a run that imports it needs: loaded with Python for blender, else by the import */
const loadBpy = () => (bpy ??= bpyScript());
async function bpyScript(): Promise<typeof BpyScript> {
  let why = 'it is not the script the app expects';
  try {
    const js = await askPage(BPY_FILES.bpy);
    const m: object = js ? await importBlob(js) : {};
    if (isBpy(m)) return m;
  } catch (err) {
    why = err instanceof Error ? err.message : String(err);
  }
  throw new Error(`bpy could not be loaded: ${why}`);
}
const isBpy = (m: object): m is typeof BpyScript => 'startBpy' in m && 'bpyPartsFrom' in m;

const plainFetch = self.fetch.bind(self);
self.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  // A package of Pyodide's: the wheel the app keeps, else from the CDN (checked by the integrity Pyodide gives), kept
  if (url.startsWith(PYODIDE_CDN)) {
    const name = url.slice(PYODIDE_CDN.length);
    const kept = await askPage(name);
    if (kept) return response(name, kept);
    if (network === 'none') throw new TypeError('the network is off');
    const r = await plainFetch(input, init);
    if (r.ok) void r.clone().blob().then((blob) => postMessage({ keep: { name, blob } }));
    return r;
  }
  if (!url.startsWith(INDEX)) return plainFetch(input, init);
  const name = url.slice(INDEX.length);
  const own = name === 'pyodide.asm.wasm' || name === 'python_stdlib.zip';
  const blob = own ? (name.endsWith('.wasm') ? given?.wasm : given?.stdlib) : await askPage(name);
  // Checked by the app before it kept them: no hash to check here (and no crypto.subtle in a page with no origin)
  if (!blob) throw new TypeError(`${name} is not among Pyodide's files`);
  return response(name, blob);
};

async function start(files: Start['files']): Promise<PyodideAPI> {
  given = files;
  // The run that needs it says so when it does not load
  if (files.memory) loadBpy().catch(() => {});
  // Modules from blob: URLs, imported by this classic worker (a module worker cannot start from blob: in a page with no origin)
  const mjs = URL.createObjectURL(files.mjs);
  const asm = URL.createObjectURL(files.asm);
  try {
    const memory = files.memory && beginsFromMemory() ? new Response(files.memory.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : undefined;
    memory?.catch(() => {});
    const { loadPyodide, createPyodideModule } = await importPyodide(mjs, asm);
    const settings = { indexURL: INDEX, stdLibURL: `${INDEX}python_stdlib.zip`, lockFileContents: files.lock, packageBaseUrl: PYODIDE_CDN, createPyodideModule, env: { HOME: '/home/pyodide' } };
    if (memory) {
      try {
        const py = await loadPyodide({ ...settings, _loadSnapshot: memory });
        seedAnew(py);
        return py;
      } catch {
        // Python starts without it
      }
    }
    return await loadPyodide(settings);
  } finally {
    URL.revokeObjectURL(mjs);
    URL.revokeObjectURL(asm);
  }
}

const inWords = (names: string[]) => (names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Starts Pyodide, then imports ahead what it was asked to: a package that does not load is left to the run */
async function startAhead({ files, ahead }: Start): Promise<PyodideAPI> {
  const py = await start(files);
  if (ahead.length)
    await importAhead(py, parseLock(files.lock), ahead, async (names) => {
      await py.loadPackage(names, { messageCallback: () => {}, errorCallback: () => {} });
    }).catch(() => {});
  return py;
}

/** Whether a script of the sandbox page's still loads: the one thing of the page's a worker busy in a script can see */
const loads = (url: string): boolean => {
  try {
    if (typeof importScripts === 'function') Reflect.apply(importScripts, self, [url]);
    return true;
  } catch {
    return false;
  }
};

let begun: (Start & { started: Promise<PyodideAPI> }) | undefined;
onmessage = (e: MessageEvent) => {
  const m = parseFromPage(e.data);
  if (!m) return;
  if ('file' in m) {
    const w = asked.get(m.file.n);
    asked.delete(m.file.n);
    if ('blob' in m.file) w?.resolve(m.file.blob);
    else if ('none' in m.file) w?.resolve(undefined);
    else w?.reject(new TypeError(m.file.error));
  } else if ('files' in m) {
    network = m.network.network;
    webOff = m.network.webOff;
    begun = { ...m, started: startAhead(m) };
    // A Python that did not start says so to the command that takes it
    begun.started.catch(() => {});
  } else if (begun) serve(m.port, begun);
};

function serve(port: MessagePort, { files, started }: NonNullable<typeof begun>) {
  const say = (m: object, transfer: Transferable[] = []) => {
    port.postMessage(m, transfer);
  };
  port.onmessage = async (m: MessageEvent) => {
    const run = isRecord(m.data) ? parsePyRun(m.data.run) : undefined;
    if (!run) return;
    let py: PyodideAPI;
    try {
      py = await started;
    } catch (err) {
      return say({ failed: `python3: Python did not start: ${err instanceof Error ? err.message : String(err)}` });
    }
    say({ started: true });
    let r: PyResult;
    const lock = parseLock(files.lock);
    try {
      r = await runPython(py, run, lock, async (names) => {
        if (names.length) {
          say({ packages: names });
          const errors: string[] = [];
          try {
            await py.loadPackage(names, { messageCallback: () => {}, errorCallback: (msg) => errors.push(msg) });
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
          const missing = names.filter((n) => !(n in py.loadedPackages));
          // With the network off nothing is fetched from Pyodide's CDN: what did not load of those it needs (packages
          // kept and the app's own wheels still load). On the allowed sites, one not on the list is blocked and the
          // user asked about it
          const cdn = network === 'none' ? fromCdn(lock, names).filter((n) => !(n in py.loadedPackages)) : [];
          if (cdn.length) {
            const via = names.filter((n) => !cdn.includes(n) && fromCdn(lock, [n]).some((d) => cdn.includes(d)));
            const needs = via.length ? ` (${inWords(via)} ${via.length === 1 ? 'needs' : 'need'} ${cdn.length === 1 ? 'it' : 'them'})` : '';
            return `python3: ${inWords(cdn)} ${cdn.length === 1 ? 'is' : 'are'} not in Python's standard library but among Pyodide's packages${needs}, which come from ${CDN_HOST} the first time they are used, and ${webOff ? "the user turned off models' use of the web (Settings → Web)" : "the sandbox's network is off (Settings → Running code)"}. Use the standard library instead, or ask the user to turn ${webOff ? 'it' : 'the network'} on.`;
          }
          if (missing.length) return `python3: could not load ${inWords(missing)} from ${fromCdn(lock, missing).length ? PYODIDE_CDN : 'the app'}${errors.length ? `: ${errors.join('; ')}` : ''}`;
        }
        say({ running: true });
        return undefined;
      }, (stream, bytes) => say({ out: { stream, bytes } }, [bytes.buffer]), network !== 'none', async (python, blend) => {
        const { bpyPartsFrom, startBpy } = await loadBpy();
        startBpy(python, { ...(await bpyPartsFrom(askPage, blend)), doing: (doing) => say({ doing }), writeMax: WRITE_MAX });
      }, loads);
    } catch (err) {
      return say({ failed: `python3: ${err instanceof Error ? err.message : String(err)}` });
    }
    try {
      postMessage({ imported: importedFromPackages(py, lock) });
    } catch {
      // A Python the code left unusable names nothing
    }
    say({ result: r }, [r.stdout.buffer, r.stderr.buffer, ...r.edits.flatMap((x) => (x.op === 'write' ? [x.data.buffer] : []))]);
  };
}
