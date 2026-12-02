// The comparison of the shell with bash and coreutils, apart from npm test: it holds only on the system it was written
// against, so npm run shell-diff runs it in that system's container (Dockerfile)
import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['scripts/shell-diff/*.test.ts'] } });
