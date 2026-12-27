// The page's pictures without a window: opens the page at saved states and saves what each way draws, with the time
// a frame takes.
//
//   node scripts/playground/shot.ts tmp/playground/<name>.json … [--ways=three,tracer] [--size=1280x720]
//        [--samples=256] [--frames=150] [--move=ball|sun|turn|walk] [--page=box]
//
// Each picture is tmp/playground/<name>-<way>.png, its state beside it. Without --ways the state's own. The path
// tracer's is taken at --samples samples, three.js's after --frames frames. --move: something moves all the while, there
// and back, and the picture is taken in the middle of it, after --frames frames for both. It takes no lock: on a shared
// machine run it through the machine's queue.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const HERE = dirname(fileURLToPath(import.meta.url));
const SAVED = join(HERE, '../../tmp/playground');
const PORT = 5193;
const options = new Map(process.argv.slice(2).filter((word) => word.startsWith('--')).map((word) => { const [name = '', value = ''] = word.slice(2).split('='); return [name, value]; }));
const files = process.argv.slice(2).filter((word) => !word.startsWith('--'));
if (files.length === 0) throw new Error('Usage: shot.ts <state.json> … (its header lists the options)');
const [width = 1280, height = 720] = (options.get('size') ?? '1280x720').split('x').map(Number);
const [samples, frames, move] = [Number(options.get('samples') ?? 256), Number(options.get('frames') ?? 150), options.get('move') ?? ''];
mkdirSync(SAVED, { recursive: true });

const server = await createServer({ configFile: join(HERE, 'vite.config.ts'), cacheDir: join(HERE, '../../tmp/vite-playground-shot'), server: { port: PORT, strictPort: true, hmr: false, watch: null }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--enable-gpu', '--use-angle=metal', '--enable-unsafe-webgpu'] });

/** In the page: moves a part of the state there and back, a turn every four seconds, as long as `going` says */
const MOVE = `(kind) => {
  const { playground } = window, from = playground.state, began = performance.now();
  const tick = () => {
    if (window.still) return;
    const s = Math.sin(((performance.now() - began) / 4000) * 2 * Math.PI);
    const c = 1 - Math.cos(((performance.now() - began) / 4000) * 2 * Math.PI);
    if (kind === 'ball' && from.places) playground.set({ places: { ...from.places, warm: [from.places.warm[0] + 0.7 * s, from.places.warm[1], from.places.warm[2] + 0.3 * c], gold: [from.places.gold[0] - 0.4 * s, from.places.gold[1], from.places.gold[2]] } });
    else if (kind === 'ball') playground.set({ ball: { ...from.ball, position: [from.ball.position[0] + 0.7 * s, from.ball.position[1] + 0.15 * c, from.ball.position[2] + 0.3 * c] } });
    if (kind === 'sun') playground.set({ sun: { azimuth: from.sun.azimuth + 14 * s, height: from.sun.height + 2 * c } });
    if (kind === 'turn') playground.set({ camera: { ...from.camera, yaw: from.camera.yaw + 22 * s } });
    if (kind === 'walk') playground.set({ camera: { ...from.camera, position: [from.camera.position[0] - 0.35 * c, from.camera.position[1], from.camera.position[2] - 0.5 * c] } });
    requestAnimationFrame(tick);
  };
  window.still = false;
  tick();
}`;
const middle = (list: number[], share = 0.5): number => list.toSorted((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))] ?? 0;

try {
  for (const file of files) {
    const state: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof state !== 'object' || state === null) throw new Error(`${file} holds no state`);
    const name = basename(file, '.json');
    const ways = options.get('ways')?.split(',') ?? ['way' in state ? String(state.way) : 'tracer'];
    const at = `shot-${name}`;
    writeFileSync(join(SAVED, `${at}.json`), JSON.stringify({ ...state, size: { width, height } }));
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') console.log(`the page says: ${message.text().slice(0, 400)}`);
    });
    page.on('pageerror', (error) => console.log(`the page failed: ${error.message}`));
    await page.goto(`http://127.0.0.1:${PORT}/${options.has('page') ? `${options.get('page')}.html` : ''}?bare=1&state=${at}&way=${ways[0] ?? ''}`, { waitUntil: 'load' });
    await page.waitForFunction('"playground" in window', null, { timeout: 60_000 });
    for (const way of ways) {
      await page.evaluate(`window.playground.set({ way: ${JSON.stringify(way)}, size: { width: ${width}, height: ${height} } })`);
      const began = Date.now();
      if (move) await page.waitForFunction(`window.playground.now.way === ${JSON.stringify(way)} && window.playground.now.frames >= 40`, null, { timeout: 60_000, polling: 50 });
      if (move) await page.evaluate(`(${MOVE})(${JSON.stringify(move)})`);
      const enough = way === 'tracer' && !move ? `(parseInt(window.playground.now.note.split('　').at(-1).replace(/\\D*/, '')) >= ${samples})` : `window.playground.now.frames >= ${frames + (move ? 40 : 0)} && !window.playground.now.note.includes('準備中')`;
      await page.waitForFunction(`window.playground.now.way === ${JSON.stringify(way)} && ${enough}`, null, { timeout: 90_000, polling: 50 });
      const said: unknown = await page.evaluate('window.playground.now');
      await page.evaluate(`window.playground.save(${JSON.stringify(`${name}-${way}${move ? `-${move}` : ''}`)})`);
      if (move) await page.evaluate(`new Promise((done) => { window.still = true; window.playground.set(${JSON.stringify(state)}); requestAnimationFrame(done); })`);
      const { times, note } = typeof said === 'object' && said !== null && 'times' in said && Array.isArray(said.times) && 'note' in said ? { times: said.times.map(Number), note: String(said.note) } : { times: [], note: '' };
      console.log(`${name} ${way} ${move}: ${middle(times).toFixed(1)} ms (a tenth over ${middle(times, 0.9).toFixed(1)}), ${note}, after ${((Date.now() - began) / 1000).toFixed(1)} s`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
