// Measures our path tracer in a real browser on this machine's GPU, beside three-gpu-pathtracer (TGP), and writes
// out/measure.json; scoreboard.md is written from it by hand.
//
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/measure.ts [section ...]
//
// Sections (all without arguments, in this order): probe, determinism, accuracy, speed, error, sponza, efficiency,
// heldOut, materials, lights, khronos, khronosCycles, cache, schedule, denoise, caustics, dispersion, chosen, caustics2,
// cycles, media, limits, webkit, software. A section's comment names the options it reads (--counts, --scenes,
// --samples, --step and others).
// Needs: `npm ci` in trial/ (the page and the two other renderers), the Mitsuba references in trial/out/mitsuba
// (py/refs.sh), and for the comparison with the CPU reference, out/cpu (cpu.ts). khronos, khronosCycles and
// dispersion need Khronos' models (assets.ts); khronosCycles, cycles and media need Blender (cycles.py); denoise
// needs the long renders that materials and lights keep.
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium, webkit, type Browser } from 'playwright';
import { chosen, listed } from './assets.ts';
import { meanAndError, means, median, png, readFloats, reference, relMse, TRIAL } from './common.ts';
import { CYCLES_TEST_SCENES, SCENE_NAMES, surfaceOf, testScene } from './scenes.ts';
import { SUN_ANGLE } from '../../src/lib/pathtracer/extract.ts';
import { MEDIUM_EVENTS } from '../../src/lib/pathtracer/gpu/wgsl/media.ts';
import { prepareScene } from '../../src/lib/pathtracer/prepare.ts';
import type { Scene } from '../../src/lib/pathtracer/scene.ts';
import { at } from '../../src/lib/pathtracer/vec.ts';

const OUT = join(import.meta.dirname, 'out');
const execFileAsync = promisify(execFile);
/** The Blender whose Cycles is the reference: another version may draw another picture */
const BLENDER_VERSION = 'Blender 5.3.0';
/** The scenes Cycles draws too, with the most surfaces a path of ours scatters at */
const CYCLES_SCENES: Record<string, number> = {
  open_room: 13,
  held_dark: 13,
  held_metal: 13,
  held_field: 13,
  shiny_balls: 13,
  layer_balls: 13,
  glass_balls: 17,
  coat_balls: 13,
  sheen_balls: 13,
  brushed_balls: 13,
  film_balls: 13,
  blend_panes: 13,
  board_panels: 13,
  lamp_balls: 13,
  sky_balls: 13,
  sponza_base: 13,
  sponza_smooth: 13,
  sponza_dull: 13,
  sponza_maps: 13
};
/** The page of trial/; PT_URL names another server of it (a copy on a port of its own) */
const URL = process.env.PT_URL ?? 'http://127.0.0.1:5199/';
/** Samples of the long renders the held-out scenes are compared with */
const HELD_OUT_LONG = 1024;

type Config = Record<string, unknown>;
interface Run {
  ok: boolean;
  error?: string;
  /** What the page reported (trial/src/runner.js) */
  report: Record<string, unknown>;
  pixels: Float32Array | null;
  /** Other images the page sent, by name (a denoised render and its guides) */
  arrays: Record<string, Float32Array>;
  logs: string[];
}

async function startVite(): Promise<ChildProcess | null> {
  const up = async (): Promise<boolean> =>
    fetch(URL).then(
      (r) => r.ok,
      () => false
    );
  if (await up()) return null;
  const vite = spawn(join(TRIAL, 'node_modules/.bin/vite'), { cwd: TRIAL, stdio: 'ignore' });
  for (let i = 0; i < 100 && !(await up()); i++) await new Promise((r) => setTimeout(r, 200));
  if (!(await up())) throw new Error('vite did not start in trial/ (run `npm ci` there)');
  return vite;
}

/** One job in a fresh page, as trial/driver.mjs does it */
async function run(browser: Browser, cfg: Config): Promise<Run> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const logs: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') logs.push(`${m.type()}: ${m.text().slice(0, 300)}`);
  });
  page.on('pageerror', (e) => logs.push(`pageerror: ${String(e).slice(0, 300)}`));
  try {
    await page.goto(URL, { waitUntil: 'load' });
    await page.waitForFunction('window.ready === true', null, { timeout: 60000 });
    const limit = (typeof cfg.timeoutMs === 'number' ? cfg.timeoutMs : 240000) + 30000;
    const answer: unknown = await Promise.race([
      page.evaluate('window.runTrial(' + JSON.stringify(cfg) + ')'),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), limit))
    ]);
    const report = record(answer);
    let pixels: Float32Array | null = null;
    if (typeof report.pixelsB64 === 'string') {
      pixels = new Float32Array(new Uint8Array(Buffer.from(report.pixelsB64, 'base64')).buffer);
      delete report.pixelsB64;
    }
    const arrays: Record<string, Float32Array> = {};
    for (const [name, b64] of Object.entries(record(report.arraysB64))) if (typeof b64 === 'string') arrays[name] = new Float32Array(new Uint8Array(Buffer.from(b64, 'base64')).buffer);
    delete report.arraysB64;
    return { ok: true, report, pixels, arrays, logs };
  } catch (error) {
    return { ok: false, error: String(error).slice(0, 600), report: {}, pixels: null, arrays: {}, logs };
  } finally {
    await context.close();
  }
}

const num = (value: unknown): number => (typeof value === 'number' ? value : NaN);
const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? { ...value } : {});
const field = (report: Record<string, unknown>, name: string): Record<string, unknown> => record(report[name]);
/** True for the same bits; else how many numbers differ, and the most by (relative to the larger of the value and 1e-3) */
function apart(a: Float32Array, b: Float32Array): true | { different: number; of: number; largest: number; meanDiffPercent: number } {
  let different = 0;
  let largest = 0;
  let sumA = 0;
  let sumB = 0;
  a.forEach((x, i) => {
    const y = b[i] ?? NaN;
    sumA += x;
    sumB += y;
    if (Object.is(x, y)) return;
    different++;
    largest = Math.max(largest, Math.abs(x - y) / Math.max(Math.abs(x), 1e-3));
  });
  return different === 0 ? true : { different, of: a.length, largest, meanDiffPercent: (sumB / sumA - 1) * 100 };
}

const sameBits = (a: Float32Array | null, b: Float32Array | null): boolean => !!a && !!b && Buffer.from(a.buffer).equals(Buffer.from(b.buffer));

/** Each job in turn, `count` rounds: the time for a sample (median, min, max), the memory, and our shader's compile time */
async function rounds(browser: Browser, samples: number, jobs: Record<string, Config>, count = 5): Promise<unknown> {
  const times: Record<string, number[]> = {};
  const memory: Record<string, number> = {};
  const scene: Record<string, number> = {};
  const compile: number[] = [];
  for (let round = 0; round < count; round++) {
    for (const [name, cfg] of Object.entries(jobs)) {
      const r = await run(browser, cfg);
      if (!r.ok) throw new Error(`${name}: ${r.error}`);
      (times[name] ??= []).push(num(field(r.report, 'run').ms) / samples);
      memory[name] = num(field(r.report, 'mem').peak) / 2 ** 20;
      scene[name] = num(r.report.sceneMs) + (typeof r.report.extractMs === 'number' ? r.report.extractMs : 0);
      if (name === 'ours') compile.push(num(r.report.compileMs));
    }
  }
  const summary = (values: number[]): object => ({ median: median(values), min: Math.min(...values), max: Math.max(...values) });
  return {
    msPerSample: Object.fromEntries(Object.entries(times).map(([name, values]) => [name, summary(values)])),
    oursCompileMs: { first: compile[0], later: summary(compile.slice(1)) },
    peakMiB: memory,
    sceneMs: scene
  };
}

/** Our renderer with the settings of the Mitsuba references */
const REF = { renderer: 'ours', w: 256, h: 256, bounces: 64, rrStart: 8, surface: 'mitsuba', where: 'page' };

/** Ours as it is compared with TGP: Russian roulette from the second bounce, as TGP has it */
const OURS = { renderer: 'ours', rrStart: 2 };

/**
 * Time × relMSE of each variant on each scene, 1280×720, 64 samples, times as medians of 3. Each renderer is held
 * against its own long render (out/ref, rendered when missing; ours with another seed): where the renderers do not
 * draw a material alike and no reference from outside exists, that is the noise alone, and how far the two long
 * renders are apart is reported beside it.
 */
async function againstOwnLong(browser: Browser, scenes: Record<string, Config>, variants: Record<string, Config>): Promise<Record<string, unknown>> {
  const samples = 64;
  const shared = { w: 1280, h: 720, spp: samples, checkEvery: 8, warmSpp: 2, bvhWorker: true, where: 'page', timeoutMs: 900000 };
  const mean = (image: Float32Array): number => image.reduce((a, x, i) => (i % 4 === 3 ? a : a + x), 0) / ((image.length / 4) * 3);
  mkdirSync(join(OUT, 'ref'), { recursive: true });
  const out: Record<string, unknown> = {};
  for (const [sceneName, scene] of Object.entries(scenes)) {
    const long = async (name: string, cfg: Config): Promise<Float32Array> => {
      const path = join(OUT, 'ref', `${String(scene.scene)}_${name}_${HELD_OUT_LONG}.f32`);
      if (existsSync(path)) return readFloats(path);
      const r = await run(browser, { ...shared, ...scene, ...cfg, spp: HELD_OUT_LONG, checkEvery: 16 });
      if (!r.pixels) throw new Error(`${name}: ${r.error}`);
      writeFileSync(path, new Uint8Array(r.pixels.buffer));
      return r.pixels;
    };
    const longs = { TGP: await long('tgp', { renderer: 'tgp' }), ours: await long('ours_seed2', { ...OURS, seed: 2 }) };
    const rows: Record<string, unknown> = { 'the long renders, ours against TGP': { samples: HELD_OUT_LONG, relMse: relMse(longs.ours, longs.TGP, 4), meanDiffPercent: (mean(longs.ours) / mean(longs.TGP) - 1) * 100 } };
    for (const [name, variant] of Object.entries(variants)) {
      const times: number[] = [];
      const images: Float32Array[] = [];
      for (let i = 0; i < 3; i++) {
        const r = await run(browser, { ...shared, ...scene, ...variant, readback: i === 0 || (name === 'TGP' && i === 1) });
        if (!r.ok) throw new Error(`${name}: ${r.error}`);
        times.push(num(field(r.report, 'run').ms));
        if (r.pixels) images.push(r.pixels);
      }
      const [first, second] = images;
      if (!first) throw new Error(`${name}: no pixels`);
      // TGP takes no seed. When two of its renders are the same samples (they agree a hundred times closer than
      // one of them and the long render), a render is the start of its long render and not a draw of its own: it is
      // held against the rest of the long render, which shares no sample with it, and the relMSE is scaled to what
      // a long render of all its samples would give
      const whole = name === 'TGP' ? longs.TGP : longs.ours;
      const startOfLong = !!second && relMse(first, second, 4) < 0.01 * relMse(first, whole, 4);
      const rest = startOfLong ? whole.map((x, i) => (x * HELD_OUT_LONG - (first[i] ?? 0) * samples) / (HELD_OUT_LONG - samples)) : whole;
      const error = relMse(first, rest, 4) * (startOfLong ? ((HELD_OUT_LONG + samples) * (HELD_OUT_LONG - samples)) / HELD_OUT_LONG ** 2 : 1);
      const ms = median(times);
      rows[name] = { ms: Math.round(ms), relMse: error, product: (ms / 1000) * error * 1000, ...(startOfLong ? { heldAgainstTheRestOfItsLongRender: true } : {}) };
    }
    out[sceneName] = rows;
  }
  return out;
}

/**
 * The samples of the long reference of each scene `caustics` and `caustics2` measure (README: long references): the
 * eye's paths alone, unless `full` says the full renderer (a scene the eye's paths cannot converge on that has no
 * stand-in: the sun's disc, as small as it is, seen through links). 1280 × 720, with the scene's bounces as the
 * sections give them.
 */
const TRUTHS: Record<string, { spp: number; full?: boolean }> = {
  caustic_small: { spp: 16384 },
  caustic_close: { spp: 16384 },
  caustic_fog_large: { spp: 16384 },
  caustic_fog_small: { spp: 16384 },
  caustic_fog_point: { spp: 4096, full: true },
  caustic_fog_sun: { spp: 4096, full: true },
  caustic_fog_sun_wide: { spp: 16384 },
  caustic_water_close: { spp: 16384 },
  caustic_large: { spp: 16384 },
  caustic_huge: { spp: 16384 },
  caustic_tiny: { spp: 65536 },
  caustic_mirror: { spp: 16384 },
  caustic_water: { spp: 16384 },
  caustic_water_tiny: { spp: 65536 },
  caustic_water_sun: { spp: 16384, full: true },
  caustic_water_sun_wide: { spp: 32768 },
  caustic_water_gloss: { spp: 16384 },
  caustic_water_coat: { spp: 16384 },
  caustic_water_metal: { spp: 16384 },
  caustic_glossy_tiny: { spp: 65536 },
  caustic_glossy_small: { spp: 16384 },
  caustic_sun: { spp: 16384, full: true },
  caustic_sun_wide: { spp: 32768 },
  caustic_sun_mirror: { spp: 16384, full: true },
  caustic_sun_mirror_wide: { spp: 65536 },
  caustic_window: { spp: 16384 },
  caustic_window_inside: { spp: 16384 },
  caustic_prism_small: { spp: 32768 },
  caustic_prism_tiny: { spp: 65536 },
  caustic_prism_sun: { spp: 16384, full: true },
  caustic_prism_sun_wide: { spp: 32768 },
  caustic_sky: { spp: 32768 },
  caustic_prism_sky: { spp: 32768 },
  lamp_balls: { spp: 16384 },
  glass_balls: { spp: 16384 },
  sky_balls: { spp: 16384 },
  preset_frosted_sky: { spp: 8192 },
  preset_frosted_small: { spp: 16384 },
  preset_frosted_sun: { spp: 16384 },
  preset_jade_sky: { spp: 8192 },
  preset_jade_small: { spp: 16384 },
  preset_jade_sun: { spp: 16384 }
};
/**
 * Scenes lit by a light without a size through links, which the eye's paths cannot converge on: the stand-in of each,
 * the same scene with a small ball or disc of the same power in the light's place
 */
const STAND_INS: Record<string, string> = {
  caustic_point: 'caustic_tiny',
  caustic_water_point: 'caustic_water_tiny',
  caustic_glossy_point: 'caustic_glossy_tiny',
  caustic_prism_point: 'caustic_prism_tiny'
};
/**
 * The angle of the sun in the scenes `caustics2` names …_wide, where the eye's paths converge on it through links: the
 * same scenes as those without the ending, whose sun has its own size
 */
const WIDE_SUN = 0.1;

/**
 * The long reference of a scene (TRUTHS, STAND_INS), made where it is missing in parts of 2,048 samples (seeds 2 on)
 * and kept in out/ref as two halves. Returns the reference, one half (how far it is from the reference is the
 * reference's own error from noise), and what the reference is.
 */
async function truthOf(browser: Browser, name: string, cfg: Config): Promise<{ truth: Float32Array; half: Float32Array; kind: string }> {
  const standIn = STAND_INS[name];
  const source = standIn ?? name;
  const made = TRUTHS[source];
  if (!made) throw new Error(`${name}: no long reference in TRUTHS`);
  const way = made.full ? 'full' : 'eye';
  const halves = ['a', 'b'].map((half) => join(OUT, 'ref', `${source}_${way}${made.spp}_${half}.f32`));
  if (halves.some((path) => !existsSync(path))) {
    const parts = made.spp / 2048;
    const sums: Float32Array[] = [];
    for (let part = 0; part < parts; part++) {
      const r = await run(browser, { ...OURS, w: 1280, h: 720, checkEvery: 16, warmSpp: 2, bvhWorker: true, where: 'page', timeoutMs: 900000, ...cfg, ...(standIn ? { scene: standIn } : {}), spp: 2048, seed: 2 + part, ...(made.full ? {} : { caustics: false }) });
      if (!r.pixels) throw new Error(`${source}: ${r.error}`);
      const pixels = r.pixels;
      const half = part < parts / 2 ? 0 : 1;
      const sum = sums[half];
      sums[half] = sum ? sum.map((x, i) => x + (pixels[i] ?? 0)) : pixels;
    }
    mkdirSync(join(OUT, 'ref'), { recursive: true });
    halves.forEach((path, i) => writeFileSync(path, new Uint8Array((sums[i] ?? new Float32Array()).map((x) => x / (parts / 2)).buffer)));
  }
  const [a, b] = halves.map(readFloats);
  if (!a || !b) throw new Error(`${source}: no long reference`);
  const kind = `${source === name ? '' : `stand-in ${source}, `}${made.full ? 'full renderer' : 'eye only'}, ${made.spp} samples`;
  return { truth: a.map((x, i) => (x + (b[i] ?? 0)) / 2), half: a, kind };
}

const sections: Record<string, (browser: Browser) => Promise<unknown>> = {
  /** The shader's functions against TypeScript's, and one sample of every pixel against the CPU reference */
  async probe(browser) {
    const out: Record<string, unknown> = {};
    for (const scene of SCENE_NAMES) out[scene] = (await run(browser, { ...REF, surface: surfaceOf(scene), scene, spp: 1, mode: 'probe' })).report.probe ?? 'failed';
    return out;
  },

  /** The same image, bit for bit, however the work is cut up and wherever it runs */
  async determinism(browser) {
    const base = { ...REF, scene: 'cornell', spp: 64 };
    const first = await run(browser, base);
    const variants: Record<string, Config> = {
      'a second run': base,
      'in a worker, with an OffscreenCanvas': { ...base, where: 'ours-worker' },
      'slices of 4,096 paths': { ...base, schedule: { slicePaths: 4096 } },
      'a path for every pixel, the whole pool a dispatch': { ...base, schedule: { poolPaths: 65536, slicePaths: 65536 } },
      'a pool of 10,000 paths': { ...base, schedule: { poolPaths: 10000 } },
      'a pool of 1,024 paths': { ...base, schedule: { poolPaths: 1024 } },
      'a pool of 7,777 paths, slices of 1,024': { ...base, schedule: { poolPaths: 7777, slicePaths: 1024 } },
      'stopped after 5 passes on the way to 32 samples, then gone on to 64, with a pool of 30,000 paths': { ...base, mode: 'raise', stopAfter: 5, schedule: { poolPaths: 30000 } },
      'stopped after 40 passes on the way to 32 samples, then gone on to 64, with a pool of 10,000 paths': { ...base, mode: 'raise', stopAfter: 40, schedule: { poolPaths: 10000 } },
      'a time budget of 2 ms': { ...base, schedule: { budgetMs: 2 } },
      'stopped after 5 passes, read back, gone on in a new device': { ...base, mode: 'resume', stopAfter: 5, schedule: { poolPaths: 30000 } },
      'stopped after 5 passes, then asked for an image too large for the device, then begun anew': { ...base, mode: 'failed', stopAfter: 5, schedule: { poolPaths: 30000 } },
      'reached 16 samples at a time': { ...base, steps: 16 },
      'reached 5 samples at a time, with a pool of 10,000 paths': { ...base, steps: 5, schedule: { poolPaths: 10000 } },
      // Steps short enough for the paths to be kept in a line
      'reached 1 sample at a time': { ...base, steps: 1 },
      'reached 3 samples at a time, slices of 4,096 paths': { ...base, steps: 3, schedule: { slicePaths: 4096 } },
      'reached 2 samples at a time, with a pool of 7,777 paths, slices of 1,024': { ...base, steps: 2, schedule: { poolPaths: 7777, slicePaths: 1024 } },
      'faked default limits': { ...base, lowLimits: 'default' }
    };
    const out: Record<string, unknown> = {};
    for (const [name, cfg] of Object.entries(variants)) {
      const other = await run(browser, cfg);
      out[name] = other.ok ? sameBits(first.pixels, other.pixels) : `failed: ${other.error}`;
    }
    // The shader built with every feature against the one built with what the scene uses: how far apart
    for (const scene of ['cornell', 'textured', 'materials']) {
      const own = await run(browser, { ...base, scene });
      const all = await run(browser, { ...base, scene, features: 'all' });
      const cut = await run(browser, { ...base, scene, schedule: { poolPaths: 7777, slicePaths: 1024 } });
      out[`${scene}: every feature built into the shader`] = own.pixels && all.pixels ? apart(own.pixels, all.pixels) : `failed: ${own.error ?? all.error}`;
      out[`${scene}: cut up differently`] = own.ok && cut.ok ? sameBits(own.pixels, cut.pixels) : `failed: ${own.error ?? cut.error}`;
    }
    // The cache of light: which ways of cutting the work up leave its image the same
    const cached = { ...base, cache: true };
    const firstCached = await run(browser, cached);
    const cachedVariants: Record<string, Config> = {
      'a second run': cached,
      'in a worker, with an OffscreenCanvas': { ...cached, where: 'ours-worker' },
      'slices of 4,096 paths': { ...cached, schedule: { slicePaths: 4096 } },
      'a time budget of 2 ms': { ...cached, schedule: { budgetMs: 2 } },
      'faked default limits': { ...cached, lowLimits: 'default' },
      'a pool of 10,000 paths': { ...cached, schedule: { poolPaths: 10000 } },
      'reached 16 samples at a time': { ...cached, steps: 16 },
      'reached 5 samples at a time, with a pool of 10,000 paths': { ...cached, steps: 5, schedule: { poolPaths: 10000 } },
      'reached 7 samples at a time': { ...cached, steps: 7 },
      'reached 7 samples at a time, with a pool of 10,000 paths': { ...cached, steps: 7, schedule: { poolPaths: 10000 } },
      'reached 3 samples at a time, slices of 4,096 paths': { ...cached, steps: 3, schedule: { slicePaths: 4096 } },
      'stopped after 40 passes on the way to 32 samples, then gone on to 64, with a pool of 10,000 paths': { ...cached, mode: 'raise', stopAfter: 40, schedule: { poolPaths: 10000 } },
      'stopped after 5 passes, read back, gone on in a new device': { ...cached, mode: 'resume', stopAfter: 5, schedule: { poolPaths: 30000 } },
      'stopped after 150 passes, read back, gone on in a new device': { ...cached, mode: 'resume', stopAfter: 150, schedule: { poolPaths: 30000 } }
    };
    for (const [name, cfg] of Object.entries(cachedVariants)) {
      const other = await run(browser, cfg);
      out[`with the cache of light: ${name}`] = other.ok ? sameBits(firstCached.pixels, other.pixels) : `failed: ${other.error}`;
    }
    // The cache of light where the render chooses: the same choice and the same image however the work is cut up.
    // With paths of one scattering there is nothing for it to end, and it goes.
    for (const [scene, more] of Object.entries({ cornell: {}, 'cornell, paths of one scattering': { scene: 'cornell', bounces: 1 } })) {
      const chosen = { ...base, scene, ...more, cache: 'auto' };
      const firstChosen = await run(browser, chosen);
      out[`${scene}, the cache of light chosen by the render: it stays`] = field(field(firstChosen.report, 'run'), 'cache').kept;
      const chosenVariants: Record<string, Config> = {
        'a second run': chosen,
        'a render that says nothing about the cache': { ...chosen, cache: 'unsaid' },
        'a pool of 10,000 paths': { ...chosen, schedule: { poolPaths: 10000 } },
        'reached 5 samples at a time, with a pool of 10,000 paths': { ...chosen, steps: 5, schedule: { poolPaths: 10000 } },
        'reached 7 samples at a time, a time budget of 2 ms': { ...chosen, steps: 7, schedule: { budgetMs: 2 } },
        // Before the choice and after it
        'stopped after 150 passes, read back, gone on in a new device': { ...chosen, mode: 'resume', stopAfter: 150, schedule: { poolPaths: 30000 } },
        'stopped after 400 passes, read back, gone on in a new device': { ...chosen, mode: 'resume', stopAfter: 400, schedule: { poolPaths: 30000 } }
      };
      for (const [name, cfg] of Object.entries(chosenVariants)) {
        const other = await run(browser, cfg);
        out[`${scene}, the cache of light chosen by the render: ${name}`] = other.ok ? sameBits(firstChosen.pixels, other.pixels) : `failed: ${other.error}`;
      }
    }
    // The light's photons gathered (caustics through water): with an eighth of the paths a stretch is 8 rounds of the
    // light's kernel before the samples that gather them, so a render stopped or reached a few samples at a time
    // starts and ends within them
    const gathered = { ...base, scene: 'caustic_water', bounces: 12, spp: 40, caustics: 0.0625 };
    const firstGathered = await run(browser, gathered);
    const gatheredVariants: Record<string, [Config, Config | null]> = {
      'a second run': [gathered, null],
      'a stretch a sample (the paths of the default): a second run': [{ ...gathered, caustics: undefined }, { ...gathered, caustics: undefined }],
      'a stretch a sample: stopped after 7 passes, read back, gone on in a new device': [{ ...gathered, caustics: undefined }, { ...gathered, caustics: undefined, mode: 'resume', stopAfter: 7, schedule: { poolPaths: 30000 } }],
      'in a worker, with an OffscreenCanvas': [{ ...gathered, where: 'ours-worker' }, null],
      'a pool of 7,777 paths, slices of 1,024': [{ ...gathered, schedule: { poolPaths: 7777, slicePaths: 1024 } }, null],
      'a time budget of 2 ms': [{ ...gathered, schedule: { budgetMs: 2 } }, null],
      'faked default limits': [{ ...gathered, lowLimits: 'default' }, null],
      'stopped after 5 passes (in the first stretch), read back, gone on in a new device': [{ ...gathered, mode: 'resume', stopAfter: 5, schedule: { poolPaths: 30000 } }, null],
      'stopped after 60 passes, read back, gone on in a new device': [{ ...gathered, mode: 'resume', stopAfter: 60, schedule: { poolPaths: 30000 } }, null],
      'stopped after 37 passes, read back, gone on in a new device': [{ ...gathered, mode: 'resume', stopAfter: 37, schedule: { poolPaths: 30000 } }, null],
      'reached 3 samples at a time': [{ ...gathered, steps: 3 }, null],
      'reached 5 samples at a time, with a pool of 10,000 paths': [{ ...gathered, steps: 5, schedule: { poolPaths: 10000 } }, null],
      'reached 16 samples at a time': [{ ...gathered, steps: 16 }, null],
      'with the cache of light: a second run': [{ ...gathered, cache: true }, { ...gathered, cache: true }],
      'with the cache of light: reached 5 samples at a time': [{ ...gathered, cache: true }, { ...gathered, cache: true, steps: 5 }],
      'with the cache of light: reached 7 samples at a time, with a pool of 10,000 paths': [{ ...gathered, cache: true }, { ...gathered, cache: true, steps: 7, schedule: { poolPaths: 10000 } }],
      'the cache of light chosen by the render: reached 5 samples at a time': [{ ...gathered, cache: 'auto' }, { ...gathered, cache: 'auto', steps: 5 }],
      'the cache of light chosen by the render: stopped after 37 passes, read back, gone on in a new device': [{ ...gathered, cache: 'auto' }, { ...gathered, cache: 'auto', mode: 'resume', stopAfter: 37, schedule: { poolPaths: 30000 } }]
    };
    for (const [name, [a, b]] of Object.entries(gatheredVariants)) {
      const one = b ? await run(browser, a) : firstGathered;
      const other = await run(browser, b ?? a);
      out[`caustic_water, the photons gathered: ${name}`] = one.ok && other.ok ? sameBits(one.pixels, other.pixels) : `failed: ${one.error ?? other.error}`;
    }
    // The light's kernel in fog: its paths scatter in the air and are joined to the eye there
    const fogged = { ...gathered, scene: 'caustic_fog_small' };
    const firstFogged = await run(browser, fogged);
    const foggedVariants: Record<string, Config> = {
      'a second run': {},
      'a pool of 7,777 paths, slices of 1,024': { schedule: { poolPaths: 7777, slicePaths: 1024 } },
      'stopped after 5 passes, read back, gone on in a new device': { mode: 'resume', stopAfter: 5, schedule: { poolPaths: 30000 } }
    };
    for (const [name, more] of Object.entries(foggedVariants)) {
      const other = await run(browser, { ...fogged, ...more });
      out[`caustic_fog_small, the light's kernel in fog: ${name}`] = firstFogged.ok && other.ok ? sameBits(firstFogged.pixels, other.pixels) : `failed: ${firstFogged.error ?? other.error}`;
    }
    // The light's kernel where the render chooses: the same choice and the same image however the work is cut up.
    // Under a large lamp it stays, with the bits of a render told to keep it; in fog under that lamp it goes.
    for (const [scene, kept] of Object.entries({ caustic_large: true, caustic_fog_large: false })) {
      const chosen = { ...base, scene, bounces: 12, spp: 24 };
      const firstChosen = await run(browser, chosen);
      out[`${scene}, the light's kernel chosen by the render: it ${kept ? 'stays' : 'goes'}`] = field(field(firstChosen.report, 'run'), 'caustics').kept === kept;
      const chosenVariants: Record<string, [Config, Config | null]> = {
        'a second run': [chosen, null],
        ...(kept ? { 'a render told to keep it': [{ ...chosen, caustics: true }, null] } : {}),
        'in a worker, with an OffscreenCanvas': [{ ...chosen, where: 'ours-worker' }, null],
        'a pool of 7,777 paths, slices of 1,024': [{ ...chosen, schedule: { poolPaths: 7777, slicePaths: 1024 } }, null],
        'reached 3 samples at a time': [{ ...chosen, steps: 3 }, null],
        // The judged pixels are first read, and the choice is made, where a call ends
        'reached 4 samples at a time': [{ ...chosen, steps: 4 }, null],
        'reached 5 samples at a time, a time budget of 2 ms': [{ ...chosen, steps: 5, schedule: { budgetMs: 2 } }, null],
        // Before the judged pixels are first read, between that and the choice, and after it
        'stopped after 110 passes, read back, gone on in a new device': [{ ...chosen, mode: 'resume', stopAfter: 110, schedule: { poolPaths: 30000 } }, null],
        'stopped after 240 passes, read back, gone on in a new device': [{ ...chosen, mode: 'resume', stopAfter: 240, schedule: { poolPaths: 30000 } }, null],
        'stopped after 600 passes, read back, gone on in a new device': [{ ...chosen, mode: 'resume', stopAfter: 600, schedule: { poolPaths: 30000 } }, null],
        'the cache of light chosen by the render too: stopped after 240 passes, read back, gone on in a new device': [{ ...chosen, cache: 'auto' }, { ...chosen, cache: 'auto', mode: 'resume', stopAfter: 240, schedule: { poolPaths: 30000 } }]
      };
      for (const [name, [a, b]] of Object.entries(chosenVariants)) {
        const one = b ? await run(browser, a) : firstChosen;
        const other = await run(browser, b ?? a);
        out[`${scene}, the light's kernel chosen by the render: ${name}`] = one.ok && other.ok ? sameBits(one.pixels, other.pixels) : `failed: ${one.error ?? other.error}`;
      }
    }
    // Photons of near wavelengths, their span shrinking stretch by stretch, under a picture of the sky
    const spanned = { ...gathered, scene: 'caustic_prism_sky', caustics: undefined };
    const firstSpanned = await run(browser, spanned);
    const spannedVariants: Record<string, Config> = {
      'a second run': {},
      'a pool of 7,777 paths, slices of 1,024': { schedule: { poolPaths: 7777, slicePaths: 1024 } },
      'stopped after 21 passes, read back, gone on in a new device': { mode: 'resume', stopAfter: 21, schedule: { poolPaths: 30000 } }
    };
    for (const [name, more] of Object.entries(spannedVariants)) {
      const other = await run(browser, { ...spanned, ...more });
      out[`caustic_prism_sky, photons of near wavelengths: ${name}`] = firstSpanned.ok && other.ok ? sameBits(firstSpanned.pixels, other.pixels) : `failed: ${firstSpanned.error ?? other.error}`;
    }
    const seed = await run(browser, { ...base, seed: 2 });
    out['another seed (must differ)'] = seed.ok ? !sameBits(first.pixels, seed.pixels) : `failed: ${seed.error}`;
    return out;
  },

  /**
   * Against Mitsuba 3 and against the CPU reference. 16 seeds of 512 samples: the spread of the seeds is the error
   * bar, and with 16 of them a value is "off" past 3.6 errors (the chance 3 errors have with a known spread).
   */
  async accuracy(browser) {
    const out: Record<string, unknown> = {};
    const seeds = 16;
    const samples = 512;
    const T = 3.6;
    for (const scene of SCENE_NAMES) {
      const whole: number[] = [];
      const blocks: Float64Array[] = [];
      const sum = new Float32Array(256 * 256 * 4);
      let dropped = 0;
      let cutoff = 0;
      for (let seed = 1; seed <= seeds; seed++) {
        const r = await run(browser, { ...REF, surface: surfaceOf(scene), scene, spp: samples, seed });
        if (!r.pixels) throw new Error(`${scene}: ${r.error}`);
        const m = means(r.pixels, 4);
        whole.push(m.whole);
        blocks.push(m.blocks);
        r.pixels.forEach((x, i) => (sum[i] = (sum[i] ?? 0) + x / seeds));
        const result = field(r.report, 'run');
        dropped += num(result.dropped);
        cutoff += num(result.cutoff);
      }
      const gpu = meanAndError(whole);
      const entry: Record<string, unknown> = { seeds, samples, mean: gpu.mean, error: gpu.error, dropped, cutoff };
      const centre = means(sum, 4).blocks;
      // The four blocks in the middle: the sphere's face in the furnace scenes
      entry.centre = [119, 120, 135, 136].reduce((a, b) => a + (centre[b] ?? 0), 0) / 4;

      const ref = reference(scene);
      const ref4 = reference(scene, 4096);
      if (ref && ref4) {
        const r = means(ref, 3);
        const r4 = means(ref4, 3);
        // Mitsuba's own error comes from its two renders (4,096 and 16,384 samples, other seeds): the variance of
        // their difference is five times that of the longer one, and a block's squared difference estimates it.
        // For a block, the estimate is the mean over the block and the blocks around it.
        const squared = Array.from(r.blocks, (x, i) => (x - (r4.blocks[i] ?? 0)) ** 2 / 5);
        const theirWhole = Math.sqrt(squared.reduce((x, y) => x + y, 0)) / 256;
        const theirBlock = (block: number): number => {
          let sum = 0;
          let n = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const x = (block % 16) + dx;
              const y = (block >> 4) + dy;
              if (x < 0 || x > 15 || y < 0 || y > 15) continue;
              sum += squared[y * 16 + x] ?? 0;
              n++;
            }
          }
          return Math.sqrt(sum / n);
        };
        // A block is off when it is past T errors and also past 0.1% of the value: where the spread is almost
        // nothing (the furnace) the error bar alone says nothing
        let off = 0;
        let worst = { block: -1, ours: 0, mitsuba: 0, errors: 0 };
        for (let block = 0; block < 256; block++) {
          const ours = meanAndError(blocks.map((m) => m[block] ?? 0));
          const theirs = r.blocks[block] ?? 0;
          const error = Math.hypot(ours.error, theirBlock(block));
          const errors = error > 0 ? Math.abs(ours.mean - theirs) / error : 0;
          if (errors > T && Math.abs(ours.mean - theirs) > 0.001 * theirs + 1e-5) {
            off++;
            if (errors > worst.errors) worst = { block, ours: ours.mean, mitsuba: theirs, errors };
          }
        }
        entry.mitsuba = {
          mean: r.whole,
          diffPercent: (100 * (gpu.mean - r.whole)) / r.whole,
          errors: (gpu.mean - r.whole) / Math.hypot(gpu.error, theirWhole),
          mitsubaError: theirWhole,
          // Mitsuba at 4,096 samples with another seed against itself at 16,384: how far the reference moves
          referenceOwnDiffPercent: (100 * (r4.whole - r.whole)) / r.whole,
          blocksOff: off,
          worstBlock: off > 0 ? worst : null,
          relMse: relMse(sum, ref),
          centre: [119, 120, 135, 136].reduce((a, b) => a + (r.blocks[b] ?? 0), 0) / 4
        };
      }

      // The CPU reference with the same seed gives the same samples, so the two images are compared pixel by pixel
      const cpuFile = join(OUT, 'cpu', `${scene}_s1.f32`);
      if (existsSync(cpuFile)) {
        const cpu = readFloats(cpuFile);
        // Without the light's kernel, which the CPU reference does not have
        const gpu64 = await run(browser, { ...REF, surface: surfaceOf(scene), scene, spp: 64, seed: 1, caustics: false });
        if (!gpu64.pixels) throw new Error(`${scene}: ${gpu64.error}`);
        let different = 0;
        for (let p = 0; p < 65536; p++) {
          let far = false;
          for (let c = 0; c < 3; c++) {
            const x = gpu64.pixels[p * 4 + c] ?? 0;
            const y = cpu[p * 4 + c] ?? 0;
            if (Math.abs(x - y) > 1e-3 * Math.max(1, Math.abs(y))) far = true;
          }
          if (far) different++;
        }
        const a = means(gpu64.pixels, 4).whole;
        const b = means(cpu, 4).whole;
        entry.cpu = { samples: 64, pixelsDifferent: different, diffPercent: (100 * (a - b)) / b };
      }
      out[scene] = entry;
    }
    return out;
  },

  /**
   * Time for a sample at 1280×720, 8 bounces, the renderers in turn, five rounds. Ours and TGP twice, to match what
   * can be matched: ours with Russian roulette from the second bounce (as TGP has it), TGP with independent random
   * numbers (both use a Sobol sequence without that).
   */
  async speed(browser) {
    const common = { scene: 'cornell', w: 1280, h: 720, bounces: 8, spp: 256, where: 'page', readback: false, warmSpp: 4, timeoutMs: 400000 };
    return rounds(browser, 256, {
      tgp: { ...common, renderer: 'tgp', checkEvery: 8 },
      tgpIndependent: { ...common, renderer: 'tgp', checkEvery: 8, random: 'pcg' },
      ours: { ...common, renderer: 'ours' },
      oursRoulette: { ...common, renderer: 'ours', rrStart: 2 }
    });
  },

  /** Time to reach the same error: Cornell box, 256×256, against Mitsuba, at rising sample counts */
  async error(browser) {
    const ref = reference('cornell');
    if (!ref) return 'no Mitsuba reference';
    const out: Record<string, unknown> = {};
    const base = { scene: 'cornell', w: 256, h: 256, bounces: 32, where: 'page', timeoutMs: 400000 };
    const jobs: Record<string, Config> = {
      tgp: { ...base, renderer: 'tgp' },
      tgpIndependent: { ...base, renderer: 'tgp', random: 'pcg' },
      ours: { ...base, renderer: 'ours' },
      oursRoulette: { ...base, renderer: 'ours', rrStart: 2 }
    };
    for (const [name, cfg] of Object.entries(jobs)) {
      const points: { samples: number; ms: number; relMse: number }[] = [];
      for (const spp of [64, 256, 1024]) {
        const r = await run(browser, { ...cfg, spp, checkEvery: spp >= 1024 ? 16 : 2 });
        if (!r.pixels) throw new Error(`${name}: ${r.error}`);
        points.push({ samples: spp, ms: num(field(r.report, 'run').ms), relMse: relMse(r.pixels, ref) });
      }
      out[name] = points;
    }
    return out;
  },

  /**
   * Sponza (262,267 triangles, 25 textures) as all three draw it alike: the white sky only, and of each material its
   * color, color texture and alpha cutoff on a diffuse surface (trial/src/runner.js, 'sponza_base').
   */
  async sponza(browser) {
    const common = { scene: 'sponza_base', w: 1280, h: 720, bounces: 8, where: 'page', warmSpp: 2, timeoutMs: 400000 };
    const jobs: Record<string, Config> = {
      tgp: { ...common, renderer: 'tgp', checkEvery: 8, bvhWorker: true },
      ours: { ...common, renderer: 'ours' },
      oursRoulette: { ...common, renderer: 'ours', rrStart: 2 }
    };
    const out: Record<string, unknown> = { speed: await rounds(browser, 32, Object.fromEntries(Object.entries(jobs).map(([name, cfg]) => [name, { ...cfg, spp: 32, readback: false }]))) };

    // No reference from outside here, so each of TGP and ours is held against the other's long render
    const long: Record<string, Float32Array> = {};
    // TGP does not change: its long render is made once and kept (out/ref)
    const kept = join(OUT, 'ref', 'sponza_base_tgp_1024.f32');
    for (const name of ['tgp', 'oursRoulette']) {
      if (name === 'tgp' && existsSync(kept)) {
        long[name] = readFloats(kept);
        continue;
      }
      const r = await run(browser, { ...jobs[name], spp: 1024, checkEvery: 16 });
      if (!r.pixels) throw new Error(`${name}: ${r.error}`);
      long[name] = r.pixels;
      if (name === 'tgp') {
        mkdirSync(join(OUT, 'ref'), { recursive: true });
        writeFileSync(kept, new Uint8Array(r.pixels.buffer));
      }
    }
    const mean = (image: Float32Array): number => image.reduce((a, x, i) => (i % 4 === 3 ? a : a + x), 0) / ((image.length / 4) * 3);
    const [tgpLong, oursLong] = [long.tgp, long.oursRoulette];
    if (!tgpLong || !oursLong) throw new Error('no long render');
    out.long = { samples: 1024, tgpMean: mean(tgpLong), oursMean: mean(oursLong), diffPercent: (100 * (mean(oursLong) - mean(tgpLong))) / mean(tgpLong), relMseBetween: relMse(oursLong, tgpLong, 4) };
    const error: Record<string, unknown> = {};
    for (const [name, cfg] of Object.entries(jobs)) {
      const r = await run(browser, { ...cfg, spp: 64, checkEvery: 8 });
      if (!r.pixels) throw new Error(`${name}: ${r.error}`);
      error[name] = { samples: 64, ms: num(field(r.report, 'run').ms), relMseAgainstTgp: relMse(r.pixels, tgpLong, 4), relMseAgainstOurs: relMse(r.pixels, oursLong, 4), sceneMs: num(r.report.sceneMs), extractMs: num(r.report.extractMs) };
    }
    out.error = error;

    // The same bits on a scene with textures and cutouts
    const small = { ...common, renderer: 'ours', w: 320, h: 180, spp: 16 };
    const first = await run(browser, small);
    const variants: Record<string, Config> = {
      'a second run': small,
      'in a worker': { ...small, where: 'ours-worker' },
      'cut up differently': { ...small, schedule: { poolPaths: 20000, slicePaths: 4096 } },
      'stopped and gone on': { ...small, mode: 'resume', stopAfter: 9, schedule: { poolPaths: 30000 } }
    };
    const bits: Record<string, unknown> = {};
    for (const [name, cfg] of Object.entries(variants)) {
      const other = await run(browser, cfg);
      bits[name] = other.ok ? sameBits(first.pixels, other.pixels) : `failed: ${other.error}`;
    }
    out.sameBits = bits;
    out.counters = { dropped: num(field(first.report, 'run').dropped), cutoff: num(field(first.report, 'run').cutoff) };
    return out;
  },

  /**
   * Time × relMSE on both scenes, for TGP and for ours in its variants: the number an experiment has to lower.
   * Cornell box: 256×256, 32 bounces, 1,024 samples, against Mitsuba. Sponza: 1280×720, 8 bounces, 64 samples, ours
   * against TGP's 1,024 samples and TGP against ours (out/ref, rendered when missing). Times are medians of 3.
   */
  async efficiency(browser) {
    const scenes: Record<string, Config> = {
      cornell: { scene: 'cornell', w: 256, h: 256, bounces: 32, spp: 1024, checkEvery: 16, where: 'page', timeoutMs: 400000 },
      sponza: { scene: 'sponza_base', w: 1280, h: 720, bounces: 8, spp: 64, checkEvery: 8, warmSpp: 2, bvhWorker: true, where: 'page', timeoutMs: 400000 }
    };
    const ours = { renderer: 'ours', rrStart: 2 };
    const variants: Record<string, Config> = {
      TGP: { renderer: 'tgp' },
      ours,
      'ours, independent random numbers': { ...ours, sampler: 'independent' },
      'ours, no roulette': { renderer: 'ours', rrStart: 64 },
      'ours, each object an instance': { ...ours, instances: true }
    };
    mkdirSync(join(OUT, 'ref'), { recursive: true });
    const long = async (name: string, cfg: Config): Promise<Float32Array> => {
      const path = join(OUT, 'ref', `sponza_base_${name}_1024.f32`);
      if (existsSync(path)) return readFloats(path);
      const r = await run(browser, { ...scenes.sponza, ...cfg, spp: 1024, checkEvery: 16 });
      if (!r.pixels) throw new Error(`${name}: ${r.error}`);
      writeFileSync(path, new Uint8Array(r.pixels.buffer));
      return r.pixels;
    };
    const tgpLong = await long('tgp', { renderer: 'tgp' });
    const oursLong = await long('ours', ours);
    const mitsuba = reference('cornell');
    if (!mitsuba) return 'no Mitsuba reference';
    const out: Record<string, unknown> = {};
    for (const [sceneName, scene] of Object.entries(scenes)) {
      const rows: Record<string, unknown> = {};
      for (const [name, variant] of Object.entries(variants)) {
        const times: number[] = [];
        let error = NaN;
        for (let i = 0; i < 3; i++) {
          const r = await run(browser, { ...scene, ...variant, readback: i === 0 });
          if (!r.ok) throw new Error(`${name}: ${r.error}`);
          times.push(num(field(r.report, 'run').ms));
          if (r.pixels) error = sceneName === 'cornell' ? relMse(r.pixels, mitsuba) : relMse(r.pixels, name === 'TGP' ? oursLong : tgpLong, 4);
        }
        const ms = median(times);
        rows[name] = { ms: Math.round(ms), relMse: error, product: (ms / 1000) * error * 1000 };
      }
      out[sceneName] = rows;
    }
    return out;
  },

  /**
   * Time × relMSE on the held-out scenes (trial/src/held-out.js), which are reported and never used to choose a
   * change
   */
  async heldOut(browser) {
    const scenes: Record<string, Config> = {
      'dark rooms': { scene: 'held_dark', bounces: 16 },
      'metal balls': { scene: 'held_metal', bounces: 8 },
      field: { scene: 'held_field', bounces: 8 }
    };
    const variants: Record<string, Config> = {
      TGP: { renderer: 'tgp' },
      ours: OURS,
      'ours, independent random numbers': { ...OURS, sampler: 'independent' },
      'ours, no roulette': { renderer: 'ours', rrStart: 64 },
      'ours, each object an instance': { ...OURS, instances: true }
    };
    return againstOwnLong(browser, scenes, variants);
  },

  /**
   * What stage 3b's materials cost and give, on scenes that use them, measured as the held-out scenes are: shiny
   * balls (the dielectric's layer, from smooth to rough) and Sponza with the materials its file has (normal,
   * roughness and metalness textures)
   */
  async materials(browser) {
    return againstOwnLong(browser, { 'shiny balls': { scene: 'shiny_balls', bounces: 8 }, 'glass balls': { scene: 'glass_balls', bounces: 16 }, 'layer balls': { scene: 'layer_balls', bounces: 8 }, 'coat balls': { scene: 'coat_balls', bounces: 8 }, 'sheen balls': { scene: 'sheen_balls', bounces: 8 }, 'blend panes': { scene: 'blend_panes', bounces: 8 }, 'film balls': { scene: 'film_balls', bounces: 8 }, 'board panels': { scene: 'board_panels', bounces: 8 }, 'brushed balls': { scene: 'brushed_balls', bounces: 8 }, 'Sponza with its maps': { scene: 'sponza_maps', bounces: 8 } }, { TGP: { renderer: 'tgp' }, ours: OURS });
  },

  /**
   * Stage 3b's lights, measured as the materials are: balls of every kind under a picture of the sky with a small
   * sun, under a point light, a spot light and a directional light, and a room of one-sided walls lit by a
   * rectangular light and a panel that emits both ways
   */
  async lights(browser) {
    return againstOwnLong(browser, { 'sky balls': { scene: 'sky_balls', bounces: 8 }, 'lamp balls': { scene: 'lamp_balls', bounces: 8 }, 'open room': { scene: 'open_room', bounces: 8 } }, { TGP: { renderer: 'tgp' }, ours: OURS });
  },

  /**
   * Khronos' glTF-Sample-Assets (assets.ts fetches them): each model through three.js's loader and extract.ts, drawn
   * as it stands in the file under a white sky. What is refused and why; the pictures as out/khronos/<model>.png and,
   * thirty to a sheet, out/khronos/sheet<n>.png. --scenes=Box,Duck for some. --tgp: three-gpu-pathtracer draws each
   * too (sheets pair<n>.png: ours on the left of each pair, the furthest apart first), and how far ours is from it: the ratio of the means, and relMSE.
   */
  async khronos(browser) {
    const index: unknown = JSON.parse(readFileSync(join(TRIAL, 'public/khronos/model-index.json'), 'utf8'));
    const [w, h] = [320, 240];
    const dir = join(OUT, 'khronos');
    mkdirSync(dir, { recursive: true });
    const out: Record<string, unknown> = {};
    const refused: Record<string, string> = {};
    const drawn: { name: string; pixels: Float32Array }[] = [];
    // Ours beside theirs, the furthest apart first
    const pairs: { far: number; ours: { name: string; pixels: Float32Array }; theirs: { name: string; pixels: Float32Array } }[] = [];
    const tgp = process.argv.includes('--tgp');
    for (const model of listed(index)) {
      if (wantedScenes && !wantedScenes.includes(model.name)) continue;
      const { variant, file } = chosen(model);
      const shared = { scene: `khronos:${model.name}`, file: `${model.name}/${variant}/${file}`, w, h, bounces: 8, where: 'page', timeoutMs: 120000 };
      const r = await run(browser, { ...OURS, ...shared, spp: tgp ? 128 : 32 });
      if (!r.ok || !r.pixels) {
        refused[model.name] = (r.error ?? 'no picture').slice(0, 200);
        continue;
      }
      const entry: Record<string, unknown> = { triangles: r.report.tris, ms: Math.round(num(field(r.report, 'run').ms)), ...(r.logs.length ? { logs: r.logs.slice(0, 3) } : {}) };
      out[model.name] = entry;
      if (tgp) {
        const t = await run(browser, { renderer: 'tgp', ...shared, spp: 128 });
        if (t.ok && t.pixels) {
          const far = relMse(r.pixels, t.pixels, 4);
          pairs.push({ far, ours: { name: model.name, pixels: r.pixels }, theirs: { name: `${model.name} (three-gpu-pathtracer) ${far.toFixed(3)}`, pixels: t.pixels } });
          entry.mean = +(means(r.pixels, 4).whole / means(t.pixels, 4).whole).toFixed(3);
          entry.relMse = +far.toFixed(4);
        } else entry.tgp = (t.error ?? 'no picture').slice(0, 120);
      }
      writeFileSync(join(dir, `${model.name}.png`), png(r.pixels, w, h));
      drawn.push({ name: model.name, pixels: r.pixels });
    }
    sheets(drawn, w, h, dir, 'sheet');
    sheets(pairs.sort((a, b) => b.far - a.far).flatMap((pair) => [pair.ours, pair.theirs]), w, h, dir, 'pair');
    return { drawn: drawn.length, refused, models: out };
  },

  /**
   * Khronos' models against Blender's Cycles: ours draws each as khronos does, Cycles draws the same file
   * (cycles.py, through Blender's glTF importer) with the same camera, sky, size and bounces. 320×240, two seeds of
   * --samples=N (256) each for both, compared in blocks of 16×16 as `cycles` does; the models are sorted by the part
   * of the blocks' difference that noise does not explain. Cycles' renders are kept in out/cycles/khronos by a hash
   * of the file and the settings. out/khronos-cycles: <model>.png (ours left, Cycles right, each the mean of its two;
   * the two as <model>_ours.f32 and <model>_cycles.f32) and sheets pair<n>.png, the furthest apart first.
   * --scenes=Duck,Box for some; --ours={"caustics":false} for other settings of ours; --sun=A the angle a
   * directional light's disc spans in both (the sun's by default).
   */
  async khronosCycles(browser) {
    const index: unknown = JSON.parse(readFileSync(join(TRIAL, 'public/khronos/model-index.json'), 'utf8'));
    const samples = Number(process.argv.find((a) => a.startsWith('--samples='))?.slice(10) ?? 256);
    const oursToo = record(JSON.parse(process.argv.find((a) => a.startsWith('--ours='))?.slice(7) ?? '{}'));
    const sunAngle = wantedSun ?? SUN_ANGLE;
    const [w, h, block, bounces] = [320, 240, 16, 8];
    const { path: blenderPath, version } = blender();
    const kept = join(OUT, 'cycles', 'khronos');
    const dir = join(OUT, 'khronos-cycles');
    mkdirSync(kept, { recursive: true });
    mkdirSync(dir, { recursive: true });
    const script = readFileSync(join(import.meta.dirname, 'cycles.py'));
    const models: Record<string, Record<string, unknown>> = {};
    const failed: Record<string, string> = {};
    const pairs: { far: number; ours: { name: string; pixels: Float32Array }; theirs: { name: string; pixels: Float32Array } }[] = [];
    for (const model of listed(index)) {
      if (wantedScenes && !wantedScenes.includes(model.name)) continue;
      const { variant, file } = chosen(model);
      const shared = { scene: `khronos:${model.name}`, file: `${model.name}/${variant}/${file}`, w, h, where: 'page' };
      // The camera and the sky, as the page makes them for the model
      const framed = await run(browser, { renderer: 'gltf', ...shared });
      const sky = framed.arrays.sky;
      if (!framed.ok || !sky) {
        failed[model.name] = `ours: ${(framed.error ?? 'no sky').slice(0, 200)}`;
        continue;
      }
      const skyPath = join(kept, `sky_${createHash('sha256').update(Buffer.from(sky.buffer)).digest('hex').slice(0, 12)}.f32`);
      if (!existsSync(skyPath)) writeFileSync(skyPath, new Uint8Array(sky.buffer));
      const src = join(TRIAL, 'public/khronos', shared.file);
      // Cycles counts bounces after the first surface, ours counts surfaces
      // Scatterings inside solids do not count against our bounces: Cycles may take as many as ours takes in a row
      const scatters = readFileSync(src).includes('KHR_materials_scatter');
      const job = { src, width: w, height: h, samples, bounces: bounces - 1, camera: framed.report.camera, sky: { ...record(framed.report.sky), path: skyPath }, ...(scatters ? { volumeBounces: MEDIUM_EVENTS } : {}), ...(sunAngle > 0 ? { sunAngle } : {}) };
      const hash = createHash('sha256').update(readFileSync(src)).update(script).update(JSON.stringify(job)).digest('hex').slice(0, 12);
      // Cycles in the background while ours renders
      const seconds: number[] = [];
      const cycles = (async (): Promise<Float32Array[]> => {
        const out: Float32Array[] = [];
        for (const seed of [1, 2]) {
          const path = join(kept, `${model.name}_${hash}_s${seed}.f32`);
          if (!existsSync(path)) {
            const jobFile = join(kept, `${model.name}_${hash}_s${seed}.json`);
            writeFileSync(jobFile, JSON.stringify({ ...job, out: path, seed }));
            const t = Date.now();
            await execFileAsync(blenderPath, ['-b', '--factory-startup', '--python-exit-code', '1', '-P', join(import.meta.dirname, 'cycles.py'), '--', jobFile], { timeout: 1200000, maxBuffer: 1 << 26 });
            seconds.push(Math.round((Date.now() - t) / 1000));
          }
          out.push(readFloats(path));
        }
        return out;
      })().catch((e: unknown) => `cycles: ${(String(e).match(/^\w+Error: .*/m)?.[0] ?? String(e)).slice(0, 300)}`);
      const ours: Float32Array[] = [];
      let error = '';
      for (const seed of [1, 2]) {
        const r = await run(browser, { ...OURS, ...shared, bounces, spp: samples, seed, timeoutMs: 600000, sunAngle, ...oursToo });
        if (r.pixels) ours.push(r.pixels);
        else error = `ours: ${(r.error ?? 'no picture').slice(0, 200)}`;
      }
      const theirs = await cycles;
      if (error || typeof theirs === 'string') {
        failed[model.name] = error || String(theirs);
        continue;
      }
      const entry = { ...againstCycles(ours, theirs, w, h, block), ...(seconds.length ? { cyclesSeconds: seconds } : {}) };
      models[model.name] = entry;
      console.log(model.name, JSON.stringify(entry));
      const far = entry.blocksBeyondNoisePercent;
      const pair = { far, ours: { name: model.name, pixels: average(ours) }, theirs: { name: `${model.name} (Cycles) ${far.toFixed(1)}%`, pixels: average(theirs) } };
      pairs.push(pair);
      const both = new Float32Array(2 * w * h * 4);
      for (let y = 0; y < h; y++) {
        both.set(pair.ours.pixels.subarray(y * w * 4, (y + 1) * w * 4), y * 2 * w * 4);
        both.set(pair.theirs.pixels.subarray(y * w * 4, (y + 1) * w * 4), (y * 2 + 1) * w * 4);
      }
      writeFileSync(join(dir, `${model.name}.png`), png(both, 2 * w, h));
      writeFileSync(join(dir, `${model.name}_ours.f32`), new Uint8Array(pair.ours.pixels.buffer));
      writeFileSync(join(dir, `${model.name}_cycles.f32`), new Uint8Array(pair.theirs.pixels.buffer));
    }
    pairs.sort((a, b) => b.far - a.far);
    sheets(pairs.flatMap((pair) => [pair.ours, pair.theirs]), w, h, dir, 'pair');
    const sorted = Object.fromEntries(Object.entries(models).sort(([, a], [, b]) => num(b.blocksBeyondNoisePercent) - num(a.blocksBeyondNoisePercent)));
    return { blender: version, samples, failed, models: sorted };
  },

  /**
   * The cache of light (RenderOptions.cache): time and relMSE without it, with it and where the render chooses,
   * against a long render without it; and how far a long render with it is from that one (what the cache changes in
   * the converged image: the image's mean, relMSE, and the means of blocks of 16 × 16 pixels) beside how far two long
   * renders without it are apart (noise alone). firstMs: a new page's first two samples, the kernels' compiling with
   * them. --counts=16,64 for other sample counts.
   */
  async cache(browser) {
    const shared = { ...OURS, w: 1280, h: 720, warmSpp: 2, bvhWorker: true, where: 'page', timeoutMs: 900000 };
    const scenes: Record<string, Config> = {
      'Sponza with its maps': { scene: 'sponza_maps', bounces: 13 },
      'Sponza, plain surfaces': { scene: 'sponza', bounces: 13 },
      'dark rooms': { scene: 'held_dark', bounces: 16 },
      'open room': { scene: 'open_room', bounces: 8 },
      'glass balls': { scene: 'glass_balls', bounces: 17 },
      'caustics: a small lamp': { scene: 'caustic_small', bounces: 13 },
      'caustics: the sun': { scene: 'caustic_sun', bounces: 13 },
      'lamp balls': { scene: 'lamp_balls', bounces: 13 },
      'sky balls': { scene: 'sky_balls', bounces: 13 },
      'shiny balls': { scene: 'shiny_balls', bounces: 13 },
      'coat balls': { scene: 'coat_balls', bounces: 13 },
      'panes that are partly there': { scene: 'blend_panes', bounces: 13 },
      'textured panels': { scene: 'board_panels', bounces: 13 },
      'caustics: water over the floor': { scene: 'caustic_water', bounces: 13 },
      'field of instances': { scene: 'held_field', bounces: 13 }
    };
    const longSamples = 4096;
    const mean = (image: Float32Array): number => image.reduce((a, x, i) => (i % 4 === 3 ? a : a + x), 0) / ((image.length / 4) * 3);
    // The means of blocks of 16 × 16 pixels: how far one image's are from the other's, as shares of the other's (a
    // block darker than a twentieth of the image's mean is held against that): the rms over the blocks, and the largest
    const blocksApart = (image: Float32Array, other: Float32Array): { rmsPercent: number; largestPercent: number } => {
      const [w, h, block] = [num(shared.w), num(shared.h), 16];
      const least = 0.05 * mean(other);
      let squares = 0;
      let largest = 0;
      let count = 0;
      for (let by = 0; by + block <= h; by += block) {
        for (let bx = 0; bx + block <= w; bx += block) {
          let [a, b] = [0, 0];
          for (let y = by; y < by + block; y++) {
            for (let x = bx; x < bx + block; x++) {
              for (let c = 0; c < 3; c++) {
                a += at(image, (y * w + x) * 4 + c);
                b += at(other, (y * w + x) * 4 + c);
              }
            }
          }
          const apart = (a - b) / Math.max(b, least * block * block * 3);
          squares += apart * apart;
          largest = Math.max(largest, Math.abs(apart));
          count++;
        }
      }
      return { rmsPercent: Math.sqrt(squares / count) * 100, largestPercent: largest * 100 };
    };
    mkdirSync(join(OUT, 'ref'), { recursive: true });
    const out: Record<string, unknown> = {};
    for (const [sceneName, scene] of Object.entries(scenes)) {
      const id = String(scene.scene);
      if (wantedScenes && !wantedScenes.includes(id)) continue;
      const long = async (name: string, cfg: Config, keep: boolean): Promise<Float32Array> => {
        const path = join(OUT, 'ref', `${id}_${name}_${longSamples}.f32`);
        if (keep && existsSync(path)) return readFloats(path);
        const r = await run(browser, { ...shared, ...scene, ...cfg, spp: longSamples });
        if (!r.pixels) throw new Error(`${name}: ${r.error}`);
        if (keep) writeFileSync(path, new Uint8Array(r.pixels.buffer));
        return r.pixels;
      };
      const exact = await long('exact_seed2', { seed: 2 }, true);
      const again = await long('exact_seed3', { seed: 3 }, true);
      const cached = await long('cache_seed4', { seed: 4, cache: true }, false);
      const rows: Record<string, unknown> = {
        'two long renders without it': { samples: longSamples, relMse: relMse(again, exact, 4), meanDiffPercent: (mean(again) / mean(exact) - 1) * 100, blocks: blocksApart(again, exact) },
        'a long render with it against one without': { samples: longSamples, relMse: relMse(cached, exact, 4), meanDiffPercent: (mean(cached) / mean(exact) - 1) * 100, blocks: blocksApart(cached, exact) }
      };
      for (const samples of wantedCounts ?? [16, 64, 256]) {
        for (const [name, cache] of Object.entries({ without: false, with: true, 'chosen by the render': 'auto' })) {
          const times: number[] = [];
          const firsts: number[] = [];
          let image: Float32Array | null = null;
          let sameBits = true;
          let lastReport: Record<string, unknown> = {};
          for (let i = 0; i < 2; i++) {
            const r = await run(browser, { ...shared, ...scene, cache, spp: samples });
            if (!r.pixels) throw new Error(`${name}: ${r.error}`);
            times.push(num(field(r.report, 'run').ms));
            firsts.push(num(r.report.warmMs));
            lastReport = r.report;
            const first = image;
            if (first) sameBits = r.pixels.every((x, at) => Object.is(x, first[at]));
            image ??= r.pixels;
          }
          if (!image) throw new Error(`${name}: no pixels`);
          const ms = Math.min(...times);
          const error = relMse(image, exact, 4);
          rows[`${samples} samples, ${name}`] = { ms: Math.round(ms), relMse: error, product: (ms / 1000) * error * 1000, meanOverLong: mean(image) / mean(exact), sameBits, firstMs: Math.round(Math.min(...firsts)), peakMiB: Math.round(num(field(lastReport, 'mem').peak) / 2 ** 20), ...(cache === 'auto' ? { choice: field(lastReport, 'run').cache } : {}) };
        }
      }
      out[sceneName] = rows;
    }
    return out;
  },

  /** How the way the work is cut up changes the time (never the image): the renderer's defaults come from this */
  async schedule(browser) {
    const out: Record<string, number> = {};
    const base = { renderer: 'ours', scene: 'cornell', w: 1280, h: 720, bounces: 8, spp: 128, where: 'page', readback: false, warmSpp: 4, timeoutMs: 300000 };
    const cuts: Record<string, object> = {
      'the default: a pool of 524,288 paths, time budget 30 ms': {},
      'a pool of 65,536 paths': { poolPaths: 65536 },
      'a pool of 131,072 paths': { poolPaths: 131072 },
      'a pool of 262,144 paths': { poolPaths: 262144 },
      'a path for every pixel': { poolPaths: 1 << 20 },
      'the default pool, slices of 65,536 paths': { slicePaths: 65536 }
    };
    for (const [name, schedule] of Object.entries(cuts)) {
      const times: number[] = [];
      for (let i = 0; i < 3; i++) {
        const r = await run(browser, { ...base, schedule });
        times.push(r.ok ? num(field(r.report, 'run').ms) / 128 : NaN);
      }
      out[name] = median(times);
    }
    return out;
  },

  /**
   * Denoising (the guides of our renderer, then oidn-webgpu on the same device, with OIDN's small weights; the
   * larger ones at 16 samples beside them): a render of N samples, denoised,
   * against the long render (out/ref, 1,024 samples of another seed, so the error has a floor of its own noise:
   * the row 'floor' is a 1,024-sample render of a third seed against it, halved). For each N: the error before and
   * after, the mean brightness after over before, the fine detail kept (below), and the times. Then the same bits
   * twice. The images of out/show/denoise are written from here.
   */
  async denoise(browser) {
    const shared = { ...OURS, w: 1280, h: 720, warmSpp: 2, bvhWorker: true, where: 'page', timeoutMs: 900000 };
    const scenes: Record<string, Config> = {
      'Sponza with its maps': { scene: 'sponza_maps', bounces: 8 },
      'sky balls': { scene: 'sky_balls', bounces: 8 },
      'lamp balls': { scene: 'lamp_balls', bounces: 8 },
      'glass balls': { scene: 'glass_balls', bounces: 16 },
      'open room': { scene: 'open_room', bounces: 8 }
    };
    const counts = wantedCounts ?? [1, 4, 16, 64, 256];
    const mean = (image: Float32Array): number => image.reduce((a, x, i) => (i % 4 === 3 ? a : a + x), 0) / ((image.length / 4) * 3);
    const show = join(OUT, 'show', 'denoise');
    mkdirSync(show, { recursive: true });
    const out: Record<string, unknown> = {};
    for (const [sceneName, scene] of Object.entries(scenes)) {
      const path = join(OUT, 'ref', `${String(scene.scene)}_ours_seed2_${HELD_OUT_LONG}.f32`);
      if (!existsSync(path)) throw new Error(`No long render ${path}: run the materials and lights sections first`);
      const long = readFloats(path);
      const rows: Record<string, unknown> = {};
      const third = await run(browser, { ...shared, ...scene, spp: HELD_OUT_LONG, seed: 3, checkEvery: 16 });
      rows.floor = third.pixels ? relMse(third.pixels, long, 4) / 2 : third.error;
      for (const weights of ['rt_hdr_alb_nrm_small', 'rt_hdr_alb_nrm']) {
        for (const spp of counts) {
          if (weights !== 'rt_hdr_alb_nrm_small' && spp !== 16) continue;
          const r = await run(browser, { ...shared, ...scene, spp, denoise: { guideSpp: 16, weights, times: 3 } });
          const denoised = r.arrays.denoised;
          if (!r.pixels || !denoised) throw new Error(`${sceneName} ${spp}: ${r.error ?? 'no denoised image'}`);
          const times = Array.isArray(r.report.denoiseMs) ? r.report.denoiseMs.map(num) : [];
          rows[`${spp} samples${weights === 'rt_hdr_alb_nrm_small' ? '' : ', the larger weights'}`] = {
            renderMs: Math.round(num(field(r.report, 'run').ms)),
            guidesMs: Math.round(num(r.report.guidesAgainMs)),
            denoiseMs: Math.round(median(times.slice(1))),
            denoiseFirstMs: Math.round(times[0] ?? NaN),
            relMse: relMse(r.pixels, long, 4),
            relMseDenoised: relMse(denoised, long, 4),
            meanAfterOverBefore: mean(denoised) / mean(r.pixels),
            meanAfterOverLong: mean(denoised) / mean(long),
            detailKept: detailKept(denoised, long, 1280, 720),
            detailBefore: detailKept(r.pixels, long, 1280, 720),
            sameBits: r.report.guidesSame === true && r.report.denoiseSame === true,
            dropped: num(field(r.report, 'run').dropped)
          };
          if (weights === 'rt_hdr_alb_nrm_small' && [4, 16, 64].includes(spp)) {
            const name = `${String(scene.scene)}_${spp}`;
            writeFileSync(join(show, `${name}.f32`), new Uint8Array(r.pixels.buffer));
            writeFileSync(join(show, `${name}_denoised.f32`), new Uint8Array(denoised.buffer));
            if (spp === 16) for (const guide of ['albedo', 'normal'] as const) if (r.arrays[guide]) writeFileSync(join(show, `${String(scene.scene)}_${guide}.f32`), new Uint8Array(r.arrays[guide].buffer));
          }
        }
      }
      out[sceneName] = rows;
    }
    return out;
  },

  /**
   * Caustics: the light's kernel (gpu/wgsl/light.ts) on and off, on scenes made for it (a glass ball and a metal
   * ring under a small lamp, a large one, a point light; the same with a mirror on the wall; a rippled water surface;
   * cut glass in the sun) and on the lamp, sky and glass balls. For each count of samples: the time, the error
   * against the scene's long reference (truthOf; what it is, and its own error from noise) on the whole image and,
   * where the camera is the ball-and-ring one, on the floor seen directly around the caustics; the mean over the long
   * reference's; the error after denoising. Then the same bits twice, the
   * mirror check of the sun, and three-gpu-pathtracer at 64 samples. The images of out/show/caustics are from here.
   */
  async caustics(browser) {
    const shared = { ...OURS, w: 1280, h: 720, warmSpp: 2, bvhWorker: true, where: 'page', timeoutMs: 900000 };
    const own = { bounces: 12 };
    const scenes: Record<string, Config & { floor?: boolean; tgp?: boolean }> = {
      'a small lamp': { scene: 'caustic_small', ...own, floor: true, tgp: true },
      'a large lamp': { scene: 'caustic_large', ...own, floor: true },
      'a point light': { scene: 'caustic_point', ...own, floor: true },
      'a mirror on the wall': { scene: 'caustic_mirror', ...own, floor: true },
      'water over the floor': { scene: 'caustic_water', ...own },
      'cut glass in the sun': { scene: 'caustic_sun', ...own, tgp: true },
      'lamp balls': { scene: 'lamp_balls', bounces: 8 },
      'glass balls': { scene: 'glass_balls', bounces: 16 },
      'sky balls': { scene: 'sky_balls', bounces: 8 }
    };
    const counts = wantedCounts ?? [4, 16, 64, 256];
    // The floor seen directly, around the ball's and the ring's caustics (1280 × 720, the ball-and-ring camera)
    const rects = [
      [200, 392, 348, 500],
      [348, 448, 372, 500],
      [950, 440, 1040, 560],
      [700, 545, 1040, 580]
    ];
    const onFloor = (image: Float32Array, long: Float32Array): { relMse: number; meanOverLong: number } => {
      let error = 0;
      let count = 0;
      let sum = 0;
      let sumLong = 0;
      for (const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] of rects) {
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            for (let c = 0; c < 3; c++) {
              const a = image[(y * 1280 + x) * 4 + c] ?? 0;
              const b = long[(y * 1280 + x) * 4 + c] ?? 0;
              error += (a - b) ** 2 / (b * b + 1e-2);
              sum += a;
              sumLong += b;
              count++;
            }
          }
        }
      }
      return { relMse: error / count, meanOverLong: sum / sumLong };
    };
    const mean = (image: Float32Array): number => image.reduce((a, x, i) => (i % 4 === 3 ? a : a + x), 0) / ((image.length / 4) * 3);
    const show = join(OUT, 'show', 'caustics');
    mkdirSync(show, { recursive: true });
    const out: Record<string, unknown> = {};
    for (const [sceneName, { floor, tgp, ...scene }] of Object.entries(scenes)) {
      const name = String(scene.scene);
      const { truth: long, half, kind } = await truthOf(browser, name, scene);
      writeFileSync(join(show, `${name}_long.f32`), new Uint8Array(long.buffer));
      // The reference's own error from noise, which every error below has in it
      const rows: Record<string, unknown> = { truth: kind, floor: relMse(half, long, 4) };
      for (const spp of counts) {
        for (const [way, caustics] of [
          ['off', false],
          ['on', undefined]
        ] as const) {
          const r = await run(browser, { ...shared, ...scene, spp, ...(caustics === false ? { caustics } : {}), denoise: { guideSpp: 16, weights: 'rt_hdr_alb_nrm_small', times: 1 } });
          const denoised = r.arrays.denoised;
          if (!r.pixels || !denoised) throw new Error(`${sceneName} ${spp}: ${r.error ?? 'no denoised image'}`);
          rows[`${spp} samples, ${way}`] = {
            renderMs: Math.round(num(field(r.report, 'run').ms)),
            relMse: relMse(r.pixels, long, 4),
            relMseDenoised: relMse(denoised, long, 4),
            meanOverLong: mean(r.pixels) / mean(long),
            ...(floor ? { floor: onFloor(r.pixels, long), floorDenoised: onFloor(denoised, long) } : {}),
            peakMiB: num(field(r.report, 'mem').peak) / 2 ** 20,
            dropped: num(field(r.report, 'run').dropped),
            cutoff: num(field(r.report, 'run').cutoff)
          };
          if ([16, 64].includes(spp)) {
            writeFileSync(join(show, `${name}_${spp}_${way}.f32`), new Uint8Array(r.pixels.buffer));
            writeFileSync(join(show, `${name}_${spp}_${way}_denoised.f32`), new Uint8Array(denoised.buffer));
          }
        }
      }
      const once = await run(browser, { ...shared, ...scene, spp: 16 });
      // Again cut up differently: a smaller pool of paths, and four samples at a time
      const again = await run(browser, { ...shared, ...scene, spp: 16, steps: 4, schedule: { poolPaths: 300000 } });
      const off = await run(browser, { ...shared, ...scene, spp: 16, caustics: false });
      rows.sameBitsTwice = sameBits(once.pixels, again.pixels);
      // Whether the scene has anything for the light's kernel: without it on and off are one shader
      rows.kernelWorks = !sameBits(once.pixels, off.pixels);
      if (tgp) {
        const theirs = await run(browser, { ...shared, renderer: 'tgp', ...scene, spp: 64 });
        rows['three-gpu-pathtracer, 64 samples'] = theirs.pixels
          ? { renderMs: Math.round(num(field(theirs.report, 'run').ms)), relMse: relMse(theirs.pixels, long, 4), meanOverLong: mean(theirs.pixels) / mean(long), ...(floor ? { floor: onFloor(theirs.pixels, long) } : {}) }
          : theirs.error;
        if (theirs.pixels) writeFileSync(join(show, `${name}_64_tgp.f32`), new Uint8Array(theirs.pixels.buffer));
      }
      out[sceneName] = rows;
    }
    // The sun in a mirror at 45°: the patch it throws on the floor is lit as the floor beside it, once more
    const check = await run(browser, { ...OURS, w: 640, h: 360, bounces: 12, scene: 'caustic_sun_mirror', spp: 256, where: 'page' });
    if (!check.pixels) throw new Error(`the mirror check: ${check.error}`);
    const box = (x0: number, y0: number, x1: number, y1: number): number => {
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += check.pixels?.[(y * 640 + x) * 4 + 1] ?? 0;
      return sum / ((x1 - x0) * (y1 - y0));
    };
    out['the sun in a mirror: the patch over the floor beside it (2 is right)'] = box(310, 165, 370, 205) / box(150, 250, 300, 300);
    return out;
  },

  /**
   * Dispersion, step by step: Khronos' three models of it (320 × 240, as khronos draws them) and dispersion_glass
   * (640 × 360). Each at 128 samples against ours at 2,048 of the same code (the noise), the mean of r, g and b of
   * those 2,048 (kept as <name>_long.f32, to hold against another step's), and against three-gpu-pathtracer at 2,048
   * (kept in out/ref; its seed does not change its picture): the ratio of the means, and the rms over blocks of
   * 16 × 16 of the difference of red − blue, in % of the mean (the same between two seeds of ours: the noise). Kept in
   * out/show/caustics2/<step>/ (--step=name), dispersion_glass also at 1280 × 720 and 256 samples. --scenes=a,b for some.
   */
  async dispersion(browser) {
    const step = process.argv.find((a) => a.startsWith('--step='))?.slice(7) ?? 'now';
    const show = join(OUT, 'show', 'caustics2', step);
    mkdirSync(show, { recursive: true });
    const index: unknown = JSON.parse(readFileSync(join(TRIAL, 'public/khronos/model-index.json'), 'utf8'));
    const scenes: Record<string, { cfg: Config; w: number; h: number }> = {};
    for (const model of listed(index)) {
      if (!['CompareDispersion', 'DragonDispersion', 'DispersionTest'].includes(model.name)) continue;
      const { variant, file } = chosen(model);
      scenes[model.name] = { cfg: { scene: `khronos:${model.name}`, file: `${model.name}/${variant}/${file}`, bounces: 8 }, w: 320, h: 240 };
    }
    scenes.dispersion_glass = { cfg: { scene: 'dispersion_glass', bounces: 12 }, w: 640, h: 360 };
    const channelMeans = (image: Float32Array): number[] => [0, 1, 2].map((c) => image.reduce((sum, v, i) => (i % 4 === c ? sum + v : sum), 0) / (image.length / 4));
    // The rms over blocks of the difference of red − blue, in % of the mean of the second
    const redBlue = (a: Float32Array, b: Float32Array, w: number, h: number): number => {
      const block = 16;
      let sum = 0;
      let count = 0;
      for (let by = 0; by + block <= h; by += block) {
        for (let bx = 0; bx + block <= w; bx += block) {
          let d = 0;
          for (let y = by; y < by + block; y++) {
            for (let x = bx; x < bx + block; x++) {
              const p = (y * w + x) * 4;
              d += (a[p] ?? 0) - (a[p + 2] ?? 0) - ((b[p] ?? 0) - (b[p + 2] ?? 0));
            }
          }
          sum += (d / (block * block)) ** 2;
          count++;
        }
      }
      const m = channelMeans(b);
      return (100 * Math.sqrt(sum / count)) / (((m[0] ?? 0) + (m[1] ?? 0) + (m[2] ?? 0)) / 3);
    };
    const out: Record<string, unknown> = {};
    for (const [name, { cfg, w, h }] of Object.entries(scenes)) {
      if (wantedScenes && !wantedScenes.includes(name)) continue;
      const shared = { ...cfg, w, h, where: 'page' as const, timeoutMs: 900000 };
      const kept = join(OUT, 'ref', `${name}_tgp_s1_2048.f32`);
      if (!existsSync(kept)) {
        const r = await run(browser, { ...shared, renderer: 'tgp', spp: 2048, seed: 1 });
        if (!r.pixels) throw new Error(`${name} tgp: ${r.error}`);
        writeFileSync(kept, new Uint8Array(r.pixels.buffer));
      }
      const theirs = readFloats(kept);
      const long = await run(browser, { ...OURS, ...shared, spp: 2048, seed: 2, checkEvery: 16 });
      if (!long.pixels) throw new Error(`${name} long: ${long.error}`);
      const other = await run(browser, { ...OURS, ...shared, spp: 2048, seed: 3, checkEvery: 16 });
      if (!other.pixels) throw new Error(`${name} long: ${other.error}`);
      writeFileSync(join(show, `${name}_long.f32`), new Uint8Array(long.pixels.buffer));
      writeFileSync(join(show, `${name}_long.png`), png(long.pixels, w, h));
      const r = await run(browser, { ...OURS, ...shared, spp: 128, seed: 1, checkEvery: 8 });
      if (!r.pixels) throw new Error(`${name} 128: ${r.error}`);
      writeFileSync(join(show, `${name}_128.png`), png(r.pixels, w, h));
      const ours = channelMeans(long.pixels);
      const tm = channelMeans(theirs);
      out[name] = {
        msPerSample: num(field(r.report, 'run').ms) / 128,
        relMse128: relMse(r.pixels, long.pixels, 4),
        means: ours,
        overTgp: ours.map((v, c) => v / (tm[c] ?? 1)),
        redBlueAgainstTgp: redBlue(long.pixels, theirs, w, h),
        redBlueOursSeeds: redBlue(other.pixels, long.pixels, w, h)
      };
      console.log(name, JSON.stringify(out[name]));
      if (name === 'dispersion_glass') {
        const big = await run(browser, { ...OURS, ...shared, w: 1280, h: 720, spp: 256, seed: 1, checkEvery: 16 });
        if (big.pixels) writeFileSync(join(show, `${name}_256_big.png`), png(big.pixels, 1280, 720));
      }
    }
    writeFileSync(join(show, 'dispersion.json'), JSON.stringify(out, null, 1));
    return out;
  },

  /**
   * Where a render chooses whether the light's kernel stays (RenderOptions.caustics): the caustic scenes whose lamp
   * is of the size it chooses under (prepare.ts CAUSTIC_TRIED_ANGLE), 1280 × 720, at most 12 bounces. What the
   * render chooses and from what; the time of a sample with the kernel and without it; and from two seeds of each,
   * with no long reference, the error at 64 samples with the kernel and that of the eye's paths alone in the same
   * time (256 samples, scaled to it). The held-out metal balls, lit room, desk, corridor and bath are
   * reported with them, and choose nothing.
   */
  async chosen(browser) {
    const shared = { ...OURS, w: 1280, h: 720, bounces: 12, warmSpp: 2, bvhWorker: true, where: 'page', timeoutMs: 900000 };
    const scenes = ['caustic_medium', 'caustic_water_medium', 'caustic_fog_medium', 'caustic_large', 'caustic_fog_large', 'caustic_water_large', 'caustic_mirror_large', 'caustic_prism_large', 'caustic_glossy_large', 'held_metal', 'held_room', 'held_desk', 'held_hall', 'held_bath'];
    const kinds: Record<string, Config> = { kernel: { caustics: true, spp: 64 }, alone: { caustics: false, spp: 256 } };
    const out: Record<string, unknown> = {};
    for (const scene of scenes) {
      const cfg = { ...shared, scene, ...(scene === 'held_metal' ? { bounces: 8 } : {}) };
      const chosen = await run(browser, { ...cfg, spp: 16, readback: false });
      if (!chosen.ok) throw new Error(`${scene}: ${chosen.error}`);
      const images: Float32Array[] = [];
      const ms: number[] = [];
      for (const more of Object.values(kinds)) {
        for (const seed of [5, 6]) {
          const r = await run(browser, { ...cfg, ...more, seed });
          if (!r.pixels) throw new Error(`${scene}: ${r.error}`);
          images.push(r.pixels);
          ms.push(num(field(r.report, 'run').ms) / num(more.spp));
        }
      }
      const [kernel5, kernel6, alone5, alone6] = images;
      if (!kernel5 || !kernel6 || !alone5 || !alone6) throw new Error(`${scene}: no pixels`);
      // A kind's error: half the mean square two seeds of it are apart by, as relMSE counts it against the mean of all four
      const errors = [0, 0];
      for (let i = 0; i < kernel5.length; i++) {
        if (i % 4 === 3) continue;
        const weight = 1 / (((num(kernel5[i]) + num(kernel6[i]) + num(alone5[i]) + num(alone6[i])) / 4) ** 2 + 1e-2);
        errors[0] = num(errors[0]) + ((num(kernel5[i]) - num(kernel6[i])) ** 2 * weight) / 2;
        errors[1] = num(errors[1]) + ((num(alone5[i]) - num(alone6[i])) ** 2 * weight) / 2;
      }
      const count = (kernel5.length / 4) * 3;
      const msPerSample = { kernel: (num(ms[0]) + num(ms[1])) / 2, alone: (num(ms[2]) + num(ms[3])) / 2 };
      const relMse = { 'kernel, 64 samples': num(errors[0]) / count, 'alone, in the same time': ((num(errors[1]) / count) * 256 * msPerSample.alone) / (64 * msPerSample.kernel) };
      out[scene] = { choice: field(field(chosen.report, 'run'), 'caustics'), msPerSample, relMse };
    }
    return out;
  },

  /**
   * The caustics, step by step: each scene where caustics matter, and the editor's frosted glass and jade under three
   * lights, at 16, 64 and 256 samples (1280 × 720, as the section above), its time and image kept in
   * out/show/caustics2/<step>/ (--step=name; 'now' without it), and the errors against the scene's long reference
   * (truthOf; what it is, and its own error from noise): on the whole image and on the part where the caustics are.
   * --scenes=a,b for some; --counts=a,b for other counts; --caustics=x for the light's kernel's paths for each pixel
   * and sample in the renders compared, --seed=n for their seed.
   */
  async caustics2(browser) {
    const step = process.argv.find((a) => a.startsWith('--step='))?.slice(7) ?? 'now';
    const lightPaths = Number(process.argv.find((a) => a.startsWith('--caustics='))?.slice(11) ?? 0);
    const askedSeed = Number(process.argv.find((a) => a.startsWith('--seed='))?.slice(7) ?? 0);
    const shared = { ...OURS, w: 1280, h: 720, warmSpp: 2, bvhWorker: true, where: 'page', timeoutMs: 900000 };
    // The floor seen directly around the ball's and the ring's caustics, as in the section above
    const floor = [
      [200, 392, 348, 500],
      [348, 448, 372, 500],
      [950, 440, 1040, 560],
      [700, 545, 1040, 580]
    ];
    // The floor around the editor's presets, with their shadows and what they let through
    const around = [[160, 380, 1000, 540]];
    const scenes: Record<string, { cfg: Config; region?: number[][] }> = {
      caustic_small: { cfg: { scene: 'caustic_small', bounces: 12 }, region: floor },
      caustic_close: { cfg: { scene: 'caustic_close', bounces: 12 } },
      caustic_fog_large: { cfg: { scene: 'caustic_fog_large', bounces: 12 } },
      caustic_fog_small: { cfg: { scene: 'caustic_fog_small', bounces: 12 } },
      caustic_fog_point: { cfg: { scene: 'caustic_fog_point', bounces: 12 } },
      caustic_fog_sun: { cfg: { scene: 'caustic_fog_sun', bounces: 12 } },
      caustic_fog_sun_wide: { cfg: { scene: 'caustic_fog_sun', sunAngle: WIDE_SUN, bounces: 12 } },
      caustic_water_close: { cfg: { scene: 'caustic_water_close', bounces: 12 } },
      caustic_point: { cfg: { scene: 'caustic_point', bounces: 12 }, region: floor },
      caustic_large: { cfg: { scene: 'caustic_large', bounces: 12 }, region: floor },
      caustic_huge: { cfg: { scene: 'caustic_huge', bounces: 12 }, region: floor },
      caustic_mirror: { cfg: { scene: 'caustic_mirror', bounces: 12 }, region: floor },
      caustic_water: { cfg: { scene: 'caustic_water', bounces: 12 }, region: [[230, 170, 1030, 590]] },
      caustic_sun: { cfg: { scene: 'caustic_sun', bounces: 12 }, region: [[260, 400, 1100, 640]] },
      caustic_sun_wide: { cfg: { scene: 'caustic_sun', sunAngle: WIDE_SUN, bounces: 12 }, region: [[260, 400, 1100, 640]] },
      caustic_sun_mirror: { cfg: { scene: 'caustic_sun_mirror', bounces: 12 } },
      caustic_sun_mirror_wide: { cfg: { scene: 'caustic_sun_mirror', sunAngle: WIDE_SUN, bounces: 12 } },
      caustic_tiny: { cfg: { scene: 'caustic_tiny', bounces: 12 }, region: floor },
      caustic_water_point: { cfg: { scene: 'caustic_water_point', bounces: 12 }, region: [[230, 170, 1030, 590]] },
      caustic_water_tiny: { cfg: { scene: 'caustic_water_tiny', bounces: 12 }, region: [[230, 170, 1030, 590]] },
      caustic_water_sun: { cfg: { scene: 'caustic_water_sun', bounces: 12 }, region: [[230, 170, 1030, 590]] },
      caustic_water_sun_wide: { cfg: { scene: 'caustic_water_sun', sunAngle: WIDE_SUN, bounces: 12 }, region: [[230, 170, 1030, 590]] },
      caustic_water_gloss: { cfg: { scene: 'caustic_water_gloss', bounces: 12 }, region: [[230, 170, 1030, 590]] },
      caustic_water_coat: { cfg: { scene: 'caustic_water_coat', bounces: 12 }, region: [[230, 170, 1030, 590]] },
      caustic_water_metal: { cfg: { scene: 'caustic_water_metal', bounces: 12 }, region: [[230, 170, 1030, 590]] },
      caustic_glossy_point: { cfg: { scene: 'caustic_glossy_point', bounces: 12 }, region: floor },
      caustic_glossy_tiny: { cfg: { scene: 'caustic_glossy_tiny', bounces: 12 }, region: floor },
      caustic_glossy_small: { cfg: { scene: 'caustic_glossy_small', bounces: 12 }, region: floor },
      caustic_window: { cfg: { scene: 'caustic_window', bounces: 12 }, region: [[260, 20, 960, 420]] },
      caustic_window_inside: { cfg: { scene: 'caustic_window_inside', bounces: 12 }, region: [[300, 300, 1280, 640]] },
      caustic_prism_small: { cfg: { scene: 'caustic_prism_small', bounces: 12 }, region: [[300, 360, 620, 560], [660, 380, 980, 560]] },
      caustic_prism_point: { cfg: { scene: 'caustic_prism_point', bounces: 12 }, region: [[300, 360, 620, 560], [660, 380, 980, 560]] },
      caustic_prism_sun: { cfg: { scene: 'caustic_prism_sun', bounces: 12 } },
      caustic_prism_sun_wide: { cfg: { scene: 'caustic_prism_sun', sunAngle: WIDE_SUN, bounces: 12 } },
      caustic_sky: { cfg: { scene: 'caustic_sky', bounces: 12 }, region: [[270, 380, 560, 500], [650, 400, 940, 530]] },
      caustic_prism_sky: { cfg: { scene: 'caustic_prism_sky', bounces: 12 }, region: [[320, 360, 600, 540], [620, 390, 900, 480]] },
      lamp_balls: { cfg: { scene: 'lamp_balls', bounces: 8 } },
      glass_balls: { cfg: { scene: 'glass_balls', bounces: 16 }, region: [[700, 420, 1000, 600]] },
      sky_balls: { cfg: { scene: 'sky_balls', bounces: 8 }, region: [[700, 420, 1000, 600]] },
      preset_frosted_sky: { cfg: { scene: 'preset_frosted_sky', bounces: 12 }, region: around },
      preset_frosted_small: { cfg: { scene: 'preset_frosted_small', bounces: 12 }, region: around },
      preset_frosted_sun: { cfg: { scene: 'preset_frosted_sun', bounces: 12 }, region: around },
      preset_jade_sky: { cfg: { scene: 'preset_jade_sky', bounces: 12 }, region: around },
      preset_jade_small: { cfg: { scene: 'preset_jade_small', bounces: 12 }, region: around },
      preset_jade_sun: { cfg: { scene: 'preset_jade_sun', bounces: 12 }, region: around }
    };
    const inside = (region: number[][] | undefined, x: number, y: number): boolean => !region || region.some(([x0 = 0, y0 = 0, x1 = 0, y1 = 0]) => x >= x0 && x < x1 && y >= y0 && y < y1);
    // relMSE and the mean over the long render's, on the whole image and on the region
    const compare = (image: Float32Array, long: Float32Array, region: number[][] | undefined): Record<string, number> => {
      const sums = { whole: [0, 0, 0, 0], region: [0, 0, 0, 0] };
      for (let y = 0; y < 720; y++) {
        for (let x = 0; x < 1280; x++) {
          const parts = inside(region, x, y) ? [sums.whole, sums.region] : [sums.whole];
          for (let c = 0; c < 3; c++) {
            const a = image[(y * 1280 + x) * 4 + c] ?? 0;
            const b = long[(y * 1280 + x) * 4 + c] ?? 0;
            for (const s of parts) {
              s[0] = (s[0] ?? 0) + (a - b) ** 2 / (b * b + 1e-2);
              s[1] = (s[1] ?? 0) + a;
              s[2] = (s[2] ?? 0) + b;
              s[3] = (s[3] ?? 0) + 1;
            }
          }
        }
      }
      const [we = 0, wa = 0, wb = 0, wn = 1] = sums.whole;
      const [re = 0, ra = 0, rb = 0, rn = 1] = sums.region;
      return { relMse: we / wn, meanOverLong: wa / wb, regionRelMse: re / rn, regionMeanOverLong: ra / rb };
    };
    const show = join(OUT, 'show', 'caustics2', step);
    mkdirSync(show, { recursive: true });
    const out: Record<string, unknown> = {};
    for (const [name, { cfg, region }] of Object.entries(scenes)) {
      if (wantedScenes && !wantedScenes.includes(name)) continue;
      const { truth: long, half, kind } = await truthOf(browser, name, cfg);
      writeFileSync(join(show, `${name}_long.png`), png(long, 1280, 720));
      // The reference's own error from noise, which every error below has in it
      const floor = compare(half, long, region);
      const rows: Record<string, unknown> = { truth: kind, floor: { relMse: floor.relMse, regionRelMse: floor.regionRelMse } };
      for (const spp of wantedCounts ?? [16, 64, 256]) {
        const r = await run(browser, { ...shared, ...cfg, spp, ...(lightPaths ? { caustics: lightPaths } : {}), ...(askedSeed ? { seed: askedSeed } : {}) });
        if (!r.pixels) throw new Error(`${name} ${spp}: ${r.error}`);
        writeFileSync(join(show, `${name}_${spp}.f32`), new Uint8Array(r.pixels.buffer));
        writeFileSync(join(show, `${name}_${spp}.png`), png(r.pixels, 1280, 720));
        const ms = num(field(r.report, 'run').ms);
        rows[`${spp} samples`] = { msPerSample: ms / spp, peakMiB: num(field(r.report, 'mem').peak) / 2 ** 20, ...compare(r.pixels, long, region) };
      }
      out[name] = rows;
      console.log(name, JSON.stringify(rows));
    }
    writeFileSync(join(show, 'table.json'), JSON.stringify(out, null, 1));
    return out;
  },

  /**
   * Against Blender's Cycles (cycles.py; the pinned Blender at BLENDER or in ~/Applications). Each scene goes to
   * Cycles as a glTF file (three.js's exporter writes the scenes built in the page; Sponza is one already), two seeds
   * each, kept in out/cycles by a hash of the file and the settings. Ours: two seeds of the same count. 640×360, in
   * blocks of 40×40: the mean of each renderer's two, and the noise of that mean from how far its two seeds are
   * apart pixel by pixel. Reported: Cycles over ours on the whole image; over the blocks, the difference's root mean
   * square, the part of it noise does not explain, how many blocks are more than three errors and 0.5% apart, and the worst.
   * Cycles counts bounces after the first surface, ours counts surfaces: ours has one more.
   * --only=scene,scene for some; --samples=N; --ours={"surface":"mitsuba"} for other settings of ours; --sun=A the
   * angle a directional light's disc spans in both (the sun's by default).
   */
  async cycles(browser) {
    const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
    const samples = Number(process.argv.find((a) => a.startsWith('--samples='))?.slice(10) ?? 1024);
    const oursToo = record(JSON.parse(process.argv.find((a) => a.startsWith('--ours='))?.slice(7) ?? '{}'));
    const sunAngle = wantedSun ?? SUN_ANGLE;
    const [w, h, block] = [640, 360, 40];
    const { path: blenderPath, version } = blender();
    const kept = join(OUT, 'cycles');
    const show = join(OUT, 'show', 'cycles');
    mkdirSync(kept, { recursive: true });
    mkdirSync(show, { recursive: true });
    const out: Record<string, unknown> = { blender: version, samples };
    for (const [scene, bounces] of Object.entries(CYCLES_SCENES)) {
      if (only && !only.includes(scene)) continue;
      const sponza = scene.startsWith('sponza');
      const exported = await run(browser, { renderer: 'gltf', scene, w, h, file: !sponza, where: 'page' });
      if (!exported.ok) throw new Error(`${scene}: ${exported.error}`);
      const glb = sponza ? null : Buffer.from(String(exported.report.glbB64), 'base64');
      const job = { plain: sponza && scene !== 'sponza_maps' ? scene.slice(7) : undefined, width: w, height: h, samples, bounces: bounces - 1, camera: exported.report.camera, areaLights: exported.report.areaLights, world: exported.report.environment, sky: exported.arrays.sky ? { ...record(exported.report.sky) } : undefined, ...(sunAngle > 0 ? { sunAngle } : {}) };
      const hash = createHash('sha256')
        .update(glb ?? 'sponza')
        .update(readFileSync(join(import.meta.dirname, 'cycles.py')))
        .update(exported.arrays.sky ? Buffer.from(exported.arrays.sky.buffer) : '')
        .update(JSON.stringify(job))
        .digest('hex')
        .slice(0, 12);
      const theirs: Float32Array[] = [];
      const seconds: number[] = [];
      for (const seed of [1, 2]) {
        const path = join(kept, `${scene}_${hash}_s${seed}.f32`);
        if (!existsSync(path)) {
          const src = glb ? join(kept, `${scene}_${hash}.glb`) : join(TRIAL, 'public/sponza/Sponza.gltf');
          if (glb) writeFileSync(src, glb);
          const sky = join(kept, `${scene}_${hash}_sky.f32`);
          if (exported.arrays.sky) writeFileSync(sky, new Uint8Array(exported.arrays.sky.buffer));
          const jobFile = join(kept, `${scene}_${hash}_s${seed}.json`);
          writeFileSync(jobFile, JSON.stringify({ ...job, src, out: path, seed, sky: job.sky && { ...job.sky, path: sky } }));
          const t = Date.now();
          execFileSync(blenderPath, ['-b', '--factory-startup', '-P', join(import.meta.dirname, 'cycles.py'), '--', jobFile], { stdio: 'ignore', timeout: 3600000 });
          seconds.push((Date.now() - t) / 1000);
        }
        theirs.push(readFloats(path));
      }
      const ours: Float32Array[] = [];
      for (const seed of [1, 2]) {
        const r = await run(browser, { ...OURS, scene, w, h, bounces, spp: samples, seed, warmSpp: 2, where: 'page', timeoutMs: 900000, sunAngle, ...oursToo });
        if (!r.pixels) throw new Error(`${scene}: ${r.error}`);
        ours.push(r.pixels);
      }
      out[scene] = { bounces, cyclesSeconds: seconds, ...againstCycles(ours, theirs, w, h, block) };
      console.log(scene, JSON.stringify(out[scene]));
      writeFileSync(join(show, `${scene}_ours.f32`), new Uint8Array(average(ours).buffer));
      writeFileSync(join(show, `${scene}_cycles.f32`), new Uint8Array(average(theirs).buffer));
    }
    return out;
  },

  /**
   * Test scenes against Cycles that Cycles cannot be given as they are (scenes.ts CYCLES_TEST_SCENES): glass that
   * scatters inside, fog. Each goes to Cycles as a glTF file (glbOf) with the glTF extensions cycles.py reads, and the
   * fog as a box of the same numbers where prepare.ts puts it. Two seeds of
   * --samples=N (1024) for both, 320×240, blocks of 16×16. out/media/<scene>.png: ours left, Cycles right.
   */
  async media(browser) {
    const samples = Number(process.argv.find((a) => a.startsWith('--samples='))?.slice(10) ?? 1024);
    const [w, h, block] = [320, 240, 16];
    const { path: blenderPath, version } = blender();
    const kept = join(OUT, 'cycles', 'media');
    const dir = join(OUT, 'media');
    mkdirSync(kept, { recursive: true });
    mkdirSync(dir, { recursive: true });
    const out: Record<string, unknown> = { blender: version, samples };
    for (const [name, bounces] of Object.entries(CYCLES_TEST_SCENES)) {
      if (wantedScenes && !wantedScenes.includes(name)) continue;
      const { scene, camera } = testScene(name);
      const glb = glbOf(scene);
      // Scatterings inside solids do not count against our bounces: as many as ours may take in a row. The fog fills
      // the box whose corners prepare.ts writes in its words.
      const tables = prepareScene(scene).tables;
      const fogAt = new Uint32Array(tables)[18] ?? 0;
      const corners = new Float32Array(tables, fogAt * 4, fogAt > 0 ? 8 : 0);
      const fog = scene.fog && { min: [...corners.subarray(0, 3)], max: [...corners.subarray(4, 7)], density: scene.fog.density, color: scene.fog.color };
      const job = { width: w, height: h, samples, bounces: bounces - 1, camera: { pos: camera.position, target: camera.target, fov: camera.fovY }, world: scene.environment, ...(scene.materials.some((m) => m.scatterColor) ? { volumeBounces: MEDIUM_EVENTS } : {}), ...(fog ? { fog } : {}) };
      const hash = createHash('sha256').update(glb).update(readFileSync(join(import.meta.dirname, 'cycles.py'))).update(JSON.stringify(job)).digest('hex').slice(0, 12);
      const theirs: Float32Array[] = [];
      const seconds: number[] = [];
      for (const seed of [1, 2]) {
        const path = join(kept, `${name}_${hash}_s${seed}.f32`);
        if (!existsSync(path)) {
          const src = join(kept, `${name}_${hash}.glb`);
          writeFileSync(src, glb);
          const jobFile = join(kept, `${name}_${hash}_s${seed}.json`);
          writeFileSync(jobFile, JSON.stringify({ ...job, src, out: path, seed }));
          const t = Date.now();
          execFileSync(blenderPath, ['-b', '--factory-startup', '--python-exit-code', '1', '-P', join(import.meta.dirname, 'cycles.py'), '--', jobFile], { stdio: 'ignore', timeout: 3600000 });
          seconds.push(Math.round((Date.now() - t) / 1000));
        }
        theirs.push(readFloats(path));
      }
      const ours: Float32Array[] = [];
      for (const seed of [1, 2]) {
        const r = await run(browser, { ...OURS, scene: name, w, h, bounces, spp: samples, seed, where: 'page', timeoutMs: 1800000 });
        if (!r.pixels) throw new Error(`${name}: ${r.error}`);
        ours.push(r.pixels);
      }
      out[name] = { bounces, ...(seconds.length ? { cyclesSeconds: seconds } : {}), ...againstCycles(ours, theirs, w, h, block) };
      console.log(name, JSON.stringify(out[name]));
      const [mine, their] = [average(ours), average(theirs)];
      const both = new Float32Array(2 * w * h * 4);
      for (let y = 0; y < h; y++) {
        both.set(mine.subarray(y * w * 4, (y + 1) * w * 4), y * 2 * w * 4);
        both.set(their.subarray(y * w * 4, (y + 1) * w * 4), (y * 2 + 1) * w * 4);
      }
      writeFileSync(join(dir, `${name}.png`), png(both, 2 * w, h));
    }
    return out;
  },

  /** A device with only the limits and features every WebGPU device has (faked: trial/src/runner.js) */
  async limits(browser) {
    const r = await run(browser, { renderer: 'ours', scene: 'cornell', w: 1280, h: 720, bounces: 8, spp: 64, where: 'page', lowLimits: 'default', timeoutMs: 300000 });
    return r.ok ? { ok: true, msPerSample: num(field(r.report, 'run').ms) / 64, limits: r.report.limits, forced: r.report.forcedLimits } : { ok: false, error: r.error };
  }
};

/**
 * A test scene as a glTF file (binary): each instance a node with its mesh, each material with the glTF extensions
 * for what it has (transmission, volume, index of refraction, specular, emission above 1, diffuse transmission,
 * scattering). Surfaces have both sides; lights, textures and the sky are not in it.
 */
function glbOf(scene: Scene): Buffer {
  const chunks: Buffer[] = [];
  let length = 0;
  const views: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const add = (data: Float32Array | Uint32Array, type: 'VEC3' | 'SCALAR', bounds: boolean): number => {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    chunks.push(bytes);
    length += bytes.length;
    const count = type === 'VEC3' ? data.length / 3 : data.length;
    const accessor: Record<string, unknown> = { bufferView: views.length - 1, componentType: data instanceof Float32Array ? 5126 : 5125, count, type };
    if (bounds) {
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      data.forEach((v, i) => {
        lo[i % 3] = Math.min(lo[i % 3] ?? 0, v);
        hi[i % 3] = Math.max(hi[i % 3] ?? 0, v);
      });
      Object.assign(accessor, { min: lo, max: hi });
    }
    accessors.push(accessor);
    return accessors.length - 1;
  };
  const meshes = scene.instances.map((instance) => {
    const mesh = scene.meshes[instance.mesh];
    if (!mesh) throw new Error('An instance names a mesh the scene does not have');
    const attributes: Record<string, number> = { POSITION: add(mesh.positions, 'VEC3', true) };
    if (mesh.normals) attributes.NORMAL = add(mesh.normals, 'VEC3', false);
    return { primitives: [{ attributes, material: instance.material, ...(mesh.indices ? { indices: add(mesh.indices, 'SCALAR', false) } : {}) }] };
  });
  const materials = scene.materials.map((m, i) => {
    const extensions: Record<string, unknown> = {};
    const brightest = Math.max(...m.emission);
    if (brightest > 1) extensions.KHR_materials_emissive_strength = { emissiveStrength: brightest };
    if (m.specular !== undefined) extensions.KHR_materials_specular = { specularFactor: m.specular };
    if (m.ior !== undefined) extensions.KHR_materials_ior = { ior: m.ior };
    if ((m.transmission ?? 0) > 0) extensions.KHR_materials_transmission = { transmissionFactor: m.transmission };
    if ((m.transmission ?? 0) > 0 && !m.thinWalled) extensions.KHR_materials_volume = { thicknessFactor: 1, ...(m.attenuationColor ? { attenuationColor: m.attenuationColor, attenuationDistance: m.attenuationDistance } : {}) };
    if ((m.diffuseTransmission ?? 0) > 0) extensions.KHR_materials_diffuse_transmission = { diffuseTransmissionFactor: m.diffuseTransmission, diffuseTransmissionColorFactor: m.diffuseTransmissionColor ?? [1, 1, 1] };
    if (m.scatterColor) extensions.KHR_materials_scatter = { multiscatterColorFactor: m.scatterColor, scatterStrengthFactor: m.scatterStrength ?? 1, scatterAnisotropy: m.scatterAnisotropy ?? 0 };
    return {
      name: `m${i}`,
      doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: [...m.baseColor, 1], metallicFactor: m.metallic, roughnessFactor: m.roughness },
      ...(brightest > 0 ? { emissiveFactor: m.emission.map((c) => c / Math.max(brightest, 1)) } : {}),
      extensions
    };
  });
  const nodes = scene.instances.map((instance, i) => {
    const t = instance.transform;
    return { mesh: i, ...(t ? { matrix: [0, 1, 2, 3].flatMap((c) => (c < 3 ? [at(t, c), at(t, 4 + c), at(t, 8 + c), 0] : [at(t, 3), at(t, 7), at(t, 11), 1])) } : {}) };
  });
  const used = [...new Set(materials.flatMap((m) => Object.keys(m.extensions)))];
  const json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, materials, accessors, bufferViews: views, buffers: [{ byteLength: length }], extensionsUsed: used };
  const pad = (b: Buffer, fill: number): Buffer => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)]);
  const text = pad(Buffer.from(JSON.stringify(json)), 0x20);
  const binary = pad(Buffer.concat(chunks), 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + binary.length, 8);
  const head = (size: number, type: number): Buffer => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(size, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  return Buffer.concat([header, head(text.length, 0x4e4f534a), text, head(binary.length, 0x004e4942), binary]);
}

/** The pinned Blender (BLENDER or in ~/Applications), and its version line */
function blender(): { path: string; version: string } {
  const path = process.env.BLENDER ?? join(homedir(), 'Applications/Blender-5.3.0.app/Contents/MacOS/Blender');
  const version = execFileSync(path, ['--version'], { encoding: 'utf8' }).split('\n')[0] ?? '';
  if (version !== BLENDER_VERSION) throw new Error(`${path} is "${version}", not ${BLENDER_VERSION}`);
  return { path, version };
}

const average = (pair: Float32Array[]): Float32Array => (pair[0] ?? new Float32Array()).map((v, i) => (v + (pair[1]?.[i] ?? 0)) / 2);

/**
 * Two renders of ours and two of Cycles (two seeds each), w×h, in blocks of block×block pixels: for each block the
 * mean of each renderer's two, and the noise of that mean from how far its two are apart pixel by pixel. Cycles over
 * ours on the whole image; over the blocks, the difference's root mean square (each block's relative to its
 * brightness, 1% of the image's mean at least), the part of it noise does not explain, how many blocks are more than
 * three errors and 0.5% apart, and the worst.
 */
function againstCycles(ours: Float32Array[], theirs: Float32Array[], w: number, h: number, block: number) {
  // For each block: the mean of the two seeds, and the variance of that mean from the two seeds' difference
  const blocks = (pair: Float32Array[]): { mean: Float64Array; variance: Float64Array } => {
    const [a, b] = [pair[0] ?? new Float32Array(), pair[1] ?? new Float32Array()];
    const across = w / block;
    const count = block * block;
    const mean = new Float64Array(across * (h / block));
    const variance = new Float64Array(mean.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const at = Math.floor(y / block) * across + Math.floor(x / block);
        const [pa, pb] = [((a[i] ?? 0) + (a[i + 1] ?? 0) + (a[i + 2] ?? 0)) / 3, ((b[i] ?? 0) + (b[i + 1] ?? 0) + (b[i + 2] ?? 0)) / 3];
        mean[at] = (mean[at] ?? 0) + (pa + pb) / 2 / count;
        variance[at] = (variance[at] ?? 0) + (pa - pb) ** 2 / 4 / count ** 2;
      }
    }
    return { mean, variance };
  };
  const [o, c] = [blocks(ours), blocks(theirs)];
  const total = (values: Float64Array): number => values.reduce((x, y) => x + y, 0);
  // A block darker than 1% of the image's mean is held to that brightness: nearly black, it would otherwise weigh
  // the most for the least difference
  const least = Math.max((0.01 * (total(o.mean) + total(c.mean))) / 2 / o.mean.length, 1e-6);
  let [square, noise, far] = [0, 0, 0];
  let worst = { block: [0, 0], ours: 0, cycles: 0, percent: 0, errors: 0 };
  o.mean.forEach((mine, i) => {
    const [their, variance] = [c.mean[i] ?? 0, (o.variance[i] ?? 0) + (c.variance[i] ?? 0)];
    const scale = Math.max((mine + their) / 2, least);
    square += ((their - mine) / scale) ** 2;
    noise += variance / scale ** 2;
    const errors = Math.abs(their - mine) / Math.sqrt(variance + 1e-20);
    if (errors > 3 && Math.abs(their - mine) > 0.005 * scale) far++;
    if (errors > worst.errors && Math.abs(their - mine) > 0.005 * scale) worst = { block: [i % (w / block), Math.floor(i / (w / block))], ours: mine, cycles: their, percent: (their / mine - 1) * 100, errors };
  });
  const count = o.mean.length;
  return {
    cyclesOverOurs: total(c.mean) / total(o.mean),
    wholeError: Math.sqrt(total(o.variance) + total(c.variance)) / total(o.mean),
    blocksRmsPercent: 100 * Math.sqrt(square / count),
    blocksNoisePercent: 100 * Math.sqrt(noise / count),
    blocksBeyondNoisePercent: 100 * Math.sqrt(Math.max(0, square - noise) / count),
    blocksOverThreeErrors: far,
    blocks: count,
    worst
  };
}

/** Pictures of w×h, six across and five down to a sheet: <dir>/<name><n>.png, and in <name><n>.txt where each is */
function sheets(pictures: { name: string; pixels: Float32Array }[], w: number, h: number, dir: string, name: string): void {
  const [across, down] = [6, 5];
  for (let sheet = 0; sheet * across * down < pictures.length; sheet++) {
    const some = pictures.slice(sheet * across * down, (sheet + 1) * across * down);
    const whole = new Float32Array(across * w * down * h * 4);
    some.forEach(({ pixels }, i) => {
      const [left, top] = [(i % across) * w, Math.floor(i / across) * h];
      for (let y = 0; y < h; y++) whole.set(pixels.subarray(y * w * 4, (y + 1) * w * 4), ((top + y) * across * w + left) * 4);
    });
    writeFileSync(join(dir, `${name}${sheet}.png`), png(whole, across * w, down * h));
    writeFileSync(join(dir, `${name}${sheet}.txt`), some.map(({ name: model }, i) => `${Math.floor(i / across)},${i % across} ${model}`).join('\n'));
  }
}

/**
 * How much of the long render's fine detail an image keeps: both brightnesses less their own 5×5 means (what is left
 * is edges and texture), and the image's part that goes with the long render's, over the long render's own. 1: all
 * of it; less: blurred away. Noise of the image's own does not go with the long render's, so it does not count.
 */
function detailKept(image: Float32Array, long: Float32Array, width: number, height: number): number {
  const fine = (a: Float32Array): Float32Array => {
    const lum = new Float32Array(width * height);
    for (let p = 0; p < lum.length; p++) lum[p] = Math.log(1e-2 + 0.2126 * (a[p * 4] ?? 0) + 0.7152 * (a[p * 4 + 1] ?? 0) + 0.0722 * (a[p * 4 + 2] ?? 0));
    const out = new Float32Array(width * height);
    for (let y = 2; y < height - 2; y++) {
      for (let x = 2; x < width - 2; x++) {
        let sum = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) sum += lum[(y + dy) * width + x + dx] ?? 0;
        out[y * width + x] = (lum[y * width + x] ?? 0) - sum / 25;
      }
    }
    return out;
  };
  const a = fine(image);
  const b = fine(long);
  let ab = 0;
  let bb = 0;
  for (let p = 0; p < a.length; p++) {
    ab += (a[p] ?? 0) * (b[p] ?? 0);
    bb += (b[p] ?? 0) * (b[p] ?? 0);
  }
  return ab / bb;
}

/** What is checked in the other engines: the functions, the bits and one accuracy point */
async function elsewhere(browser: Browser, size: number): Promise<unknown> {
  const base = { ...REF, w: size, h: size, scene: 'cornell', spp: 64 };
  const out: Record<string, unknown> = {};
  const probe = await run(browser, { ...base, spp: 1, mode: 'probe' });
  out.probe = probe.ok ? probe.report.probe : `failed: ${probe.error} ${probe.logs.join(' | ')}`;
  const first = await run(browser, base);
  if (!first.ok) return { ...out, render: `failed: ${first.error} ${first.logs.join(' | ')}` };
  const again = await run(browser, base);
  const worker = await run(browser, { ...base, where: 'ours-worker' });
  const split = await run(browser, { ...base, schedule: { poolPaths: 1000, slicePaths: 512 } });
  const resume = await run(browser, { ...base, mode: 'resume', stopAfter: 5, schedule: { poolPaths: 3000 } });
  out.sameBits = {
    'a second run': sameBits(first.pixels, again.pixels),
    'in a worker': worker.ok ? sameBits(first.pixels, worker.pixels) : `failed: ${worker.error}`,
    'cut up differently': sameBits(first.pixels, split.pixels),
    'stopped and gone on': resume.ok ? sameBits(first.pixels, resume.pixels) : `failed: ${resume.error}`
  };
  out.counters = { dropped: num(field(first.report, 'run').dropped), cutoff: num(field(first.report, 'run').cutoff) };
  const ref = reference('cornell');
  if (ref && first.pixels && size === 256) out.mitsubaDiffPercent = (100 * (means(first.pixels, 4).whole - means(ref, 3).whole)) / means(ref, 3).whole;
  return out;
}

const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'));
/** --counts=1,4: the sample counts of the cache, denoise, caustics and caustics2 sections, in place of their own */
const wantedCounts = process.argv.find((a) => a.startsWith('--counts='))?.slice(9).split(',').map(Number);
const wantedScenes = process.argv.find((a) => a.startsWith('--scenes='))?.slice(9).split(',');
/** --sun=A: the angle a directional light's disc spans, in radians, where a section lets it be chosen */
const wantedSun = process.argv.some((a) => a.startsWith('--sun=')) ? Number(process.argv.find((a) => a.startsWith('--sun='))?.slice(6)) : undefined;
const want = (name: string): boolean => wanted.length === 0 || wanted.includes(name);
mkdirSync(OUT, { recursive: true });
const file = join(OUT, 'measure.json');
const earlier: unknown = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
const results = record(earlier);
const save = (name: string, value: unknown): void => {
  results[name] = value;
  writeFileSync(file, JSON.stringify(results, null, 1));
  console.log(name, JSON.stringify(value));
};
const vite = await startVite();
try {
  const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--enable-gpu', '--use-angle=metal'] });
  const adapter = await run(browser, { renderer: 'ours', scene: 'cornell', w: 16, h: 16, bounces: 2, spp: 1, where: 'page' });
  save('environment', { date: new Date().toISOString().slice(0, 10), chromium: browser.version(), limits: adapter.report.limits });
  for (const [name, section] of Object.entries(sections)) if (want(name)) save(name, await section(browser));
  await browser.close();
  if (want('webkit')) {
    const safari = await webkit.launch();
    save('webkit', { version: safari.version(), ...record(await elsewhere(safari, 256)) });
    await safari.close();
  }
  if (want('software')) {
    // No GPU: Chromium's software WebGPU (SwiftShader), as a CI machine would have it
    const software = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--disable-gpu'] });
    save('software', await elsewhere(software, 64));
    await software.close();
  }
} finally {
  vite?.kill();
}
process.exit(0);
