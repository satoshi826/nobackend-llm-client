import { defineConfig } from 'vite';
export default defineConfig({
	root: '.',
	// our own path tracer and its scenes are loaded from the repository, above this folder
	server: { port: 5199, strictPort: true, host: '127.0.0.1', fs: { allow: [ '../../..' ] } },
	optimizeDeps: { exclude: [ '@meimu/mutracer' ] },
	worker: { format: 'es' },
});
