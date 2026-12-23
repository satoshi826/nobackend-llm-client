// The CLI's page (page/), built as the app is, with the app's own config: its sandbox, its libraries and its CSP
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import app from '../vite.config';

export default defineConfig((env) => {
  const config = app(env);
  return { ...config, build: { ...config.build, rollupOptions: { ...config.build?.rollupOptions, input: { main: resolve(import.meta.dirname, 'page/index.html') } } } };
});
