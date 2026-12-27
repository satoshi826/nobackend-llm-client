// Part of npm run bpy-diff: each script of scripts/bpy-diff/geometry builds geometry nodes; Blender 5.3 and the
// evaluator here work them out, and the geometry is compared. BPY_DIFF_GEOMETRY, a part of a name, asks for some.
// A case that scatters by chance says so in a line "# Scattered within 0.2": only the numbers of points are compared
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { setManifold } from '../../src/lib/bpy/mod-boolean';
import { fieldsOf } from '../../src/lib/parse';
import { blenderDump, evaluateDump, geometryApart } from './geometry';
import { loadManifold } from './run';

const DIR = process.env.BPY_DIFF_GEOMETRY_DIR ?? join(import.meta.dirname, 'geometry');
const ONLY = process.env.BPY_DIFF_GEOMETRY ?? '';

test('geometry nodes against Blender 5.3', async () => {
  // Mesh Boolean cuts with Manifold, which the app hands bpy
  setManifold(await loadManifold());
  const report: { script: string; result: string; ms: number; details: string[] }[] = [];
  for (const name of readdirSync(DIR).filter((f) => f.endsWith('.py') && f.includes(ONLY)).sort()) {
    const file = join(DIR, name);
    const src = readFileSync(file, 'utf8');
    const scattered = /^# Scattered within ([\d.]+)/m.exec(src)?.[1];
    const dump = blenderDump(file);
    let details: string[] = [];
    const start = performance.now();
    try {
      const ours = evaluateDump(dump);
      for (const [object, theirs] of Object.entries(fieldsOf(fieldsOf(dump).results))) {
        const mine = ours.get(object);
        details.push(...(mine ? geometryApart(mine, theirs, { room: 2e-4, ...(scattered ? { scattered: Number(scattered) } : {}) }).map((d) => `${object}: ${d}`) : [`${object}: not evaluated here`]));
      }
    } catch (e) {
      details = [`failed here: ${e instanceof Error ? e.message : String(e)}`];
    }
    const ms = performance.now() - start;
    report.push({ script: name, result: details.length ? 'differs' : 'match', ms, details });
    console.log(`${details.length ? 'DIFF ' : 'ok   '} ${name} (${ms.toFixed(0)} ms)${details.slice(0, 6).map((d) => `\n       ${d}`).join('')}`);
  }
  mkdirSync('tmp/bpy-diff', { recursive: true });
  writeFileSync('tmp/bpy-diff/geometry-report.json', JSON.stringify(report, null, 1));
  console.log(`${report.filter((r) => r.result === 'match').length} of ${report.length} match`);
  expect(report.filter((r) => r.result !== 'match').map((r) => r.script)).toEqual([]);
});
