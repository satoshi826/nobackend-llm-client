// Prepares an HTML page for the sandbox to write in place of its own, and rewrites a page of a project so that the
// project files it uses (stylesheets, scripts, ES modules, images, media, and what it fetches as it runs) come from what
// the app passed in, not from the network, which the sandbox's CSP blocks. The build puts this file into the sandbox
// page's own script (vite.config.ts), so it uses only what that page has (DOMParser, Blob, URL.createObjectURL,
// FileReader, Response). It must not contain a closing script tag.
//   pageToWrite(html): the html with its doctype first, then a meta that asks DNS prefetch off.
//   inlineScriptsFromBlobs(html, inline): the html with its inline classic scripts run from blob: URLs of their text;
//   inline (a Map) gets each URL made, with the script's number among the page's scripts with no src (1-based).
//   openSite(path, files, names, root, libraries) (async): path is the page's own project path ('site/index.html');
//   files maps project paths (no leading slash, e.g. 'site/css/style.css') to text or a Blob. names (a Map, optional)
//   gets each blob: URL made, with the path it stands for. root (optional) is what the site's files are named under in
//   what the sandbox tells of the page ('/user/game/'); without it, they are named from the page ('../css/style.css').
//   libraries (optional): the libraries the app carries (sandbox/libraries.js), as { file(spec): the file a bare
//   specifier names or null, load(files) (async): those files and what they import, { file: text } }. Its
//   prepare(html) (async) loads the carried libraries the page's modules import, page(html) returns the html to
//   write, serve(window, notLoaded) answers the page's requests for site files as it
//   runs (fetch, XMLHttpRequest, Worker, FontFace, the media sources and scripts it sets, and the HTML it puts in as
//   text), missingImport(url) tells which site file that is not there a module imports at that URL, unmappedImport(text)
//   which bare specifier that no import map maps a text (the browser's error) names, and the first file importing it, nameOf(ref) names
//   the site file a reference or URL from the page stands for, holds(ref) tells whether that file is there, named(text) names those its URLs stand for, script(code)
//   is code run on the page (preview_page's) with its imports resolved as a module of the page's own would have them,
//   and name is the page's own name.
// A reference resolves from the folder of the file it is in ('/' is the project root), and matches a path whatever its
// case. Absolute URLs ('https:', 'data:', '//host', '#top') are left as they are. A path not in files gets its URL on
// the page's origin, which the CSP blocks, so the page's log names the file by its path (a stylesheet's @import of one
// is left as it is).
// - A stylesheet becomes a <style> with its text (the CSP allows no blob: styles). Its url()s resolve from the
//   stylesheet's own path, and an @import of a project stylesheet without conditions is inlined in its place (one with
//   a media list or other conditions is not, and fails).
// - Scripts, images and media get blob: URLs of the files. Fonts get data: URLs, the only ones the CSP allows them
//   from: each font file of the site is read as one when the site is opened (a few hundred KB each at most, as a rule).
// - In module scripts, the specifiers of static and dynamic imports and of `export ... from` get blob: URLs of the
//   rewritten modules. A module whose import leads back to a module still being rewritten keeps that specifier (a
//   cycle cannot be built from blob: URLs; the browser then reports the failed import). An import of a site file that
//   is not there gets its URL on the page's origin, which the CSP blocks: the page's log tells it as a file that did
//   not load, by its path and its importer's (missingImport).
// - A specifier resolves through the page's import maps (<script type="importmap">: imports, prefix keys ending in
//   '/', scopes), as a browser resolves it from the module's own path, since a blob: URL has no path the browser could
//   match. A specifier mapped to an absolute URL gets that URL; a bare one that is not mapped stays as it is, and the
//   browser fails on it (unmappedImport), unless it names a file of a library the app carries (libraries), which
//   prepare loaded: that file's rewritten module, its own imports resolved from it as a site file's are. The maps stay
//   in the page, for what is left to the browser.
// Only files given as text are rewritten (stylesheets, modules); a Blob is used as it is.

const TYPES = {
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
  wasm: 'application/wasm',
  html: 'text/html',
  txt: 'text/plain',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  webm: 'video/webm',
  vtt: 'text/vtt',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf'
};
const typeOf = (path) => TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] || '';

// Static imports and exports with `from`, side-effect imports, and import() of a string literal
const IMPORT = /(\b(?:import|export)\b[\w\s{},*$]*?\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(['"])([^'"\n]+)\2/g;
// An @import without conditions ('@import "a.css";', '@import url(a.css);'), or any url()
const CSS_REF = /@import\s+(?:url\(\s*(['"]?)([^'")]*)\1\s*\)|(['"])([^'"]*)\3)\s*;|url\(\s*(['"]?)([^'")]*)\5\s*\)/g;
// The URL of each srcset candidate: at the start or after a comma and a space (a data: URL has commas of its own)
const SRCSET_URL = /(^\s*|,\s+)(\S+?)(?=,?(?:\s|$))/g;
// The style properties whose value can have a url()
const URL_PROPERTIES = ['background', 'background-image', 'border-image', 'border-image-source', 'list-style', 'list-style-image', 'content', 'cursor', 'mask', 'mask-image', '-webkit-mask-image'];

/**
 * The html as the sandbox writes it. Its doctype stays first, so the page gets the mode its doctype asks for, as when its
 * file is opened (an old doctype may ask for quirks mode); one without a doctype gets `<!doctype html>`, since a page
 * or a fragment written today expects standards mode. Before a doctype a browser skips only whitespace, comments and
 * <?xml ...?>, and a BOM when it reads the file. DNS prefetch hints could carry data in host names: asked off for the
 * page before anything of it
 */
function pageToWrite(html) {
  html = html.replace(/^\uFEFF/, '');
  const lead = /[\t\n\f\r ]+|<!--(?:-?>|[\s\S]*?--!?>)|<\?[^>]*>/y;
  let at = 0;
  while (lead.test(html)) at = lead.lastIndex;
  const doctype = /<!doctype[^>]*>/iy;
  doctype.lastIndex = at;
  const end = doctype.test(html) ? doctype.lastIndex : 0;
  return (end ? html.slice(0, end) : '<!doctype html>') + '<meta http-equiv="x-dns-prefetch-control" content="off">' + html.slice(end);
}

/** A parsed page as html, its doctype first */
const pageHtml = (doc) => (doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '') + doc.documentElement.outerHTML;

// Script types a browser runs as classic JavaScript (no type is one)
const CLASSIC_TYPE = /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/jscript|text\/livescript)?$/i;

/**
 * WebKit tells nothing of an error in an inline script of a page with no origin ("Script error.", with no message,
 * file or line), but all of one in a blob: script, as other browsers do of both: the page's inline classic scripts
 * become blob: scripts of the same text, run in the same order. What a script with a src heeds and an inline one does
 * not (async, defer, integrity, charset) is dropped
 */
function inlineScriptsFromBlobs(html, inline) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let n = 0;
  for (const s of doc.querySelectorAll('script:not([src])')) {
    n++;
    if (s.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !CLASSIC_TYPE.test((s.getAttribute('type') || '').trim())) continue;
    const url = URL.createObjectURL(new Blob([s.textContent], { type: 'text/javascript;charset=utf-8' }));
    inline.set(url, n);
    for (const a of ['async', 'defer', 'integrity', 'charset']) s.removeAttribute(a);
    s.textContent = '';
    s.setAttribute('src', url);
  }
  return pageHtml(doc);
}

const decode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** The project path a reference points at from the file at `from`, or null for an absolute URL. Drops ?query and #hash */
function resolvePath(ref, from) {
  ref = ref.trim();
  if (!ref || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(ref)) return null;
  const parts = ref.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const seg of ref.replace(/[?#].*/s, '').split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(decode(seg));
  }
  return parts.join('/');
}

// A specifier that is a URL ('./a.js', '/a.js', 'https://x'), not a bare name ('three', 'three/addons/x.js')
const URL_LIKE = /^(?:\.{0,2}\/|[a-z][a-z\d+.-]*:)/i;
/** A URL-like specifier from the file at `from`, as import maps compare them: '/' and the project path, or the URL */
function specifierUrl(spec, from) {
  const p = resolvePath(spec, from);
  if (p === null) return spec;
  return spec.endsWith('/') && p ? `/${p}/` : `/${p}`;
}

/**
 * The import maps among the page's scripts, merged in order (a key already mapped keeps its target, as browsers that take several do),
 * and resolve(spec, from): what the specifier from the file at `from` resolves to: '/' and a project path, an absolute
 * URL, or null for a bare specifier that is not mapped
 */
function importMaps(scripts, path) {
  const imports = {};
  const scopes = {};
  const add = (into, map) => {
    if (!map || typeof map !== 'object') return;
    for (const [key, target] of Object.entries(map)) {
      const k = URL_LIKE.test(key) ? specifierUrl(key, path) : key;
      if (typeof target === 'string' && URL_LIKE.test(target) && !Object.hasOwn(into, k)) into[k] = specifierUrl(target, path);
    }
  };
  for (const s of scripts) {
    if ((s.getAttribute('type') || '').trim().toLowerCase() !== 'importmap') continue;
    let map;
    try {
      map = JSON.parse(s.textContent);
    } catch {
      continue; // the browser reports it
    }
    add(imports, map?.imports);
    if (map?.scopes && typeof map.scopes === 'object')
      for (const [scope, m] of Object.entries(map.scopes)) add((scopes[specifierUrl(scope, path)] ??= {}), m);
  }
  // The exact key, else the longest prefix key ending in '/' (its target ends in '/' too)
  const match = (map, spec) => {
    if (Object.hasOwn(map, spec)) return map[spec];
    let key = '';
    for (const k of Object.keys(map)) if (k.endsWith('/') && spec.startsWith(k) && k.length > key.length) key = k;
    return key && map[key].endsWith('/') ? map[key] + spec.slice(key.length) : null;
  };
  // The most specific scope first
  const scopeKeys = Object.keys(scopes).sort().reverse();
  return (spec, from) => {
    const url = URL_LIKE.test(spec) ? specifierUrl(spec, from) : null;
    const s = url ?? spec;
    const referrer = '/' + from;
    for (const scope of scopeKeys) {
      if (scope !== referrer && !(scope.endsWith('/') && referrer.startsWith(scope))) continue;
      const r = match(scopes[scope], s);
      if (r !== null) return r;
    }
    return match(imports, s) ?? url;
  };
}

/**
 * The site of the page at `path`: page(html) rewrites the page, serve(win, notLoaded) makes the page's requests for
 * site files find them as it runs. Its URL is this document's (the sandbox's), so a URL on its origin names a site
 * file the way a relative reference from the page does, but for the URLs made for site files (siteUrl)
 */
/** Where a carried library's files are among a site's: a name no file of the app can have (':' is not allowed in one) */
const LIBRARY_AT = ':lib/';

async function openSite(path, files, names = new Map(), root, libraries) {
  const assets = new Map(); // path → blob: URL of the file as it is
  const modules = new Map(); // path → blob: URL of the rewritten module
  const inProgress = new Set(); // modules and stylesheets being rewritten: a reference back to one is a cycle
  const missing = new Map(); // URL imported in place of a site file that is not there → its path and its importer's
  const unmapped = new Map(); // bare specifier no import map maps → the name of the first file importing it
  // Paths match whatever their case (in NFC), as in the app: 'CSS/Style.css' finds 'css/style.css'
  const keys = new Map(Object.keys(files).map((k) => [k.normalize('NFC').toLowerCase(), k]));
  const find = (p) => (Object.hasOwn(files, p) ? p : (keys.get(p.normalize('NFC').toLowerCase()) ?? p));
  const at = (ref, from) => {
    const p = resolvePath(ref, from);
    return p === null ? null : find(p);
  };
  const has = (p) => p !== null && Object.hasOwn(files, p);
  const text = (p) => (typeof files[p] === 'string' ? files[p] : null);
  let resolve = importMaps([], path);
  const fonts = new Map(); // path → data: URL
  await Promise.all(
    Object.keys(files)
      .filter((p) => typeOf(p).startsWith('font/'))
      .map(
        (p) =>
          new Promise((done) => {
            const reader = new FileReader();
            reader.onload = () => done(fonts.set(p, reader.result));
            reader.onerror = () => done(); // then not found: the CSP blocks its blob: URL, and the log tells it
            reader.readAsDataURL(new Blob([files[p]], { type: typeOf(p) }));
          })
      )
  );

  // The page's URL, and the path of its folder in it
  const here = new URL(location.href);
  const dir = here.pathname.split('/').slice(1, -1);
  /** A site file's path relative to the page ('img/a.png', '../a.png') */
  function siteRel(p) {
    const from = path.split('/').slice(0, -1);
    const to = p.split('/');
    let i = 0;
    while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
    return '../'.repeat(from.length - i) + to.slice(i).join('/');
  }
  // The URL made for a site file (a module's import.meta.url, a response's url, a file that is not there) has the
  // project root at this document's folder followed by an empty segment ('/sandbox//site/js/a.js'), which no project
  // path has, so it names a file at any depth, and so do the URLs made from it ('../../a.js'). A URL from the page's own
  // address (this document's) names a file from the page's folder, and goes up only as far as the origin's top
  const top = here.pathname.replace(/[^/]*$/, '/');
  const siteUrl = (p) => here.origin + top + p.split('/').map(encodeURIComponent).join('/');
  /** How what the sandbox tells of the page names a site file: under root ('/user/game/js/a.js'), else from the page */
  const fileName = (p) => (p.startsWith(LIBRARY_AT) ? p.slice(LIBRARY_AT.length) : root === undefined ? siteRel(p) : root + p);
  /**
   * The site path a reference or URL names, whether or not the file exists: a URL made for a site file from the project
   * root, anything else from the page; null when it is not on the page's origin
   */
  function siteRef(ref) {
    if (!/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(ref.trim())) return at(ref, path);
    let u;
    try {
      u = new URL(ref, here);
    } catch {
      return null;
    }
    if (u.origin !== here.origin) return null;
    if (u.pathname.startsWith(top)) return at(u.pathname.slice(top.length - 1), path);
    const segs = u.pathname.split('/').slice(1);
    let i = 0;
    while (i < dir.length && i < segs.length - 1 && dir[i] === segs[i]) i++;
    return at('../'.repeat(dir.length - i) + segs.slice(i).join('/'), path);
  }

  function asset(p) {
    if (!assets.has(p)) {
      const f = files[p];
      assets.set(p, URL.createObjectURL(f instanceof Blob && f.type ? f : new Blob([f], { type: typeOf(p) })));
      names.set(assets.get(p), p);
    }
    return assets.get(p);
  }

  /** A module's blob: URL, or null when it is still being rewritten (a cycle) */
  function moduleUrl(p) {
    if (modules.has(p)) return modules.get(p);
    if (text(p) === null || typeOf(p) !== 'text/javascript') return asset(p); // JSON, CSS (import attributes), a Blob
    if (inProgress.has(p)) return null;
    inProgress.add(p);
    // Its import.meta.url stands for its file, so URLs made from it (new URL('./data.json', import.meta.url)) name
    // site files; put on its first line, so its line numbers stay
    const meta = /\bimport\.meta\b/.test(text(p)) ? `import.meta.url = ${JSON.stringify(siteUrl(p))}; ` : '';
    const url = URL.createObjectURL(new Blob([meta + rewriteModule(text(p), p)], { type: 'text/javascript' }));
    names.set(url, p);
    inProgress.delete(p);
    modules.set(p, url);
    return url;
  }

  function rewriteModule(code, from) {
    return code.replace(IMPORT, (all, head, q, spec) => {
      const r = resolve(spec, from);
      if (r === null) {
        const lib = libraries?.file(spec);
        const url = lib && has(LIBRARY_AT + lib) ? moduleUrl(LIBRARY_AT + lib) : null;
        if (url) return head + q + url + q;
        if (!unmapped.has(spec)) unmapped.set(spec, fileName(from));
        return all;
      }
      const p = /^\/(?!\/)/.test(r) ? find(r.slice(1)) : null;
      // A site file that is not there: its URL, which the CSP blocks, so the log names it (a relative specifier left
      // in a blob: module fails with an error about its base instead)
      if (p !== null && !has(p)) {
        const url = siteUrl(p);
        if (!missing.has(url)) missing.set(url, { path: fileName(p), by: fileName(from), byPage: from === path });
        return head + q + url + q;
      }
      const url = p === null ? r : moduleUrl(p);
      return url ? head + q + url + q : all;
    });
  }

  /** A stylesheet's text with its references resolved, or null when it is not text or is being rewritten (a cycle) */
  function stylesheet(p) {
    if (text(p) === null || inProgress.has(p)) return null;
    inProgress.add(p);
    const css = rewriteCss(text(p), p);
    inProgress.delete(p);
    return css;
  }

  function rewriteCss(css, from) {
    return css.replace(CSS_REF, (all, _q1, importUrl, _q2, importText, _q3, url) => {
      const p = at(url ?? importUrl ?? importText, from);
      if (url === undefined) return (has(p) && stylesheet(p)) || all;
      return p === null ? all : `url("${has(p) ? (fonts.get(p) ?? asset(p)) : siteUrl(p)}")`;
    });
  }

  /**
   * The URL for a reference from the page (see siteRef): the file's blob: URL when it is a site file, its URL when it is
   * a site path with no file (see siteUrl), else the reference
   */
  const ref = (r, make = asset) => {
    const p = siteRef(r);
    if (p === null) return r;
    return has(p) ? make(p) || r : siteUrl(p);
  };
  const srcset = (v) => String(v).replace(SRCSET_URL, (_, sep, url) => sep + ref(url));
  const isModule = (script) => (script.getAttribute('type') || '').trim().toLowerCase() === 'module';
  /** A script's src: the rewritten module for a module script, else the file as it is */
  const scriptSrc = (v, script) => ref(String(v), isModule(script) ? moduleUrl : asset);

  /**
   * Load the files of carried libraries that the page's module scripts import, with all they import in turn: the
   * page's import maps first (a name they map is theirs), then the site's modules followed from the page's
   */
  async function prepare(html) {
    if (!libraries) return;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const scripts = [...doc.querySelectorAll('script')];
    const resolveIn = importMaps(scripts, path);
    const wanted = new Set();
    const walked = new Set();
    const walk = (code, from) => {
      for (const m of code.matchAll(IMPORT)) {
        const r = resolveIn(m[3], from);
        const lib = r === null ? libraries.file(m[3]) : null;
        if (lib) wanted.add(lib);
        const p = r !== null && /^\/(?!\/)/.test(r) ? find(r.slice(1)) : null;
        if (p !== null && !walked.has(p) && text(p) !== null && typeOf(p) === 'text/javascript') {
          walked.add(p);
          walk(text(p), p);
        }
      }
    };
    for (const s of scripts) {
      if (!isModule(s)) continue;
      const p = s.hasAttribute('src') ? siteRef(s.getAttribute('src')) : null;
      if (!s.hasAttribute('src')) walk(s.textContent, path);
      else if (has(p) && text(p) !== null && !walked.has(p)) {
        walked.add(p);
        walk(text(p), p);
      }
    }
    if (!wanted.size) return;
    for (const [f, code] of Object.entries(await libraries.load([...wanted]))) {
      files[LIBRARY_AT + f] = code;
      keys.set((LIBRARY_AT + f).normalize('NFC').toLowerCase(), LIBRARY_AT + f);
    }
  }

  function page(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    resolve = importMaps(doc.querySelectorAll('script'), path);
    resolveTree(doc);
    return pageHtml(doc);
  }

  /** Resolves the references of the elements under root (a document, an element or a fragment) */
  function resolveTree(root) {
    // Styles first, so the stylesheets inlined below are not resolved a second time from the page
    for (const el of root.querySelectorAll('style')) el.textContent = rewriteCss(el.textContent, path);
    for (const el of root.querySelectorAll('[style]')) el.setAttribute('style', rewriteCss(el.getAttribute('style'), path));
    for (const link of root.querySelectorAll('link[rel~="stylesheet" i][href]')) {
      const p = siteRef(link.getAttribute('href'));
      const css = has(p) ? stylesheet(p) : null;
      if (css === null) continue;
      const style = link.ownerDocument.createElement('style');
      if (link.hasAttribute('media')) style.setAttribute('media', link.getAttribute('media'));
      style.textContent = css;
      link.replaceWith(style);
    }
    for (const s of root.querySelectorAll('script')) {
      if (s.hasAttribute('src')) s.setAttribute('src', scriptSrc(s.getAttribute('src'), s));
      else if (isModule(s)) s.textContent = rewriteModule(s.textContent, path);
    }
    for (const el of root.querySelectorAll('img[src], source[src], video[src], audio[src], track[src]')) el.setAttribute('src', ref(el.getAttribute('src')));
    for (const el of root.querySelectorAll('video[poster]')) el.setAttribute('poster', ref(el.getAttribute('poster')));
    for (const el of root.querySelectorAll('img[srcset], source[srcset]')) el.setAttribute('srcset', srcset(el.getAttribute('srcset')));
  }

  /** A site file as a server would answer a GET (or HEAD) for it: 200 with its type, or 404 */
  function response(p, head) {
    if (!has(p)) return new Response(null, { status: 404, statusText: 'Not Found' });
    const f = files[p];
    const type = (f instanceof Blob && f.type) || typeOf(p) || 'application/octet-stream';
    const res = new Response(head ? null : f, { status: 200, headers: { 'content-type': type } });
    Object.defineProperty(res, 'url', { value: siteUrl(p) });
    return res;
  }

  /**
   * The page's fetch and XMLHttpRequest get site files for a GET of a site URL (see siteRef), its Worker starts
   * from them, its FontFace loads them, the media sources and scripts it sets name them (serveMedia), and so does the
   * HTML it puts in as text (serveMarkup); everything else goes where it went (the network, which the CSP blocks).
   * notLoaded(path) hears of a site file asked for that is not there, by its path from the page. The XMLHttpRequest of
   * a site file answers asynchronously only, with no progress events but load and loadend
   */
  function serve(win, notLoaded) {
    const answer = (p, head) => {
      if (!has(p)) notLoaded?.(siteRel(p));
      return response(p, head);
    };
    const next = win.fetch;
    win.fetch = function (input, init) {
      const req = typeof win.Request === 'function' && input instanceof win.Request ? input : null;
      const method = String(init?.method || req?.method || 'GET').toUpperCase();
      const p = method === 'GET' || method === 'HEAD' ? siteRef(req ? req.url : String(input)) : null;
      return p === null ? next.call(this, input, init) : Promise.resolve(answer(p, method === 'HEAD'));
    };
    win.XMLHttpRequest = class extends win.XMLHttpRequest {
      #site = null;
      #type = null;
      open(method, url, async = true, ...rest) {
        this.#site = String(method).toUpperCase() === 'GET' && async !== false ? siteRef(String(url)) : null;
        if (this.#site === null) return super.open(method, url, async, ...rest);
        this.#set({ readyState: 1 });
        this.dispatchEvent(new Event('readystatechange'));
      }
      send(body) {
        if (this.#site === null) return super.send(body);
        const res = answer(this.#site, false);
        void (async () => {
          const as = this.responseType;
          const value = as === 'arraybuffer' ? await res.arrayBuffer() : as === 'blob' ? await res.blob() : await res.text();
          let parsed = value;
          if (as === 'json') {
            try {
              parsed = JSON.parse(value);
            } catch {
              parsed = null;
            }
          }
          this.#type = res.headers.get('content-type');
          const textual = as === '' || as === 'text';
          this.#set({ readyState: 4, status: res.status, statusText: res.statusText, responseURL: res.url, response: parsed, ...(textual ? { responseText: value } : {}) });
          for (const type of ['readystatechange', 'load', 'loadend']) this.dispatchEvent(type === 'readystatechange' ? new Event(type) : new ProgressEvent(type));
        })();
      }
      setRequestHeader(name, value) {
        if (this.#site === null) super.setRequestHeader(name, value);
      }
      getResponseHeader(name) {
        if (this.#site === null) return super.getResponseHeader(name);
        return String(name).toLowerCase() === 'content-type' ? this.#type : null;
      }
      getAllResponseHeaders() {
        if (this.#site === null) return super.getAllResponseHeaders();
        return this.#type ? `content-type: ${this.#type}\r\n` : '';
      }
      #set(props) {
        for (const [k, value] of Object.entries(props)) Object.defineProperty(this, k, { value, configurable: true });
      }
    };
    // A worker of a site file starts from its blob: URL, a module worker from the rewritten module, so its imports
    // resolve as the page's do. A module worker cannot start from a blob: URL in a page with no origin (its script
    // must be of the page's origin, which nothing is): a classic worker imports the module instead, keeping the
    // messages that come before it has run, and throws what its import throws, as the worker's error
    win.Worker = class extends win.Worker {
      constructor(url, options) {
        const p = siteRef(String(url));
        if (p !== null && !has(p)) notLoaded?.(siteRel(p));
        if (options?.type !== 'module') super(has(p) ? asset(p) : url, options);
        else {
          const target = p === null ? new URL(String(url), here).href : has(p) ? moduleUrl(p) : siteUrl(p);
          const start =
            "const queued = [];\nconst keep = (e) => queued.push(e);\naddEventListener('message', keep);\n" +
            `import(${JSON.stringify(target)}).then(\n` +
            "  () => (removeEventListener('message', keep), queued.forEach((e) => dispatchEvent(new MessageEvent('message', { data: e.data, ports: e.ports })))),\n" +
            '  (err) => setTimeout(() => {\n    throw err;\n  })\n);';
          super(URL.createObjectURL(new Blob([start], { type: 'text/javascript' })), { ...options, type: 'classic' });
        }
      }
    };
    // A font source string ('url(fonts/a.woff2)') names its site fonts by their data: URLs
    win.FontFace = class extends win.FontFace {
      constructor(family, source, descriptors) {
        const named = (all, _q, ref) => {
          const p = siteRef(ref);
          return fonts.has(p) ? `url("${fonts.get(p)}")` : all;
        };
        super(family, typeof source === 'string' ? source.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/g, named) : source, descriptors);
      }
    };
    serveMedia(win);
    serveMarkup(win);
  }

  /**
   * Media sources and scripts the page sets as it runs name site files by their blob: URLs, as its own references
   * do: the src of an image, audio, video, source or track (the property, setAttribute, new Audio(src)), srcset, a
   * video's poster, the src of a script (the rewritten module for a module script, whichever of its type and src is
   * set first), and the url()s of a style set from script (style properties that take one, cssText, setProperty, the
   * style attribute). Each is resolved when it is set, so nothing runs as the page draws. Not covered: stylesheets
   * made or changed by script, and SVG href
   */
  function serveMedia(win) {
    const source = (v) => ref(String(v));
    const css = (v) => (typeof v === 'string' && v.includes('url(') ? rewriteCss(v, path) : v);
    const wrap = (proto, name, fix) => {
      const d = Object.getOwnPropertyDescriptor(proto, name);
      Object.defineProperty(proto, name, {
        ...d,
        set(v) {
          d.set.call(this, fix(v, this));
        }
      });
    };
    const media = [win.HTMLImageElement, win.HTMLMediaElement, win.HTMLSourceElement, win.HTMLTrackElement];
    for (const C of media) wrap(C.prototype, 'src', source);
    for (const C of [win.HTMLImageElement, win.HTMLSourceElement]) wrap(C.prototype, 'srcset', srcset);
    wrap(win.HTMLVideoElement.prototype, 'poster', source);
    const Script = win.HTMLScriptElement;
    wrap(Script.prototype, 'src', scriptSrc);
    const attrs = new Map([
      ['src', source],
      ['srcset', srcset],
      ['poster', source]
    ]);
    const setAttribute = win.Element.prototype.setAttribute;
    // A script whose type changes after its src named a site file gets that file as its type takes it
    const retype = (script) => {
      const p = names.get(script.getAttribute('src'));
      if (p !== undefined) setAttribute.call(script, 'src', isModule(script) ? moduleUrl(p) : asset(p));
    };
    const type = Object.getOwnPropertyDescriptor(Script.prototype, 'type');
    Object.defineProperty(Script.prototype, 'type', {
      ...type,
      set(v) {
        type.set.call(this, v);
        retype(this);
      }
    });
    win.Element.prototype.setAttribute = function (name, value) {
      const n = typeof name === 'string' && name.length < 7 ? name.toLowerCase() : '';
      const script = this instanceof Script;
      const fix = n === 'style' ? css : script && n === 'src' ? scriptSrc : attrs.has(n) && media.some((C) => this instanceof C) ? attrs.get(n) : null;
      const done = setAttribute.call(this, name, fix ? fix(value, this) : value);
      if (script && n === 'type') retype(this);
      return done;
    };
    const Audio = win.Audio;
    win.Audio = function (src) {
      const audio = new Audio();
      if (src !== undefined) audio.src = src;
      return audio;
    };
    win.Audio.prototype = Audio.prototype;
    const declaration = win.CSSStyleDeclaration.prototype;
    const setProperty = declaration.setProperty;
    declaration.setProperty = function (name, value, priority) {
      return setProperty.call(this, name, css(value), priority);
    };
    wrap(declaration, 'cssText', css);
    // A style property that takes a url() is setProperty (as the CSSOM defines it), by both its names. Defined on the
    // prototype of a style's declaration, whose own properties (where a browser has them) it replaces
    const style = Object.getPrototypeOf(win.document.createElement('p').style);
    for (const name of URL_PROPERTIES)
      for (const key of [name, name.replace(/^-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase())])
        Object.defineProperty(style, key, {
          configurable: true,
          enumerable: true,
          get() {
            return this.getPropertyValue(name);
          },
          set(v) {
            setProperty.call(this, name, css(v));
          }
        });
  }

  /**
   * HTML the page puts in as text (innerHTML of an element or a shadow root, outerHTML, insertAdjacentHTML) has its
   * references resolved before the browser could fetch any of them: it is parsed as the content of an element like
   * the one it goes in, in a document of its own where nothing loads, and its nodes are then put where the browser
   * puts them. A fragment from createContextualFragment, whose scripts run when it is put in, is made of the html
   * resolved, before anything of it loads. Left to the browser: HTML with no tag, a template's content (inert until it is
   * cloned), documents that are not HTML. Not covered: document.write, setHTMLUnsafe, and nodes made in another
   * document (DOMParser, a template's content) and then put in the page
   */
  function serveMarkup(win) {
    const inert = win.document.implementation.createHTMLDocument('');
    const ours = (el, context, html) => String(html).includes('<') && el.ownerDocument.contentType === 'text/html' && !(context instanceof win.HTMLTemplateElement);
    const inner = Object.getOwnPropertyDescriptor(win.Element.prototype, 'innerHTML');
    /** An element like `context` holding the nodes the html makes as its content, resolved */
    const holding = (context, html) => {
      const holder = inert.createElementNS(context.namespaceURI, context.localName);
      inner.set.call(holder, html);
      resolveTree(holder);
      return holder;
    };
    /** A fragment of the nodes the html makes as the content of an element like `context`, resolved */
    const parse = (context, html) => {
      const holder = holding(context, html);
      const range = inert.createRange();
      range.selectNodeContents(holder);
      return range.extractContents();
    };
    Object.defineProperty(win.Element.prototype, 'innerHTML', {
      ...inner,
      set(v) {
        if (ours(this, this, v)) this.replaceChildren(parse(this, v));
        else inner.set.call(this, v);
      }
    });
    const shadowInner = Object.getOwnPropertyDescriptor(win.ShadowRoot.prototype, 'innerHTML');
    Object.defineProperty(win.ShadowRoot.prototype, 'innerHTML', {
      ...shadowInner,
      set(v) {
        if (ours(this.host, this.host, v)) this.replaceChildren(parse(this.host, v));
        else shadowInner.set.call(this, v);
      }
    });
    const outer = Object.getOwnPropertyDescriptor(win.Element.prototype, 'outerHTML');
    Object.defineProperty(win.Element.prototype, 'outerHTML', {
      ...outer,
      set(v) {
        const parent = this.parentNode;
        // Under a fragment or a shadow root, parsed as the content of a body, as the browser does
        const context = parent?.nodeType === 1 ? parent : inert.body;
        // With no parent, or the document as its parent, the browser does nothing or throws
        if (parent && parent.nodeType !== 9 && ours(this, context, v)) this.replaceWith(parse(context, v));
        else outer.set.call(this, v);
      }
    });
    const places = { beforebegin: 'before', afterbegin: 'prepend', beforeend: 'append', afterend: 'after' };
    const adjacent = win.Element.prototype.insertAdjacentHTML;
    win.Element.prototype.insertAdjacentHTML = function (position, html) {
      const where = String(position).toLowerCase();
      const target = where === 'afterbegin' || where === 'beforeend' ? this : this.parentNode;
      // Parsed as the content of a body when it goes in what is not an element, or in the html element
      const root = target?.localName === 'html' && target.namespaceURI === inert.documentElement.namespaceURI;
      const context = target?.nodeType === 1 && !root ? target : inert.body;
      // With no parent, or the document as its parent, or a position that is none of these, the browser throws
      if (Object.hasOwn(places, where) && target && target.nodeType !== 9 && ours(this, context, html)) this[places[where]](parse(context, html));
      else adjacent.call(this, position, html);
    };
    // The html is resolved before the browser makes the fragment of it (WebKit fetches a fragment's images as it is made)
    const contextual = win.Range.prototype.createContextualFragment;
    win.Range.prototype.createContextualFragment = function (html) {
      const start = this.startContainer;
      const el = start.nodeType === 1 ? start : start.parentElement;
      // Made as the content of a body when the range is not in an element, or is in the html element
      const context = el && el.localName !== 'html' ? el : inert.body;
      return contextual.call(this, ours(context, context, html) ? inner.get.call(holding(context, html)) : html);
    };
  }

  /** The site file that is not there imported at a URL: its name and its importer's, and whether the importer is the page */
  const missingImport = (url) => missing.get(url);
  /**
   * The bare specifier no import map maps that a text names in quotes, as each browser's error on it does ("three",
   * 'three', “three”), with the first file importing it
   */
  function unmappedImport(text) {
    for (const [spec, by] of unmapped) if (['"', "'", '“'].some((q) => text.includes(q + spec + (q === '“' ? '”' : q)))) return { spec, by };
  }

  /**
   * The name of the site file a reference or URL from the page stands for, whether or not it is there (a reference, a
   * URL on the page's origin, a blob: URL made for a site file), or null
   */
  function nameOf(ref) {
    const p = names.get(ref) ?? siteRef(ref);
    return p === null ? null : fileName(p);
  }
  /** Whether the site file a reference or URL from the page stands for is there */
  const holds = (ref) => has(names.get(ref) ?? siteRef(ref));
  // URLs in a text that may stand for site files: blob: URLs, and URLs on the page's origin
  const origin = here.origin.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const urls = new RegExp(`blob:null/[\\w-]+|${origin}/[^\\s'"\`()<>]*`, 'g');
  /** A text (a log line, an error's stack) with each URL that stands for a site file named, keeping a line and column after it */
  const named = (text) =>
    text.replace(urls, (u) => {
      const [, url, at] = /^(.+?)((?::\d+){0,2})$/.exec(u);
      const name = nameOf(url);
      return name === null ? u : name + at;
    });

  return { prepare, page, serve, missingImport, unmappedImport, nameOf, holds, named, script: (code) => rewriteModule(code, path), name: fileName(path) };
}
