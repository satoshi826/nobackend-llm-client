// Pyodide's API where its own types give `any` (its FS, which is Emscripten's; toPy; pyimport; runPython; globals.get;
// the module imported from its file), typed as far as the sandbox uses it. The one place those values are taken on trust.
/* oxlint-disable typescript/no-unsafe-return, typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-call -- Pyodide's declarations give these as any */
import type { loadPyodide as LoadPyodide, PyodideAPI } from 'pyodide';
import type { PyProxy } from 'pyodide/ffi';

/** What the sandbox uses of Pyodide's filesystem (Emscripten's FS) */
export interface PyFs {
  mkdirTree(path: string): void;
  writeFile(path: string, data: Uint8Array): void;
  chdir(path: string): void;
  readdir(path: string): string[];
  lstat(path: string): { mode: number };
  isDir(mode: number): boolean;
  isFile(mode: number): boolean;
  readFile(path: string): Uint8Array;
  analyzePath(path: string): { exists: boolean };
}

/** A Python list of strings handed to JavaScript, which must be destroyed */
export interface PyStrings {
  toJs(): string[];
  destroy(): void;
}

export const fsOf = (py: PyodideAPI): PyFs => py.FS;

/** What is used of the module Pyodide is, to make its snapshot (scripts/python-ahead.ts) */
export const internalsOf = (py: PyodideAPI): { _malloc(n: number): number; _free(p: number): void; HEAPU8: Uint8Array } => Reflect.get(py, '_module');

/** A dict of these values in Python, for runPython's globals */
export const toPyDict = (py: PyodideAPI, values: Record<string, unknown>): PyProxy => py.toPy(values);

/** pyodide.code.find_imports: the top-level names some Python source imports */
export const findImports = (py: PyodideAPI): ((code: string) => PyStrings) => py.pyimport('pyodide.code').find_imports;

/** Run code whose value is a list of strings */
export const runForStrings = (py: PyodideAPI, code: string, globals: PyProxy): PyStrings => py.runPython(code, { globals });

/** A Python function of one string that gives a number, by its name among the globals */
export const globalFunction = (py: PyodideAPI, name: string): ((arg: string) => number) & { destroy(): void } => py.globals.get(name);

/**
 * Has Python ask `signal` every few dozen steps of a script which signal it is sent, 0 for none (SIGINT raises
 * KeyboardInterrupt where the script is). Pyodide reads it from an array, meant to be shared with another thread
 */
export const askForSignal = (py: PyodideAPI, signal: () => number): void => py.setInterruptBuffer(new Proxy(new Uint8Array(1), { get: (_, i) => (i === '0' ? signal() : undefined), set: () => true }));

/**
 * Whether Pyodide starts in this browser as in the Node its memory was taken in (scripts/python-ahead.ts): it lays its
 * functions out otherwise where WebAssembly cannot tell a function's type (ref.test: this module is one)
 */
export const beginsFromMemory = (): boolean => WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 9, 2, 96, 0, 0, 96, 1, 112, 1, 127, 3, 2, 1, 1, 10, 9, 1, 7, 0, 32, 0, 251, 20, 0, 11]));

/** In a Python begun from a memory: its random numbers would be those of every other */
export const seedAnew = (py: PyodideAPI): void => {
  py.runPython('import random\nrandom.seed()\ndel random');
};

/** Pyodide's loader and its WebAssembly module's factory, imported from their files' addresses */
export async function importPyodide(mjs: string, asm: string): Promise<{ loadPyodide: typeof LoadPyodide; createPyodideModule: NonNullable<NonNullable<Parameters<typeof LoadPyodide>[0]>['createPyodideModule']> }> {
  const { loadPyodide } = await import(/* @vite-ignore */ mjs);
  const createPyodideModule = (await import(/* @vite-ignore */ asm)).default;
  return { loadPyodide, createPyodideModule };
}
