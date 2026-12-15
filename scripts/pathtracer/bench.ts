// The inner loop of speed work: a few scenes with our renderer in one browser page that stays open, the time for a
// sample (the median of some runs) and a hash of the image's bits, beside the ones kept from an earlier run.
//
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/bench.ts [scene ...] [--keep] [--runs=3] [--spp=N] [--bounces=N] [--segments=N] [--kernels=one|three] [--cache|--cache=auto]
//
// --kernels asks for one form of the kernels; without it the renderer finds the faster one itself, in every run
// anew (the page makes a new renderer each time), so the time holds the trial.
// --keep writes this run's numbers to out/bench.json as the ones to compare with. A change meant only for speed
// shows "same" bits and a smaller time; a change of the image needs measure.ts for its error.
// Needs the page of trial/ on 127.0.0.1:5199 (measure.ts starts it; `npx vite` in trial/).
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
await page.goto('http://127.0.0.1:5199/', { waitUntil: 'load' });
await page.waitForFunction('window.ready === true', null, { timeout: 60000 });
let product = 1;
let count = 0;
for (const name of names.length ? names : Object.keys(SCENES)) {
  const scene = SCENES[name];
  if (!scene) throw new Error(`no scene ${name}`);
  const spp = Number(option('spp') ?? scene.spp);
  const cfg = { renderer: 'ours', rrStart: 2, scene: name, w: 1280, h: 720, bounces: Number(option('bounces') ?? scene.bounces), spp, warmSpp: 2, where: 'page', present: false, cache: option('cache') === 'auto' ? 'auto' : process.argv.includes('--cache') || undefined, schedule: option('kernels') ? { kernels: option('kernels') } : option('segments') ? { segments: Number(option('segments')), budgetMs: 2000 } : undefined, ...scene.more };
  const times: number[] = [];
  let hash = '';
  let kernels = '';
  for (let i = 0; i < runs; i++) {
    // The page hashes nothing: the bits come back once, on the first run
    const answer = await Promise.race([
      page.evaluate<{ run: { ms: number; kernels?: string }; pixelsB64?: string }>(`window.runTrial(${JSON.stringify({ ...cfg, readback: i === 0 })})`),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${name}: no answer in two minutes`)), 120000))
    ]);
    times.push(answer.run.ms / spp);
    kernels = answer.run.kernels ?? '';
    if (answer.pixelsB64) hash = createHash('sha256').update(answer.pixelsB64).digest('hex').slice(0, 12);
  }
  const ms = [...times].sort((a, b) => a - b)[times.length >> 1] ?? NaN;
  const before = kept[name];
  // The held-out scenes are shown, and kept out of the mean a change is chosen by
  if (before && !name.startsWith('held_')) {
    product *= ms / before.ms;
    count++;
  }
  console.log(
    `${name.padEnd(14)} ${ms.toFixed(2).padStart(8)} ms/sample  ${kernels.padEnd(5)} (${times.map((t) => t.toFixed(1)).join(' ')})` +
      (before ? `  ${((ms / before.ms - 1) * 100).toFixed(1).padStart(6)}%  bits ${hash === before.hash ? 'same' : 'DIFFERENT'}` : '')
  );
  if (args.includes('--keep')) kept[name] = { ms, hash };
}
if (count > 1) console.log(`all: ${((product ** (1 / count) - 1) * 100).toFixed(1)}% (geometric mean, without the held-out scenes)`);
if (args.includes('--keep')) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(file, JSON.stringify(kept, null, 1));
}
await browser.close();
process.exit(0);
