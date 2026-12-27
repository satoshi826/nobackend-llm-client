// The playground: one room at dusk, drawn by three.js and the path tracer in turn (main.ts). A
// development page of its own, nothing of the app's. From the repository's root:
//
//   node_modules/.bin/vite --config scripts/playground/vite.config.ts      then http://127.0.0.1:5194/
//
// A saved view goes into tmp/playground/ as <name>.png and <name>.json; http://127.0.0.1:5194/?state=<name> opens the
// page at it, and shot.ts makes the same picture again without a window.
import { mkdirSync, realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../..');
const SAVED = join(repo, 'tmp/playground');
const NAME = /^\/saved\/([\w.-]+)\.(png|json)$/;

/** Takes a saved view (POST) and gives its state back (GET) */
const saves: Plugin = {
  name: 'saved-views',
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const [, name, kind] = NAME.exec(request.url ?? '') ?? [];
      if (!name || !kind || name.startsWith('.')) return next();
      const file = join(SAVED, `${name}.${kind}`);
      const end = (status: number, body: string | Buffer = ''): void => {
        response.statusCode = status;
        response.end(body);
      };
      if (request.method !== 'POST') {
        readFile(file).then((data) => end(200, data), () => end(404));
        return;
      }
      // Only from this page: another site's page can send here too
      if (request.headers.origin !== `http://${request.headers.host}`) return end(403);
      const parts: Buffer[] = [];
      request.on('data', (part: Buffer) => parts.push(part));
      request.on('end', () => {
        mkdirSync(SAVED, { recursive: true });
        writeFile(file, Buffer.concat(parts)).then(() => end(204), () => end(500));
      });
    });
  }
};

export default defineConfig({
  root: here,
  publicDir: false,
  cacheDir: join(repo, 'tmp/vite-playground'),
  plugins: [saves],
  optimizeDeps: { include: ['oidn-webgpu', 'three', 'three/webgpu', 'three/tsl'] },
  server: {
    port: 5194,
    strictPort: true,
    host: '127.0.0.1',
    fs: { allow: [here, join(repo, 'src/lib'), join(repo, 'sandbox/denoiser'), realpathSync(join(repo, 'node_modules')), join(repo, 'tmp')] }
  },
  worker: { format: 'es' }
});
