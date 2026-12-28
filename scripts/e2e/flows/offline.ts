// The flows of the Service Worker (a release served while a tab is open, and working offline), and of a start whose files do not come
import type { Page } from 'playwright';
import { addVenice, attachPdf, type Flow, send, settled, until, WAIT_MS } from './helpers.ts';

/** Controlled by the Service Worker, which has cached the build's files */
export const swReady = (page: Page) => until('the Service Worker to control the page', () => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)));

/**
 * Has the browser check for a new Service Worker now (as it does by itself now and then), and waits until it has
 * activated: done with its activate step, which comes after it takes over the page
 */
const swUpdate = (page: Page) =>
  page.evaluate(async (ms) => {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) throw new Error('No Service Worker is registered');
    const activated = new Promise<void>((ok) =>
      reg.addEventListener('updatefound', () => {
        const sw = reg.installing;
        if (!sw) throw new Error('A Service Worker update was found with none installing');
        sw.addEventListener('statechange', () => sw.state === 'activated' && ok());
      })
    );
    await reg.update();
    await Promise.race([activated, new Promise((_, fail) => setTimeout(() => fail(new Error('No new Service Worker activated')), ms))]);
  }, WAIT_MS);

/** The files under assets/ the Service Worker has cached */
export const cachedAssets = (page: Page) =>
  page.evaluate(async () => {
    const names: string[] = [];
    for (const key of await caches.keys()) for (const req of await (await caches.open(key)).keys()) if (new URL(req.url).pathname.startsWith('/assets/')) names.push(new URL(req.url).pathname);
    return names;
  });

export const update: Flow = {
  name: 'update',
  deploys: true,
  label: "a tab opened before a release still loads its build's later parts (code highlighting, PDF reading, a carried library for node) → reloaded, it runs the new one → a release later, only the last two releases' files are cached → installable, and offline a reload starts the app with its conversation",
  // What WebKit logs of a request made while offline (Chromium's net::ERR_INTERNET_DISCONNECTED is expected everywhere)
  expected: ['WebKit encountered an internal error'],
  async run({ page, url, tmp, deploy }) {
    await page.goto(url);
    await addVenice(page);
    await swReady(page);
    const first = await cachedAssets(page);
    await deploy();
    await swUpdate(page);
    // Neither part has been loaded yet; the host has only the new release's files
    await send(page, 'コード例を見せて');
    await page.locator('[data-message-id] .hljs-keyword').first().waitFor();
    await settled(page);
    await attachPdf(page, tmp);
    // And a node line importing three, a library the app carries: what hands it to the sandbox is its build's too
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/old-tab/three.mjs', content: "import * as THREE from 'three';\nconsole.log('three', THREE.REVISION);" })}`);
    await settled(page);
    await send(page, `#call bash ${JSON.stringify({ command: 'node three.mjs' })}`);
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Run', exact: true }).click();
    await page.locator('[data-message-id]').last().getByText(/\bthree 187\b/).first().waitFor();
    await settled(page);

    await page.reload();
    await swReady(page);
    const renamed = (await page.evaluate(() => [...document.scripts].map((s) => s.src))).some((src) => src.endsWith('-r1.js'));
    if (!renamed) throw new Error('The reloaded page does not run the new release');
    // One release later the first release's files are gone, and the second's are kept
    const second = (await cachedAssets(page)).filter((f) => !first.includes(f));
    await deploy();
    await swUpdate(page);
    const now = await cachedAssets(page);
    if (first.some((f) => now.includes(f))) throw new Error('Files of two releases ago are still cached');
    if (!second.every((f) => now.includes(f))) throw new Error('Files of the release before are no longer cached');

    // Installable (what Chrome asks of a web app: manifest, icons, Service Worker; asked in Chromium), and it starts
    // offline: the Service Worker serves the app, the key vault and every script, stylesheet and font
    if (page.context().browser()?.browserType().name() === 'chromium') {
      const cdp = await page.context().newCDPSession(page);
      const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
      if (installabilityErrors.length) throw new Error(`Not installable: ${installabilityErrors.map((e) => e.errorId).join(', ')}`);
      const { errors } = await cdp.send('Page.getAppManifest');
      if (errors.length) throw new Error(`Manifest: ${errors.map((e) => e.message).join('; ')}`);
    }
    await page.context().setOffline(true);
    await page.reload();
    await page.locator('[data-message-id]').filter({ hasText: 'この PDF を読んで' }).first().waitFor();
    // With the vault: the app also starts once it gives up on one that does not answer, whose frame it takes away
    await page.frameLocator('iframe[src*="/vault/"]').locator('#root').waitFor({ state: 'attached' });
  }
};

export const startCut: Flow = {
  name: 'start-cut',
  label: "a first visit on a connection that loses files: one that the app starts with → the page says in every language that it takes long, and Reload opens the app → the browser's language, lost once → the app starts in it all the same → lost every time → the app starts in English, and in the language after a reload",
  // What the browsers log of a file cut off
  expected: ['net::ERR_FAILED', 'blocked http'],
  async run({ page, url, newContext, a11y, shot }) {
    // Before the Service Worker keeps the files, each file asked for comes from the network
    const lose = async (p: Page, name: string, times = Infinity) => {
      const path = new RegExp(`/assets/${name}-[^/]+\\.js$`);
      let lost = 0;
      await p.route(path, (r) => (lost++ < times ? r.abort() : r.continue()));
      return { found: () => p.unroute(path), lost: () => lost };
    };
    const i18n = await lose(page, 'i18n');
    await page.goto(url);
    await page.getByText('Loading is taking a while. If it goes on, check your connection and reload.').waitFor();
    await a11y('the start cut off');
    await shot('the start cut off');
    await i18n.found();
    await page.getByRole('link', { name: 'Reload' }).click();
    await page.getByRole('button', { name: 'New chat' }).waitFor();

    for (const times of [1, Infinity]) {
      const p = await (await newContext()).newPage();
      await p.addInitScript(() => {
        Object.defineProperty(navigator, 'languages', { get: () => ['ja'] });
        // Never there: it fetches the files on its own, and the second try may already get the language from it
        ServiceWorkerContainer.prototype.register = () => new Promise(() => {});
      });
      const language = await lose(p, '_language-ja', times);
      await p.goto(url);
      if (times === Infinity) {
        await p.getByRole('button', { name: 'New chat' }).waitFor();
        await language.found();
        await p.reload();
      }
      await p.getByRole('button', { name: '新しいチャット' }).waitFor();
      if (!language.lost()) throw new Error("The language's text was never asked for");
    }
  }
};
