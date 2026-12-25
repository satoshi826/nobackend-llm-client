// Flows of the changes the user makes on screen moving, one way per kind (CSS animations of the elements themselves,
// src/state/screen/motion.ts; docs/design-system.md "Motion"): what moves which way for each kind (nav, layer, swap, reflow), at a
// phone's width and a wide one, with screenshots held halfway through; presses while something moves; nothing moving
// under reduced motion
import type { Locator, Page } from 'playwright';
import { back, drawerOpen, settings, sidebar } from './back.ts';
import { addVenice, ask, entryName, type Flow, type FlowContext, previewLayer, send, settled, until, WAIT_MS } from './helpers.ts';

declare global {
  interface Window {
    /** Resolved once what moves is held halfway (false: nothing moved) */
    held?: Promise<boolean>;
  }
}

/**
 * Every motion the page makes (src/state/screen/motion.ts, styles.css), as it starts: "<kind> <way> <part>" for a part that
 * goes in, back or swaps (its copy leaving, or the part coming in), "layer <in|out> <look>" for a layer (a dialog, a
 * sheet, a menu; the phone's drawer: drawer), "reflow" for the rows of a reflow. The same one again within
 * 150 ms, or within 3 frames where frames are slower than that, is the same motion (a part's copy leaves at the press,
 * the part comes in a frame later; each row of a reflow). And each frame drawn in which the page itself could scroll:
 * what moves past its edge must not bring its scrollbars (expectMoves)
 */
async function watchMotions(page: Page) {
  await page.addInitScript(() => {
    // The page's own (not the frames in it)
    if (window.top !== window) return;
    // Kept across reloads
    const lines = (sessionStorage.getItem('e2e-motion') ?? '').split('\n').filter(Boolean);
    const last = new Map<string, { at: number; frame: number }>();
    let frame = 0;
    // Told in a task of its own: once the frame is laid out as it is drawn
    const drawn = new MessageChannel();
    drawn.port1.onmessage = () => {
      const { scrollWidth, clientWidth, scrollHeight, clientHeight } = document.documentElement;
      if (scrollWidth > clientWidth || scrollHeight > clientHeight) sessionStorage.setItem('e2e-page-scrolls', `${scrollWidth - clientWidth} px sideways, ${scrollHeight - clientHeight} px down`);
    };
    const count = () => {
      frame++;
      drawn.port2.postMessage(null);
      requestAnimationFrame(count);
    };
    requestAnimationFrame(count);
    /** The way each layer was last seen moving (a layer comes in once; the drawer in and out) */
    const layers = new WeakMap<Element, string>();
    const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    const add = (line: string) => {
      const now = performance.now();
      const before = last.get(line);
      last.set(line, { at: now, frame });
      if (before && (now - before.at < 150 || frame - before.frame <= 3)) return;
      lines.push(line);
      sessionStorage.setItem('e2e-motion', lines.join('\n'));
    };
    const partOf = (el: HTMLElement) => el.dataset.motionPart ?? /\bmotion-(main|chat|preview|settings)\b/.exec(el.className)?.[1] ?? '?';
    const describe = (el: HTMLElement, way: string) => {
      const [kind = '', dir = ''] = way.split('-');
      if (kind === 'reflow') return 'reflow';
      if (kind === 'layer') return `layer out ${dir}`;
      return `${kind} ${dir} ${partOf(el)}`;
    };
    addEventListener(
      'animationstart',
      (e) => {
        const el = e.target;
        if (!(el instanceof HTMLElement) || e.pseudoElement) return;
        const way = el.dataset.motionIn ?? el.dataset.motionOut;
        if (way) add(describe(el, way));
      },
      true
    );
    addEventListener(
      'transitionstart',
      (e) => {
        const el = e.target;
        // Under reduced motion every change of style is a transition of no time (styles.css): nothing moves
        if (!(el instanceof HTMLElement) || e.pseudoElement || reduced()) return;
        const line = el.classList.contains('layer-enter')
          ? `layer in ${['sheet', 'menu'].find((x) => el.classList.contains(x)) ?? 'dialog'}`
          : el.classList.contains('drawer') && e.propertyName === 'translate'
            ? `layer ${el.classList.contains('is-open') ? 'in' : 'out'} drawer`
            : null;
        if (!line || layers.get(el) === line) return;
        layers.set(el, line);
        add(line);
      },
      true
    );
  });
}

/** The animations and transitions of what a press moves (not the background's, not a control's own) */
const MOVING = '[data-motion-in], [data-motion-out], .layer-enter, .drawer';

/**
 * Holds what moves halfway, watched from before the press: each motion is paused as the page's change starts it, not
 * at a later frame (on a slow machine a frame lasts longer than a motion), and a few frames after the first (a part
 * comes in a frame after its copy starts leaving) all are set halfway; resolved false when nothing moved
 */
const arm = (page: Page) =>
  page.evaluate(([moving, ms]) => {
    const w = window;
    w.held = new Promise<boolean>((done) => {
      const caught = new Set<Animation>();
      const hold = () => {
        for (const a of document.getAnimations()) {
          const target = a.effect instanceof KeyframeEffect && !a.effect.pseudoElement ? a.effect.target : null;
          if (a.playState !== 'running' || !(target instanceof Element) || !target.matches(moving) || a.effect?.getComputedTiming().endTime === Infinity) continue;
          a.pause();
          caught.add(a);
        }
      };
      const changes = new MutationObserver(hold);
      changes.observe(document.documentElement, { subtree: true, childList: true, attributeFilter: ['class', 'data-motion-in', 'data-motion-out'] });
      const end = (moved: boolean) => {
        changes.disconnect();
        done(moved);
      };
      const since = performance.now();
      let seen = 0;
      const look = () => {
        if (caught.size && ++seen > 2) {
          for (const a of caught) a.currentTime = Number(a.effect?.getComputedTiming().duration ?? 200) / 2;
          return end(true);
        }
        if (performance.now() - since > ms) return end(false);
        requestAnimationFrame(look);
      };
      look();
    });
  }, [MOVING, WAIT_MS] as const);
const held = (page: Page) => page.evaluate(() => window.held ?? false);
const release = (page: Page) =>
  page.evaluate(() => {
    for (const a of document.getAnimations()) if (a.playState === 'paused') a.play();
  });

/** A screenshot halfway through what `act` moves: its animations held there while it is taken */
async function midway(page: Page, shot: FlowContext['shot'], name: string, act: () => Promise<unknown>) {
  await arm(page);
  await act();
  if (!(await held(page))) throw new Error(`${name}: nothing moved`);
  await shot(name, { moving: true });
  await release(page);
}

/**
 * A screenshot while what `act` starts moves slowed down (4 s): a part's motion and the sidebar's own (the highlight
 * sliding to the row chosen) seen together, halfway through
 */
async function slowed(page: Page, shot: FlowContext['shot'], name: string, act: () => Promise<unknown>) {
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    // A constructed sheet: the page's CSP takes no <style> element
    sheet.replaceSync('[data-motion-in], [data-motion-out] { animation-duration: 4s !important; } aside * { transition-duration: 4s !important; }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  await act();
  // Both ease out: halfway there a sixth of the way through
  await page.waitForTimeout(700);
  await shot(name, { moving: true });
  await page.evaluate(() => (document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1)));
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))));
}

/** Every motion so far */
const lines = async (page: Page) => (await page.evaluate(() => sessionStorage.getItem('e2e-motion') ?? '')).split('\n').filter(Boolean);

/** Waits until what moves has moved, as a person, slower than a flow, does before the next press */
async function calm(page: Page) {
  await page.evaluate(async (moving) => {
    // One starts on the press (a swap from a list a frame later, a part coming in a frame after its copy)
    const since = performance.now();
    for (let frames = 0; frames < 5 || performance.now() - since < 100; frames++) await new Promise((r) => requestAnimationFrame(r));
    for (;;) {
      const now = document.getAnimations().filter((a) => {
        const target = a.effect instanceof KeyframeEffect ? a.effect.target : null;
        return target instanceof Element && target.matches(moving) && a.effect?.getComputedTiming().endTime !== Infinity && a.playState !== 'finished' && a.playState !== 'idle';
      });
      if (!now.length && !document.querySelector('[data-motion-in], [data-motion-out]')) return;
      await Promise.all(now.map((a) => a.finished.catch(() => {})));
      await new Promise((r) => requestAnimationFrame(r));
    }
  }, MOVING);
}

/** How many motions each page's flow has looked at (flows run side by side) */
const seen = new WeakMap<Page, number>();

/** The motions since the last call, once all of them are over */
async function motions(page: Page) {
  await calm(page);
  const all = await lines(page);
  const since = all.slice(seen.get(page) ?? 0);
  seen.set(page, all.length);
  return since;
}

async function expectMoves(page: Page, step: string, expected: string[]) {
  // Menus opened on the way (Add here) are looked at in their own step
  const menus = expected.some((l) => l.endsWith(' menu'));
  const got = (await motions(page)).filter((l) => menus || !l.endsWith(' menu'));
  if (got.join('\n') !== expected.join('\n')) throw new Error(`${step}: the motions were ${JSON.stringify(got)}, not ${JSON.stringify(expected)}`);
  const scrolls = await page.evaluate(() => sessionStorage.getItem('e2e-page-scrolls'));
  if (scrolls) throw new Error(`${step}: the page could scroll as it moved (${scrolls})`);
}

/** Presses what is selected already: nothing moves */
async function pressAgain(page: Page, step: string, selected: Locator[]) {
  for (const control of selected) await control.click();
  await expectMoves(page, step, []);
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
    "at a phone's width: Back to the chat list brings the drawer in from its edge, and a conversation chosen there takes it out → a folder's dialog rises in as a sheet and goes; a folder opened in the Files tab moves in forward and Back moves it back; a file's preview moves in and Back moves it out → Settings rise in as a sheet over the drawer; a page of Settings moves in from their list and Back moves it out; a switch that shows rows moves the rows under it → a new chat swaps with a temporary one in place → a menu opens and closes as a layer → under reduced motion nothing moves, and each still changes",
  async run({ page, url, shot }) {
    await watchMotions(page);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(url);
    await addVenice(page);
    const main = page.getByRole('main');
    const menu = page.getByRole('button', { name: 'Menu', exact: true }).first();

    // layer: Back to the chat list brings the drawer in; a conversation chosen there takes it out
    await ask(page, 'A conversation that slides');
    await motions(page);
    await midway(page, shot, 'layer-drawer-in-midway', () => page.evaluate(() => history.back()));
    await until('the chat list on Back', () => drawerOpen(page));
    await calm(page);
    await midway(page, shot, 'layer-drawer-out-midway', () => sidebar(page).getByRole('button', { name: /A conversation that slides/ }).first().click());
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
    await entryName(page, 'plan.md').click();
    await previewLayer(page).getByRole('heading', { name: 'Day 1' }).waitFor();
    await expectMoves(page, 'A folder and a file opened at a phone width', ['nav forward main', 'nav forward preview']);
    await midway(page, shot, 'nav-back-preview-midway', () => back(page));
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
    // Only what is in view moves
    await suggestions(page).scrollIntoViewIfNeeded();
    await midway(page, shot, 'reflow-midway', () => toggle(settings(page), SUGGEST));
    await suggestions(page).waitFor({ state: 'detached' });
    await calm(page);
    await toggle(settings(page), SUGGEST);
    await suggestions(page).waitFor();
    await expectMoves(page, 'Settings over the drawer, a page of them and a switch that shows rows', ['layer in drawer', 'layer in sheet', 'nav forward settings', 'reflow', 'reflow']);
    await midway(page, shot, 'nav-back-settings-midway', () => back(page));
    await settings(page).getByRole('button', { name: /Appearance/ }).waitFor();
    await calm(page);
    await midway(page, shot, 'layer-sheet-out-midway', () => page.keyboard.press('Escape'));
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

    // A menu opens and closes as a layer
    await midway(page, shot, 'layer-menu-in-midway', () => page.getByRole('button', { name: 'Attach', exact: true }).click());
    await page.getByRole('menu').waitFor();
    await calm(page);
    await midway(page, shot, 'layer-menu-out-midway', () => page.keyboard.press('Escape'));
    await page.getByRole('menu').waitFor({ state: 'detached' });
    await until('the copy of the menu gone', async () => !(await page.locator('[data-motion-out]').count()));
    await expectMoves(page, 'A menu', ['layer in menu', 'layer out menu']);

    // Reduced motion: nothing moves, and everything still changes
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: 'Attach', exact: true }).click();
    await page.getByRole('menu').waitFor();
    await page.keyboard.press('Escape');
    if (await page.locator('[data-motion-out]').count()) throw new Error('A menu left moving under reduced motion');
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
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  }
};

export const motionWide: Flow = {
  name: 'motion-wide',
  label:
    'at a wide width: another conversation chosen in the list swaps in from where its row is, and a pin moves its row → the Files tab swaps in from the side of its tab; a folder made in a dialog that grows in and out; a folder opened moves in a little, and a sibling folder chosen in the sidebar swaps in; what is selected already (a conversation, a tab, a folder, a type of file) pressed again moves nothing; a click in the page of a preview as it moves in lands and leaves it open → Settings grow in; their tabs swap in from where each is; a switch that shows rows and a background that shows others move the rows; a confirmation grows in and out → under reduced motion nothing moves, and each still changes → a conversation deleted leaves the list as the rest move up',
  async run({ page, url, shot }) {
    await watchMotions(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(url);
    await addVenice(page);
    const main = page.getByRole('main');
    const side = sidebar(page);
    const row = (name: string) => side.getByRole('button', { name: new RegExp(name) }).first();

    // swap: two conversations, the newer first in the list
    await ask(page, 'The first conversation');
    await side.getByRole('button', { name: 'New chat' }).click();
    // The new chat takes the place of the first a frame later
    await calm(page);
    await ask(page, 'The second conversation');
    await motions(page);
    await midway(page, shot, 'swap-chat-midway', () => row('The first conversation').click());
    await main.getByRole('heading', { name: /The first conversation/ }).waitFor();
    await calm(page);
    // The row shows as chosen at the press; its highlight goes on sliding to it while the messages swap
    await slowed(page, shot, `swap-chat-highlight-${page.context().browser()?.browserType().name()}`, () => row('The second conversation').click());
    await main.getByRole('heading', { name: /The second conversation/ }).waitFor();
    await expectMoves(page, 'Conversations chosen in the list', ['swap down chat', 'swap up chat']);
    await pressAgain(page, 'The conversation open and its tab pressed again', [row('The second conversation'), side.getByRole('tab', { name: 'Chats' })]);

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
    await pressAgain(page, 'The Files tab and the folder open pressed again', [side.getByRole('tab', { name: 'Files' }), side.getByRole('button', { name: /^notes/ })]);
    await side.getByRole('button', { name: /^Text/ }).click();
    await expectMoves(page, 'A type of file chosen', ['swap down main']);
    await pressAgain(page, 'The type of file shown pressed again', [side.getByRole('button', { name: /^Text/ })]);
    await side.getByRole('button', { name: /^notes/ }).click();
    await inFolder(page, 'notes/');
    await expectMoves(page, 'Back from a type of file to a folder', ['swap up main']);

    // A press on a part as it moves lands: the preview of a page, held halfway as it comes in, takes a click in its page,
    // and stays open
    await main.locator('input[type="file"]').setInputFiles({ name: 'press.html', mimeType: 'text/html', buffer: Buffer.from(PAGE) });
    await entryName(page, 'press.html').waitFor();
    await calm(page);
    await arm(page);
    await entryName(page, 'press.html').click();
    if (!(await held(page))) throw new Error('The preview did not move in');
    await shot('nav-forward-preview-midway', { moving: true });
    const frame = previewLayer(page).frameLocator('iframe[src*="/sandbox/"]');
    await frame.getByRole('button', { name: 'Press me' }).click();
    await frame.getByRole('button', { name: 'Pressed' }).waitFor().catch(() => {
      throw new Error("A click in the page's frame as the preview moved in did not land");
    });
    if (!(await page.evaluate(() => document.getAnimations().some((a) => a.playState === 'paused')))) throw new Error('The preview stopped moving before the click');
    await release(page);
    await calm(page);
    if (!(await previewLayer(page).isVisible())) throw new Error('A press on the preview as it moved in closed it');
    // Its own button: the keys go to the page pressed
    await previewLayer(page).getByRole('button', { name: 'Close', exact: true }).click();
    await previewLayer(page).waitFor({ state: 'detached' });
    await expectMoves(page, 'A page in the preview, pressed as it moved in, and closed', ['nav forward preview', 'nav back preview']);

    // layer (Settings grow in), swap (their tabs), reflow (a switch, and the background's kind), a confirmation
    await midway(page, shot, 'layer-settings-in-midway', () => side.getByRole('button', { name: 'Settings', exact: true }).click());
    const tabs = settings(page).getByRole('tablist').first();
    await tabs.waitFor();
    await calm(page);
    await midway(page, shot, 'swap-settings-midway', () => tabs.getByRole('tab', { name: /Appearance/ }).click());
    await calm(page);
    // Selected already: neither the tab nor the background's kind moves (the motions of this step, below)
    await tabs.getByRole('tab', { name: /Appearance/ }).click();
    await settings(page).getByRole('tab', { name: 'Light' }).click();
    await calm(page);
    await tabs.getByRole('tab', { name: /Chat/ }).click();
    await calm(page);
    // Only what is in view moves
    await suggestions(page).scrollIntoViewIfNeeded();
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
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    // reflow: a conversation deleted leaves the list at the press, as its confirmation closes, and the rest move up
    await row('The second conversation').hover();
    await side.getByRole('button', { name: 'Delete', exact: true }).click();
    await confirm.waitFor();
    await calm(page);
    await motions(page);
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await side.getByRole('button', { name: /The second conversation/ }).waitFor({ state: 'detached' });
    const deleted = await motions(page);
    if (!deleted.includes('reflow')) throw new Error(`A conversation deleted moved no rows: the motions were ${JSON.stringify(deleted)}`);
  }
};
