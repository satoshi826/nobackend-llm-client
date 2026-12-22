// What `npm run test:changed` did not run, said at its end: how many test files of each folder
import { relative } from 'node:path';
import type { Reporter, Vitest } from 'vitest/node';
import { areaOf } from './e2e/covers.ts';

export default class LeftOut implements Reporter {
  vitest?: Vitest;
  onInit(vitest: Vitest) {
    this.vitest = vitest;
  }
  async onTestRunEnd(ran: Parameters<NonNullable<Reporter['onTestRunEnd']>>[0]) {
    if (!this.vitest) return;
    const root = this.vitest.config.root;
    const chosen = new Set(ran.map((m) => m.moduleId));
    const all = await this.vitest.globTestSpecifications();
    const left = new Map<string, number>();
    for (const { moduleId } of all) if (!chosen.has(moduleId)) left.set(areaOf(relative(root, moduleId)), (left.get(areaOf(relative(root, moduleId))) ?? 0) + 1);
    const count = [...left.values()].reduce((a, b) => a + b, 0);
    this.vitest.logger.log(`Ran ${chosen.size} of ${all.length} test files, those a change since ${String(this.vitest.config.changed)} reaches.${count ? ` Left out ${count}, which npm test runs: ${[...left].map(([area, n]) => `${area} (${n})`).join(', ')}` : ''}`);
  }
}
