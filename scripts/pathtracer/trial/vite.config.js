import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// PT_PHONE=1: reachable from other devices on the network, over https (WebGPU needs a secure page), with the
// certificate of local/ (README.md)
const phone = process.env.PT_PHONE === '1';

export default defineConfig({
	root: '.',
	server: {
		port: 5199,
		strictPort: true,
		host: phone ? '0.0.0.0' : '127.0.0.1',
		https: phone ? { key: readFileSync( 'local/phone-key.pem' ), cert: readFileSync( 'local/phone-cert.pem' ) } : undefined,
		// our own path tracer and its scenes are loaded from the repository, above this folder; nothing else of it is served
		fs: { allow: [ '..', '../../../src/lib/pathtracer' ] },
	},
	optimizeDeps: { exclude: [ '@meimu/mutracer' ] },
	worker: { format: 'es' },
});
