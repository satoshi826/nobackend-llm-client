// Flows of the changes the user makes on screen moving, one way per kind (View Transitions, src/state/motion.ts;
// docs/design-system.md §3.5): what moves which way for each kind (nav, layer, swap, reflow), at a phone's width and a
// wide one, with screenshots held halfway through; presses while something moves; nothing moving under reduced motion
import type { Locator, Page } from 'playwright';
import { back, drawerOpen, settings, sidebar } from './back.ts';
import { addVenice, ask, type Flow, type FlowContext, previewLayer, send, settled, until } from './helpers.ts';

declare global {
  interface Window {
    /** Resolved once what moves is held halfway (false: nothing moved) */
    held?: Promise<boolean>;
    /** Holds the view transition that starts next halfway */
    holdNext?: () => void;
  }
}

/**
 * Every view transition the page starts, as what moves in it (src/state/motion.ts): "<kind> <way> <part>" for a part
 * that goes in, back or swaps, "layer <way> <look>" for each layer, "reflow" for the items of a reflow ("other": none
 * of these); then " done" or " skipped: <why>" once over
 */
async function watchTransitions(page: Page) {
  await page.addInitScript(() => {
    // The page's own (not the frames in it)
    if (window.top !== window) return;
    // Kept across reloads
    const lines = (sessionStorage.getItem('e2e-nav') ?? '').split('\n').filter(Boolean);
    const start = Document.prototype.startViewTransition;
    if (typeof start !== 'function') return;
    /** What is named on its own: layers going (named before the picture before), or coming and reflowing (after the change) */
    const named = (way: string) =>
      [...document.querySelectorAll<HTMLElement>('*')].flatMap((el) => {
        const kinds = el.style.viewTransitionClass.split(' ').filter(Boolean);
        if (kinds[0] === 'layer') return [`layer ${way} ${kinds[1] ?? ''}`];
        return kinds[0] === 'reflow' ? ['reflow'] : [];
      });
    Document.prototype.startViewTransition = function (this: Document, ...args: Parameters<Document['startViewTransition']>) {
      const d = this.documentElement.dataset;
      const before = [...(d.motion ? [`${d.motion} ${d.motionWay} ${d.motionPart}`] : []), ...named('out')];
      const t = start.apply(this, args);
      // Held halfway once its animations are made, when a flow asks (arm)
      void t.ready.then(() => window.holdNext?.(), () => {});
      const i = lines.push(before.join(' + ') || 'other') - 1;
      const save = () => sessionStorage.setItem('e2e-nav', lines.join('\n'));
      save();
      // A drawer going is still named once it is gone: the same layer is not one coming
      const describe = () => [...new Set([...before, ...named('in').filter((x) => !before.includes(x.replace(' in ', ' out ')))])].join(' + ') || 'other';
      void t.updateCallbackDone.then(() => ((lines[i] = describe()), save())).catch(() => {});
      t.ready.catch((e: unknown) => ((lines[i] += ` skipped: ${String(e)}`), save()));
      void t.finished.then(() => ((lines[i] += ' done'), save()));
      return t;
    };
  });
}

/** The animations of what moves: a view transition's, or what moves in CSS (a menu) */
type Moving = 'view' | 'css';

/**
 * Holds what moves halfway, watched from before the press: a view transition as its animations are made, what moves
 * in CSS (a menu) at the first frame it moves in; resolved false when nothing moved within 2 s
 */
const arm = (page: Page, what: Moving) =>
  page.evaluate((what) => {
    const w = window;
    w.held = new Promise<boolean>((done) => {
      const halfway = (moving: Animation[]) => {
        for (const a of moving) {
          a.pause();
          a.currentTime = Number(a.effect?.getComputedTiming().duration ?? 200) / 2;
        }
      };
      const css = () => document.getAnimations().filter((a) => a.effect instanceof KeyframeEffect && a.effect.target instanceof Element && a.effect.target.matches('.layer-enter, .layer-leave'));
      const since = performance.now();
      if (what === 'view') {
        w.holdNext = () => {
          w.holdNext = undefined;
          halfway(document.getAnimations().filter((a) => a.effect instanceof KeyframeEffect && !!a.effect.pseudoElement?.startsWith('::view-transition')));
          done(true);
        };
        setTimeout(() => done(false), 2000);
        return;
      }
      const look = () => {
        const moving = css();
        if (moving.length) return done((halfway(moving), true));
        if (performance.now() - since > 2000) return done(false);
        requestAnimationFrame(look);
      };
      look();
    });
  }, what);
const held = (page: Page) => page.evaluate(() => window.held ?? false);
const release = (page: Page) =>
  page.evaluate(() => {
    for (const a of document.getAnimations()) if (a.playState === 'paused') a.play();
  });

/** A screenshot halfway through what `act` moves: its animations held there while it is taken */
async function midway(page: Page, shot: FlowContext['shot'], name: string, act: () => Promise<unknown>, what: Moving = 'view') {
  // WebKit's own screenshots of a transition held halfway crash it
  if (page.context().browser()?.browserType().name() !== 'chromium') {
    await act();
    return;
  }
  await arm(page, what);
  await act();
  if (!(await held(page))) throw new Error(`${name}: nothing moved`);
  await shot(name, { moving: true });
  await release(page);
}

/**
 * A screenshot while what `act` starts moves slowed down (4 s), in every engine (holding a transition, as midway does,
 * crashes WebKit's screenshots): the view transition and the sidebar's own motion (the highlight sliding to the row
 * chosen) seen together, halfway through
 */
async function slowed(page: Page, shot: FlowContext['shot'], name: string, act: () => Promise<unknown>) {
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    // A constructed sheet: the page's CSP takes no <style> element
    sheet.replaceSync('::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation-duration: 4s !important; } .motion-side * { transition-duration: 4s !important; }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  await act();
  // Both ease out: halfway there a sixth of the way through
  await page.waitForTimeout(700);
  await shot(name, { moving: true });
  await page.evaluate(() => (document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1)));
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))));
}

/** Every transition so far */
const lines = async (page: Page) => (await page.evaluate(() => sessionStorage.getItem('e2e-nav') ?? '')).split('\n').filter(Boolean);
const over = (all: string[]) => all.every((l) => / done$| skipped: /.test(l));

/** Waits until what moves has moved, as a person, slower than a flow, does before the next press */
async function calm(page: Page) {
  // One starts on the press (a layer a moment later), and is over in its 250 ms at most
  await page.waitForTimeout(100);
  await until('the transitions to end', async () => over(await lines(page)));
}

/** How many transitions each page's flow has looked at (flows run side by side) */
const seen = new WeakMap<Page, number>();

/** The transitions since the last call, once all of them are over */
async function transitions(page: Page) {
  await calm(page);
  const all = await lines(page);
  const since = all.slice(seen.get(page) ?? 0);
  seen.set(page, all.length);
  return since;
}

async function expectMoves(page: Page, step: string, expected: string[]) {
  // One a press quickly after it cut short (WebKit's double click opens a folder twice) changed nothing: left out
  const got = (await transitions(page)).filter((l) => !l.includes(' skipped: ')).map((l) => l.replace(/ done$/, ''));
  if (got.join('\n') !== expected.join('\n')) throw new Error(`${step}: the transitions were ${JSON.stringify(got)}, not ${JSON.stringify(expected)}`);
}

/** Waits until the Files tab shows the folder at `path` ('' for the top) */
const inFolder = (page: Page, path: string) => until(`the folder /${path}`, async () => (await page.evaluate(() => location.hash)) === (path ? `#/files/${path}` : '#/files'));

/** A new folder named `name` where the Files tab is: its dialog comes and goes */
async function newFolder(page: Page, name: string) {
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Add here' }).click();
  await page.getByRole('menuitem', { name: 'New folder' }).click();
  await page.getByLabel('Folder name').fill(name);
  await calm(page);
  await page.getByLabel('Folder name').press('Enter');
  await main.getByText(name, { exact: true }).waitFor();
  await calm(page);
}

/** Opens the folder `name` shown in the Files tab's pane */
const openIn = (page: Page, name: string) => page.getByRole('main').getByText(name, { exact: true }).dblclick();

/** A switch of Settings, turned by a press */
const toggle = (dialog: Locator, name: string) => dialog.getByRole('switch', { name }).click();
const SUGGEST = 'Suggest replies after each answer';
/** A row the switch above shows only while it is on */
const suggestions = (page: Page) => settings(page).getByRole('combobox', { name: 'Number of suggestions' });

/** A page with a button that says it was pressed */
const PAGE = '<!doctype html><meta charset="utf-8"><title>Press</title><button id="b">Press me</button><script>b.onclick = () => (b.textContent = "Pressed")</script>';

export const motionPhone: Flow = {
  name: 'motion-phone',
  label:
    "at a phone's width: Back to the chat list brings the drawer in from its edge, and a conversation chosen there takes it out → a folder's dialog comes up as a sheet and goes; a folder opened in the Files tab moves in forward and Back moves it back; a file's preview moves in and Back moves it out → Settings come up as a sheet over the drawer; a page of Settings moves in from their list and Back moves it out; a switch that shows rows moves the rows under it → a new chat swaps with a temporary one in place → a menu opens and closes as a layer in CSS → under reduced motion nothing moves, and each still changes",
  async run({ page, url, shot }) {
    await watchTransitions(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(url);
    await addVenice(page);
    if (!(await page.evaluate(() => typeof document.startViewTransition === 'function'))) return;
    const main = page.getByRole('main');
    const menu = page.getByRole('button', { name: 'Menu', exact: true }).first();

    // layer: Back to the chat list brings the drawer in; a conversation chosen there takes it out
    await ask(page, 'A conversation that slides');
    await transitions(page);
    await midway(page, shot, 'layer-drawer-in-midway', () => page.evaluate(() => history.back()));
    await until('the chat list on Back', () => drawerOpen(page));
    await calm(page);
    await sidebar(page).getByRole('button', { name: /A conversation that slides/ }).first().click();
    await until('the list to close', async () => !(await drawerOpen(page)));
    await expectMoves(page, 'Back to the chat list and a conversation chosen there', ['layer in drawer', 'layer out drawer']);

    // The Files tab from the drawer: the drawer goes, the Files tab under it changes at once
    await menu.click();
    await calm(page);
    await sidebar(page).getByRole('tab', { name: 'Files' }).click();
    await sidebar(page).getByRole('button', { name: 'All files' }).click();
    await until('the Files tab', async () => !(await drawerOpen(page)));
    await main.getByRole('tablist', { name: 'Layout' }).waitFor();
    await expectMoves(page, 'The Files tab from the drawer', ['layer in drawer', 'layer out drawer']);

    // layer (a sheet) and nav: a folder made in a dialog, opened, and Back from it
    await newFolder(page, 'trips');
    await openIn(page, 'trips');
    await inFolder(page, 'trips/');
    await calm(page);
    await newFolder(page, 'kyoto');
    await expectMoves(page, 'Folders made and opened at a phone width', ['layer in sheet', 'layer out sheet', 'nav forward main', 'layer in sheet', 'layer out sheet']);
    await midway(page, shot, 'nav-forward-midway', () => openIn(page, 'kyoto'));
    await inFolder(page, 'trips/kyoto/');
    await calm(page);
    await main.locator('input[type="file"]').setInputFiles({ name: 'plan.md', mimeType: 'text/markdown', buffer: Buffer.from('# Day 1\n\nTemples.\n') });
    await main.getByText('plan.md', { exact: true }).click();
    await previewLayer(page).getByRole('heading', { name: 'Day 1' }).waitFor();
    await expectMoves(page, 'A folder and a file opened at a phone width', ['nav forward main', 'nav forward preview']);
    await back(page);
    await previewLayer(page).waitFor({ state: 'detached' });
    await calm(page);
    await back(page);
    await inFolder(page, 'trips/');
    await expectMoves(page, 'Back from the preview and the folder at a phone width', ['nav back preview', 'nav back main']);

    // layer (a sheet over the drawer), nav (a page of Settings) and reflow (a switch that shows rows)
    await menu.click();
    await calm(page);
    await midway(page, shot, 'layer-sheet-in-midway', () => sidebar(page).getByRole('button', { name: 'Settings', exact: true }).click());
    await settings(page).getByRole('button', { name: /Chat/ }).first().waitFor();
    await calm(page);
    await settings(page).getByRole('button', { name: /Chat/ }).first().click();
    await settings(page).getByText('Instructions for every chat').waitFor();
    await calm(page);
    await midway(page, shot, 'reflow-midway', () => toggle(settings(page), SUGGEST));
    await suggestions(page).waitFor({ state: 'detached' });
    await calm(page);
    await toggle(settings(page), SUGGEST);
    await suggestions(page).waitFor();
    await expectMoves(page, 'Settings over the drawer, a page of them and a switch that shows rows', ['layer in drawer', 'layer in sheet', 'nav forward settings', 'reflow', 'reflow']);
    await back(page);
    await settings(page).getByRole('button', { name: /Appearance/ }).waitFor();
    await calm(page);
    await page.keyboard.press('Escape');
    await settings(page).waitFor({ state: 'detached' });
    await calm(page);
    if (await drawerOpen(page)) await page.keyboard.press('Escape');
    await until('the drawer closed', async () => !(await drawerOpen(page)));
    await expectMoves(page, 'Back to the list of Settings, and Settings and the drawer closed', ['nav back settings', 'layer out sheet', 'layer out drawer']);

    // swap: a new chat and a temporary one in its place
    await menu.click();
    await calm(page);
    await sidebar(page).getByRole('tab', { name: 'Chats' }).click();
    await sidebar(page).getByRole('button', { name: 'New chat' }).click();
    await until('the drawer closed', async () => !(await drawerOpen(page)));
    await calm(page);
    await midway(page, shot, 'swap-midway', () => page.getByRole('button', { name: 'Temporary chat', exact: true }).click());
    await page.getByRole('button', { name: 'Temporary chat: on' }).waitFor();
    await expectMoves(page, 'A new chat and a temporary one', ['layer in drawer', 'layer out drawer', 'swap none chat']);

    // A menu opens and closes as a layer, in CSS: no view transition
    await midway(page, shot, 'layer-menu-in-midway', () => page.getByRole('button', { name: 'Attach', exact: true }).click(), 'css');
    await page.getByRole('menu').waitFor();
    await page.waitForTimeout(300);
    await midway(page, shot, 'layer-menu-out-midway', () => page.keyboard.press('Escape'), 'css');
    await page.getByRole('menu').waitFor({ state: 'detached' });
    await until('the copy of the menu gone', async () => !(await page.locator('.layer-leave').count()));
    await expectMoves(page, 'A menu', []);

    // Reduced motion: nothing moves, and everything still changes
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: 'Attach', exact: true }).click();
    await page.getByRole('menu').waitFor();
    await page.keyboard.press('Escape');
    if (await page.locator('.layer-leave').count()) throw new Error('A menu left moving under reduced motion');
    await page.getByRole('button', { name: 'Temporary chat: on' }).click();
    await page.getByRole('button', { name: 'Temporary chat', exact: true }).waitFor();
    await menu.click();
    await until('the drawer open', () => drawerOpen(page));
    await sidebar(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await settings(page).getByRole('button', { name: /Chat/ }).first().click();
    await toggle(settings(page), SUGGEST);
    await suggestions(page).waitFor({ state: 'detached' });
    await toggle(settings(page), SUGGEST);
    await suggestions(page).waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await settings(page).waitFor({ state: 'detached' });
    await expectMoves(page, 'Under reduced motion at a phone width', []);
    await page.emulateMedia({ reducedMotion: null });
  }
};

export const motionWide: Flow = {
  name: 'motion-wide',
  label:
    'at a wide width: another conversation chosen in the list swaps in from where its row is, and a pin moves its row → the Files tab swaps in from the side of its tab; a folder made in a dialog that grows in and out; a folder opened moves in a little, and a sibling folder chosen in the sidebar swaps in; a press on the preview of a page as it moves in reaches nothing and leaves it open, and a click and a tap in its frame land while another part moves → Settings grow in; their tabs swap in from where each is; a switch that shows rows and a background that shows others move the rows; a confirmation grows in and out → under reduced motion nothing moves, and each still changes → a conversation deleted leaves the list as the rest move up',
  async run({ page, url, shot }) {
    await watchTransitions(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(url);
    await addVenice(page);
    if (!(await page.evaluate(() => typeof document.startViewTransition === 'function'))) return;
    const main = page.getByRole('main');
    const side = sidebar(page);
    const row = (name: string) => side.getByRole('button', { name: new RegExp(name) }).first();

    // swap: two conversations, the newer first in the list
    await ask(page, 'The first conversation');
    await side.getByRole('button', { name: 'New chat' }).click();
    // The new chat takes the place of the first a frame later
    await calm(page);
    await ask(page, 'The second conversation');
    await transitions(page);
    await midway(page, shot, 'swap-chat-midway', () => row('The first conversation').click());
    await main.getByRole('heading', { name: /The first conversation/ }).waitFor();
    await calm(page);
    // The row shows as chosen at the press; its highlight goes on sliding to it while the messages swap
    await slowed(page, shot, `swap-chat-highlight-${page.context().browser()?.browserType().name()}`, () => row('The second conversation').click());
    await main.getByRole('heading', { name: /The second conversation/ }).waitFor();
    await expectMoves(page, 'Conversations chosen in the list', ['swap down chat', 'swap up chat']);

    // reflow: a pin moves its row to the top of the list, and back
    await row('The first conversation').hover();
    await midway(page, shot, 'reflow-pin-midway', () => side.getByRole('button', { name: 'Pin', exact: true }).click());
    await side.getByRole('heading', { name: 'Pinned' }).waitFor();
    await calm(page);
    await row('The first conversation').hover();
    await side.getByRole('button', { name: 'Unpin', exact: true }).click();
    await side.getByRole('heading', { name: 'Pinned' }).waitFor({ state: 'detached' });
    await expectMoves(page, 'A pin given and taken', ['reflow', 'reflow']);

    // swap: the Files tab from the side of its tab; layer: a folder's dialog; nav: into a folder; swap: a sibling folder
    await midway(page, shot, 'swap-tab-midway', () => side.getByRole('tab', { name: 'Files' }).click());
    await main.getByRole('tablist', { name: 'Layout' }).waitFor();
    await calm(page);
    await main.getByRole('button', { name: 'Add here' }).click();
    await midway(page, shot, 'layer-dialog-in-midway', () => page.getByRole('menuitem', { name: 'New folder' }).click());
    await page.getByLabel('Folder name').fill('notes');
    await calm(page);
    await midway(page, shot, 'layer-dialog-out-midway', () => page.getByLabel('Folder name').press('Enter'));
    await main.getByText('notes', { exact: true }).waitFor();
    await calm(page);
    await newFolder(page, 'trips');
    await midway(page, shot, 'nav-forward-midway', () => openIn(page, 'trips'));
    await inFolder(page, 'trips/');
    await calm(page);
    // The sidebar lists the top folders most recent first: notes is below trips
    await midway(page, shot, 'swap-folder-midway', () => side.getByRole('button', { name: /^notes/ }).click());
    await inFolder(page, 'notes/');
    await expectMoves(page, 'The Files tab, folders made, one opened, and a sibling chosen', ['swap right main', 'layer in sheet', 'layer out sheet', 'layer in sheet', 'layer out sheet', 'nav forward main', 'swap down main']);

    // A press on a part while it moves (a page's preview, held halfway as it comes in) reaches nothing, not what is
    // under it (closing the preview); once it has moved, the press lands in the page
    await main.locator('input[type="file"]').setInputFiles({ name: 'press.html', mimeType: 'text/html', buffer: Buffer.from(PAGE) });
    await main.getByText('press.html', { exact: true }).waitFor();
    await calm(page);
    await arm(page, 'view');
    await main.getByText('press.html', { exact: true }).click();
    if (!(await held(page))) throw new Error('The preview did not move in');
    const frame = previewLayer(page).frameLocator('iframe[src*="/sandbox/"]');
    const button = frame.getByRole('button', { name: 'Press me' });
    // Forced: the browser gives the press to the page's root, over the frame
    await button.click({ force: true });
    await release(page);
    await calm(page);
    if (!(await previewLayer(page).isVisible())) throw new Error('A press on the preview as it moved in closed it');
    if (await frame.getByRole('button', { name: 'Pressed' }).count()) throw new Error('A press on the preview as it moved in reached the page');
    await button.click();
    await frame.getByRole('button', { name: 'Pressed' }).waitFor();
    // A press in a frame that is not moving lands while another part moves (here the preview's strip, held halfway):
    // a click, and in Chromium a tap (a touch screen's, sent as one: the context has none)
    const chromium = page.context().browser()?.browserType().name() === 'chromium';
    const tap = async () => {
      const box = await button.boundingBox();
      if (!box) throw new Error('No button in the page');
      const cdp = await page.context().newCDPSession(page);
      const at = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
    };
    const presses: [string, () => Promise<unknown>][] = [['click', () => button.click()]];
    if (chromium) presses.push(['tap', tap]);
    // The tap lands while nothing moves
    if (chromium) {
      await frame.getByRole('button', { name: 'Pressed' }).evaluate((b) => (b.textContent = 'Press me'));
      await tap();
      await frame.getByRole('button', { name: 'Pressed' }).waitFor();
    }
    for (const [how, press] of presses) {
      await arm(page, 'view');
      await page.evaluate(() => {
        const strip = document.querySelector<HTMLElement>('.motion-preview > div');
        if (!strip) throw new Error("No preview's strip");
        strip.style.viewTransitionName = 'strip';
        void document
          .startViewTransition(() => void (strip.style.translate = '0 4px'))
          .finished.finally(() => (strip.style.viewTransitionName = strip.style.translate = ''));
      });
      if (!(await held(page))) throw new Error("The preview's strip did not move");
      await frame.getByRole('button', { name: 'Pressed' }).evaluate((b) => (b.textContent = 'Press me'));
      await press();
      await frame.getByRole('button', { name: 'Pressed' }).waitFor({ timeout: 5000 }).catch(() => {
        throw new Error(`A ${how} in the page's frame as another part moved did not land`);
      });
      if (!(await page.evaluate(() => document.getAnimations().some((a) => a.playState === 'paused')))) throw new Error(`The strip stopped moving before the ${how}`);
      await release(page);
      await calm(page);
    }
    // Its own button: the keys go to the page pressed
    await previewLayer(page).getByRole('button', { name: 'Close', exact: true }).click();
    await previewLayer(page).waitFor({ state: 'detached' });
    await expectMoves(page, 'A page in the preview, pressed as it moved in and as another part moved, and closed', ['nav forward preview', ...presses.map(() => 'other'), 'nav back preview']);

    // layer (Settings grow in), swap (their tabs), reflow (a switch, and the background's kind), a confirmation
    await midway(page, shot, 'layer-settings-in-midway', () => side.getByRole('button', { name: 'Settings', exact: true }).click());
    const tabs = settings(page).getByRole('tablist').first();
    await tabs.waitFor();
    await calm(page);
    await midway(page, shot, 'swap-settings-midway', () => tabs.getByRole('tab', { name: /Appearance/ }).click());
    await calm(page);
    await tabs.getByRole('tab', { name: /Chat/ }).click();
    await calm(page);
    await midway(page, shot, 'reflow-midway', () => toggle(settings(page), SUGGEST));
    await suggestions(page).waitFor({ state: 'detached' });
    await calm(page);
    await toggle(settings(page), SUGGEST);
    await suggestions(page).waitFor();
    await calm(page);
    await tabs.getByRole('tab', { name: /Appearance/ }).click();
    await calm(page);
    await settings(page).getByRole('tab', { name: 'Solid' }).click();
    await calm(page);
    await settings(page).getByRole('tab', { name: 'Light' }).click();
    await calm(page);
    await tabs.getByRole('tab', { name: /Privacy/ }).click();
    await calm(page);
    await midway(page, shot, 'layer-confirm-in-midway', () => settings(page).getByRole('button', { name: 'Delete all data' }).click());
    const confirm = page.getByRole('alertdialog');
    await confirm.waitFor();
    await calm(page);
    await midway(page, shot, 'layer-confirm-out-midway', () => confirm.getByRole('button', { name: 'Cancel' }).click());
    await confirm.waitFor({ state: 'detached' });
    await calm(page);
    await page.keyboard.press('Escape');
    await settings(page).waitFor({ state: 'detached' });
    await expectMoves(page, 'Settings, their tabs, switches and a confirmation', [
      'layer in sheet',
      'swap down settings',
      'swap up settings',
      'reflow',
      'reflow',
      'swap down settings',
      'reflow',
      'reflow',
      'swap down settings',
      'layer in dialog',
      'layer out dialog',
      'layer out sheet'
    ]);

    // Reduced motion: nothing moves, and everything still changes
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await side.getByRole('tab', { name: 'Chats' }).click();
    await row('The first conversation').click();
    await main.getByRole('heading', { name: /The first conversation/ }).waitFor();
    await side.getByRole('button', { name: 'Settings', exact: true }).click();
    await tabs.getByRole('tab', { name: /Chat/ }).click();
    await toggle(settings(page), SUGGEST);
    await suggestions(page).waitFor({ state: 'detached' });
    await toggle(settings(page), SUGGEST);
    await suggestions(page).waitFor();
    await page.keyboard.press('Escape');
    await settings(page).waitFor({ state: 'detached' });
    await send(page, 'Sent under reduced motion');
    await settled(page);
    await expectMoves(page, 'Under reduced motion at a wide width', []);
    await page.emulateMedia({ reducedMotion: null });

    // reflow: a conversation deleted leaves the list at the press, as its confirmation closes, and the rest move up
    await row('The second conversation').hover();
    await side.getByRole('button', { name: 'Delete', exact: true }).click();
    await confirm.waitFor();
    await calm(page);
    await transitions(page);
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await side.getByRole('button', { name: /The second conversation/ }).waitFor({ state: 'detached' });
    const deleted = (await transitions(page)).filter((l) => !l.includes(' skipped: '));
    if (!deleted.some((l) => l.includes('reflow'))) throw new Error(`A conversation deleted moved no rows: the transitions were ${JSON.stringify(deleted)}`);
  }
};
