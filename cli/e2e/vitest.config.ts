// The CLI run whole, apart from npm test: it needs a browser and the CLI's pages, which it builds against the mock
// providers (npm run e2e:cli)
import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['cli/e2e/*.test.ts'], testTimeout: 60_000, hookTimeout: 300_000 } });
