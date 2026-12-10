// Measuring the UI's performance: builds two versions of the app (base and head), serves each, and measures the same
// scenarios on both in turn, each run in a fresh browser with the CPU slowed down. Prints a Markdown report, with what
// each build loads before its first screen, and keeps every value in tmp/perf/results/<time>/ (as it goes: a scenario
// that fails is reported and the others still run).
//
//   npm run perf                                  the last commit (base) against the working tree (head)
//   npm run perf -- --base HEAD~1 --head HEAD     any two commits
//   npm run perf -- --only                        the working tree alone (no comparison)
//   npm run perf -- --scenarios chat,files --runs 7 --cpu 4
//   npm run perf -- --phone --cpu 6               as on a phone: 375 px wide, touch
//
// Needs the mock server for the provider the perf build adds (started here when it is not running).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { messageOf } from '../../src/lib/parse.ts';
import { Probe } from './measure.ts';
import { SCENARIOS } from './scenarios.ts';
import { report, type Runs } from './report.ts';
import { sizeReport, startupSize } from './size.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const TMP = join(ROOT, 'tmp/perf');
const MOCK_PORT = 8787;
/** The provider perf builds add: no key needed, answers from the mock server (src/perf/index.ts PERF_PROVIDER) */
const PERF_PROVIDERS = JSON.stringify([{ id: 'perf', label: 'Perf', baseUrl: `http://localhost:${MOCK_PORT}/api/v1`, keyOptional: true }]);
/** Venice from the mock server too: image mode and video mode need its key (scenarios.ts, modes) */
const VENICE_BASE_URL = `http://localhost:${MOCK_PORT}/api/v1`;

function args() {
  const a = process.argv.slice(2);
  const get = (name: string, fallback: string) => {
    const i = a.indexOf(`--${name}`);
    if (i < 0) return fallback;
    const v = a[i + 1];
    if (v === undefined) throw new Error(`--${name} needs a value`);
    return v;
  };
  return {
    base: get('base', 'HEAD'),
    head: get('head', 'working'),
    only: a.includes('--only'),
    // 7 at least for a mark: with 5 a side, even two sets that do not overlap give p ≈ 0.012 (above the 0.01 limit)
    runs: Number(get('runs', '7')),
    cpu: Number(get('cpu', '4')),
    phone: a.includes('--phone'),
    scenarios: get('scenarios', SCENARIOS.map((s) => s.name).join(',')).split(',')
  };
}

const git = (...a: string[]) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();

/** Build a version into tmp/perf/builds/<name>: 'working' is the checkout as it is (uncommitted changes too) */
function build(ref: string, name: string): string {
  const out = join(TMP, 'builds', name);
  // VITE_PERF: a build that can measure (a release build leaves perf mode out)
  const env = { ...process.env, VITE_CUSTOM_PROVIDERS: PERF_PROVIDERS, VITE_VENICE_BASE_URL: VENICE_BASE_URL, VITE_PERF: '1' };
  let cwd = ROOT;
  if (ref !== 'working') {
    cwd = join(TMP, 'src', name);
    rmSync(cwd, { recursive: true, force: true });
    git('worktree', 'add', '--force', '--detach', cwd, ref);
    // The checkout's packages when the version uses the same ones; else its own (a version on other dependencies)
    const lock = (dir: string) => readFileSync(join(dir, 'package-lock.json'), 'utf8');
    if (lock(cwd) === lock(ROOT)) symlinkSync(join(ROOT, 'node_modules'), join(cwd, 'node_modules'));
    else {
      console.error(`Installing the packages of ${name}…`);
      execFileSync('npm', ['ci', '--no-audit', '--no-fund', '--loglevel', 'error'], { cwd, stdio: 'inherit' });
    }
  }
  console.error(`Building ${name} (${ref === 'working' ? 'working tree' : git('rev-parse', '--short', ref)})…`);
  execFileSync('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], { cwd, env, stdio: 'inherit' });
  if (ref !== 'working') git('worktree', 'remove', '--force', cwd);
  return out;
}

function serve(dir: string, port: number): ChildProcess {
  return spawn('node', [join(ROOT, 'scripts/serve-with-headers.mjs'), dir, String(port)], { stdio: 'ignore' });
}

/** The window of a run: a laptop's, or with --phone a phone's (its width, touch, its pixel density) */
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 };

const answers = (url: string) => fetch(url).then(() => true, () => false);

async function up(url: string) {
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(url);
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return false;
}

async function main() {
  const o = args();
  const scenarios = SCENARIOS.filter((s) => o.scenarios.includes(s.name));
  const children: ChildProcess[] = [];
  const stop = () => children.forEach((c) => c.kill());
  process.on('exit', stop);
  try {
    if (!(await answers(`http://localhost:${MOCK_PORT}/api/v1/models`))) {
      children.push(spawn('node', [join(ROOT, 'scripts/mock/server.mjs'), String(MOCK_PORT)], { stdio: 'ignore' }));
      await up(`http://localhost:${MOCK_PORT}/api/v1/models`);
    }
    const sides: { name: 'base' | 'head'; url: string }[] = [];
    const headDir = build(o.head, 'head');
    children.push(serve(headDir, 4301));
    sides.push({ name: 'head', url: 'http://localhost:4301' });
    let baseDir: string | null = null;
    if (!o.only) {
      baseDir = build(o.base, 'base');
      children.push(serve(baseDir, 4302));
      sides.unshift({ name: 'base', url: 'http://localhost:4302' });
    }
    for (const s of sides) if (!(await up(s.url))) throw new Error(`The ${s.name} build is not served at ${s.url}`);
    const size = { head: startupSize(headDir), base: baseDir ? startupSize(baseDir) : null };

    const results: Record<'base' | 'head', Runs> = { base: {}, head: {} };
    const failed: string[] = [];
    const dir = join(TMP, 'results', new Date().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const started = Date.now();
    const where = o.phone ? 'phone (375 px, touch)' : 'desktop (1280 px)';
    const head = o.head === 'working' ? 'working tree' : git('rev-parse', '--short', o.head);
    /** The report of what was measured so far, saved with every value */
    const save = () => {
      const minutes = Math.round((Date.now() - started) / 60000);
      const title = o.only
        ? `head ${head} · ${o.runs} runs · ${where} · CPU ${o.cpu}× slower · ${minutes} min`
        : `base ${git('rev-parse', '--short', o.base)} → head ${head} · ${o.runs} runs each, in turn · ${where} · CPU ${o.cpu}× slower · ${minutes} min`;
      const md = [
        report({ base: o.only ? null : results.base, head: results.head, labels: Object.fromEntries(SCENARIOS.map((s) => [s.name, s.label])), title }),
        sizeReport(size.head, size.base),
        ...(failed.length ? ['### Failed', '', ...failed.map((f) => `- ${f}`), ''] : [])
      ].join('\n');
      writeFileSync(join(dir, 'results.json'), JSON.stringify({ ...results, size, failed }, null, 2));
      writeFileSync(join(dir, 'report.md'), md);
      return md;
    };
    const browser = await chromium.launch();
    for (const scenario of scenarios) {
      try {
        for (let run = 0; run < o.runs; run++) {
          // In turn, so whatever the machine does meanwhile falls on both
          for (const side of run % 2 ? [...sides].reverse() : sides) {
            // The app's CSP forbids evaluating strings, which Playwright's conditions do; it costs nothing to rendering
            const context = await browser.newContext({ ...(o.phone ? PHONE : DESKTOP), bypassCSP: true });
            const page = await context.newPage();
            try {
              const probe = await Probe.attach(page);
              const steps = await scenario.run(probe, side.url, o.cpu);
              for (const [step, m] of Object.entries(steps)) ((results[side.name][scenario.name] ??= {})[step] ??= []).push(m);
              console.error(`  ${scenario.name} ${side.name} ${run + 1}/${o.runs}`);
            } catch (e) {
              const shot = join(TMP, `failed-${scenario.name}-${side.name}.png`);
              await page.screenshot({ path: shot }).catch(() => {});
              throw new Error(`${scenario.name} on ${side.name}, run ${run + 1} (screenshot: ${shot}): ${messageOf(e).split('\n')[0]}`);
            } finally {
              await context.close();
            }
          }
        }
      } catch (e) {
        // Its runs so far are dropped, so both sides keep the same number; the next scenario runs
        delete results.base[scenario.name];
        delete results.head[scenario.name];
        failed.push(messageOf(e));
        console.error(`  failed: ${messageOf(e)}`);
      }
      save();
    }
    await browser.close();

    console.log(save());
    console.error(`\nSaved in ${dir}`);
    if (failed.length) process.exitCode = 1;
  } finally {
    stop();
  }
}

if (!existsSync(join(ROOT, 'node_modules/playwright'))) throw new Error('Install the dev dependencies first (npm install)');
await main();
