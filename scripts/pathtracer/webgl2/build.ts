// Builds the page that tries the WebGL2 path tracer (index.html) into a folder of its own, and serves that folder
// and nothing else, for a phone on the same network:
//
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/webgl2/build.ts [--showcase=folder] [--out=folder] [--serve[=5240]] [--local]
//
// --serve: after the build, a server for the built files on every address of this machine (WebGL2 needs no secure
// page: the phone opens http://<this machine's address>:5240/); --local keeps it to this machine. Stop it when done.
// The page itself says what the phone gives: whether it renders to float targets, the time to build the shaders, a
// frame's and a sample's time, and how often the context was lost. ?block=3 lets blocks of 8 × 8 pixels share a
// path and ?bounces=1 ends paths early: what a device loses to neighbours that go different ways.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { build } from 'vite';
import { settings } from './serve.ts';

const option = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const out = option('out') ?? join(tmpdir(), 'pathtracer-webgl2');

await build({ ...settings(option('showcase')), base: './', build: { outDir: out, emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 100000 } });
console.log(`Built into ${out}`);

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json' };
const serving = process.argv.find((a) => a === '--serve' || a.startsWith('--serve='));
if (serving) {
  const port = Number(serving.slice(8) || 5240);
  const host = process.argv.includes('--local') ? '127.0.0.1' : '0.0.0.0';
  createServer((request, response) => {
    // Only files of the built folder: a path that leaves it is not found
    const path = normalize(join(out, decodeURIComponent(new URL(request.url ?? '/', 'http://x').pathname)));
    const file = path.endsWith(sep) || path === out ? join(path, 'index.html') : path;
    if (request.method !== 'GET' || !(file.startsWith(out + sep) && existsSync(file) && statSync(file).isFile())) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    createReadStream(file).pipe(response);
  }).listen(port, host, () => {
    const addresses = host === '127.0.0.1' ? ['127.0.0.1'] : Object.values(networkInterfaces()).flatMap((list) => (list ?? []).filter((one) => one.family === 'IPv4' && !one.internal).map((one) => one.address));
    for (const address of addresses) console.log(`http://${address}:${port}/`);
  });
}
