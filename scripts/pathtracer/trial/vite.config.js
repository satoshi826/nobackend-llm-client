import { defineConfig } from 'vite';
export default defineConfig({
	root: '.',
	server: { port: 5199, strictPort: true, host: '127.0.0.1' },
	optimizeDeps: { exclude: [ '@meimu/mutracer' ] },
	worker: { format: 'es' },
});
