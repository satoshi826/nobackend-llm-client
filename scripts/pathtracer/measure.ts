// Measures our path tracer in a real browser on this machine's GPU, beside three-gpu-pathtracer (TGP) and MuTracer
// (MU), and writes out/measure.json; scoreboard.md is written from it by hand.
//
//   node --no-warnings=ExperimentalWarning scripts/pathtracer/measure.ts [section ...]
//
// Sections (all without arguments): probe, determinism, accuracy, speed, error, schedule, limits, webkit, software.
// Needs: `npm ci` in trial/ (the page and the two other renderers), the Mitsuba references in trial/out/mitsuba
// (py/refs.sh), and for the comparison with the CPU reference, out/cpu (cpu.ts).
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit, type Browser } from 'playwright';
import { meanAndError, means, median, readFloats, reference, relMse, TRIAL } from './common.ts';
import { SCENE_NAMES } from './scenes.ts';

const OUT = join(import.meta.dirname, 'out');
const URL = 'http://127.0.0.1:5199/';

type Config = Record<string, unknown>;
interface Run {
  ok: boolean;
  error?: string;
  /** What the page reported (trial/src/runner.js) */
  report: Record<string, unknown>;
  pixels: Float32Array | null;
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
    return { ok: true, report, pixels, logs };
  } catch (error) {
    return { ok: false, error: String(error).slice(0, 600), report: {}, pixels: null, logs };
  } finally {
    await context.close();
  }
}

const num = (value: unknown): number => (typeof value === 'number' ? value : NaN);
const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? { ...value } : {});
const field = (report: Record<string, unknown>, name: string): Record<string, unknown> => record(report[name]);
const sameBits = (a: Float32Array | null, b: Float32Array | null): boolean => !!a && !!b && Buffer.from(a.buffer).equals(Buffer.from(b.buffer));

/** Our renderer with the settings of the Mitsuba references */
const REF = { renderer: 'ours', w: 256, h: 256, bounces: 64, rrStart: 8, masking: 'separable', where: 'page' };

const sections: Record<string, (browser: Browser) => Promise<unknown>> = {
  /** The shader's functions against TypeScript's, and one sample of every pixel against the CPU reference */
  async probe(browser) {
    const out: Record<string, unknown> = {};
    for (const scene of SCENE_NAMES) out[scene] = (await run(browser, { ...REF, scene, spp: 1, mode: 'probe' })).report.probe ?? 'failed';
    return out;
  },

  /** The same image, bit for bit, however the work is cut up and wherever it runs */
  async determinism(browser) {
    const base = { ...REF, scene: 'cornell', spp: 64 };
    const first = await run(browser, base);
    const variants: Record<string, Config> = {
      'a second run': base,
      'in a worker, with an OffscreenCanvas': { ...base, where: 'ours-worker' },
      'slices of 4,096 pixels, 1 segment a dispatch': { ...base, schedule: { slicePixels: 4096, segments: 1 } },
      'the whole image a dispatch, 32 segments': { ...base, schedule: { slicePixels: 65536, segments: 32 } },
      'tiles of 10,000 pixels': { ...base, schedule: { tilePixels: 10000 } },
      'tiles of 7,777 pixels, slices of 1,024, 3 segments': { ...base, schedule: { tilePixels: 7777, slicePixels: 1024, segments: 3 } },
      'a time budget of 2 ms a dispatch': { ...base, schedule: { budgetMs: 2 } },
      'stopped after 5 passes, read back, gone on in a new device': { ...base, mode: 'resume', stopAfter: 5, schedule: { tilePixels: 30000 } },
      'faked default limits': { ...base, lowLimits: 'default' }
    };
    const out: Record<string, unknown> = {};
    for (const [name, cfg] of Object.entries(variants)) {
      const other = await run(browser, cfg);
      out[name] = other.ok ? sameBits(first.pixels, other.pixels) : `failed: ${other.error}`;
    }
    const seed = await run(browser, { ...base, seed: 2 });
    out['another seed (must differ)'] = seed.ok ? !sameBits(first.pixels, seed.pixels) : `failed: ${seed.error}`;
    return out;
  },

  /** Against Mitsuba 3 and against the CPU reference: 8 seeds of 1,024 samples, whose spread is the error bar */
  async accuracy(browser) {
    const out: Record<string, unknown> = {};
    const seeds = 8;
    const samples = 1024;
    for (const scene of SCENE_NAMES) {
      const whole: number[] = [];
      const blocks: Float64Array[] = [];
      const sum = new Float32Array(256 * 256 * 4);
      let dropped = 0;
      let cutoff = 0;
      let ms = 0;
      for (let seed = 1; seed <= seeds; seed++) {
        const r = await run(browser, { ...REF, scene, spp: samples, seed });
        if (!r.pixels) throw new Error(`${scene}: ${r.error}`);
        const m = means(r.pixels, 4);
        whole.push(m.whole);
        blocks.push(m.blocks);
        r.pixels.forEach((x, i) => (sum[i] = (sum[i] ?? 0) + x / seeds));
        const result = field(r.report, 'run');
        dropped += num(result.dropped);
        cutoff += num(result.cutoff);
        ms += num(result.ms);
      }
      const gpu = meanAndError(whole);
      const entry: Record<string, unknown> = { seeds, samples, mean: gpu.mean, error: gpu.error, dropped, cutoff, msPerSample: ms / (seeds * samples) };
      const centre = means(sum, 4).blocks;
      // The four blocks in the middle: the sphere's face in the furnace scenes
      entry.centre = [119, 120, 135, 136].reduce((a, b) => a + (centre[b] ?? 0), 0) / 4;

      const ref = reference(scene);
      const ref4 = reference(scene, 4096);
      if (ref) {
        const r = means(ref, 3);
        // Mitsuba's own error is taken from our spread: its 16,384 samples against our 1,024 a seed
        const sigma = (values: number[]): number => meanAndError(values).error * Math.sqrt(seeds) * Math.sqrt(1 / seeds + samples / 16384);
        const z: number[] = [];
        for (let b = 0; b < 256; b++) {
          const values = blocks.map((m) => m[b] ?? 0);
          const s = sigma(values);
          z.push(s > 0 ? (meanAndError(values).mean - (r.blocks[b] ?? 0)) / s : 0);
        }
        entry.mitsuba = {
          mean: r.whole,
          diffPercent: (100 * (gpu.mean - r.whole)) / r.whole,
          z: (gpu.mean - r.whole) / sigma(whole),
          // Mitsuba at 4,096 samples with another seed against itself at 16,384: how far the reference moves
          referenceOwnDiffPercent: ref4 ? (100 * (means(ref4, 3).whole - r.whole)) / r.whole : null,
          blocksBeyond3: z.filter((x) => Math.abs(x) > 3).length,
          blockMaxZ: Math.max(...z.map(Math.abs)),
          relMse: relMse(sum, ref),
          centre: [119, 120, 135, 136].reduce((a, b) => a + (r.blocks[b] ?? 0), 0) / 4
        };
      }
      const cpuFiles = [1, 2, 3, 4].map((seed) => join(OUT, 'cpu', `${scene}_s${seed}.f32`)).filter((path) => existsSync(path));
      if (cpuFiles.length > 1) {
        const cpu = meanAndError(cpuFiles.map((path) => means(readFloats(path), 4).whole));
        entry.cpu = { seeds: cpuFiles.length, mean: cpu.mean, error: cpu.error, diffPercent: (100 * (gpu.mean - cpu.mean)) / cpu.mean, z: (gpu.mean - cpu.mean) / Math.hypot(gpu.error, cpu.error) };
      }
      out[scene] = entry;
    }
    return out;
  },

  /** Time for a sample at 1280×720, 8 bounces, the three renderers in turn, five rounds */
  async speed(browser) {
    const common = { scene: 'cornell', w: 1280, h: 720, bounces: 8, spp: 256, where: 'page', readback: false, warmSpp: 4, timeoutMs: 400000 };
    const jobs: Record<string, Config> = {
      tgp: { ...common, renderer: 'tgp', checkEvery: 8 },
      mu: { ...common, renderer: 'mu' },
      ours: { ...common, renderer: 'ours' }
    };
    const times: Record<string, number[]> = { tgp: [], mu: [], ours: [] };
    const compile: number[] = [];
    const memory: Record<string, number> = {};
    for (let round = 0; round < 5; round++) {
      for (const [name, cfg] of Object.entries(jobs)) {
        const r = await run(browser, cfg);
        if (!r.ok) throw new Error(`${name}: ${r.error}`);
        times[name]?.push(num(field(r.report, 'run').ms) / 256);
        memory[name] = num(field(r.report, 'mem').peak) / 2 ** 20;
        if (name === 'ours') compile.push(num(r.report.compileMs));
      }
    }
    const summary = (values: number[]): object => ({ median: median(values), min: Math.min(...values), max: Math.max(...values) });
    return { msPerSample: Object.fromEntries(Object.entries(times).map(([name, values]) => [name, summary(values)])), oursCompileMs: { first: compile[0], later: summary(compile.slice(1)) }, peakMiB: memory };
  },

  /** Time to reach the same error: Cornell box, 256×256, against Mitsuba, at rising sample counts */
  async error(browser) {
    const ref = reference('cornell');
    if (!ref) return 'no Mitsuba reference';
    const out: Record<string, unknown> = {};
    for (const renderer of ['tgp', 'mu', 'ours']) {
      const points: { samples: number; ms: number; relMse: number }[] = [];
      for (const spp of [64, 256, 1024]) {
        const r = await run(browser, { renderer, scene: 'cornell', w: 256, h: 256, bounces: 32, spp, where: 'page', checkEvery: spp >= 1024 ? 16 : 2, timeoutMs: 400000 });
        if (!r.pixels) throw new Error(`${renderer}: ${r.error}`);
        points.push({ samples: spp, ms: num(field(r.report, 'run').ms), relMse: relMse(r.pixels, ref) });
      }
      out[renderer] = points;
    }
    return out;
  },

  /** How the way the work is cut up changes the time (never the image): the renderer's defaults come from this */
  async schedule(browser) {
    const out: Record<string, number> = {};
    const base = { renderer: 'ours', scene: 'cornell', w: 1280, h: 720, bounces: 8, spp: 128, where: 'page', readback: false, warmSpp: 4, timeoutMs: 300000 };
    const cuts: Record<string, object> = {
      'the whole image, 1 segment a dispatch': { slicePixels: 1280 * 720, segments: 1 },
      'the whole image, 1 segment, finished looked at every 4 passes': { slicePixels: 1280 * 720, segments: 1, checkEvery: 4 },
      'the whole image, 1 segment, finished looked at every 16 passes': { slicePixels: 1280 * 720, segments: 1, checkEvery: 16 },
      'the whole image, 2 segments': { slicePixels: 1280 * 720, segments: 2 },
      'the whole image, 8 segments': { slicePixels: 1280 * 720, segments: 8 },
      'the whole image, 32 segments': { slicePixels: 1280 * 720, segments: 32 },
      'time budget 30 ms, 1 segment': { segments: 1 },
      'slices of 65,536 pixels, 1 segment': { slicePixels: 65536, segments: 1 }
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

  /** A device with only the limits and features every WebGPU device has (faked: trial/src/runner.js) */
  async limits(browser) {
    const r = await run(browser, { renderer: 'ours', scene: 'cornell', w: 1280, h: 720, bounces: 8, spp: 64, where: 'page', lowLimits: 'default', timeoutMs: 300000 });
    return r.ok ? { ok: true, msPerSample: num(field(r.report, 'run').ms) / 64, limits: r.report.limits, forced: r.report.forcedLimits } : { ok: false, error: r.error };
  }
};

/** What is checked in the other engines: the functions, the bits, one accuracy point and one timing */
async function elsewhere(browser: Browser, size: number): Promise<unknown> {
  const base = { ...REF, w: size, h: size, scene: 'cornell', spp: 64 };
  const out: Record<string, unknown> = {};
  const probe = await run(browser, { ...base, spp: 1, mode: 'probe' });
  out.probe = probe.ok ? probe.report.probe : `failed: ${probe.error} ${probe.logs.join(' | ')}`;
  const first = await run(browser, base);
  if (!first.ok) return { ...out, render: `failed: ${first.error} ${first.logs.join(' | ')}` };
  const again = await run(browser, base);
  const worker = await run(browser, { ...base, where: 'ours-worker' });
  const split = await run(browser, { ...base, schedule: { tilePixels: 1000, slicePixels: 512, segments: 3 } });
  const resume = await run(browser, { ...base, mode: 'resume', stopAfter: 5, schedule: { tilePixels: 3000 } });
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

const wanted = process.argv.slice(2);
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
