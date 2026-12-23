// Builds the pages of a variant whose pages each have an origin of their own (scripts/variants.ts): the app, the key
// vault and the fetch page, into <out>/app, /vault and /fetch, for the program that serves them (desktop/, cli/). Their
// build commands take --mock (or --mock=<address>), against the mock providers (npm run mock on :8787) for trying it out.
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { mockEnv } from './mock/env.ts';
import { VARIANTS, type Variant } from './variants.ts';

const ROOT = resolve(import.meta.dirname, '..');

/** Where the mock providers are, as the command line says; undefined for the real ones */
export function mockAsked(): string | undefined {
  const mock = process.argv.find((a) => a.startsWith('--mock'));
  return mock && (mock.split('=')[1] ?? 'http://localhost:8787');
}

/** out: from the repository's root; appConfig: the app's Vite config, where it is not the repository's own */
export function buildPages(variant: Variant, out: string, { mock, appConfig = 'vite.config.ts' }: { mock?: string | undefined; appConfig?: string }) {
  const env = { ...process.env, ...VARIANTS[variant], ...(mock === undefined ? {} : mockEnv(mock)) };
  for (const [page, config] of [
    ['app', appConfig],
    ['vault', 'vite.vault.config.ts'],
    ['fetch', 'vite.fetch.config.ts']
  ] as const) {
    const args = ['node_modules/vite/bin/vite.js', 'build', '--config', config, '--outDir', join(ROOT, out, page), '--emptyOutDir', '--logLevel', 'error'];
    const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit', env });
    if (r.status !== 0) throw new Error(`The build of ${page} failed`);
  }
}
