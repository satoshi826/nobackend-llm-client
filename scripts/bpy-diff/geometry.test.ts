// Part of npm run bpy-diff: each script of scripts/bpy-diff/geometry builds geometry nodes, and what Blender 5.3 makes of
// them is compared with what the evaluator here makes: of the node groups as Blender has them, then of those this bpy
// builds from the same script (-t evaluator, or -t Python, for one of the two). BPY_DIFF_GEOMETRY, a part of a name, asks
// for some. A case that scatters by chance says so in a line "# Scattered within 0.2": only the numbers of points are compared
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, expect, test } from 'vitest';
import { setManifold } from '../../src/lib/bpy/mod-boolean';
import type { Blend } from '../../src/lib/bpy/scene';
import { setFont } from '../../src/lib/bpy/text';
import { fieldsOf } from '../../src/lib/parse';
import { blenderDump, dumpScene, evaluateScene, geometryApart } from './geometry';
import { loadManifold, runOurs } from './run';

const DIR = process.env.BPY_DIFF_GEOMETRY_DIR ?? join(import.meta.dirname, 'geometry');
const ONLY = process.env.BPY_DIFF_GEOMETRY ?? '';

/** Compares every case, its scene made by build, and writes the report under the name given */
async function compared(report: string, build: (script: string, dump: unknown) => Blend | Promise<Blend>): Promise<void> {
  const all: { script: string; result: string; ms: number; details: string[] }[] = [];
  for (const name of readdirSync(DIR).filter((f) => f.endsWith('.py') && f.includes(ONLY)).sort()) {
    const file = join(DIR, name);
    const src = readFileSync(file, 'utf8');
    const scattered = /^# Scattered within ([\d.]+)/m.exec(src)?.[1];
    const dump = blenderDump(file);
    let details: string[] = [];
    const start = performance.now();
    try {
      const ours = evaluateScene(await build(src, dump));
      for (const [object, theirs] of Object.entries(fieldsOf(fieldsOf(dump).results))) {
        const mine = ours.get(object);
        details.push(...(mine ? geometryApart(mine, theirs, { room: 2e-4, ...(scattered ? { scattered: Number(scattered) } : {}) }).map((d) => `${object}: ${d}`) : [`${object}: not evaluated here`]));
      }
    } catch (e) {
      details = [`failed here: ${e instanceof Error ? e.message : String(e)}`];
    }
    const ms = performance.now() - start;
    all.push({ script: name, result: details.length ? 'differs' : 'match', ms, details });
    console.log(`${details.length ? 'DIFF ' : 'ok   '} ${name} (${ms.toFixed(0)} ms)${details.slice(0, 6).map((d) => `\n       ${d}`).join('')}`);
  }
  mkdirSync('tmp/bpy-diff', { recursive: true });
  writeFileSync(`tmp/bpy-diff/${report}.json`, JSON.stringify(all, null, 1));
  console.log(`${all.filter((r) => r.result === 'match').length} of ${all.length} match`);
  expect(all.filter((r) => r.result !== 'match').map((r) => r.script)).toEqual([]);
}

// Mesh Boolean cuts with Manifold, which the app hands bpy
beforeAll(async () => {
  setManifold(await loadManifold());
  setFont(readFileSync('src/lib/sandbox/bpy-letters.json', 'utf8'));
});

test("the evaluator with Blender's node groups", () => compared('geometry-report', (_, dump) => dumpScene(dump)));

test("the node groups this bpy's Python builds", () =>
  compared('geometry-python-report', async (script) => {
    // The end has the objects stand where they do in Blender's dump
    const { blend, error } = await runOurs(`${script}\nbpy.context.evaluated_depsgraph_get()\n`);
    if (error) throw new Error(error);
    return blend;
  }));
