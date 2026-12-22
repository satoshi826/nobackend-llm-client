// The app's build as npm run e2e makes it (run.ts): vite.config.ts's, and beside it, in E2E_MADE_OF, what files of the
// repository each file it serves was made of, for --changed (covers.ts). With E2E_RENAME, every file under assets/
// gets another name (E2E_RENAME goes before the extension), for the update flow: a release in which no file kept its
// name, so an older tab finds none of its files on the host
import { writeFileSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import type { ConfigEnv, Plugin, UserConfig } from 'vite';
import app from '../../vite.config.ts';
import { fieldsOf, stringsOf } from '../../src/lib/parse.ts';
import type { MadeOf } from './covers.ts';

function rename(config: UserConfig, tag: string) {
  const output = config.build?.rollupOptions?.output;
  if (!output || Array.isArray(output)) throw new Error('vite.config.ts has no one build.rollupOptions.output');
  const assetName = output.assetFileNames;
  if (typeof assetName !== 'function') throw new Error('vite.config.ts names assets with no function');
  output.entryFileNames = `assets/[name]-[hash]-${tag}.js`;
  output.chunkFileNames = `assets/[name]-[hash]-${tag}.js`;
  // Before the extension, written out ('.js') or a placeholder ('[extname]')
  output.assetFileNames = (info) => assetName(info).replace(/(\.\w+|\[extname\])$/, `-${tag}$1`);
}

function madeOfPlugin(file: string): Plugin {
  let root = '';
  let config: string[] = [];
  /** The repository's files among module ids and paths, from its folder: neither a package's nor made up by a plugin */
  const own = (ids: readonly string[]) => [
    ...new Set(ids.map((id) => id.replace(/\?.*$/, '')).map((id) => (isAbsolute(id) ? relative(root, id) : id)).filter((id) => !/^(\0|\.\.|virtual:|tmp\/)|(^|\/)node_modules\//.test(id)))
  ];
  return {
    name: 'e2e-made-of',
    configResolved(c) {
      root = c.root;
      config = own(c.configFileDependencies);
    },
    generateBundle(_, bundle) {
      const out: MadeOf = { config, files: {} };
      for (const f of Object.values(bundle)) {
        if (f.type === 'asset') out.files[f.fileName] = own(f.originalFileNames);
        else {
          // A worker's script, bundled on its own, is made of more than the module that holds its text (vite.config.ts)
          const bundled = Object.keys(f.modules).flatMap((id) => stringsOf(this.getModuleInfo(id)?.meta.madeOf));
          out.files[f.fileName] = own([...Object.keys(f.modules), ...bundled]);
        }
      }
      // The files a plugin bundled on their own
      for (const id of this.getModuleIds())
        for (const [path, from] of Object.entries(fieldsOf(this.getModuleInfo(id)?.meta.files))) out.files[path] = own(stringsOf(from));
      writeFileSync(file, JSON.stringify(out));
    }
  };
}

export default (env: ConfigEnv): UserConfig => {
  const config = app(env);
  if (process.env.E2E_RENAME) rename(config, process.env.E2E_RENAME);
  if (process.env.E2E_MADE_OF) config.plugins?.push(madeOfPlugin(process.env.E2E_MADE_OF));
  return config;
};
