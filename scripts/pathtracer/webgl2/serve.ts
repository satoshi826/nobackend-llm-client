// Serves the page that tries the WebGL2 path tracer (index.html):
//
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/webgl2/serve.ts [--port=5231] [--showcase=folder]
//
// Then http://127.0.0.1:5231/: WebGL2 beside WebGPU, the same view in both. --showcase: a folder of showcase scenes
// (each file gives a three.js scene and its cameras) offered beside the test scenes. On this machine only: a phone
// gets the built page (build.ts).
import { join } from 'node:path';
import { createServer, type InlineConfig, type ViteDevServer } from 'vite';

const REPO = join(import.meta.dirname, '../../..');

/** What the page is built from, by the server here and by build.ts alike. showcase: a folder of showcase scenes to offer beside the test scenes */
export function settings(showcase?: string): InlineConfig {
  return {
    configFile: false,
    root: import.meta.dirname,
    logLevel: 'warn',
    resolve: {
      alias: [
        // (the showcase scenes are outside the repository: their imports of three.js are found here)
        { find: /^three\/addons\//, replacement: `${join(REPO, 'node_modules/three/examples/jsm')}/` },
        { find: /^three$/, replacement: join(REPO, 'node_modules/three/build/three.module.js') },
        { find: '@showcase', replacement: showcase ?? join(import.meta.dirname, 'no-showcase') }
      ]
    },
    // (three.js is read as the files it is: bundling it apart when a scene first asks for an addon fails that load)
    optimizeDeps: { noDiscovery: true, include: [] },
    worker: { format: 'es' }
  };
}

/** The page's server on that port, on this machine only */
export async function serve(port: number, showcase?: string): Promise<ViteDevServer> {
  const server = await createServer({
    ...settings(showcase),
    // (the page loads the path tracer, the scenes and the denoiser's weights from the repository)
    server: { port, strictPort: true, host: '127.0.0.1', fs: { allow: [REPO, ...(showcase ? [showcase] : [])] } }
  });
  return server.listen();
}

if (process.argv[1] === import.meta.filename) {
  const option = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const server = await serve(Number(option('port') ?? 5231), option('showcase'));
  server.printUrls();
}
