import { build, defineConfig, loadEnv, parseSync, Visitor, type ESTree, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import tailwindcss from '@tailwindcss/vite';
import { configDefaults } from 'vitest/config';
import { relative, resolve, sep } from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { appHeadersFile, appPagePolicies, cspMetaTag, SANDBOX_NETWORKS, sandboxPage, sandboxPageCsp, separateOrigins, type SandboxNetwork } from './csp.config';
import { madeOf, pythonAhead } from './scripts/python-ahead';
import { PYTHON_PACKAGES_DIR, pythonLicenses, pythonWheels } from './scripts/python-packages';
import { carriedLicenses, carriedParts, carriedPath, LIBRARIES, libraryFile, libraryFiles, ownFiles, sandboxLibraries, type OwnFiles } from './scripts/carried';
import { BPY_CORE } from './sandbox/shell-protocol';
import { onUseFiles, serviceWorkerLists } from './scripts/sw-lists';
import PAGE_CODE from './scripts/lint/page-code.json' with { type: 'json' };
import { isOneOf, isRecord } from './src/lib/parse';

/** Where the app is served from: '/' at a domain root, '/repo/' under a subpath (VITE_BASE_PATH, e.g. GitHub Pages project sites) */
function basePath(env: Record<string, string | undefined>): string {
  const p = (env.VITE_BASE_PATH || '/').trim();
  return `/${p.replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/');
}

/** Generates _headers (CSP and other security headers) */
function headersPlugin(env: Record<string, string | undefined>, base: string): Plugin {
  return {
    name: 'security-headers',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_headers', source: appHeadersFile(env, base) });
    }
  };
}

/** Puts each page's CSP in its HTML too, for hosts that do not send _headers (GitHub Pages) */
function cspMetaPlugin(policies: Record<string, string>): Plugin {
  return {
    name: 'csp-meta',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (html, ctx) => {
        const policy = policies[ctx.path];
        return policy ? html.replace('<head>', `<head>\n    ${cspMetaTag(policy)}`) : html;
      }
    }
  };
}

/**
 * The sandbox pages (sandbox/sandbox.html → /sandbox/, /sandbox/allowlist/, /sandbox/web/: csp.config.ts sandboxPage),
 * one for each network, with its CSP and what it reaches put in, and sandbox/clock.js, rewrite.js, storage.js, node.js,
 * node-test.js, net.js and libraries.js with the list of the libraries the app carries (into its inline script: the
 * page has no origin to load scripts from); served by the dev server too
 */
function sandboxPagePlugin(base: string): Plugin {
  const part = (name: string) => {
    const js = readFileSync(resolve(__dirname, `sandbox/${name}`), 'utf8');
    if (/<\/script/i.test(js)) throw new Error(`sandbox/${name} must not contain a closing script tag`);
    return js;
  };
  const page = (network: SandboxNetwork) =>
    readFileSync(resolve(__dirname, 'sandbox/sandbox.html'), 'utf8')
      .replace('<!--CSP-->', cspMetaTag(sandboxPageCsp(network, false)))
      .replace('/*NETWORK*/', () => `const NETWORK = ${JSON.stringify({ network, hosts: [] })};`)
      .replace('/*CLOCK*/', () => part('clock.js').replace(/^export /gm, ''))
      .replace('/*REWRITE*/', () => part('rewrite.js'))
      .replace('/*STORAGE*/', () => part('storage.js'))
      .replace('/*NODE*/', () => part('node.js'))
      .replace('/*NODETEST*/', () => part('node-test.js'))
      .replace('/*NET*/', () => part('net.js'))
      .replace('/*LIBRARIES*/', () => `const LIBRARIES = ${JSON.stringify(sandboxLibraries())};\n${part('libraries.js')}`);
  return {
    name: 'sandbox-page',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0];
        const network = SANDBOX_NETWORKS.find((n) => path === `${base}${sandboxPage(n)}` || path === `${base}${sandboxPage(n)}index.html`);
        if (!network) return next();
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Security-Policy', sandboxPageCsp(network));
        res.setHeader('X-DNS-Prefetch-Control', 'off');
        res.end(page(network));
      });
    },
    generateBundle() {
      for (const n of SANDBOX_NETWORKS) this.emitFile({ type: 'asset', fileName: `${sandboxPage(n)}index.html`, originalFileName: resolve(__dirname, 'sandbox/sandbox.html'), source: page(n) });
    }
  };
}

/**
 * A sandbox worker's script imported with ?sandbox-worker: as its text, with all it imports bundled into one classic
 * script (the sandbox page has no origin to load modules from, so the app hands it the text to start the worker from).
 * Minified in a build; the app loads it in a chunk of its own when it first needs it. With ?sandbox-part, a part that
 * a worker loads by itself, as a module: bpy, and what reads and writes .blend files for it, which is without the code
 * it shares with bpy and takes that from a global, as the classes of both have to be the same ones
 */
function sandboxWorkerPlugin(minify: boolean): Plugin {
  const QUERY = /\?sandbox-(worker|part)$/;
  const PART = { preserveEntrySignatures: 'strict', external: (id: string, by?: string) => /(^|\/)core(\.ts)?$/.test(id) && !!by && /\/bpy\/blend\//.test(by), output: { format: 'iife', name: 'part', globals: () => BPY_CORE } } as const;
  return {
    name: 'sandbox-worker',
    // Vitest keeps what it transformed by the file's own text: a change of what the script imports would not show
    configureVitest: ({ defineCacheKeyGenerator }) => defineCacheKeyGenerator(({ id }) => (QUERY.test(id) ? false : undefined)),
    async load(id) {
      const [query, kind] = QUERY.exec(id) ?? [];
      if (!query) return;
      const entry = id.slice(0, -query.length);
      const out = await build({
        configFile: false,
        logLevel: 'warn',
        build: { write: false, minify, target: 'es2022', copyPublicDir: false, modulePreload: false, rollupOptions: { input: entry, ...(kind === 'part' ? PART : { output: { format: 'iife' } }) } }
      });
      const chunks = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : [])).filter((c) => c.type === 'chunk');
      const [chunk, ...more] = chunks;
      if (!chunk || more.length) throw new Error(`${entry}: bundled into ${chunks.length} scripts, not one`);
      // (not the bundler's own code, \0…: no file, and the dev server fails on it)
      for (const m of chunk.moduleIds) if (!m.startsWith('\0')) this.addWatchFile(m);
      const module = kind === 'part' ? `\nexport const { ${chunk.exports.join(', ')} } = part;` : '';
      return { code: `export default ${JSON.stringify(chunk.code + module)};`, meta: { madeOf: chunk.moduleIds } };
    }
  };
}

/**
 * pdf.js character maps (needed to extract text from many Japanese / Chinese PDFs), served at /pdfjs/cmaps/.
 * They are fetched only when a PDF is attached.
 */
function pdfCmapsPlugin(base: string): Plugin {
  const dir = resolve(__dirname, 'node_modules/pdfjs-dist/cmaps');
  return {
    name: 'pdfjs-cmaps',
    configureServer(server) {
      server.middlewares.use(`${base}pdfjs/cmaps/`, (req, res, next) => {
        const name = decodeURIComponent((req.url ?? '').replace(/\?.*/, '').replace(/^\//, ''));
        if (!/^[\w.-]+$/.test(name)) return next();
        try {
          res.setHeader('Content-Type', 'application/octet-stream');
          res.end(readFileSync(resolve(dir, name)));
        } catch {
          next();
        }
      });
    },
    generateBundle() {
      for (const f of readdirSync(dir)) this.emitFile({ type: 'asset', fileName: `pdfjs/cmaps/${f}`, source: readFileSync(resolve(dir, f)) });
    }
  };
}

/** The packages whose .mjs files the app fetches as data for the sandbox (src/lib/sandbox/python.ts, sqlite.ts) */
const SANDBOX_MODULES = /\/node_modules\/(pyodide\/[\w.-]+|@sqlite\.org\/sqlite-wasm\/dist\/[\w.-]+)\.mjs$/;

/**
 * The sandbox's .mjs files (SANDBOX_MODULES) as they are on disk, in the dev server, when asked for with no query (the
 * ?url imports stay Vite's): in the sandbox, the dev server's rewrite of a module (imports of /@vite/client) cannot
 * resolve; a build emits them untouched
 */
function sandboxModulesRawPlugin(): Plugin {
  return {
    name: 'sandbox-modules-raw',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = SANDBOX_MODULES.exec(req.url ?? '')?.[0];
        if (!path) return next();
        res.setHeader('Content-Type', 'text/javascript');
        res.end(readFileSync(resolve(__dirname, `.${path}`)));
      });
    }
  };
}

/**
 * The wheels of the Python packages the app ships (src/lib/sandbox/python-packages.ts), as `virtual:python-packages`:
 * each wheel's address by its file name. Each is taken from PyPI once and checked against its sha256
 * (scripts/python-packages.ts), then served as a file of the app (a build hashes it into assets/); the app fetches one
 * only when a Python first loads it, and keeps it with the Python installed (src/lib/sandbox/python.ts). A build also writes
 * their licenses, as licenses-python-packages.txt
 */
function pythonPackagesPlugin(): Plugin {
  const ID = 'virtual:python-packages';
  let wheels: ReturnType<typeof pythonWheels> | undefined;
  return {
    name: 'python-packages',
    resolveId: (id) => (id === ID ? `\0${ID}` : undefined),
    async load(id) {
      if (id !== `\0${ID}`) return;
      const files = [...(await (wheels ??= pythonWheels())).keys()];
      return [...files.map((f, i) => `import w${i} from ${JSON.stringify(`/${PYTHON_PACKAGES_DIR}/${f}?url`)};`), `export default { ${files.map((f, i) => `${JSON.stringify(f)}: w${i}`).join(', ')} };`].join('\n');
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'licenses-python-packages.txt', source: pythonLicenses(await (wheels ??= pythonWheels())) });
    }
  };
}

/**
 * The memory of a Python started ahead with bpy in it (scripts/python-ahead.ts), as `virtual:python-memory`: its
 * address. The app fetches it only when blender runs
 */
function pythonMemoryPlugin(): Plugin {
  const ID = 'virtual:python-memory';
  return {
    name: 'python-memory',
    resolveId: (id) => (id === ID ? `\0${ID}` : undefined),
    async load(id) {
      if (id !== `\0${ID}`) return;
      for (const f of madeOf()) this.addWatchFile(resolve(__dirname, f));
      return `export { default } from ${JSON.stringify(`/${await pythonAhead()}?url`)};`;
    }
  };
}

/**
 * The Service Worker (sw/sw.js → /sw.js) with this build's file list, so it can cache every script, stylesheet and
 * font at install, including screens that load their code later (components/lazy.tsx) but for parts only some use
 * (*.on-use.ts: scripts/sw-lists.ts), and its pages: the app, and the key vault when it is built on the app's origin
 * (the app waits for it before its first screen).
 */
function serviceWorkerPlugin(base: string): Plugin {
  return {
    name: 'service-worker',
    apply: 'build',
    // After Vite's own plugins: it drops the empty JS chunks of CSS-only imports late in generateBundle, and a listed
    // file that is never written makes the worker's install (cache.addAll) fail
    generateBundle: { order: 'post', handler(_options, bundle) {
      const chunks = Object.values(bundle).flatMap((c) => (c.type === 'chunk' ? [c] : []));
      const { precache, assets, libs } = serviceWorkerLists(Object.keys(bundle), base, onUseFiles(chunks));
      const pages = [base, ...('vault/index.html' in bundle ? [`${base}vault/`] : [])];
      const source =
        `self.__PAGES__ = ${JSON.stringify(pages)};\n` +
        `self.__PRECACHE__ = ${JSON.stringify(precache)};\n` +
        `self.__ASSETS__ = ${JSON.stringify(assets)};\n` +
        `self.__LIBS__ = ${JSON.stringify(libs)};\n` +
        readFileSync(resolve(__dirname, 'sw/sw.js'), 'utf8');
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    } }
  };
}

/**
 * The libraries the app carries and its own 3D files (scripts/carried.ts), served under lib/: a library's files at
 * lib/<name>@<version>/<path in its package>, the app's own by their hash, named to the app by `virtual:carried`
 * (their paths from the app's base), and listed for Settings by `virtual:carried-parts` (each
 * part with its files and their sizes). A build writes them all with their licenses
 * (licenses-libraries.txt); the dev server serves them as asked. Nothing loads them but a first use
 */
function carriedPlugin(base: string, minify: boolean): Plugin {
  const ID = 'virtual:carried';
  const PARTS = 'virtual:carried-parts';
  let own: Promise<OwnFiles> | undefined;
  const ownOnce = () => (own ??= ownFiles(minify));
  // Bundled again after a change to what they are made of
  return {
    name: 'carried',
    async watchChange(id) {
      const files = await own?.catch(() => undefined);
      if (!files || [...files.files.values()].some((f) => f.madeOf.includes(id))) own = undefined;
    },
    resolveId: (id) => (id === ID || id === PARTS ? `\0${id}` : undefined),
    async load(id) {
      if (id !== `\0${ID}` && id !== `\0${PARTS}`) return;
      const files = await ownOnce();
      for (const { madeOf } of files.files.values()) for (const m of madeOf) this.addWatchFile(m);
      return { code: `export default ${JSON.stringify(id === `\0${ID}` ? files.names : carriedParts(files))};`, meta: { files: Object.fromEntries([...files.files].map(([path, f]) => [path, f.madeOf])) } };
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = decodeURIComponent((req.url ?? '').split('?')[0] ?? '');
        if (!path.startsWith(`${base}lib/`)) return next();
        const rel = path.slice(base.length);
        const lib = LIBRARIES.find((l) => rel.startsWith(`lib/${l.name}@${l.version}/`));
        const inLib = lib && carriedPath(lib, rel.slice(`lib/${lib.name}@${lib.version}/`.length));
        const ownFile = lib ? undefined : (await ownOnce()).files.get(rel)?.code;
        if (!inLib && ownFile === undefined) return next();
        res.setHeader('Content-Type', 'text/javascript');
        try {
          res.end(lib && inLib ? libraryFile(lib, inLib) : ownFile);
        } catch {
          next();
        }
      });
    },
    async generateBundle() {
      for (const lib of LIBRARIES) for (const f of libraryFiles(lib)) this.emitFile({ type: 'asset', fileName: `lib/${lib.name}@${lib.version}/${f}`, source: libraryFile(lib, f) });
      for (const [fileName, { code }] of (await ownOnce()).files) this.emitFile({ type: 'asset', fileName, source: code });
      this.emitFile({ type: 'asset', fileName: 'licenses-libraries.txt', source: carriedLicenses() });
    }
  };
}

/**
 * The UI text in Japanese and in Chinese, in a chunk per language (`virtual:language/ja`, `/zh`), so the app loads only
 * the language it shows (src/lib/i18n/load.ts). A build takes the Japanese and Chinese tables out of each messages.ts
 * under src/ (`defineMessages(ja, { en, zh })`) and puts load.ts's texts() in their place; English stays, as text a
 * model reads is in English whatever the UI language. The files the key vault and the fetch page run
 * (scripts/lint/page-code.json) keep their three languages: those pages load no language and are reviewed as they
 * are. The dev server and tests keep every table in place
 */
function languageChunksPlugin(): Plugin {
  const ID = 'virtual:language/';
  const kept = new Set([...PAGE_CODE.vault, ...PAGE_CODE.fetch]);
  const name = (file: string) => relative(__dirname, file).split(sep).join('/');
  const moved = (file: string) => /^src\/(.+\/)?messages\.ts$/.test(name(file)) && !kept.has(name(file));
  /** A messages.ts's Japanese and Chinese tables: where each is written, and its texts */
  const tablesOf = (file: string, code: string) => {
    const calls: ESTree.CallExpression[] = [];
    new Visitor({
      CallExpression: (n) => {
        if (n.callee.type === 'Identifier' && n.callee.name === 'defineMessages') calls.push(n);
      }
    }).visit(parseSync(file, code, { lang: 'ts' }).program);
    const fail = (why: string) => new Error(`${name(file)}: ${why} (vite.config.ts languageChunksPlugin)`);
    const [call, ...more] = calls;
    if (!call || more.length) throw fail(`${calls.length} calls of defineMessages, not one`);
    const [ja, others] = call.arguments;
    /** A property's name as it is written (`a:`, `'a':`); none for a spread or a computed name */
    const keyOf = (p: ESTree.ObjectPropertyKind) =>
      p.type !== 'Property' || p.computed ? undefined : p.key.type === 'Identifier' ? p.key.name : p.key.type === 'Literal' && typeof p.key.value === 'string' ? p.key.value : undefined;
    /** A text as it is written: a string, or a template with nothing put in */
    const textOf = (v: ESTree.Expression) =>
      v.type === 'Literal' && typeof v.value === 'string' ? v.value : v.type === 'TemplateLiteral' && !v.expressions.length ? (v.quasis[0]?.value.cooked ?? undefined) : undefined;
    const table = (at: ESTree.Node | undefined) => {
      if (at?.type !== 'ObjectExpression') throw fail('a table that is not written out as an object');
      const texts = Object.fromEntries(
        at.properties.map((p) => {
          const key = keyOf(p);
          const text = p.type === 'Property' ? textOf(p.value) : undefined;
          if (key === undefined || text === undefined) throw fail(`a text that is not a string as it is written (${code.slice(p.start, p.end).slice(0, 60)})`);
          return [key, text];
        })
      );
      return { at, texts };
    };
    const zh = others?.type === 'ObjectExpression' ? others.properties.find((p) => keyOf(p) === 'zh') : undefined;
    return { ja: table(ja), zh: table(zh?.type === 'Property' ? zh.value : undefined) };
  };
  let building = false;
  return {
    name: 'language-chunks',
    enforce: 'pre',
    configResolved(config) {
      building = config.command === 'build';
    },
    // Named for the chunk's file (assets/language-ja-<hash>.js)
    resolveId: (id) => (id.startsWith(ID) ? `\0language-${id.slice(ID.length)}` : undefined),
    load(id) {
      if (!id.startsWith('\0language-')) return;
      const lang = id.slice('\0language-'.length);
      if (!isOneOf(['ja', 'zh'], lang)) throw new Error(`${id}: no such language (vite.config.ts languageChunksPlugin)`);
      const all: Record<string, Record<string, string>> = {};
      if (building)
        for (const f of readdirSync(resolve(__dirname, 'src'), { recursive: true, encoding: 'utf8' }).sort()) {
          const file = resolve(__dirname, 'src', f);
          if (moved(file)) all[name(file)] = tablesOf(file, readFileSync(file, 'utf8'))[lang].texts;
        }
      // Parsed as JSON: faster than the same object as code
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(all))});`;
    },
    transform(code, id) {
      if (!building || !moved(id)) return;
      const { ja, zh } = tablesOf(id, code);
      const call = (lang: string) => `__texts(${JSON.stringify(lang)}, ${JSON.stringify(name(id))})`;
      return (
        `import { texts as __texts } from ${JSON.stringify(resolve(__dirname, 'src/lib/i18n/load.ts'))};\n` +
        code.slice(0, ja.at.start) + call('ja') + code.slice(ja.at.end, zh.at.start) + call('zh') + code.slice(zh.at.end)
      );
    }
  };
}

/**
 * The font's license (SIL OFL), served as licenses-fonts.txt: the font is loaded from CSS, so the bundled licenses
 * (licenses.md) do not list it, and the OFL asks for its text to go with every copy of the font
 */
function fontLicensePlugin(): Plugin {
  return {
    name: 'font-license',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'licenses-fonts.txt', source: readFileSync(resolve(__dirname, 'node_modules/@fontsource-variable/inter/LICENSE'), 'utf8') });
    }
  };
}

/**
 * Which build this is: package version, commit (Cloudflare Workers Builds sets WORKERS_CI_COMMIT_SHA; otherwise
 * git), and the source's date. Shown in Settings → 情報 and written to /version.json, which running pages poll to
 * learn that a newer build is out (state/version.ts).
 * The date is SOURCE_DATE_EPOCH when set, else the commit's time, never the clock: the same source always builds the
 * same files, so anyone can rebuild a release and compare (npm run build:verify).
 */
function buildInfo(env: Record<string, string | undefined>) {
  const git = (args: string) => {
    try {
      return execSync(`git ${args}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
      return '';
    }
  };
  const commit = env.WORKERS_CI_COMMIT_SHA || env.CF_PAGES_COMMIT_SHA || env.GITHUB_SHA || git('rev-parse HEAD') || 'unknown';
  const date = env.SOURCE_DATE_EPOCH ? new Date(Number(env.SOURCE_DATE_EPOCH) * 1000) : new Date(git('log -1 --format=%cI'));
  const pkg: unknown = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8'));
  const version = isRecord(pkg) && typeof pkg.version === 'string' ? pkg.version : undefined;
  if (!version) throw new Error('package.json: no version');
  return { version, commit, builtAt: Number.isNaN(date.getTime()) ? '' : date.toISOString() };
}

function versionFilePlugin(info: ReturnType<typeof buildInfo>): Plugin {
  return {
    name: 'version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(info) });
    }
  };
}

/**
 * The modules that differ by kind of build, chosen by VITE_PLATFORM (scripts/variants.ts): its run-time differences
 * (src/lib/platform/), and where the Files tab's files are kept (src/lib/db/file-store.*.ts)
 */
function platformModules(env: Record<string, string | undefined>): Record<string, string> {
  const name = env.VITE_PLATFORM || 'web';
  if (!['web', 'desktop'].includes(name)) throw new Error(`VITE_PLATFORM: no platform "${name}" (web, desktop)`);
  return { '#platform': resolve(__dirname, `src/lib/platform/${name}.ts`), '#file-store': resolve(__dirname, `src/lib/db/file-store.${name}.ts`) };
}

export default defineConfig(({ mode, command }) => {
  const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env };
  const info = command === 'build' ? buildInfo(env) : { version: 'dev', commit: 'dev', builtAt: '' };
  const base = basePath(env);
  return {
    base,
    define: { __APP_BUILD__: JSON.stringify(info) },
    resolve: { alias: platformModules(env) },
    // The denoiser's library is first imported when a picture is first denoised (the scene editor's dev page): were
    // it found only then, the dev server would load the page again for it, and the scene in it would be gone
    optimizeDeps: { include: ['oidn-webgpu'] },
    plugins: [languageChunksPlugin(), preact(), tailwindcss(), headersPlugin(env, base), cspMetaPlugin(appPagePolicies(env)), sandboxPagePlugin(base), sandboxWorkerPlugin(command === 'build'), pdfCmapsPlugin(base), sandboxModulesRawPlugin(), pythonPackagesPlugin(), pythonMemoryPlugin(), carriedPlugin(base, command === 'build'), serviceWorkerPlugin(base), versionFilePlugin(info), fontLicensePlugin()],
    build: {
      target: 'es2022',
      emptyOutDir: true,
      sourcemap: false,
      modulePreload: { polyfill: false }, // emit no inline script (for CSP script-src 'self')
      // The licenses of the bundled packages, served next to the app (their terms ask for them to go with copies)
      license: { fileName: 'licenses.md' },
      rollupOptions: {
        // The app, and the key vault and the fetch page on the same origin (/vault/, /fetch/) unless they have their own;
        // a perf build also has the scene editor's dev page, for its scenarios (/scripts/scene-editor/)
        input: {
          main: resolve(__dirname, 'index.html'),
          ...(separateOrigins(env).vaultOrigin ? {} : { vault: resolve(__dirname, 'vault/index.html') }),
          ...(separateOrigins(env).fetchOrigin ? {} : { fetch: resolve(__dirname, 'fetch/index.html') }),
          ...(env.VITE_PERF === '1' ? { editor: resolve(__dirname, 'scripts/scene-editor/index.html') } : {})
        },
        // Emit .mjs assets (the pdf.js worker) as .js so every static host serves them as JavaScript. Not the
        // sandbox's (SANDBOX_MODULES): the app fetches them as data, and as .mjs they stay out of the files cached at
        // install (serviceWorkerPlugin): SQLite's are cached once sqlite3 has run, Pyodide's are kept by installing Python
        output: {
          assetFileNames: (info: { names?: string[]; originalFileNames?: string[] }) => {
            const name = info.names?.[0] ?? '';
            const sandbox = info.originalFileNames?.some((f) => SANDBOX_MODULES.test(`/${f}`));
            return name.endsWith('.mjs') && !sandbox ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]';
          }
        }
      }
    },
    test: {
      environment: 'node',
      // These are correctness tests run by every deploy's build: a shared or busy machine may run them many times slower than
      // a laptop, and a timeout there would stop the deploy over nothing (speed is checked by npm run perf)
      testTimeout: 120_000,
      hookTimeout: 120_000,
      setupFiles: ['src/test-setup.ts'],
      // A stylesheet read as text (src/styles.test.ts) is its text: vitest gives every other one as empty
      css: { include: [/\.css\?raw$/] },
      globalSetup: ['scripts/python-packages.ts'],
      // npm run test:changed runs the test files whose imports reach a changed file (this config's and the setup files'
      // included), and all of them for these, which no import names; src/test-setup.ts refuses a test's read of any other file by path
      forceRerunTriggers: ['**/package.json', '**/package-lock.json', '**/tsconfig*.json', '**/{vitest,vite}.config.*'],
      // Not in CI and in a deploy's build: the reference path tracer, which draws on the CPU for the tests alone and is slow.
      // No user gets it, and npm test runs its tests where it is worked on
      exclude: [...configDefaults.exclude, ...(process.env.CI ? ['src/lib/pathtracer/cpu/**'] : [])],
      // Not scripts/shell-diff, which holds only on one system's programs (npm run shell-diff runs it there)
      include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'vault/**/*.test.ts', 'fetch/**/*.test.ts', 'relay/**/*.test.ts', 'sw/**/*.test.ts', 'sandbox/**/*.test.ts', 'cli/*.test.ts', 'scripts/ax/**/*.test.ts', 'scripts/playground/**/*.test.ts', 'scripts/variants.test.ts', 'scripts/sw-lists.test.ts', 'scripts/sizes.test.ts', 'scripts/e2e/covers.test.ts', 'scripts/carried.test.ts']
    }
  };
});
