// Flows of the screens the user goes to and comes back from moving (View Transitions, src/state/navigate.ts): which
// part moves which way, at a phone's width and a wide one, and nothing moving under reduced motion
import type { Page } from 'playwright';
import { back, drawerOpen, settings, sidebar } from './back.ts';
import { addVenice, ask, type Flow, type FlowContext, previewLayer, until } from './helpers.ts';

/** Every view transition the page starts, as "<direction> <part>", then " done" or " skipped: <why>" once over */
async function watchTransitions(page: Page) {
  await page.addInitScript(() => {
    // Kept across reloads
    const lines = (sessionStorage.getItem('e2e-nav') ?? '').split('\n').filter(Boolean);
    const start = Document.prototype.startViewTransition;
    if (typeof start !== 'function') return;
    Document.prototype.startViewTransition = function (this: Document, ...args: Parameters<Document['startViewTransition']>) {
      const t = start.apply(this, args);
      const i = lines.push(`${this.documentElement.dataset.nav} ${this.documentElement.dataset.navPart}`) - 1;
      const save = () => sessionStorage.setItem('e2e-nav', lines.join('\n'));
      save();
      t.ready.catch((e: unknown) => ((lines[i] += ` skipped: ${String(e)}`), save()));
      void t.finished.then(() => ((lines[i] += ' done'), save()));
      return t;
    };
  });
}

/** A screenshot halfway through the transition `act` starts: its animations held there while it is taken */
async function midway(page: Page, shot: FlowContext['shot'], name: string, act: () => Promise<void>) {
  await act();
  // WebKit's own screenshots of a transition held halfway crash it
  if (page.context().browser()?.browserType().name() !== 'chromium') return;
  const held = await page.evaluate(
    () =>
      new Promise<boolean>((done) => {
        const since = performance.now();
        const look = () => {
          const moving = document.getAnimations().filter((a) => a.effect instanceof KeyframeEffect && a.effect.pseudoElement?.startsWith('::view-transition'));
          if (moving.length) {
            for (const a of moving) {
              a.pause();
              a.currentTime = 100;
            }
            return done(true);
          }
          if (performance.now() - since > 2000) return done(false);
          requestAnimationFrame(look);
        };
        look();
      })
  );
  if (!held) throw new Error(`${name}: nothing moved`);
  await shot(name, { moving: true });
  await page.evaluate(() => {
    for (const a of document.getAnimations()) if (a.effect instanceof KeyframeEffect && a.effect.pseudoElement?.startsWith('::view-transition')) a.play();
  });
}

/** How many transitions the flow has looked at */
let seen = 0;

/** The transitions since the last call */
async function transitions(page: Page) {
  // One starts on the press, and is over in its 200 ms
  await page.waitForTimeout(100);
  const read = async () => (await page.evaluate(() => sessionStorage.getItem('e2e-nav') ?? '')).split('\n').filter(Boolean);
  const all = await until('the transitions to end', async () => {
    const lines = await read();
    return lines.every((l) => / done$| skipped: /.test(l)) ? lines : null;
  });
  const since = all.slice(seen);
  seen = all.length;
  return since.join('\n');
}

async function expectMoves(page: Page, step: string, expected: string) {
  // One a press quickly after it cut short (WebKit's double click opens a folder twice) changed nothing: left out
  const got = (await transitions(page))
    .split('\n')
    .filter((l) => !l.includes(' skipped: '))
    .join('\n');
  if (got !== expected) throw new Error(`${step}: the transitions were ${JSON.stringify(got)}, not ${JSON.stringify(expected)}`);
}

/** Waits until the Files tab shows the folder at `path` ('' for the top) */
const inFolder = (page: Page, path: string) => until(`the folder /${path}`, async () => (await page.evaluate(() => location.hash)) === (path ? `#/files/${path}` : "#/files"));

/** Two folders, one in the other, with a file in the inner one; the Files tab shows the top */
async function folders(page: Page) {
  const main = page.getByRole('main');
  for (const name of ['trips', 'kyoto']) {
    await main.getByRole('button', { name: 'Add here' }).click();
    await page.getByRole('menuitem', { name: 'New folder' }).click();
    await page.getByLabel('Folder name').fill(name);
    await page.getByLabel('Folder name').press('Enter');
    await main.getByText(name, { exact: true }).dblclick();
    await inFolder(page, name === 'trips' ? 'trips/' : 'trips/kyoto/');
  }
  await main.locator('input[type="file"]').setInputFiles({ name: 'plan.md', mimeType: 'text/markdown', buffer: Buffer.from('# Day 1\n\nTemples.\n') });
  await main.getByText('plan.md', { exact: true }).waitFor();
}

export const navMotion: Flow = {
  name: 'nav-motion',
  label:
    "at a phone's width, a conversation opened from the chat list and Back to it are the drawer's own slide, with no transition → a folder opened in the Files tab moves in forward and Back moves it back; a file's preview moves in and Back moves it out; a page of Settings moves in from their list and Back moves it out → at a wide width the same parts move a little, and Settings' tabs move forward or back by their order → under reduced motion nothing moves, and each still changes",
  async run({ page, url, shot }) {
    seen = 0;
    await watchTransitions(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(url);
    await addVenice(page);
    if (!(await page.evaluate(() => typeof document.startViewTransition === 'function'))) return;
    const main = page.getByRole('main');

    // A conversation, Back to the chat list and chosen there again: the drawer's own slide, no transition
    await ask(page, 'A conversation that slides');
    await transitions(page);
    await back(page);
    await until('the chat list on Back', () => drawerOpen(page));
    await sidebar(page).getByRole('button', { name: /A conversation that slides/ }).first().click();
    await until('the list to close', async () => !(await drawerOpen(page)));
    await expectMoves(page, 'A conversation and Back to the list at a phone width', '');

    // The Files tab from the drawer: the drawer's own slide
    await page.getByRole('button', { name: 'Menu', exact: true }).first().click();
    await sidebar(page).getByRole('tab', { name: 'Files' }).click();
    await sidebar(page).getByRole('button', { name: 'All files' }).click();
    await until('the Files tab', async () => !(await drawerOpen(page)));
    await main.getByRole('tablist', { name: 'Layout' }).waitFor();
    await folders(page);
    await expectMoves(page, 'Folders opened at a phone width', 'forward main done\nforward main done');
    await back(page);
    await inFolder(page, 'trips/');
    await expectMoves(page, 'Back from a folder at a phone width', 'back main done');
    await midway(page, shot, 'folder-forward-midway', () => main.getByText('kyoto', { exact: true }).dblclick());
    await main.getByText('plan.md', { exact: true }).click();
    await previewLayer(page).getByRole('heading', { name: 'Day 1' }).waitFor();
    await expectMoves(page, 'A folder and a file opened at a phone width', 'forward main done\nforward preview done');
    await back(page);
    await previewLayer(page).waitFor({ state: 'detached' });
    await expectMoves(page, 'Back from the preview at a phone width', 'back preview done');

    // Settings: a page from the list, and Back to it
    await page.getByRole('button', { name: 'Menu', exact: true }).first().click();
    await sidebar(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await midway(page, shot, 'settings-page-midway', () => settings(page).getByRole('button', { name: /Chat/ }).first().click());
    await settings(page).getByText('Instructions for every chat').waitFor();
    await expectMoves(page, 'A page of Settings at a phone width', 'forward settings done');
    await back(page);
    await settings(page).getByRole('button', { name: /Appearance/ }).waitFor();
    await expectMoves(page, 'Back to the list of Settings at a phone width', 'back settings done');
    await page.keyboard.press('Escape');
    await settings(page).waitFor({ state: 'detached' });
    if (await drawerOpen(page)) await page.keyboard.press('Escape');
    await until('the drawer closed', async () => !(await drawerOpen(page)));
    await transitions(page);
    await back(page);
    await inFolder(page, 'trips/');
    await expectMoves(page, 'Back from a folder again at a phone width', 'back main done');

    // Wide: the same parts, a little; Settings' tabs by their order
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await sidebar(page).getByRole('tab', { name: 'Files' }).waitFor();
    await transitions(page);
    await sidebar(page).getByRole('tab', { name: 'Files' }).click();
    await sidebar(page).getByRole('button', { name: 'trips' }).click();
    await inFolder(page, 'trips/');
    await midway(page, shot, 'folder-forward-midway-wide', () => main.getByText('kyoto', { exact: true }).dblclick());
    await midway(page, shot, 'preview-in-midway-wide', () => main.getByText('plan.md', { exact: true }).click());
    await previewLayer(page).getByRole('heading', { name: 'Day 1' }).waitFor();
    await expectMoves(page, 'Folders and a file opened at a wide width', 'forward main done\nforward main done\nforward preview done');
    await shot('preview-wide', { phone: false });
    await page.keyboard.press('Escape');
    await previewLayer(page).waitFor({ state: 'detached' });
    await back(page);
    await inFolder(page, 'trips/');
    await expectMoves(page, 'The preview closed and Back from a folder at a wide width', 'back preview done\nback main done');
    await sidebar(page).getByRole('button', { name: 'Settings', exact: true }).click();
    const tabs = settings(page).getByRole('tablist');
    await midway(page, shot, 'settings-tab-midway-wide', () => tabs.getByRole('tab', { name: /Appearance/ }).click());
    await tabs.getByRole('tab', { name: /Connections/ }).click();
    await expectMoves(page, "Settings' tabs at a wide width", 'forward settings done\nback settings done');
    await page.keyboard.press('Escape');
    await settings(page).waitFor({ state: 'detached' });

    // Reduced motion: nothing moves, and everything still changes
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await main.getByText('kyoto', { exact: true }).dblclick();
    await inFolder(page, 'trips/kyoto/');
    await main.getByText('plan.md', { exact: true }).click();
    await previewLayer(page).getByRole('heading', { name: 'Day 1' }).waitFor();
    await back(page);
    await previewLayer(page).waitFor({ state: 'detached' });
    await back(page);
    await inFolder(page, 'trips/');
    await expectMoves(page, 'Under reduced motion', '');
    await page.emulateMedia({ reducedMotion: null });
  }
};
