// Builds the web app for the desktop shell into desktop/web/, with the desktop build values (scripts/variants.ts): the
// app, the key vault and the fetch page, each served from its own origin by the shell. With --mock (or
// --mock=<address>), against the mock providers (npm run mock on :8787) for trying it out.
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VARIANTS } from '../scripts/variants.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'desktop/web');
const mockArg = process.argv.find((a) => a.startsWith('--mock'));
const mock = mockArg?.split('=')[1] ?? 'http://localhost:8787';
const mockEnv = mockArg
  ? { VITE_VENICE_BASE_URL: `${mock}/api/v1`, VITE_ANTHROPIC_BASE_URL: `${mock}/anthropic/v1`, VITE_TAVILY_BASE_URL: `${mock}/tavily`, VITE_JINA_BASE_URL: `${mock}/jina`, VITE_MODELS_DEV_BASE_URL: `${mock}/models-dev` }
  : {};

function build(config, outDir) {
  const args = ['vite', 'build', ...(config ? ['--config', config] : []), '--outDir', join(OUT, outDir), '--emptyOutDir', '--logLevel', 'error'];
  const r = spawnSync('npx', args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...VARIANTS.desktop, ...mockEnv } });
  if (r.status) process.exit(r.status);
}

build(undefined, 'app');
build('vite.vault.config.ts', 'vault');
build('vite.fetch.config.ts', 'fetch');
