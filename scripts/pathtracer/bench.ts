// The inner loop of speed work: a few scenes with our renderer in one browser page that stays open, the time for a
// sample (the median of some runs) and a hash of the image's bits, beside the ones kept from an earlier run.
//
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/bench.ts [scene ...] [--keep] [--runs=3] [--spp=N] [--bounces=N] [--cache|--cache=auto]
//
// --keep writes this run's numbers to out/bench.json as the ones to compare with (apart for each --cache), and each
// image beside it (out/bench/). A change meant only for speed shows "same" bits and a smaller time. Where the bits
// differ the run says how far the image is from the kept one: a change that only moved how the shader is compiled
// leaves the mean as it was, and large differences only in the few pixels where a path went another way; a change
// of the image needs measure.ts for its error.
// Needs the page of trial/ on 127.0.0.1:5199 (measure.ts starts it; `npx vite` in trial/), or on PT_URL.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const OUT = join(import.meta.dirname, 'out');
/** The scenes of the loop: the most surfaces a path scatters at, and the samples of one run */
const SCENES: Record<string, { bounces: number; spp: number; more?: Record<string, unknown> }> = {
  sponza_maps: { bounces: 13, spp: 16 },
  sponza: { bounces: 13, spp: 16 },
  sponza_sky: { bounces: 13, spp: 16, more: { scene: 'sponza', whiteMap: 2048 } },
  glass_balls: { bounces: 17, spp: 32 },
  caustic_small: { bounces: 13, spp: 32 },
  caustic_sun: { bounces: 13, spp: 32 },
  lamp_balls: { bounces: 13, spp: 32 },
  sky_balls: { bounces: 13, spp: 32 },
  shiny_balls: { bounces: 13, spp: 32 },
  coat_balls: { bounces: 13, spp: 32 },
  open_room: { bounces: 13, spp: 32 },
  blend_panes: { bounces: 13, spp: 32 },
  board_panels: { bounces: 13, spp: 32 },
  caustic_water: { bounces: 13, spp: 32 },
  held_dark: { bounces: 17, spp: 32 },
  held_field: { bounces: 13, spp: 32 }
};

const args = process.argv.slice(2);
const option = (name: string): string | undefined => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const names = args.filter((a) => !a.startsWith('--'));
const runs = Number(option('runs') ?? 3);
const file = join(OUT, 'bench.json');
const kept: Record<string, { ms: number; hash: string }> = {};
/** Where a kept run's image is: r, g, b, a as 32-bit floats, row by row */
const imageFile = (key: string): string => join(OUT, 'bench', `${key.replace(/[^a-z0-9_]+/gi, '-')}.f32`);

/**
 * How far an image is from the kept one: the pixels that differ, and how many of them by more than each of four sizes
 * (the largest difference of r, g, b over the larger of the two values); then the means' difference
 */
function apart(image: Float32Array, before: Float32Array): string {
  const steps = [1e-6, 1e-4, 1e-2, 1e-1];
  const over = steps.map(() => 0);
  let differ = 0;
  let sum = 0;
  let sumBefore = 0;
  for (let p = 0; p < image.length; p += 4) {
    let most = 0;
    for (let c = 0; c < 3; c++) {
      const a = image[p + c] ?? 0;
      const b = before[p + c] ?? 0;
      sum += a;
      sumBefore += b;
      if (a !== b) most = Math.max(most, Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-4));
    }
    if (most > 0) differ++;
    steps.forEach((step, i) => {
      if (most > step) over[i] = (over[i] ?? 0) + 1;
    });
  }
  return `${differ} of ${image.length / 4} pixels differ, by more than ${steps.map((step, i) => `${step}: ${over[i]}`).join(', ')}; mean ${((sum / sumBefore - 1) * 100).toExponential(1)}%`;
}

const earlier: unknown = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
for (const [name, entry] of Object.entries<unknown>(typeof earlier === 'object' && earlier !== null ? { ...earlier } : {})) {
  const fields: Record<string, unknown> = typeof entry === 'object' && entry !== null ? { ...entry } : {};
  if (typeof fields.ms === 'number' && typeof fields.hash === 'string') kept[name] = { ms: fields.ms, hash: fields.hash };
}

const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--enable-gpu', '--use-angle=metal'] });
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('pageerror', String(e).slice(0, 400)));
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') console.log(m.type(), m.text().slice(0, 1200));
});
await page.goto(process.env.PT_URL ?? 'http://127.0.0.1:5199/', { waitUntil: 'load' });
await page.waitForFunction('window.ready === true', null, { timeout: 60000 });
let product = 1;
let count = 0;
for (const name of names.length ? names : Object.keys(SCENES)) {
  const scene = SCENES[name];
  if (!scene) throw new Error(`no scene ${name}`);
  const spp = Number(option('spp') ?? scene.spp);
  const cfg = { renderer: 'ours', rrStart: 2, scene: name, w: 1280, h: 720, bounces: Number(option('bounces') ?? scene.bounces), spp, warmSpp: 2, where: 'page', present: false, cache: option('cache') === 'auto' ? 'auto' : process.argv.includes('--cache') || undefined, ...scene.more };
  const times: number[] = [];
  let hash = '';
  let image = new Uint8Array(0);
  for (let i = 0; i < runs; i++) {
    // The page hashes nothing: the bits come back once, on the first run
    const answer = await Promise.race([
      page.evaluate<{ run: { ms: number }; pixelsB64?: string }>(`window.runTrial(${JSON.stringify({ ...cfg, readback: i === 0 })})`),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${name}: no answer in two minutes`)), 120000))
    ]);
    times.push(answer.run.ms / spp);
    if (answer.pixelsB64) {
      hash = createHash('sha256').update(answer.pixelsB64).digest('hex').slice(0, 12);
      image = new Uint8Array(Buffer.from(answer.pixelsB64, 'base64'));
    }
  }
  const ms = [...times].sort((a, b) => a - b)[times.length >> 1] ?? NaN;
  const key = option('cache') ? `${name}, cache ${option('cache')}` : args.includes('--cache') ? `${name}, cache` : name;
  const before = kept[key];
  // The held-out scenes are shown, and kept out of the mean a change is chosen by
  if (before && !name.startsWith('held_')) {
    product *= ms / before.ms;
    count++;
  }
  console.log(
    `${name.padEnd(14)} ${ms.toFixed(2).padStart(8)} ms/sample  (${times.map((t) => t.toFixed(1)).join(' ')})` +
      (before ? `  ${((ms / before.ms - 1) * 100).toFixed(1).padStart(6)}%  bits ${hash === before.hash ? 'same' : 'DIFFERENT'}` : '')
  );
  if (before && hash !== before.hash && existsSync(imageFile(key))) console.log(`  ${apart(new Float32Array(image.buffer), new Float32Array(new Uint8Array(readFileSync(imageFile(key))).buffer))}`);
  if (args.includes('--keep')) {
    kept[key] = { ms, hash };
    mkdirSync(join(OUT, 'bench'), { recursive: true });
    writeFileSync(imageFile(key), image);
  }
}
if (count > 1) console.log(`all: ${((product ** (1 / count) - 1) * 100).toFixed(1)}% (geometric mean, without the held-out scenes)`);
if (args.includes('--keep')) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(file, JSON.stringify(kept, null, 1));
}
await browser.close();
process.exit(0);
