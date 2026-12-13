// @vitest-environment jsdom
import { assert, beforeEach, describe, expect, it } from 'vitest';
import { isRecord } from '../src/lib/parse';
import LIBRARIES from './libraries.json';
// The files as the build puts them into the sandbox page's script, libraries.js after its list
import librariesSource from './libraries.js?raw';
import rewriteSource from './rewrite.js?raw';

type Files = Record<string, string | Blob>;
interface Libraries {
  file(spec: string): string | null;
  load(files: string[]): Promise<Record<string, string>>;
}
interface Script {
  libraryFile: (spec: string) => string | null;
  libraryImports: (path: string, code: string) => string[];
  openSite: (path: string, files: Files, names: Map<string, string> | undefined, root: string | undefined, libraries: Libraries) => Promise<{ page(html: string): string; prepare(html: string): Promise<void> }>;
}
const isScript = (v: unknown): v is Script => isRecord(v) && typeof v.libraryFile === 'function' && typeof v.libraryImports === 'function' && typeof v.openSite === 'function';
const script: unknown = Reflect.apply(new Function('LIBRARIES', `${librariesSource}\n${rewriteSource}\nreturn { libraryFile, libraryImports, openSite };`), undefined, [LIBRARIES]);
assert(isScript(script));
const { libraryFile, libraryImports, openSite } = script;

let blobs: Blob[] = [];
beforeEach(() => {
  blobs = [];
  URL.createObjectURL = (b: Blob) => `blob:${blobs.push(b)}`;
});
const textOf = (url: string) => blobs[Number(url.slice('blob:'.length)) - 1]!.text();

describe('carried libraries', () => {
  it('maps a bare name through its exports to a file of the pinned version, and nothing else', () => {
    const at = `three@${LIBRARIES.three.version}/`;
    expect(libraryFile('three')).toBe(`${at}build/three.module.js`);
    expect(libraryFile('three/addons/controls/OrbitControls.js')).toBe(`${at}examples/jsm/controls/OrbitControls.js`);
    expect(libraryFile('three/examples/jsm/exporters/GLTFExporter.js')).toBe(`${at}examples/jsm/exporters/GLTFExporter.js`);
    expect(libraryFile('three/addons')).toBe(`${at}examples/jsm/Addons.js`);
    for (const spec of ['threejs', 'three/src/Three.js', 'three/addons/../../package.json', 'three/addons/a/./b.js', 'three/addons/x.json', 'lodash']) expect(libraryFile(spec)).toBeNull();
  });

  it("lists a library module's imports as its files: relative ones within its folder, bare ones by name", () => {
    const at = `three@${LIBRARIES.three.version}/`;
    const code = "import { a } from '../utils/BufferGeometryUtils.js';\nimport * as T from 'three';\nimport x from 'other';\nexport * from './b.js';";
    expect(libraryImports(`${at}examples/jsm/loaders/GLTFLoader.js`, code)).toEqual([`${at}examples/jsm/utils/BufferGeometryUtils.js`, `${at}build/three.module.js`, `${at}examples/jsm/loaders/b.js`]);
    expect(libraryImports(`${at}build/three.module.js`, "import '../../../escape.js';")).toEqual([]);
  });

  it("gives a page's module the library it names when its import map does not, loading only what it imports", async () => {
    const asked: string[][] = [];
    const library: Record<string, string> = { 'three@1/main.js': "import { core } from './core.js';\nexport const REVISION = core;", 'three@1/core.js': "export const core = '1';" };
    const libraries: Libraries = {
      file: (spec) => (spec === 'three' ? 'three@1/main.js' : null),
      load: async (files) => {
        asked.push(files);
        // As sandbox.html's loader does: the files named and what they import
        return library;
      }
    };
    const page = '<script type="module">import { REVISION } from "three";\nimport "./app.js";</script>';
    const site = await openSite('index.html', { 'app.js': "import * as T from 'three';" }, undefined, undefined, libraries);
    await site.prepare(page);
    expect(asked).toEqual([['three@1/main.js']]);
    const html = site.page(page);
    const [, main] = /from "(blob:\d+)"/.exec(html)!;
    expect(await textOf(main!)).toMatch(/^import \{ core \} from '(blob:\d+)';/);

    // An import map that names it wins: the library is not loaded
    const mapped = '<script type="importmap">{"imports":{"three":"./vendor/three.js"}}</script><script type="module">import "three";</script>';
    const own = await openSite('index.html', { 'vendor/three.js': 'export {}' }, undefined, undefined, libraries);
    await own.prepare(mapped);
    expect(asked).toHaveLength(1);
  });
});
