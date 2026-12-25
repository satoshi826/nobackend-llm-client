// The comparison of this bpy with real Blender 5.3, apart from npm test: it needs Blender on this machine
// (BLENDER, or ~/Applications/Blender-5.3.0.app), so it is run by hand (npm run bpy-diff), never in CI
import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['scripts/bpy-diff/*.test.ts'], testTimeout: 3_600_000, hookTimeout: 3_600_000, fileParallelism: false, disableConsoleIntercept: true } });
