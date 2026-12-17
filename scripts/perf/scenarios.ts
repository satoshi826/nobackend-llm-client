// What a measurement does: each scenario seeds its data (not measured), then measures its steps in order.
// `ready` conditions run in the page; they look at what is on screen (data-message-id, data-entry).
import type { Locator, Page } from 'playwright';
import { fieldsOf, stringOf } from '../../src/lib/parse.ts';
import type { Probe, Metrics } from './measure.ts';

/** The data every scenario starts from (src/perf/index.ts seed) */
export const SEED = { conversations: 150, longMessages: 300, files: 2000, folders: 20, images: 40 };
/** Many conversations, with the files spread over them */
export const SEED_MANY = { ...SEED, conversations: 5000, filesInConversations: true };
const LAST_MESSAGE = `perf-long-${SEED.longMessages - 1}`;

export interface Scenario {
  name: string;
  label: string;
  run(probe: Probe, base: string, cpu: number): Promise<Record<string, Metrics>>;
}

/** Open the app with an empty database, fill it, and slow the CPU for what follows */
async function prepare(probe: Probe, base: string, cpu: number, seed: object = SEED) {
  await probe.page.goto(`${base}/`);
  await toolsLoaded(probe.page);
  await tool(probe.page, 'seed', seed);
  // Leave the page, so the next step opens the app anew (a change of the hash alone would not reload it)
  await probe.page.goto('about:blank');
  await probe.throttle(cpu);
}

/**
 * Runs in the page: one of the app's perf tools (src/perf/index.ts exposePerfTools, window.__perf) called with `args`,
 * and what it gives back once it settles. optional: nothing when the build has no such tool (an older one); background:
 * not waited for, but kept as window.__perfRunning
 */
function callTool({ name, args, optional, background }: { name: string; args: unknown[]; optional?: boolean; background?: boolean }): unknown {
  const tools = '__perf' in window ? window.__perf : undefined;
  const fn: unknown = typeof tools === 'object' && tools !== null ? Reflect.get(tools, name) : undefined;
  if (typeof fn !== 'function') {
    if (optional) return undefined;
    throw new Error(`The app has no perf tool ${name}`);
  }
  const result: unknown = Reflect.apply(fn, tools, args);
  if (!background) return result;
  Object.assign(window, { __perfRunning: result });
  return undefined;
}
/** A perf tool of the page called, and what it gave back (unparsed) */
const tool = (page: Page, name: string, ...args: unknown[]) => page.evaluate(callTool, { name, args });
/** Until the app has put its perf tools on the page */
const toolsLoaded = (page: Page) => page.waitForFunction(() => '__perf' in window && !!window.__perf, undefined, { timeout: 60_000 });
/** The width of the page's viewport (each page of a run is given one) */
function width(page: Page): number {
  const size = page.viewportSize();
  if (!size) throw new Error('The page has no viewport size');
  return size.width;
}

const shown = (id: string) => `!!document.querySelector('[data-message-id="${id}"]')`;
/** A conversation chosen in the sidebar: its row selected and its title in the header (before its messages show) */
const chosen = (title: string) =>
  `!!document.querySelector('button[aria-current="true"]')?.textContent.includes(${JSON.stringify(title)}) && document.querySelector('main h1')?.textContent === ${JSON.stringify(title)}`;
/** On a phone, the sidebar is a drawer: opened before what is timed */
async function sidebar(page: Page) {
  if (width(page) >= 768 || (await page.locator('[data-dialog-backdrop]').count())) return;
  await page.getByRole('button', { name: 'Menu', exact: true }).locator('visible=true').first().click();
  // Slid in: a press on it is not held back by its motion (the page's animations that end, not the background's)
  await page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
        .map((a) => a.finished)
    );
  });
}
/** A long press, as a finger makes it on a touch screen */
async function longPress(page: Page, target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error('The target of the long press is not shown');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  await page.waitForTimeout(700);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}
/**
 * A click on a conversation's row in the sidebar, found before the step (finding it among the rows, and opening the
 * drawer on a phone, is not timed)
 */
async function rowClick(probe: Probe, title: string): Promise<() => Promise<void>> {
  await sidebar(probe.page);
  const row = await probe.page.getByRole('button', { name: title, exact: true }).first().elementHandle();
  return () => row.click();
}
const touch = (probe: Probe, id: string) => tool(probe.page, 'touch', id);
const entries = () => `document.querySelectorAll('[data-entry]').length`;
/** The preview every file and image opens in (before it, a file's page took the main area's place: --base runs that) */
const previewShown = `document.querySelector('[role="dialog"][aria-label="Preview"]')`;
const filePage = `((!document.querySelector('[data-entry]') && document.querySelector('main')) || null)`;
const MODELS = 600;
const UNLOCK_FILES = 5000;
const MOVE_FILES = 5000;
/** Files of the larger scenarios (opening, unlocking, moving half of them) */
const LARGE_FILES = 10_000;
const PASSPHRASE = 'perf-passphrase';
/** Answers of the changes scenario, each changing the same file */
const CHANGES = 30;
/** Files of the working folder the shell scenario runs its lines on, in two folders */
const SHELL_FILES = 1000;
/** Stored files of the working folder the bash scenario runs its lines on */
const BASH_FILES = 1000;
/** What the perf tool `shell` tells of a line it ran (src/perf/index.ts shell): what the scenario checks */
type ShellAnswer = { code: number; read: number; changes: number; answerBytes: number };
function parseShellAnswer(v: unknown): ShellAnswer | undefined {
  const { code, read, changes, answerBytes } = fieldsOf(v);
  return typeof code === 'number' && typeof read === 'number' && typeof changes === 'number' && typeof answerBytes === 'number' ? { code, read, changes, answerBytes } : undefined;
}
const modelRows = () => `document.querySelectorAll('[role="dialog"] li').length`;

export const SCENARIOS: Scenario[] = [
  ...(['en', 'ja', 'zh'] as const).map(bootScenario),
  {
    name: 'chat',
    label: `Chat (a conversation of ${SEED.longMessages} messages)`,
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu);
      const out: Record<string, Metrics> = {};
      out.open = await probe.load(`${base}/#/c/perf-long`, shown(LAST_MESSAGE));
      // An answer written again, 1,200 pieces of text, 3 a frame, through the app's own updates
      out.stream = await probe.action(
        () => tool(probe.page, 'stream', { tokens: 1200, perFrame: 3 }),
        'true'
      );
      const text = 'Typing a question of a usual length into the input box, one key at a time.';
      out.type = await probe.action(async () => {
        await probe.page.locator('textarea').first().click();
        await probe.page.keyboard.type(text);
      }, `document.querySelector('textarea')?.value.length === ${text.length}`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'code',
    label: 'An answer that is one long code block (600 lines), written',
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { conversations: 3 });
      await probe.load(`${base}/#/c/perf-c0`, shown('perf-c0-a'));
      const out: Record<string, Metrics> = {};
      // 7,200 pieces of text, 8 a frame, through the app's own updates
      out.stream = await probe.action(
        () => tool(probe.page, 'stream', { tokens: 7200, perFrame: 8, code: true }),
        'true'
      );
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'tools',
    label: 'An answer written below 12 tool calls that ran',
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { conversations: 3 });
      await probe.load(`${base}/#/c/perf-c0`, shown('perf-c0-a'));
      const out: Record<string, Metrics> = {};
      out.stream = await probe.action(
        () => tool(probe.page, 'stream', { tokens: 1200, perFrame: 3, tools: 12 }),
        'true'
      );
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'changes',
    label: `A conversation of ${CHANGES} answers that each changed a file, every fifth showing it as a card, and the last answer's list of changes and its lines opened`,
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { changes: CHANGES });
      const out: Record<string, Metrics> = {};
      const last = `[data-message-id="perf-changes-a${CHANGES - 1}"]`;
      // The card the last answer shows the file by (in a build before those, the file card under its call)
      out.open = await probe.load(`${base}/#/c/perf-changes`, `!!document.querySelector('${last} .md button, ${last} .border-t > button')`);
      const record = probe.page.locator(last).getByRole('button', { name: /^Files changed/ });
      if (await probe.page.locator(`${last} .md button`).count()) {
        out.list = await probe.action(() => record.click(), `!!document.querySelector('${last} li button[aria-expanded]')`);
        out.lines = await probe.action(() => probe.page.locator(`${last} li button[aria-expanded]`).click(), `!!document.querySelector('${last} li pre')`);
      }
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'pane',
    label: 'A file opened from its card in the chat into the pane beside it, another one named in the same answer opened in its place, and the pane closed',
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { changes: CHANGES });
      const last = `[data-message-id="perf-changes-a${CHANGES - 1}"]`;
      await probe.load(`${base}/#/c/perf-changes`, `!!document.querySelector('${last} .md button[aria-label]')`);
      const out: Record<string, Metrics> = {};
      const shows = (name: string) => `!!document.querySelector('aside.motion-pane')?.textContent?.includes('${name}') && !!document.querySelector('aside.motion-pane .md, aside.motion-pane pre')`;
      out.open = await probe.action(() => probe.page.locator(`${last} .md button[aria-label]`).first().click(), shows('notes.md'));
      out.switch = await probe.action(() => probe.page.locator(`${last} .md button`, { hasText: 'the plan' }).click(), shows('plan.md'));
      out.close = await probe.action(() => probe.page.getByRole('complementary', { name: 'File' }).getByRole('button', { name: 'Close', exact: true }).click(), `!document.querySelector('aside.motion-pane')`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'scene-edit',
    label: 'A 3D model in the pane beside the chat edited there (the scene editor loaded and the model read into it), then shown again',
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { changes: CHANGES });
      await probe.load(`${base}/#/c/perf-changes`, `!!document.querySelector('[data-message-id="perf-changes-a${CHANGES - 1}"]')`);
      await tool(probe.page, 'openPane', 'perf-model');
      const pane = probe.page.getByRole('complementary', { name: 'File' });
      await pane.getByRole('button', { name: 'Edit', exact: true }).waitFor();
      const out: Record<string, Metrics> = {};
      out.edit = await probe.action(() => pane.getByRole('button', { name: 'Edit', exact: true }).click(), `!!document.querySelector('section[aria-label="3D scene editor"] canvas')`);
      out.done = await probe.action(() => pane.getByRole('button', { name: 'Done editing' }).click(), `!document.querySelector('section[aria-label="3D scene editor"]')`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'ask',
    label: "A model's four questions of four options each, shown on the call's card while the answer waits, and an option chosen",
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { conversations: 3 });
      await probe.load(`${base}/#/c/perf-c0`, shown('perf-c0-a'));
      const out: Record<string, Metrics> = {};
      const card = '[data-message-id="perf-c0-a"]';
      out.open = await probe.action(() => probe.page.evaluate(callTool, { name: 'ask', args: [], optional: true, background: true }), `!!document.querySelector('${card} fieldset button')`);
      const option = probe.page.locator(`${card} fieldset`).first().getByRole('button').nth(1);
      out.choose = await probe.action(() => option.click(), `document.querySelector('${card} fieldset button:nth-of-type(2)')?.getAttribute('aria-pressed') === 'true'`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'switch',
    label: 'Switching conversations',
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu);
      await probe.load(`${base}/#/c/perf-long`, shown(LAST_MESSAGE));
      const out: Record<string, Metrics> = {};
      // To a short one and back to the long one, through the sidebar; selected: until it shows as chosen
      out.toShort = await probe.action(await rowClick(probe, 'Conversation 0'), shown('perf-c0-a'), { selected: chosen('Conversation 0') });
      out.toLong = await probe.action(await rowClick(probe, 'Long conversation'), shown(LAST_MESSAGE), { selected: chosen('Long conversation') });
      return out;
    }
  },
  {
    name: 'files',
    label: `Files tab (${SEED.files} files)`,
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu);
      const out: Record<string, Metrics> = {};
      // Ready when a screenful shows (an app that draws every entry first is ready only after all of them)
      out.open = await probe.load(`${base}/#/files?type=text`, `${entries()} >= 60`);
      // Pick five entries one by one: with their check boxes, which show on hover; on a phone, which has none, a long
      // press on the first starts picking (not timed) and a tap picks each of the others
      const picked = `document.querySelectorAll('[data-entry] input[type="checkbox"]:checked').length === 5`;
      if (width(probe.page) < 768) {
        await longPress(probe.page, probe.page.locator('[data-entry]').first());
        await probe.page.waitForFunction(`document.querySelectorAll('[data-entry] input[type="checkbox"]:checked').length === 1`, undefined, { timeout: 60_000 });
        out.select = await probe.action(async () => {
          for (let i = 1; i < 5; i++) await probe.page.locator('[data-entry]').nth(i).tap();
        }, picked);
      } else
        out.select = await probe.action(async () => {
          const boxes = probe.page.locator('[data-entry] input[type="checkbox"]');
          for (let i = 0; i < 5; i++) await boxes.nth(i).click({ force: true });
        }, picked);
      await probe.page.getByRole('button', { name: 'Clear selection', exact: true }).click();
      // On a phone the field opens from its button first (not timed)
      if (width(probe.page) < 640) await probe.page.getByRole('button', { name: 'Search files', exact: true }).click();
      const field = probe.page.getByRole('textbox').locator('visible=true').first();
      out.search = await probe.action(() => field.fill('notes-17'), `${entries()} < ${SEED.files} && ${entries()} > 0`);
      await field.fill('');
      // Into a folder, as a link in the app does (the hash changes; the app does not reload)
      out.folder = await probe.action(
        () => probe.page.evaluate(() => (location.hash = '#/files/folder-3/')),
        `${entries()} >= ${SEED.files / SEED.folders}`
      );
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'many',
    label: `Many conversations (${SEED_MANY.conversations}) with ${SEED_MANY.files} files spread over them`,
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, SEED_MANY);
      const out: Record<string, Metrics> = {};
      out.open = await probe.load(`${base}/#/c/perf-long`, shown(LAST_MESSAGE));
      out.switch = await probe.action(await rowClick(probe, 'Conversation 0'), shown('perf-c0-a'));
      // A message sent in an old conversation moves it to the top
      out.send = await probe.action(() => touch(probe, 'perf-c4000'), 'true');
      out.files = await probe.action(() => probe.page.evaluate(() => (location.hash = '#/files?type=text')), `${entries()} >= 60`);
      // The same while the Files tab is open: its rows show conversation names
      out.sendInFiles = await probe.action(() => touch(probe, 'perf-c3000'), 'true');
      // 50 files saved one after another (each save announces a change)
      out.addFiles = await probe.action(() => tool(probe.page, 'addFiles', 50), 'true');
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  moveScenario('move', MOVE_FILES, 5),
  // A top folder of half the files: its rename rewrites every file's record when paths are stored whole
  moveScenario('moveLarge', LARGE_FILES, 2),
  {
    name: 'filesStart',
    label: `Opening the app at the Files tab (${LARGE_FILES} files)`,
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { conversations: 150, files: LARGE_FILES, folders: 50 });
      const out: Record<string, Metrics> = {};
      out.open = await probe.load(`${base}/#/files?type=text`, `${entries()} >= 60`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'page',
    label: `An HTML page in the preview (with its stylesheet and script, drawing a table), among ${SEED.files} files: opened, drawn again, and drawn anew after a model changes its stylesheet`,
    async run(probe, base, cpu) {
      const { page } = probe;
      await prepare(probe, base, cpu, { conversations: 3, files: SEED.files, folders: SEED.folders, site: true });
      await probe.load(`${base}/#/files/site/`, `${entries()} >= 3`);
      // The page in the sandbox's frame: drawn when its script has filled the table
      const frame = page.frameLocator('iframe[title="Preview"]');
      const drawn = () => frame.locator('body[data-drawn="yes"]').waitFor({ timeout: 120_000 });
      const out: Record<string, Metrics> = {};
      const entry = await page.locator('[data-entry] button').filter({ hasText: 'index.html' }).first().elementHandle();
      out.open = await probe.action(
        async () => {
          await entry.click();
          await drawn();
        },
        'true',
        { selected: `!!${previewShown}` }
      );
      // The page loaded and drawn anew, as its reload button does (the frame before it marked, so it is not taken for the new one)
      await frame.locator('body').evaluate((b) => (b.dataset.drawn = 'before'));
      out.reload = await probe.action(async () => {
        await page.getByRole('button', { name: 'Reload the page', exact: true }).click();
        await drawn();
      }, 'true');
      // The stylesheet written anew, as a model edits the page it made: the preview loads the site again and draws it
      await frame.locator('body').evaluate((b) => (b.dataset.drawn = 'before'));
      out.edit = await probe.action(async () => {
        await tool(page, 'editSite', 'site/style.css', 'body { font: 15px system-ui; margin: 1rem } table { border-collapse: collapse } td { border: 1px solid #999; padding: 2px 6px }');
        await drawn();
      }, 'true');
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'modes',
    label: 'Image mode and video mode turned on in a conversation (Venice, answered by the mock server)',
    async run(probe, base, cpu) {
      const { page } = probe;
      await page.goto(`${base}/`);
      await toolsLoaded(page);
      // Venice's key saved as on the first start, its passphrase left for later
      await page.getByRole('button', { name: /Venice\.ai/ }).click();
      const keys = page.frameLocator('iframe[title="Key settings"]');
      await keys.getByRole('textbox').fill('mock-key');
      await keys.getByRole('button', { name: /save/i }).click();
      await page.frameLocator('iframe[title="Key protection"]').getByRole('textbox').first().waitFor();
      await page.getByRole('button', { name: 'Later' }).click();
      await tool(page, 'seed', { conversations: 3 });
      await page.goto('about:blank');
      await page.goto(`${base}/#/c/perf-c0`);
      await page.waitForFunction(shown('perf-c0-a'), undefined, { timeout: 60_000 });
      await page.getByRole('button', { name: 'Video', exact: true }).waitFor();
      await probe.throttle(cpu);
      const out: Record<string, Metrics> = {};
      // Ready when the mode's model shows (its list loaded)
      const model = (kind: string) => `[...document.querySelectorAll('button')].some((b) => /^${kind} model: (?!Loading)/.test(b.getAttribute('aria-label') ?? ''))`;
      out.image = await probe.action(() => page.getByRole('button', { name: 'Image', exact: true }).click(), model('Image'));
      await page.getByRole('button', { name: 'Image', exact: true }).click();
      await page.getByRole('button', { name: 'Video', exact: true }).waitFor();
      out.video = await probe.action(() => page.getByRole('button', { name: 'Video', exact: true }).click(), model('Video'));
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'editorModes',
    label: "The scene editor opened, and its modes switched (the animation mode's timeline loads the first time)",
    async run(probe, base, cpu) {
      const { page } = probe;
      await probe.throttle(cpu);
      const out: Record<string, Metrics> = {};
      out.open = await probe.load(`${base}/scripts/scene-editor/?lang=en`, `[...document.querySelectorAll('button')].some((b) => b.textContent === 'Add sphere')`);
      await page.getByRole('button', { name: 'Add sphere', exact: true }).first().click();
      await page.waitForFunction(`!!document.querySelector('[data-field="object.position"]')`, undefined, { timeout: 60_000 });
      // A phone has the modes in a menu (the button names the mode open), a wider screen in tabs; selected: the mode
      // shows as chosen; ready: its dock (the timeline; on a phone its line) is there, or gone
      const phone = width(page) < 768;
      const modeButton = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => b.textContent === 'Layout' || b.textContent === 'Animation')`;
      const chosenMode = (name: string) => (phone ? `${modeButton}?.textContent === ${JSON.stringify(name)}` : `document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === ${JSON.stringify(name)}`);
      const timeline = phone ? `document.querySelector('[role="slider"][aria-label="Timeline"]')` : `document.querySelector('[aria-label="Animated values"]')`;
      const to = async (name: string, ready: string) => {
        if (!phone) return probe.action(() => page.getByRole('tab', { name, exact: true }).click(), ready, { selected: chosenMode(name) });
        const current = name === 'Animation' ? 'Layout' : 'Animation';
        out[`menu${name}`] = await probe.action(() => page.getByRole('button', { name: current, exact: true }).click(), `!!document.querySelector('[role="menu"]')`, { selected: `${modeButton}?.getAttribute('aria-expanded') === 'true'` });
        return probe.action(() => page.getByRole('menuitem', { name, exact: true }).click(), ready, { selected: chosenMode(name) });
      };
      out.toAnimation = await to('Animation', `!!${timeline}`);
      out.toLayout = await to('Layout', `!${timeline}`);
      out.toAnimationAgain = await to('Animation', `!!${timeline}`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  ...[500, 2000, 10_000].flatMap((n) => [openScenario(n, false), openScenario(n, true)]),
  viewsScenario(2000),
  viewsScenario(10_000),
  unlockScenario('unlock', UNLOCK_FILES),
  unlockScenario('unlockLarge', LARGE_FILES),
  searchScenario('search', true),
  searchScenario('searchPlain', false),
  shellScenario(),
  bashScenario(),
  {
    name: 'models',
    label: `Model picker (${MODELS} models)`,
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { ...SEED, conversations: 3, longMessages: 0, files: 0, images: 0, models: MODELS });
      await probe.page.goto(`${base}/#/c/perf-c0`);
      await probe.page.waitForFunction(shown('perf-c0-a'), undefined, { timeout: 60_000 });
      const out: Record<string, Metrics> = {};
      out.open = await probe.action(() => tool(probe.page, 'openModels'), `${modelRows()} >= 20`);
      // A search typed one key at a time, as a person types it
      out.search = await probe.action(async () => {
        await probe.page.locator('[role="dialog"] input').first().click();
        await probe.page.keyboard.type('model 12');
      }, `${modelRows()} > 0 && ${modelRows()} < ${MODELS}`);
      await probe.page.locator('[role="dialog"] input').first().fill('');
      // Down to the end of the list, a screenful at a time
      out.scroll = await probe.action(async () => {
        for (let i = 0; i < 200; i++) {
          const done = await probe.page.evaluate(() => {
            const area = document.querySelector('[role="dialog"] li')?.closest('.overflow-y-auto');
            if (!area) return false;
            area.scrollBy(0, area.clientHeight);
            return area.scrollTop + area.clientHeight >= area.scrollHeight - 2;
          });
          if (done) break;
          await probe.page.waitForTimeout(50);
        }
      }, 'true');
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'usage',
    label: 'Usage tab (20,000 requests over a year)',
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { conversations: 3, usage: 20_000 });
      await probe.page.goto(`${base}/#/c/perf-c0`);
      await probe.page.waitForFunction(shown('perf-c0-a'), undefined, { timeout: 60_000 });
      const out: Record<string, Metrics> = {};
      const table = `document.querySelectorAll('[role="dialog"] [role="img"]').length`;
      out.open = await probe.action(() => tool(probe.page, 'settingsTab', 'usage'), `${table} > 0`);
      out.all = await probe.action(() => probe.page.locator('[role="dialog"]').getByText('All', { exact: true }).first().click(), `${table} > 0 && !document.querySelector('[role="dialog"]')?.textContent?.includes('Loading')`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'fetch-log',
    label: 'Privacy and data, with the fetch log full (300 fetches): its summary, the log\'s first 50, then 50 more',
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { conversations: 3, fetchLog: 300 });
      await probe.page.goto(`${base}/#/c/perf-c0`);
      await probe.page.waitForFunction(shown('perf-c0-a'), undefined, { timeout: 60_000 });
      const out: Record<string, Metrics> = {};
      const log = probe.page.getByRole('dialog', { name: 'Fetch log' });
      const entries = `document.querySelectorAll('[role="dialog"][aria-label="Fetch log"] li .font-mono').length`;
      out.open = await probe.action(() => tool(probe.page, 'settingsTab', 'privacy'), `document.body.textContent.includes('300 kept, the latest')`);
      out.log = await probe.action(() => probe.page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Show', exact: true }).click(), `${entries} >= 50`);
      out.more = await probe.action(() => log.getByRole('button', { name: 'Show 50 more' }).click(), `${entries} >= 100`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'skills',
    label: 'Skills (300 of the user\'s own)',
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { conversations: 3, skills: 300 });
      await probe.page.goto(`${base}/#/c/perf-c0`);
      await probe.page.waitForFunction(shown('perf-c0-a'), undefined, { timeout: 60_000 });
      const out: Record<string, Metrics> = {};
      // The menu by the input box, as a person opens it to attach one
      out.menu = await probe.action(() => probe.page.getByRole('button', { name: 'Skills', exact: true }).first().click(), `document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemcheckbox"]').length > 0`);
      await probe.page.keyboard.press('Escape');
      // Ready when a screenful shows (a list that draws every skill first is ready only after all of them): 20 skills,
      // on a phone 2
      const screenful = width(probe.page) < 768 ? 'skill-001' : 'skill-019';
      out.tab = await probe.action(() => tool(probe.page, 'settingsTab', 'skills'), `document.body.textContent.includes('${screenful}')`);
      // Down to the end of the list, a screenful at a time
      out.scroll = await probe.action(async () => {
        for (let i = 0; i < 200; i++) {
          const done = await probe.page.evaluate(() => {
            // The area that scrolls the list: the tab's page, or on a phone the page the tab opens
            let area: Element | null | undefined = [...document.querySelectorAll('[role="dialog"] *')].find((e) => e.textContent === 'skill-000');
            while (area && !(area.scrollHeight > area.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(area).overflowY))) area = area.parentElement;
            if (!area) return false;
            area.scrollBy(0, area.clientHeight);
            return area.scrollTop + area.clientHeight >= area.scrollHeight - 2 && document.body.textContent.includes('skill-299');
          });
          if (done) break;
          await probe.page.waitForTimeout(50);
        }
      }, `document.body.textContent.includes('skill-299')`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'picker',
    label: 'Choosing a saved file among 2,000 texts and 5,000 images: opening the list, and filtering it',
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { ...SEED, images: 5000 });
      await probe.load(`${base}/#/c/perf-c0`, shown('perf-c0-a'));
      const out: Record<string, Metrics> = {};
      const rows = `document.querySelectorAll('[role="dialog"] li')`;
      out.open = await probe.action(async () => {
        await probe.page.getByRole('button', { name: 'Attach', exact: true }).click();
        await probe.page.getByRole('menuitem', { name: 'From saved files…' }).click();
      }, `${rows}.length >= 30`);
      out.filter = await probe.action(
        () => probe.page.getByRole('textbox', { name: 'Filter by file name' }).fill('image-49'),
        `${rows}.length >= 100 && [...${rows}].every((li) => li.textContent.includes('image-49'))`
      );
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'imagePage',
    label: 'An image among 1,500, and the next ones',
    async run(probe, base, cpu) {
      await probe.page.goto(`${base}/`);
      await toolsLoaded(probe.page);
      await tool(probe.page, 'seed', { images: 1500 });
      await probe.page.goto('about:blank');
      await probe.page.goto(`${base}/#/files?type=image`);
      await probe.page.waitForFunction(`${entries()} >= 30`, undefined, { timeout: 60_000 });
      await probe.throttle(cpu);
      const out: Record<string, Metrics> = {};
      // Its picture drawn in the preview, over the images listed
      const img = `!!(${previewShown} ?? ${filePage})?.querySelector('img')?.complete`;
      out.open = await probe.action(() => probe.page.locator('[data-entry] img').first().click(), img);
      // The button found before the step (it stays as the preview steps): finding it by its role among every entry
      // behind the preview took most of the step
      const next = await probe.page.getByRole('button', { name: /^Next( image)?$/ }).elementHandle();
      out.next = await probe.action(async () => {
        for (let i = 0; i < 10; i++) await next.click();
      }, img);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'mixed',
    label: 'Files of every kind with a passphrase (3,000 texts, 1,500 images, 500 others): switching kinds and scrolling',
    async run(probe, base, cpu) {
      await probe.page.goto(`${base}/`);
      await toolsLoaded(probe.page);
      await tool(probe.page, 'encrypt');
      await tool(probe.page, 'seed', { files: 3000, folders: 30, images: 1500, others: 500 });
      await probe.throttle(cpu);
      const out: Record<string, Metrics> = {};
      const to = (hash: string) => probe.page.evaluate((h) => (location.hash = h), hash);
      out.open = await probe.action(() => to('#/files?type=other'), `${entries()} >= 30`);
      out.text = await probe.action(() => to('#/files?type=text'), `${entries()} >= 60 && !document.querySelector('[data-entry] img')`);
      out.images = await probe.action(() => to('#/files?type=image'), `${entries()} >= 30 && !!document.querySelector('[data-entry] img')`);
      // The top: the folders, then the 2,000 images and other files there, scrolled down to the end
      out.all = await probe.action(() => to('#/files'), `${entries()} >= 30`);
      out.scroll = await probe.action(async () => {
        for (let i = 0; i < 400; i++) {
          const done = await probe.page.evaluate(() => {
            const area = document.querySelector('[data-entry]')?.closest('.overflow-y-auto');
            if (!area) return false;
            area.scrollBy(0, area.clientHeight);
            return area.scrollTop + area.clientHeight >= area.scrollHeight - 2 && document.querySelectorAll('[data-entry]').length >= 2030;
          });
          if (done) break;
          await probe.page.waitForTimeout(50);
        }
      }, `${entries()} >= 2030`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'images',
    label: 'Scrolling through 1,500 images with a passphrase',
    async run(probe, base, cpu) {
      await probe.page.goto(`${base}/`);
      await toolsLoaded(probe.page);
      await tool(probe.page, 'encrypt');
      await tool(probe.page, 'seed', { images: 1500 });
      await probe.throttle(cpu);
      const out: Record<string, Metrics> = {};
      out.open = await probe.action(() => probe.page.evaluate(() => (location.hash = '#/files?type=image')), `${entries()} >= 30`);
      // Down to the end, a screenful at a time, as a person scrolls
      out.scroll = await probe.action(async () => {
        for (let i = 0; i < 400; i++) {
          const done = await probe.page.evaluate(() => {
            const area = document.querySelector('[data-entry]')?.closest('.overflow-y-auto');
            if (!area) return false;
            area.scrollBy(0, area.clientHeight);
            return area.scrollTop + area.clientHeight >= area.scrollHeight - 2 && document.querySelectorAll('[data-entry]').length >= 1500;
          });
          if (done) break;
          await probe.page.waitForTimeout(50);
        }
      }, `${entries()} >= 1500`);
      // What stays loaded at the end: images shown in the page, and the JS heap
      await probe.page.waitForTimeout(1000);
      out.kept = { images: await probe.page.evaluate(() => [...document.querySelectorAll('[data-entry] img')].filter((i) => i instanceof HTMLImageElement && i.src).length) };
      out.heap = { heap: await probe.heap() };
      return out;
    }
  },
  {
    name: 'reopen',
    label: `Opening the app again with ${SEED_MANY.conversations} conversations and ${SEED_MANY.files} files, as a returning user does (the marker of what is stored written)`,
    async run(probe, base, cpu) {
      await prepare(probe, base, 1, SEED_MANY);
      // Opened once and left after the app wrote its marker of what is stored (state/mirror.ts), as every start after
      // the first finds it
      await probe.page.goto(`${base}/#/c/perf-long`);
      await probe.page.waitForFunction(
        () => {
          const marker: unknown = JSON.parse(localStorage.getItem('nobackend-llm-client-perf:marker') ?? 'null');
          return typeof marker === 'object' && marker !== null && 'conversations' in marker && typeof marker.conversations === 'number' && marker.conversations > 0;
        },
        undefined,
        { timeout: 60_000 }
      );
      await probe.page.goto('about:blank');
      await probe.throttle(cpu);
      const out: Record<string, Metrics> = {};
      out.open = await probe.load(`${base}/#/c/perf-long`, shown(LAST_MESSAGE));
      return out;
    }
  },
  writtenScenario('table', 'An answer that is one long table (200 rows), written', { tokens: 7200, perFrame: 8, table: true }),
  writtenScenario('list', 'An answer that is one long list (150 items), written', { tokens: 4500, perFrame: 5, list: true }),
  writtenScenario('call', 'A tool call whose arguments are written: a shell line that writes a 600-line file', { tokens: 7200, perFrame: 8, call: true }),
  writtenScenario('reasoning', 'A long reasoning (120 paragraphs) written, its panel opened', { tokens: 7200, perFrame: 8, reasoning: true }),
  {
    name: 'sideSearch',
    label: 'Typing in the sidebar search over 5000 conversations (10,000 messages), then clearing it',
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { conversations: 5000 });
      const out: Record<string, Metrics> = {};
      out.open = await probe.load(`${base}/#/c/perf-c0`, shown('perf-c0-a'));
      await sidebar(probe.page);
      const field = probe.page.getByRole('searchbox', { name: 'Search chats' }).or(probe.page.getByRole('textbox', { name: 'Search chats' })).first();
      // A row of the list by its title's start (the list shows titles; a match in a message adds its snippet)
      const row = (start: string) => `[...document.querySelectorAll('aside button')].some((b) => b.textContent.trim().startsWith('${start}'))`;
      // Key by key, as typed: the titles are filtered on each, the messages searched once typing stops
      out.type = await probe.action(() => field.pressSequentially('Conversation 4242'), `!${row('Conversation 1')}`);
      out.clear = await probe.action(() => field.fill(''), row('Conversation 1'));
      out.heap = { heap: await probe.heap() };
      return out;
    }
  }
];

/**
 * An answer of the shape `stream` names written again through the app's own updates, `perFrame` pieces of text a frame
 * (a reasoning with its panel opened once it shows)
 */
function writtenScenario(name: string, label: string, stream: { tokens: number; perFrame: number; table?: boolean; list?: boolean; call?: boolean; reasoning?: boolean }): Scenario {
  return {
    name,
    label,
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { conversations: 3 });
      await probe.load(`${base}/#/c/perf-c0`, shown('perf-c0-a'));
      const out: Record<string, Metrics> = {};
      out.stream = await probe.action(async () => {
        await probe.page.evaluate(callTool, { name: 'stream', args: [stream], background: true });
        if (stream.reasoning) await probe.page.locator('[data-message-id="perf-c0-a"] button[aria-expanded]').click();
        await probe.page.evaluate(() => ('__perfRunning' in window ? window.__perfRunning : undefined));
      }, 'true');
      out.heap = { heap: await probe.heap() };
      return out;
    }
  };
}

/** The app's first start (an empty database) in a browser set to `lang`, until its first screen shows */
function bootScenario(lang: 'en' | 'ja' | 'zh'): Scenario {
  return {
    name: { en: 'boot', ja: 'bootJa', zh: 'bootZh' }[lang],
    label: `The first start (an empty database), in ${{ en: 'English', ja: 'Japanese', zh: 'Chinese' }[lang]}`,
    async run(probe, base, cpu) {
      await probe.page.addInitScript((l) => Object.defineProperty(navigator, 'languages', { get: () => [l] }), lang);
      await probe.throttle(cpu);
      const out: Record<string, Metrics> = {};
      // Its first screen: the sidebar, and the first steps with the providers to choose from
      out.open = await probe.load(`${base}/`, `!!document.querySelector('aside') && !!document.querySelector('main h2')`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  };
}

/**
 * Opening a conversation of `n` messages of every kind (src/perf/index.ts longMixed) from the sidebar, with a
 * passphrase or without; then its next older page, and away to a short one and back
 */
function openScenario(n: number, passphrase: boolean): Scenario {
  const last = shown(`perf-long-${n - 1}`);
  const long = `[data-message-id^="perf-long-"]`;
  return {
    name: `open${n}${passphrase ? 'Pass' : ''}`,
    label: `Opening a conversation of ${n.toLocaleString('en')} messages ${passphrase ? 'with' : 'without'} a passphrase`,
    async run(probe, base, cpu) {
      // The provider set up first (the chat shows it from the next start), then the data in one page: the data key
      // lives only in the page, as after unlocking
      await prepare(probe, base, 1, {});
      await probe.page.goto(`${base}/`);
      await toolsLoaded(probe.page);
      if (passphrase) await tool(probe.page, 'encrypt');
      await tool(probe.page, 'seed', { conversations: 3, longMessages: n, longMixed: true });
      // Each row found (and on a phone the drawer opened) just before its step: on a phone, a press closes the drawer
      const toShort = () => rowClick(probe, 'Conversation 0');
      const toLong = () => rowClick(probe, 'Long conversation');
      await (await toShort())();
      await probe.page.waitForFunction(shown('perf-c0-a'), undefined, { timeout: 60_000 });
      await probe.throttle(cpu);
      const out: Record<string, Metrics> = {};
      // selected: until it shows as chosen; first: its first messages on screen; time: down to its last one
      const marks = { selected: chosen('Long conversation'), first: `!!document.querySelector('${long}')` };
      out.open = await probe.action(await toLong(), last, marks);
      out.open.heap = await probe.heap();
      // Scrolled to the top: the page of messages above the ones shown
      const count = `document.querySelectorAll('${long}').length`;
      const before = await probe.page.evaluate(count);
      out.older = await probe.action(
        () =>
          probe.page.evaluate(() => {
            const chat = document.querySelector('.chat-scroll');
            if (!chat) throw new Error('No .chat-scroll');
            chat.scrollTop = 0;
          }),
        `${count} > ${before}`
      );
      out.toShort = await probe.action(await toShort(), shown('perf-c0-a'), { selected: chosen('Conversation 0') });
      out.back = await probe.action(await toLong(), last, marks);
      return out;
    }
  };
}

/**
 * Going between screens with a conversation of `n` messages open: to the Files tab and back to it, from the Files tab
 * to another conversation, to a file in the preview, and to the settings. As a person does it: through the sidebar (on a
 * phone, its drawer opened first, which is not timed), a file's entry, and the Settings button
 */
function viewsScenario(n: number): Scenario {
  const last = shown(`perf-long-${n - 1}`);
  const tab = (name: string) => `document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === ${JSON.stringify(name)}`;
  const filesShown = `${entries()} >= 60`;
  return {
    name: `views${n}`,
    label: `Between the chat (a conversation of ${n.toLocaleString('en')} messages), the Files tab (${SEED.files} files), a file and the settings`,
    async run(probe, base, cpu) {
      const { page } = probe;
      const phone = width(page) < 768;
      await prepare(probe, base, 1, { conversations: 3, longMessages: n, longMixed: true, files: SEED.files, folders: SEED.folders });
      // The Files tab lists the texts, as it does once a person has chosen so (it opens as it was left)
      await page.goto(`${base}/#/files?type=text`);
      await page.waitForFunction(filesShown, undefined, { timeout: 60_000 });
      await page.goto(`${base}/#/c/perf-long`);
      await page.waitForFunction(last, undefined, { timeout: 60_000 });
      // Read whole and counted (the context meter shows its count), so the first step starts from a settled chat
      await page.waitForFunction(() => !!document.querySelector('button[aria-label^="Context usage"] .tabular-nums'), undefined, { timeout: 60_000 });
      const tabClick = async (name: string) => {
        await sidebar(page);
        const el = await page.getByRole('tab', { name, exact: true }).elementHandle();
        return () => el.click();
      };
      await probe.throttle(cpu);
      const out: Record<string, Metrics> = {};
      // selected: until the press shows (the tab chosen, a page's header); time: until what it shows is there
      out.toFiles = await probe.action(await tabClick('Files'), filesShown, { selected: tab('Files') });
      out.backToChat = await probe.action(await tabClick('Chats'), last, { selected: tab('Chats') });
      await (await tabClick('Files'))();
      await page.waitForFunction(filesShown, undefined, { timeout: 60_000 });
      // As a link in the Files tab opens a conversation (a file's chat)
      out.toOtherChat = await probe.action(() => page.evaluate(() => (location.hash = '#/c/perf-c0')), shown('perf-c0-a'), { selected: `document.querySelector('main h1')?.textContent === 'Conversation 0'` });
      await (await tabClick('Files'))();
      await page.waitForFunction(filesShown, undefined, { timeout: 60_000 });
      if (phone) await page.keyboard.press('Escape');
      const entry = await page.locator('[data-entry] button').first().elementHandle();
      // In the preview, over the Files tab: its name shows first, then its text
      const fileShown = `(${previewShown} ?? ${filePage})`;
      const named = `!!${fileShown}?.textContent.includes('notes-')`;
      out.file = await probe.action(() => entry.click(), `${named} && ${fileShown}.textContent.includes('Line 1 of file')`, { selected: named });
      await page.keyboard.press('Escape');
      await page.waitForFunction(`!${previewShown}`, undefined, { timeout: 60_000 });
      await sidebar(page);
      const settings = await page.getByRole('button', { name: 'Settings', exact: true }).elementHandle();
      // Ready with its tabs: beside a tab's page, or on a phone in a list
      out.settings = await probe.action(() => settings.click(), `!!document.querySelector('[role="dialog"] [role="tabpanel"], [role="dialog"] [data-tab]')`, {
        selected: `!!document.querySelector('[role="dialog"][aria-modal="true"]')`
      });
      return out;
    }
  };
}

/** Moving one of `folders` folders that share `files` files, as renaming it in the Files tab moves it */
function moveScenario(name: string, files: number, folders: number): Scenario {
  return {
    name,
    label: `Moving a folder of ${files / folders} files among ${files}`,
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { conversations: 3, files, folders });
      const out: Record<string, Metrics> = {};
      await probe.load(`${base}/#/files`, `${entries()} >= ${folders}`);
      // As renaming it in the Files tab moves it, until the list shows it under its new name
      out.move = await probe.action(
        () => tool(probe.page, 'moveFolder', 'folder-1/', 'moved/'),
        `[...document.querySelectorAll('[data-entry]')].some((e) => e.textContent.includes('moved'))`
      );
      out.heap = { heap: await probe.heap() };
      return out;
    }
  };
}

/** Unlocking with a passphrase (`files` encrypted files), then the Files tab */
function unlockScenario(name: string, files: number): Scenario {
  return {
    name,
    label: `Unlocking with a passphrase (${files} encrypted files), then the Files tab`,
    async run(probe, base, cpu) {
      await probe.page.goto(`${base}/`);
      await toolsLoaded(probe.page);
      await tool(probe.page, 'seed', { conversations: 150, longMessages: 40, files, folders: 50 });
      // A passphrase set as a person sets it: the app then encrypts everything stored
      await probe.page.goto('about:blank');
      await probe.page.goto(`${base}/#/c/perf-long`);
      await probe.page.waitForFunction(shown('perf-long-39'), undefined, { timeout: 60_000 });
      await tool(probe.page, 'settingsTab', 'connections');
      const security = probe.page.frameLocator('iframe[title="Key protection"]');
      await security.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
      await security.getByLabel('Passphrase (confirm)').fill(PASSPHRASE);
      await security.getByRole('button', { name: 'Set passphrase' }).click();
      await probe.page.getByRole('status').filter({ hasText: 'Encrypted your conversations' }).waitFor({ timeout: 120_000 });
      await probe.page.goto('about:blank');
      await probe.throttle(cpu);
      const out: Record<string, Metrics> = {};
      const unlock = probe.page.frameLocator('iframe[title="Unlock"]');
      out.locked = await probe.load(`${base}/#/c/perf-long`, `!!document.querySelector('iframe[title="Unlock"]')`);
      await unlock.getByLabel('Passphrase').fill(PASSPHRASE);
      // Until the conversation that was open shows again
      out.unlock = await probe.action(() => unlock.getByRole('button', { name: 'Unlock' }).click(), shown('perf-long-39'));
      out.files = await probe.action(() => probe.page.evaluate(() => (location.hash = '#/files?type=text')), `${entries()} >= 60`);
      out.heap = { heap: await probe.heap() };
      return out;
    }
  };
}

/** Command lines of the shell in the sandbox, on a working folder of SHELL_FILES files given from memory (src/perf/index.ts shell) */
function shellScenario(): Scenario {
  return {
    name: 'shell',
    label: `The shell in the sandbox: its first line, a line, grep -r over ${SHELL_FILES} files, mv of ${SHELL_FILES / 2} files`,
    async run(probe, base, cpu) {
      await probe.page.goto(`${base}/`);
      await toolsLoaded(probe.page);
      // Its files made before (where the perf tools have it), so the steps measure the shell alone
      await probe.page.evaluate(callTool, { name: 'shellFolder', args: [SHELL_FILES, 2], optional: true });
      await probe.throttle(cpu);
      let answer: ShellAnswer | undefined;
      /** Run a line, checking that it did what is measured */
      const run = (line: string, expect: (a: ShellAnswer) => boolean) => async () => {
        const got = await tool(probe.page, 'shell', { line, files: SHELL_FILES, folders: 2 });
        answer = parseShellAnswer(got);
        if (!answer || !expect(answer)) throw new Error(`${line}: ${JSON.stringify(got)}`);
      };
      const out: Record<string, Metrics> = {};
      // The first loads the shell's script and the sandbox; every line starts a worker of its own
      out.first = await probe.action(run('true', (a) => a.code === 0), 'true');
      out.again = await probe.action(run('true', (a) => a.code === 0), 'true');
      // Every file read over the port, one at a time
      out.grep = await probe.action(run('grep -rl "file 999:" .', (a) => a.code === 0 && a.read === SHELL_FILES), 'true');
      out.mv = await probe.action(run('mkdir moved && mv folder-0/* moved/', (a) => a.code === 0 && a.changes === SHELL_FILES / 2 + 1), 'true');
      if (!answer) throw new Error('The shell gave no answer to mv');
      out.mv = { ...out.mv, answerKB: Math.round(answer.answerBytes / 1024) };
      out.heap = { heap: await probe.heap() };
      return out;
    }
  };
}

/**
 * The bash tool as a model's call runs it, in a conversation whose working folder holds BASH_FILES stored files: each
 * line planned in the sandbox (the files read from the database as it reads them) and its changes made
 */
function bashScenario(): Scenario {
  return {
    name: 'bash',
    label: `The bash tool on a working folder of ${BASH_FILES} stored files: its first line, ls -R, find, grep -r over them, mv of half of them`,
    async run(probe, base, cpu) {
      await prepare(probe, base, cpu, { conversations: 1, files: BASH_FILES, filesInConversations: true });
      await probe.load(`${base}/#/c/perf-c0`, shown('perf-c0-a'));
      const run = (line: string, expect: string) => async () => {
        const r = fieldsOf(await tool(probe.page, 'bash', { conversation: 'perf-c0', line }));
        const content = stringOf(r.content);
        if (r.isError || content === undefined || !content.includes(expect)) throw new Error(`${line}: ${(content ?? JSON.stringify(r)).slice(0, 300)}`);
      };
      const out: Record<string, Metrics> = {};
      // The first loads the shell's script and the sandbox
      out.first = await probe.action(run('pwd', '/user/work-0'), 'true');
      out.ls = await probe.action(run('ls -lR | wc -l', String(BASH_FILES + 1)), 'true');
      out.find = await probe.action(run('find . -name "*.md" | wc -l', String(BASH_FILES)), 'true');
      // Every file read from the database
      out.grep = await probe.action(run('grep -rl "file 999:" .', 'notes-999.md'), 'true');
      out.mv = await probe.action(run('mkdir moved && mv notes-*[02468].md moved/', `${BASH_FILES / 2} moved`), 'true');
      out.heap = { heap: await probe.heap() };
      return out;
    }
  };
}

/** The full-text search of the sidebar over 5000 conversations (10,000 messages), with a passphrase or without */
function searchScenario(name: string, passphrase: boolean): Scenario {
  return {
    name,
    label: `Full-text search ${passphrase ? 'with' : 'without'} a passphrase (5000 conversations, 10,000 messages)`,
    async run(probe, base, cpu) {
      // In one page: the data key lives only in the page, as after unlocking
      await probe.page.goto(`${base}/`);
      await toolsLoaded(probe.page);
      if (passphrase) await tool(probe.page, 'encrypt');
      await tool(probe.page, 'seed', { conversations: 5000 });
      await probe.throttle(cpu);
      const search = (q: string) => () => tool(probe.page, 'search', q);
      const out: Record<string, Metrics> = {};
      // The first search reads (and with a passphrase decrypts) every message; later ones read what it kept
      out.first = await probe.action(search('step 4321'), 'true');
      out.again = await probe.action(search('step 1234'), 'true');
      // Found nowhere: every message is looked at
      out.none = await probe.action(search('no such words'), 'true');
      out.heap = { heap: await probe.heap() };
      return out;
    }
  };
}
