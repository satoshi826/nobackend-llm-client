// Serves the page that tries the WebGL2 path tracer (index.html):
//
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/webgl2/serve.ts [--port=5231] [--phone]
//
// Then http://127.0.0.1:5231/ (?by=webgpu for the WebGPU renderer beside it). WebGL2 needs no secure page, so with
// --phone the server listens on every address of this machine and a phone on the same network opens
// http://<this machine's address>:5231/ as it is. It then serves the repository's files to whoever is on that
// network: stop it when done.
import { join } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';

const REPO = join(import.meta.dirname, '../../..');

/** The page's server on that port: on this machine only, or with phone on every address of it */
export async function serve(port: number, phone = false): Promise<ViteDevServer> {
  const server = await createServer({
    configFile: false,
    root: import.meta.dirname,
    logLevel: 'warn',
    // (the page loads the path tracer, the scenes and the denoiser's weights from the repository)
    server: { port, strictPort: true, host: phone ? '0.0.0.0' : '127.0.0.1', fs: { allow: [REPO] } },
    worker: { format: 'es' }
  });
  return server.listen();
}

if (process.argv[1] === import.meta.filename) {
  const port = Number(process.argv.find((a) => a.startsWith('--port='))?.slice(7) ?? 5231);
  const server = await serve(port, process.argv.includes('--phone'));
  server.printUrls();
}
