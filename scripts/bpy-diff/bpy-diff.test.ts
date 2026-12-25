// npm run bpy-diff: each script of BPY_DIFF_DIR (the cases beside this file by default) run in this bpy and in real Blender, their
// glTF compared. Prints a line per script and a summary; writes tmp/bpy-diff/report.json
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from 'vitest';
import { compareGltf, parseGltf, SAME_SURFACE } from './compare';
import { runBlender, runOurs, written } from './run';

const DIR = process.env.BPY_DIFF_DIR ?? join(import.meta.dirname, 'cases');
const ONLY = process.env.BPY_DIFF_ONLY;

function scripts(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, name.name);
    if (name.isDirectory()) out.push(...scripts(p));
    else if (/^\d+\.py$/.test(name.name)) out.push(p);
  }
  return out.sort();
}

test('this bpy against Blender 5.3', async () => {
  const report: { script: string; result: string; seconds: number; details: string[] }[] = [];
  for (const file of scripts(DIR)) {
    const name = relative(DIR, file);
    if (ONLY && !name.includes(ONLY)) continue;
    const src = readFileSync(file, 'utf8');
    const start = performance.now();
    const ours = await runOurs(src);
    const seconds = (performance.now() - start) / 1000;
    const blender = runBlender([...new Set([...ours.files.keys(), ...written(src)])], file);
    let result: string;
    let details: string[] = [];
    if (ours.error && blender.error) {
      // Both stop: a match when they stop with the same error
      const same = blender.error.includes(ours.error) || ours.error.includes(blender.error.replace(/^.*?(\w+Error: )/, '$1'));
      result = same ? 'match' : 'differs';
      details = same ? [] : [`blender: ${blender.error}`, `ours: ${ours.error}`];
    } else if (ours.error) {
      result = 'ours failed';
      details = [ours.error];
    } else if (blender.error) {
      result = 'blender failed';
      details = [blender.error];
    } else {
      const diffs: string[] = [];
      // The stated departure: without a mode ours writes COMPAT, Blender SPEC
      const asCompat = !src.includes('export_import_convert_lighting_mode');
      const near = /^# Compared within ([\d.]+)/m.exec(src)?.[1];
      const [mean, most] = /^# Pictures within ([\d.]+) in the mean and (\d+) at most/m.exec(src)?.slice(1).map(Number) ?? [];
      const room = mean !== undefined && most !== undefined ? { mean, most } : undefined;
      const sidecar = (files: Map<string, Uint8Array>, path: string) => files.get(path.replace(/\.gltf$/, '.bin'));
      for (const [path, b] of blender.files) {
        if (path.endsWith('.bin')) continue;
        const o = ours.files.get(path);
        if (!o) diffs.push(`${path}: not written by ours`);
        else diffs.push(...compareGltf(parseGltf(b, sidecar(blender.files, path), asCompat), parseGltf(o, sidecar(ours.files, path)), near ? Number(near) : undefined, room).map((d) => `${path.replace(/^.*\//, '')}: ${d}`));
      }
      if (!blender.files.size) diffs.push('blender wrote no file');
      result = !diffs.length ? 'match' : diffs.every((d) => d.includes(SAME_SURFACE)) ? 'same surface' : 'differs';
      details = diffs;
    }
    report.push({ script: name, result, seconds, details });
    console.log(`${result.padEnd(14)} ${name} ${seconds.toFixed(1)}s  ${details[0] ?? ''}`);
  }
  const count = (r: string) => report.filter((x) => x.result === r).length;
  console.log(`\nmatch ${count('match')}, same surface ${count('same surface')}, differs ${count('differs')}, ours failed ${count('ours failed')}, blender failed ${count('blender failed')} of ${report.length}`);
  mkdirSync('tmp/bpy-diff', { recursive: true });
  writeFileSync('tmp/bpy-diff/report.json', JSON.stringify(report, null, 1));
  expect(report.length).toBeGreaterThan(0);
});
