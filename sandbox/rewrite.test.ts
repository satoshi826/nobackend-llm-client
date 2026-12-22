// @vitest-environment jsdom
import { assert, beforeEach, describe, expect, it } from 'vitest';
import { isRecord } from '../src/lib/parse';
// The file as the build puts it into the sandbox page's script: a plain script that declares pageToWrite,
// inlineScriptsFromBlobs and openSite
import source from './rewrite.js?raw';

type Files = Record<string, string | Blob>;
interface Site {
  page(html: string): string;
  serve(win: object, notLoaded?: (ref: string) => void): void;
  missingImport(url: string): { path: string; by: string; byPage: boolean } | undefined;
  unmappedImport(text: string): { spec: string; by: string } | undefined;
  nameOf(ref: string): string | null;
  holds(ref: string): boolean;
  named(text: string): string;
  name: string;
}
interface Script {
  pageToWrite: (html: string) => string;
  inlineScriptsFromBlobs: (html: string, inline: Map<string, number>) => string;
  openSite: (path: string, files: Files, names?: Map<string, string>, root?: string) => Promise<Site>;
}
/** The script's declarations: functions, what they take and give the script's own (it has no types) */
const isScript = (v: unknown): v is Script =>
  isRecord(v) && typeof v.pageToWrite === 'function' && typeof v.inlineScriptsFromBlobs === 'function' && typeof v.openSite === 'function';
const script: unknown = Reflect.apply(new Function(`${source}\nreturn { pageToWrite, inlineScriptsFromBlobs, openSite };`), undefined, []);
assert(isScript(script));
const { pageToWrite, inlineScriptsFromBlobs, openSite } = script;
const rewritePage = async (html: string, path: string, files: Files) => (await openSite(path, files)).page(html);

// URL.createObjectURL gives blob:1, blob:2, ... and keeps each Blob to read back
let blobs: Blob[] = [];
beforeEach(() => {
  blobs = [];
  URL.createObjectURL = (b: Blob) => `blob:${blobs.push(b)}`;
});
const blob = (url: string) => blobs[Number(url.slice('blob:'.length)) - 1]!;
const textOf = (url: string) => blob(url).text();
const attr = (html: string, selector: string, name: string) =>
  new DOMParser().parseFromString(html, 'text/html').querySelector(selector)!.getAttribute(name)!;
const content = (html: string, selector: string) => new DOMParser().parseFromString(html, 'text/html').querySelector(selector)!.textContent;
/** A window of its own (a frame's), whose prototypes serve may change, with what the test gives it in place of its own */
const frameWindow = <T extends object>(own: T) => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const win = frame.contentWindow;
  assert(isGlobal(win));
  return Object.assign(win, own);
};
/** A frame's window is a whole global of its own (its Image, Audio, ...), as the page's is */
const isGlobal = (w: Window | null): w is Window & typeof globalThis => w !== null && 'Image' in w && 'XMLHttpRequest' in w;

describe('rewritePage', () => {
  it('resolves ./, ../, bare relative and root paths from the page folder', async () => {
    const files = { 'site/a.png': 'a', 'img/b.png': 'b', 'site/img/c.png': 'c', 'd.png': 'd' };
    const html = await rewritePage(
      '<img id="a" src="./a.png"><img id="b" src="../img/b.png"><img id="c" src="img/c.png?v=2"><img id="d" src="/d.png">',
      'site/index.html',
      files
    );
    for (const id of ['a', 'b', 'c', 'd']) expect(attr(html, `#${id}`, 'src')).toMatch(/^blob:/);
    expect(blobs.map((b) => b.type)).toEqual(['image/png', 'image/png', 'image/png', 'image/png']);
  });

  it('leaves absolute URLs as they are, and gives a missing file its URL on the page origin', async () => {
    const page =
      '<img id="a" src="https://x.example/a.png"><img id="b" src="data:image/png;base64,AA=="><img id="c" src="//x.example/c.png"><img id="d" src="missing.png"><script src="#top"></script>';
    const html = await rewritePage(page, 'index.html', { 'a.png': 'a' });
    expect(attr(html, '#a', 'src')).toBe('https://x.example/a.png');
    expect(attr(html, '#b', 'src')).toBe('data:image/png;base64,AA==');
    expect(attr(html, '#c', 'src')).toBe('//x.example/c.png');
    expect(attr(html, '#d', 'src')).toBe('http://localhost:3000//missing.png');
    expect(attr(html, 'script', 'src')).toBe('#top');
    expect(blobs).toEqual([]);
  });

  it('keeps an image Blob as it is, and the doctype', async () => {
    const png = new Blob(['PNG'], { type: 'image/png' });
    const html = await rewritePage('<!doctype html><img src="logo">', 'index.html', { logo: png });
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(blob(attr(html, 'img', 'src'))).toBe(png);
  });

  it('turns a stylesheet link into a style, with url() and @import resolved from the stylesheet', async () => {
    const files = {
      'site/css/style.css': '@import "parts/base.css";\nbody { background: url(../img/bg.png) }\n.x { background: url("https://x.example/y.png") }',
      'site/css/parts/base.css': 'h1 { background: url(\'/icons/h.svg\') }',
      'site/img/bg.png': new Blob(['png'], { type: 'image/png' }),
      'icons/h.svg': '<svg/>'
    };
    const html = await rewritePage('<link rel="Stylesheet" href="css/style.css" media="screen">', 'site/index.html', files);
    expect(html).not.toContain('<link');
    expect(attr(html, 'style', 'media')).toBe('screen');
    const css = content(html, 'style');
    expect(css).toMatch(/^h1 \{ background: url\("blob:\d"\) \}\nbody \{ background: url\("blob:\d"\) \}/);
    expect(css).toContain('url("https://x.example/y.png")');
    expect(blobs.map((b) => b.type).sort()).toEqual(['image/png', 'image/svg+xml']);
  });

  it('resolves url() in style elements and attributes from the page', async () => {
    const html = await rewritePage('<style>p { background: url(a.png) }</style><p style="background: url(./a.png)"></p>', 'x/i.html', { 'x/a.png': 'a' });
    expect(content(html, 'style')).toBe('p { background: url("blob:1") }');
    expect(attr(html, 'p', 'style')).toBe('background: url("blob:1")');
  });

  it('gives classic scripts, media and srcset candidates blob: URLs', async () => {
    const files = { 'app.js': 'console.log(1)', 'a.png': 'a', 'b.png': 'b', 'v.mp4': 'v', 'p.jpg': 'p' };
    const page =
      '<script src="app.js"></script><img srcset="a.png 1x, b.png 2x, data:image/png;base64,AA 3x"><video src="v.mp4" poster="p.jpg"></video>';
    const html = await rewritePage(page, 'index.html', files);
    const src = attr(html, 'script', 'src');
    expect(blob(src).type).toBe('text/javascript');
    expect(await textOf(src)).toBe('console.log(1)');
    expect(attr(html, 'img', 'srcset')).toMatch(/^blob:\d 1x, blob:\d 2x, data:image\/png;base64,AA 3x$/);
    expect(attr(html, 'video', 'src')).toMatch(/^blob:/);
    expect(blob(attr(html, 'video', 'poster')).type).toBe('image/jpeg');
  });

  it('rewrites a module import graph depth-first, once per module, leaving bare specifiers', async () => {
    const files = {
      'js/a.js': "import { b } from './b.js';\nimport React from 'react';\nexport * from \"./c.js\";\nb();",
      'js/b.js': "import {\n  c\n} from './c.js';\nexport const b = () => c;",
      'js/c.js': 'export const c = 1;'
    };
    const html = await rewritePage('<script type="module" src="js/a.js"></script>', 'index.html', files);
    const a = await textOf(attr(html, 'script', 'src'));
    const [, bUrl] = /from '(blob:\d)'/.exec(a)!;
    const [, cUrl] = /from "(blob:\d)"/.exec(a)!;
    expect(a).toContain("from 'react'");
    expect(await textOf(bUrl!)).toBe(`import {\n  c\n} from '${cUrl}';\nexport const b = () => c;`);
    expect(await textOf(cUrl!)).toBe('export const c = 1;');
    expect(blobs).toHaveLength(3);
    expect(blobs.every((b) => b.type === 'text/javascript')).toBe(true);
  });

  it('rewrites inline module scripts, side-effect imports and dynamic imports', async () => {
    const files = { 'lib/x.js': "import('./y.js').then(() => {});", 'lib/y.js': 'export {}', 'data.json': '{}' };
    const page = '<script type="module">import "./lib/x.js";\nimport d from \'/data.json\' with { type: \'json\' };</script><script>import("./lib/x.js")</script>';
    const html = await rewritePage(page, 'index.html', files);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const [inline, classic] = [...doc.querySelectorAll('script')].map((s) => s.textContent);
    const [, xUrl] = /import "(blob:\d)"/.exec(inline!)!;
    const [, dUrl] = /import d from '(blob:\d)'/.exec(inline!)!;
    expect(blob(dUrl!).type).toBe('application/json');
    expect(await textOf(xUrl!)).toMatch(/^import\('blob:\d'\)\.then/);
    // A classic inline script is left as it is
    expect(classic).toBe('import("./lib/x.js")');
  });

  it('imports a site file that is not there from its URL on the page origin, which tells the path and the importer', async () => {
    // The page's URL is this document's (jsdom: http://localhost:3000/), as the sandbox's is
    const files = { 'site/vendor/three.module.js': "export * from './three.core.js';" };
    const site = await openSite('site/index.html', files);
    const html = site.page('<script type="module">import "./vendor/three.module.js";\nimport "./app.js";</script>');
    const [, three] = /import "(blob:\d)"/.exec(content(html, 'script'))!;
    expect(content(html, 'script')).toContain('import "http://localhost:3000//site/app.js";');
    expect(await textOf(three!)).toBe('export * from \'http://localhost:3000//site/vendor/three.core.js\';');
    expect(site.missingImport('http://localhost:3000//site/vendor/three.core.js')).toEqual({ path: 'vendor/three.core.js', by: 'vendor/three.module.js', byPage: false });
    expect(site.missingImport('http://localhost:3000//site/app.js')).toEqual({ path: 'app.js', by: 'index.html', byPage: true });
    expect(site.missingImport('http://localhost:3000/vendor/three.module.js')).toBeUndefined();
  });

  it('names the page and its site files under the root given, else from the page: what is missing, what a module imports, and the URLs in a text', async () => {
    // The page's URL is this document's (jsdom: http://localhost:3000/), as the sandbox's is; blob: URLs as the browser makes them
    URL.createObjectURL = (b: Blob) => `blob:null/${blobs.push(b)}`;
    const files = { 'game/js/util.js': 'export const x = 1;', 'game/vendor/three.module.js': "export * from './three.core.js';" };
    const names = new Map<string, string>();
    const site = await openSite('game/levels/one.html', files, names, '/user/x/');
    site.page('<script type="module">import "../js/util.js";\nimport "../vendor/three.module.js";\nimport "./gone.js";</script>');
    expect(site.missingImport('http://localhost:3000//game/vendor/three.core.js')).toEqual({ path: '/user/x/game/vendor/three.core.js', by: '/user/x/game/vendor/three.module.js', byPage: false });
    expect(site.missingImport('http://localhost:3000//game/levels/gone.js')).toEqual({ path: '/user/x/game/levels/gone.js', by: '/user/x/game/levels/one.html', byPage: true });
    const util = [...names].find(([, p]) => p === 'game/js/util.js')![0];
    expect(site.name).toBe('/user/x/game/levels/one.html');
    expect(site.nameOf(util)).toBe('/user/x/game/js/util.js');
    expect(site.nameOf('../img/a.png')).toBe('/user/x/game/img/a.png');
    expect(site.nameOf('http://localhost:3000/img/a.png')).toBe('/user/x/game/levels/img/a.png');
    expect(site.nameOf('http://localhost:3000//game/img/a.png')).toBe('/user/x/game/img/a.png');
    expect(site.nameOf('https://cdn.example/a.js')).toBeNull();
    // A stack frame keeps its line and column; a URL that names no site file stays
    const stack = `Error: boom\n    at boom (${util}:2:9)\n    at load (http://localhost:3000/data.json:1)\n    at blob:null/99:1:1\n    at https://cdn.example/a.js:3:4`;
    expect(site.named(stack)).toBe('Error: boom\n    at boom (/user/x/game/js/util.js:2:9)\n    at load (/user/x/game/levels/data.json:1)\n    at blob:null/99:1:1\n    at https://cdn.example/a.js:3:4');
    // With no root, from the page
    const own = await openSite('game/levels/one.html', files, names);
    expect(own.name).toBe('one.html');
    expect(own.nameOf(util)).toBe('../js/util.js');
    expect(own.named(`at ${util}:2:9`)).toBe('at ../js/util.js:2:9');
  });

  it('leaves the specifier that closes an import cycle as it is', async () => {
    const files = { 'a.js': "import './b.js';", 'b.js': "import './a.js';" };
    const html = await rewritePage('<script type="module" src="a.js"></script>', 'index.html', files);
    const a = await textOf(attr(html, 'script', 'src'));
    const [, bUrl] = /import '(blob:\d)'/.exec(a)!;
    expect(await textOf(bUrl!)).toBe("import './a.js';");
  });
});

describe('rewritePage import maps', () => {
  const map = (m: object) => `<script type="importmap">${JSON.stringify(m)}</script>`;
  /** The text of the module the page's module script loads */
  const entry = (html: string) => textOf(attr(html, 'script[type="module"]', 'src'));
  const specifiers = (code: string) => [...code.matchAll(/from '([^']+)'/g)].map((m) => m[1]);

  it('resolves exact and prefix keys from the page path, one module per file, and leaves the map in the page', async () => {
    const files = {
      'site/main.js': "import * as T from 'three';\nimport { Orbit } from 'three/addons/controls/Orbit.js';\nimport x from 'unmapped';",
      'site/vendor/three.module.js': 'export const v = 1;',
      'site/vendor/addons/controls/Orbit.js': "import { v } from 'three';\nexport const Orbit = v;"
    };
    const page = map({ imports: { three: './vendor/three.module.js', 'three/addons/': './vendor/addons/' } }) + '<script type="module" src="main.js"></script>';
    const html = await rewritePage(page, 'site/index.html', files);
    const [three, orbit, unmapped] = specifiers(await entry(html));
    expect(await textOf(three!)).toBe('export const v = 1;');
    // The addon gets the same module for 'three', as in a browser
    expect(await textOf(orbit!)).toBe(`import { v } from '${three}';\nexport const Orbit = v;`);
    expect(unmapped).toBe('unmapped');
    expect(blobs).toHaveLength(3);
    // The browser fails on it, in its own words: the error tells which, and who imports it first
    const site = await openSite('site/index.html', { ...files, 'site/other.js': "import 'unmapped';" });
    site.page(page + '<script type="module" src="other.js"></script>');
    for (const error of ['Failed to resolve module specifier "unmapped".', "Module name, 'unmapped' does not resolve to a valid URL.", 'The specifier “unmapped” was a bare specifier'])
      expect(site.unmappedImport(error)).toEqual({ spec: 'unmapped', by: 'main.js' });
    expect(site.unmappedImport('Failed to resolve module specifier "three".')).toBeUndefined();
    expect(content(html, 'script[type="importmap"]')).toContain('./vendor/three.module.js');
  });

  it('resolves a scope for the modules under it, and an inline module from the page', async () => {
    const files = { 'a.js': 'export default "a"', 'old/a.js': 'export default "old"', 'old/user.js': "import a from 'a';", 'b.js': 'export default "b"' };
    const page =
      map({ imports: { a: '/a.js' }, scopes: { '/old/': { a: './old/a.js' } } }) +
      map({ imports: { a: './b.js', b: './b.js' } }) +
      "<script type=\"module\">import a from 'a';\nimport b from 'b';\nimport u from './old/user.js';</script>";
    const html = await rewritePage(page, 'index.html', files);
    const [a, b, user] = specifiers(content(html, 'script[type="module"]'));
    // The first map's 'a' is kept; the second adds 'b'
    expect(await textOf(a!)).toBe('export default "a"');
    expect(await textOf(b!)).toBe('export default "b"');
    expect(await textOf(specifiers(await textOf(user!))[0]!)).toBe('export default "old"');
  });

  it('gives a specifier mapped to an absolute URL that URL, and one mapped to a missing file its URL on the page origin', async () => {
    const files = { 'main.js': "import 'cdn';\nimport 'gone';" };
    const page = map({ imports: { cdn: 'https://cdn.example/x.js', gone: './vendor/gone.js' } }) + '<script type="module" src="main.js"></script>';
    expect(await entry(await rewritePage(page, 'index.html', files))).toBe("import 'https://cdn.example/x.js';\nimport 'http://localhost:3000//vendor/gone.js';");
  });

  it('leaves the specifier that closes a cycle through the map as it is', async () => {
    const files = { 'a.js': "import 'b';", 'b.js': "import 'a';" };
    const html = await rewritePage(map({ imports: { a: './a.js', b: './b.js' } }) + '<script type="module" src="a.js"></script>', 'index.html', files);
    const [, bUrl] = /import '(blob:\d)'/.exec(await entry(html))!;
    expect(await textOf(bUrl!)).toBe("import 'a';");
  });
});

describe('openSite serve', () => {
  // The page's URL is this document's (jsdom: http://localhost:3000/), as the sandbox's is. The bytes are a Blob of
  // Node's (its Response makes them), which the Response here reads (jsdom's it does not)
  const nodeBlob = (bytes: number[]) => new Response(new Uint8Array(bytes)).blob();
  const files = async () => ({ 'site/index.html': '<p>', 'site/data/levels.json': '{"n":3}', 'site/a.bin': await nodeBlob([1, 2, 3]), 'site/lib/m.wasm': await nodeBlob([0, 97, 115, 109]) });
  /** A window whose fetch records what it was not answered with */
  const served = async () => {
    const passed: unknown[] = [];
    const missing: string[] = [];
    const win = frameWindow({ fetch: (input: unknown) => (passed.push(input), Promise.reject(new TypeError('blocked'))), Request, XMLHttpRequest, Worker: class {}, FontFace: class {} });
    (await openSite('site/index.html', await files())).serve(win, (ref) => missing.push(ref));
    return { win, passed, missing };
  };

  it('answers a fetch of a site file from the page folder, by relative path or by a URL on its origin', async () => {
    const { win, passed } = await served();
    for (const ref of ['data/levels.json', './Data/levels.json?v=1', 'http://localhost:3000/data/levels.json#x', new URL('data/levels.json', location.href)]) {
      const res = await win.fetch(ref);
      expect([res.status, res.headers.get('content-type'), await res.json()]).toEqual([200, 'application/json', { n: 3 }]);
      expect(res.url).toBe('http://localhost:3000//site/data/levels.json');
    }
    expect(passed).toEqual([]);
  });

  it('answers bytes, HEAD and a Request; 404 for a missing site file, which it tells', async () => {
    const { win, missing } = await served();
    expect([...new Uint8Array(await (await win.fetch('a.bin')).arrayBuffer())]).toEqual([1, 2, 3]);
    expect(await (await win.fetch('a.bin', { method: 'HEAD' })).text()).toBe('');
    expect((await win.fetch('lib/m.wasm')).headers.get('content-type')).toBe('application/wasm');
    expect((await win.fetch(new Request('http://localhost:3000/data/levels.json'))).status).toBe(200);
    const res = await win.fetch('data/gone.json');
    expect([res.status, res.ok]).toEqual([404, false]);
    expect(missing).toEqual(['data/gone.json']);
  });

  it('passes on other origins, other methods and URLs that are not site paths', async () => {
    const { win, passed } = await served();
    for (const [ref, init] of [['https://x.example/a.json'], ['data/levels.json', { method: 'POST' }], ['blob:null/1'], ['data:,x']] as const)
      await expect(win.fetch(ref, init)).rejects.toThrow('blocked');
    expect(passed).toEqual(['https://x.example/a.json', 'data/levels.json', 'blob:null/1', 'data:,x']);
  });

  it('answers an XMLHttpRequest GET of a site file, as text or as the responseType asks', async () => {
    const { win } = await served();
    const get = (url: string, responseType: XMLHttpRequestResponseType = '') =>
      new Promise<XMLHttpRequest>((done) => {
        const xhr = new win.XMLHttpRequest();
        const states: number[] = [];
        xhr.onreadystatechange = () => states.push(xhr.readyState);
        xhr.open('GET', url);
        xhr.responseType = responseType;
        xhr.setRequestHeader('Accept', '*/*');
        xhr.onload = () => (expect(states).toEqual([1, 4]), done(xhr));
        xhr.send();
      });
    const text = await get('data/levels.json');
    expect([text.status, text.responseText, text.getResponseHeader('Content-Type')]).toEqual([200, '{"n":3}', 'application/json']);
    expect((await get('data/levels.json', 'json')).response).toEqual({ n: 3 });
    const bin: unknown = (await get('a.bin', 'arraybuffer')).response;
    assert(bin instanceof ArrayBuffer);
    expect(bin.byteLength).toBe(3);
    expect((await get('nope.txt')).status).toBe(404);
  });
});

describe('openSite workers', () => {
  it('starts a worker of a site file from its blob: URL, a module worker by importing the rewritten module', async () => {
    const files = { 'site/w.js': "import { x } from './lib/x.js';\npostMessage(x);", 'site/lib/x.js': 'export const x = 1;', 'site/c.js': 'postMessage(2)' };
    const started: [string, unknown][] = [];
    const win = frameWindow({
      fetch,
      XMLHttpRequest,
      FontFace: class {},
      Worker: class {
        constructor(url: string, options?: unknown) {
          started.push([String(url), options]);
        }
      }
    });
    const missing: string[] = [];
    (await openSite('site/index.html', files)).serve(win, (ref) => missing.push(ref));
    const W = win.Worker;
    new W(new URL('w.js', location.href), { type: 'module' });
    new W('./c.js');
    new W('blob:null/own');
    new W('gone.js');
    new W('blob:null/own', { type: 'module' });
    const [first, second, ...rest] = started;
    const [start, options] = first!;
    const [classic] = second!;
    // The module worker is a classic one that imports the rewritten module
    expect(options).toEqual({ type: 'classic' });
    const [, mod] = /import\("(blob:\d)"\)/.exec(await textOf(start))!;
    expect(await textOf(mod!)).toMatch(/^import \{ x \} from 'blob:\d';\npostMessage\(x\);$/);
    expect(await textOf(classic)).toBe('postMessage(2)');
    // Not site files, or missing ones (which the log tells), start as they did; a module worker imports what it names
    expect(rest.slice(0, 2).map(([url]) => url)).toEqual(['blob:null/own', 'gone.js']);
    expect(missing).toEqual(['gone.js']);
    expect(await textOf(rest[2]![0])).toContain('import("blob:null/own")');
  });
});

describe('openSite fonts', () => {
  const font = () => new Blob([new Uint8Array([119, 79, 70, 50])]);
  const data = 'data:font/woff2;base64,d09GMg==';

  it('gives a stylesheet\'s site fonts as data: URLs, the only ones the CSP allows fonts from', async () => {
    const files = { 'site/css/a.css': '@font-face { font-family: A; src: url(../fonts/A.woff2) format("woff2"), url(gone.ttf) }', 'site/fonts/A.woff2': font() };
    const html = await rewritePage('<link rel="stylesheet" href="css/a.css"><p style="background: url(fonts/A.woff2)">', 'site/index.html', files);
    expect(content(html, 'style')).toBe(`@font-face { font-family: A; src: url("${data}") format("woff2"), url("http://localhost:3000//site/css/gone.ttf") }`);
    expect(attr(html, 'p', 'style')).toBe(`background: url("${data}")`);
    expect(blobs).toEqual([]);
  });

  it('gives a FontFace source string its site fonts as data: URLs', async () => {
    const made: unknown[][] = [];
    const win = frameWindow({
      fetch,
      XMLHttpRequest,
      Worker: class {},
      FontFace: class {
        constructor(...args: unknown[]) {
          made.push(args);
        }
      }
    });
    (await openSite('site/index.html', { 'site/fonts/A.woff2': font() })).serve(win);
    const F = win.FontFace;
    const bytes = new ArrayBuffer(1);
    new F('A', "url('fonts/A.woff2') format('woff2'), url(https://x.example/b.woff2)", { weight: '400' });
    new F('B', bytes);
    expect(made).toEqual([
      ['A', `url("${data}") format('woff2'), url(https://x.example/b.woff2)`, { weight: '400' }],
      ['B', bytes, undefined]
    ]);
  });
});

describe('openSite media sources', () => {
  const files = { 'site/img/a.png': 'a', 'site/img/b.png': 'b', 'site/s/beep.wav': 'w' };
  const served = async () => {
    const win = frameWindow({ fetch, XMLHttpRequest, Worker: class {}, FontFace: class {} });
    (await openSite('site/index.html', files)).serve(win);
    return win;
  };

  it('gives the src, srcset and poster the page sets the site files\' blob: URLs, resolved from the page', async () => {
    const win = await served();
    const { document: doc } = win;
    const img = new win.Image();
    img.src = 'img/a.png';
    expect(blob(img.getAttribute('src')!)).toMatchObject({ type: 'image/png' });
    expect(await textOf(img.getAttribute('src')!)).toBe('a');
    img.srcset = 'img/a.png 1x, ./img/b.png 2x';
    expect(img.getAttribute('srcset')).toMatch(/^blob:\d 1x, blob:\d 2x$/);
    const audio = new win.Audio('s/beep.wav');
    expect(audio).toBeInstanceOf(win.HTMLAudioElement);
    expect(await textOf(audio.getAttribute('src')!)).toBe('w');
    expect(new win.Audio().hasAttribute('src')).toBe(false);
    const video = doc.createElement('video');
    video.poster = new URL('img/b.png', location.href).href;
    expect(await textOf(video.getAttribute('poster')!)).toBe('b');
    const source = doc.createElement('source');
    source.setAttribute('SRC', 'img/b.png');
    expect(await textOf(source.getAttribute('src')!)).toBe('b');
  });

  it('leaves absolute URLs and the src of other elements as they are, and gives a missing file its URL on the page origin', async () => {
    const win = await served();
    const img = win.document.createElement('img');
    for (const ref of ['https://x.example/a.png', 'data:image/png;base64,AA==', 'blob:null/1']) {
      img.src = ref;
      expect(img.getAttribute('src')).toBe(ref);
    }
    img.src = 'img/gone.png';
    expect(img.getAttribute('src')).toBe('http://localhost:3000//site/img/gone.png');
    const frame = win.document.createElement('iframe');
    frame.setAttribute('src', 'img/a.png');
    expect(frame.getAttribute('src')).toBe('img/a.png');
    expect(blobs).toEqual([]);
  });

  it("gives the url()s of a style set from script the site files' blob: URLs", async () => {
    const win = await served();
    const el = win.document.createElement('p');
    el.style.backgroundImage = 'url(img/a.png)';
    expect(el.style.backgroundImage).toMatch(/^url\("?blob:1"?\)$/);
    el.style.setProperty('list-style-image', "url('img/b.png')");
    expect(el.style.getPropertyValue('list-style-image')).toMatch(/^url\("?blob:2"?\)$/);
    el.style.cssText = 'cursor: url(img/a.png), auto; left: 1px';
    expect(el.style.cursor).toMatch(/^url\("?blob:1"?\), auto$/);
    el.setAttribute('style', 'background: url(img/b.png)');
    expect(el.getAttribute('style')).toBe('background: url("blob:2")');
  });
});

describe('openSite scripts', () => {
  const files = { 'site/js/a.js': 'a()', 'site/js/m.js': "import { x } from './x.js';\nx();", 'site/js/x.js': 'export const x = () => {};' };
  const served = async () => {
    const win = frameWindow({ fetch, XMLHttpRequest, Worker: class {}, FontFace: class {} });
    (await openSite('site/index.html', files)).serve(win);
    return win;
  };

  it('gives a script the page adds its site file, a module script the rewritten module, whichever is set first', async () => {
    const { document: doc } = await served();
    const classic = doc.createElement('script');
    classic.src = 'js/a.js';
    expect(await textOf(classic.getAttribute('src')!)).toBe('a()');
    const module = doc.createElement('script');
    module.type = 'module';
    module.src = './js/m.js';
    expect(await textOf(module.getAttribute('src')!)).toMatch(/^import \{ x \} from 'blob:\d';/);
    const later = doc.createElement('script');
    later.setAttribute('src', 'js/m.js');
    expect(await textOf(later.getAttribute('src')!)).toMatch(/^import \{ x \} from '\.\/x\.js';/);
    later.setAttribute('type', 'module');
    expect(later.getAttribute('src')).toBe(module.getAttribute('src'));
    later.type = '';
    expect(await textOf(later.getAttribute('src')!)).toMatch(/^import \{ x \} from '\.\/x\.js';/);
  });

  it('leaves absolute URLs as they are, and gives a missing file its URL on the page origin', async () => {
    const { document: doc } = await served();
    const s = doc.createElement('script');
    s.src = 'https://x.example/a.js';
    expect(s.getAttribute('src')).toBe('https://x.example/a.js');
    s.src = 'js/gone.js';
    expect(s.getAttribute('src')).toBe('http://localhost:3000//site/js/gone.js');
    s.type = 'module';
    expect(s.getAttribute('src')).toBe('http://localhost:3000//site/js/gone.js');
    expect(blobs).toEqual([]);
  });
});

describe('openSite HTML put in as text', () => {
  const files = {
    'site/img/a.png': 'a',
    'site/img/b.png': 'b',
    'site/css/s.css': 'p { background: url(../img/b.png) }',
    'site/js/a.js': 'a()',
    'site/js/m.js': "import './a.js';"
  };
  const served = async () => {
    const win = frameWindow({ fetch, XMLHttpRequest, Worker: class {}, FontFace: class {} });
    (await openSite('site/index.html', files)).serve(win);
    return win;
  };
  const html =
    '<img src="img/a.png" srcset="img/a.png 1x, img/b.png 2x"><video poster="img/b.png"><source src="img/a.png"></video>' +
    '<p style="background: url(img/a.png)"></p><style>p { background: url(img/b.png) }</style><link rel="stylesheet" href="css/s.css">' +
    '<script src="js/a.js"></script><script type="module" src="js/m.js"></script>';
  /** Each reference of `html` put in under root, by what it names */
  const references = async (root: ParentNode) => ({
    img: await textOf(root.querySelector('img')!.getAttribute('src')!),
    srcset: root.querySelector('img')!.getAttribute('srcset'),
    poster: await textOf(root.querySelector('video')!.getAttribute('poster')!),
    source: await textOf(root.querySelector('source')!.getAttribute('src')!),
    style: root.querySelector('p')!.getAttribute('style'),
    css: [...root.querySelectorAll('style')].map((s) => s.textContent),
    link: root.querySelector('link'),
    script: await textOf(root.querySelector('script')!.getAttribute('src')!),
    module: await textOf(root.querySelector('script[type=module]')!.getAttribute('src')!)
  });
  const resolved: Record<string, unknown> = {
    img: 'a',
    srcset: expect.stringMatching(/^blob:\d+ 1x, blob:\d+ 2x$/),
    poster: 'b',
    source: 'a',
    style: expect.stringMatching(/^background: url\("blob:\d+"\)$/),
    css: [expect.stringMatching(/^p \{ background: url\("blob:\d+"\) \}$/), expect.stringMatching(/^p \{ background: url\("blob:\d+"\) \}$/)],
    link: null,
    script: 'a()',
    module: expect.stringMatching(/^import 'blob:\d+';$/)
  };

  it('resolves innerHTML of an element and of a shadow root, its nodes in the page', async () => {
    const { document: doc } = await served();
    const div = doc.body.appendChild(doc.createElement('div'));
    div.innerHTML = html;
    expect(await references(div)).toEqual(resolved);
    expect(div.firstElementChild!.ownerDocument).toBe(doc);
    const host = doc.body.appendChild(doc.createElement('div'));
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = html;
    expect(await references(shadow)).toEqual(resolved);
  });

  it('resolves outerHTML and insertAdjacentHTML at each position, in order', async () => {
    const { document: doc } = await served();
    const box = doc.body.appendChild(doc.createElement('div'));
    box.innerHTML = '<i></i>';
    box.firstElementChild!.outerHTML = html;
    expect(await references(box)).toEqual(resolved);
    const list = doc.body.appendChild(doc.createElement('div'));
    list.innerHTML = '<b></b>';
    const b = list.firstElementChild!;
    b.insertAdjacentHTML('beforebegin', '<img id="1" src="img/a.png">');
    // As a page's script may: a position in another case than the types list
    Reflect.apply(b.insertAdjacentHTML, b, ['AfterBegin', '<img id="2" src="img/a.png">']);
    b.insertAdjacentHTML('beforeend', '<img id="3" src="img/a.png">');
    b.insertAdjacentHTML('afterend', '<img id="4" src="img/a.png">');
    expect(list.innerHTML.replace(/blob:\d+/g, 'blob')).toBe('<img id="1" src="blob"><b><img id="2" src="blob"><img id="3" src="blob"></b><img id="4" src="blob">');
  });

  it('parses the HTML as the content of the element it goes in', async () => {
    const { document: doc } = await served();
    const row = doc.createElement('table').appendChild(doc.createElement('tbody')).appendChild(doc.createElement('tr'));
    row.innerHTML = '<td><img src="img/a.png"></td>';
    expect(row.firstElementChild!.localName).toBe('td');
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.innerHTML = '<circle r="1"/>';
    expect(svg.firstElementChild!.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(await textOf(row.querySelector('img')!.getAttribute('src')!)).toBe('a');
  });

  it('resolves a fragment from createContextualFragment as it is made', async () => {
    const { document: doc } = await served();
    const range = doc.createRange();
    range.selectNodeContents(doc.body);
    expect(await references(range.createContextualFragment(html))).toEqual(resolved);
  });

  it('leaves text, a template\'s content and what errs to the browser', async () => {
    const { document: doc } = await served();
    const p = doc.createElement('p');
    p.innerHTML = 'img/a.png &amp; more';
    expect(p.textContent).toBe('img/a.png & more');
    const template = doc.createElement('template');
    template.innerHTML = '<img src="img/a.png">';
    expect(template.content.querySelector('img')!.getAttribute('src')).toBe('img/a.png');
    expect(() => doc.createElement('i').insertAdjacentHTML('beforebegin', '<b></b>')).toThrow();
    expect(() => {
      Reflect.apply(doc.body.insertAdjacentHTML, doc.body, ['nowhere', '<b></b>']);
    }).toThrow();
    expect(blobs).toEqual([]);
  });
});

describe('openSite holds', () => {
  it('tells a file that is there from one that is not, by its reference, its blob: URL or its URL', async () => {
    const site = await openSite('site/index.html', { 'site/a.mp4': new Blob(['x'], { type: 'video/mp4' }) }, new Map());
    const html = site.page('<video src="a.mp4"></video><img src="gone.png">');
    expect([attr(html, 'video', 'src'), 'a.mp4', 'A.mp4', 'http://localhost:3000/a.mp4'].map(site.holds)).toEqual([true, true, true, true]);
    expect([attr(html, 'img', 'src'), 'gone.png', 'https://cdn.example/a.mp4'].map(site.holds)).toEqual([false, false, false]);
  });
});

describe('openSite modules', () => {
  it("gives a module that uses import.meta its file's URL, on its first line", async () => {
    const files = { 'site/js/m.js': "fetch(new URL('../data.json', import.meta.url));\nexport {};" };
    const html = await rewritePage('<script type="module" src="js/m.js"></script>', 'site/index.html', files);
    expect(await textOf(attr(html, 'script', 'src'))).toBe(`import.meta.url = "http://localhost:3000//site/js/m.js"; ${files['site/js/m.js']}`);
  });

  it('names and serves the files that the URLs made for a page folders deep, and from them, stand for', async () => {
    // The page's URL is this document's (jsdom: http://localhost:3000/), at the origin's top, as the sandbox's is a
    // folder below it: a URL from the page cannot go above its own folder, one made from import.meta.url can
    const files = { 'game/levels/deep/m.js': 'import.meta;\nimport "../../lib/gone.js";', 'game/lib/data.json': '{"n":1}' };
    const site = await openSite('game/levels/deep/one.html', files, new Map(), '/user/x/');
    const html = site.page('<img src="../../img/gone.png"><script type="module" src="m.js"></script>');
    expect(site.nameOf(attr(html, 'img', 'src'))).toBe('/user/x/game/img/gone.png');
    const [, meta] = /^import\.meta\.url = "([^"]+)";/.exec(await textOf(attr(html, 'script', 'src')))!;
    expect(site.nameOf(meta!)).toBe('/user/x/game/levels/deep/m.js');
    const data = new URL('../../lib/data.json', meta).href;
    expect(site.nameOf(data)).toBe('/user/x/game/lib/data.json');
    expect(site.named(`at ${new URL('../../lib/gone.js', meta).href}:1:1`)).toBe('at /user/x/game/lib/gone.js:1:1');
    const win = frameWindow({ fetch: () => Promise.reject(new TypeError('blocked')), Request, XMLHttpRequest, Worker: class {}, FontFace: class {} });
    site.serve(win);
    expect(await (await win.fetch(data)).json()).toEqual({ n: 1 });
  });
});

describe('rewritePage paths', () => {
  it('finds a site file whatever the case of the reference, as the app compares paths', async () => {
    const html = await rewritePage('<img id="a" src="IMG/Logo.PNG">', 'index.html', { 'img/logo.png': 'x' });
    expect(attr(html, '#a', 'src')).toMatch(/^blob:/);
  });
});

describe('pageToWrite', () => {
  const NO_PREFETCH = '<meta http-equiv="x-dns-prefetch-control" content="off">';
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
  /** The first element of the written page's head, and its mode */
  const written = (html: string) => {
    const doc = parse(pageToWrite(html));
    return { mode: doc.compatMode, first: doc.head.firstElementChild?.outerHTML };
  };

  it.each([
    ['a lowercase doctype', '<!doctype html><html><head><script>x()</script></head><body></body></html>', '<!doctype html>'],
    ['an uppercase doctype', '<!DOCTYPE HTML>\n<html lang="ja"><head><link rel="stylesheet" href="a.css"></head></html>', '<!DOCTYPE HTML>'],
    ['whitespace and comments before it', ' \n<!-- a --><!---->\n<!-- b --!><!DOCTYPE html><style>p{}</style>', ' \n<!-- a --><!---->\n<!-- b --!><!DOCTYPE html>'],
    ['an XML declaration before it', '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd"><html><head><title>t</title></head></html>', '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">'],
    ['a BOM before it (dropped)', '\uFEFF<!doctype html><p>a', '<!doctype html>']
  ])('keeps the page doctype first, then asks DNS prefetch off: %s', (_, html, head) => {
    expect(pageToWrite(html).startsWith(head + NO_PREFETCH)).toBe(true);
    expect(written(html)).toEqual({ mode: 'CSS1Compat', first: NO_PREFETCH });
  });

  it.each([
    ['a page with no doctype', '<html><head><script>x()</script></head><body><p>a</p></body></html>'],
    ['a page with no html or head', '<title>t</title><script>x()</script><p>a'],
    ['a fragment', '<div><table><tr><td><img src="a.png"></td></tr></table></div>'],
    ['an SVG', '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'],
    ['text before a doctype, as a browser would ignore it', '\u00A0<!doctype html><p>a'],
    ['an empty page', '']
  ])('gives a page with no doctype first <!doctype html>: %s', (_, html) => {
    expect(pageToWrite(html)).toBe('<!doctype html>' + NO_PREFETCH + html);
    expect(written(html)).toEqual({ mode: 'CSS1Compat', first: NO_PREFETCH });
  });

  it('keeps an old doctype that asks for quirks mode', () => {
    const doctype = '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">';
    expect(pageToWrite(doctype + '<p>a')).toBe(doctype + NO_PREFETCH + '<p>a');
  });

  it('keeps the attributes of the page html element', () => {
    expect(parse(pageToWrite('<!doctype html><html lang="ja" class="dark"><body></body></html>')).documentElement.outerHTML).toMatch(/^<html lang="ja" class="dark">/);
  });

  it('keeps the doctype and the meta first when the page is rewritten too', async () => {
    const doc = parse(await rewritePage(pageToWrite('<script src="a.js"></script>'), 'index.html', { 'a.js': 'x()' }));
    expect(doc.compatMode).toBe('CSS1Compat');
    expect(doc.head.firstElementChild!.outerHTML).toBe(NO_PREFETCH);
    expect(doc.querySelector('script')!.getAttribute('src')).toMatch(/^blob:/);
  });

  it('stops at a comment that does not end, as a browser would read the rest as the comment', () => {
    expect(pageToWrite('<!-- open <!doctype html>')).toBe('<!doctype html>' + NO_PREFETCH + '<!-- open <!doctype html>');
  });
});

describe('inlineScriptsFromBlobs', () => {
  it('runs the inline classic scripts from blob: URLs of their text, numbered among the scripts with no src', async () => {
    const inline = new Map<string, number>();
    const html = inlineScriptsFromBlobs(
      pageToWrite(
        '<script type="importmap">{}</script><script id="a" async>a()\n</script><script src="x.js"></script><script type="module">m()</script><script type="application/json">{}</script><script id="b" type="text/javascript" defer>b()</script>'
      ),
      inline
    );
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const a = doc.querySelector('#a')!;
    const b = doc.querySelector('#b')!;
    expect([...inline.values()]).toEqual([2, 5]);
    expect([...inline.keys()]).toEqual([a.getAttribute('src'), b.getAttribute('src')]);
    expect(await textOf(a.getAttribute('src')!)).toBe('a()\n');
    expect(await textOf(b.getAttribute('src')!)).toBe('b()');
    // An inline script ignores async and defer: so the one it becomes does too
    expect([a.textContent, a.hasAttribute('async'), b.hasAttribute('defer')]).toEqual(['', false, false]);
    expect([...doc.querySelectorAll('script:not([src])')].map((s) => s.textContent)).toEqual(['{}', 'm()', '{}']);
    expect(doc.querySelector('script[src="x.js"]')).not.toBeNull();
  });

  it('keeps the doctype first, with what it asks for', () => {
    const html = inlineScriptsFromBlobs(pageToWrite('<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN"><p>a<script>x()</script>'), new Map());
    expect(html).toMatch(/^<!DOCTYPE html PUBLIC "-\/\/W3C\/\/DTD HTML 4.01 Transitional\/\/EN"><html><head><meta http-equiv="x-dns-prefetch-control" content="off">/);
  });
});
