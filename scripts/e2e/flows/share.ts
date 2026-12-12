// Flows of the installed app's ways in from the system: what another app shares to it (the manifest's share_target,
// a POST the service worker takes), and its shortcuts
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright';
import { fieldsOf, listOf } from '../../../src/lib/parse.ts';
import { addVenice, composer, type Flow, openSettings, until, vault } from './helpers.ts';

const swReady = (page: Page) => until('the Service Worker to control the page', () => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)));

/** Shares as the system does: a page of another app's posting the manifest's fields and a file to the share action */
async function share(page: Page, url: string, fields: Record<string, string>, file: { name: string; mimeType: string; text: string }) {
  const inputs = Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${v}">`)
    .join('');
  const form = `<form method="post" enctype="multipart/form-data" action="${new URL('share-target', url).href}">${inputs}<input type="file" name="files"><button>Share</button></form>`;
  // A page of its own (not about:blank, which WebKit gives the app's CSP when the app opened it)
  await page.goto(`data:text/html,${encodeURIComponent(form)}`);
  await page.locator('input[type="file"]').setInputFiles({ name: file.name, mimeType: file.mimeType, buffer: Buffer.from(file.text) });
  await page.getByRole('button', { name: 'Share' }).click();
  await page.waitForURL((u) => u.href.startsWith(url));
}

/** The input box holds the shared text and the file is attached, nothing sent */
async function waiting(page: Page, text: string, file: string) {
  await until('the shared text in the input box', async () => (await composer(page).inputValue()).includes(text));
  await page.getByText(file, { exact: true }).waitFor();
  if (await page.locator('[data-message-id]').count()) throw new Error('What was shared was sent');
}

export const shareTarget: Flow = {
  name: 'share-target',
  label:
    'a page and a file shared to the app open a new chat with the title and address in the input box and the file attached, nothing sent → with a passphrase, a share while locked waits until the app is unlocked',
  async run({ page, url, shot }) {
    // Safari has no share target, and WebKit gives the page posting the share the app's CSP (it was opened from the app)
    if (page.context().browser()?.browserType().name() === 'webkit') return;
    await page.goto(url);
    await addVenice(page);
    await swReady(page);

    await share(page, url, { title: 'Trip ideas', text: '', url: 'https://example.com/trip' }, { name: 'plan.txt', mimeType: 'text/plain', text: 'Day 1: Kyoto' });
    await waiting(page, 'Trip ideas\nhttps://example.com/trip', 'plan.txt');
    await shot('shared-into-a-new-chat');

    // Locked: what was shared waits for the unlock
    await openSettings(page, 'Connections and keys');
    const security = vault(page, 'Key protection');
    const passphrase = `e2e-${randomUUID()}`;
    await security.getByLabel('Passphrase', { exact: true }).fill(passphrase);
    await security.getByLabel('Passphrase (confirm)').fill(passphrase);
    await security.getByRole('button', { name: 'Set passphrase' }).click();
    await security.getByText('encrypted with your passphrase (unlocked)').waitFor();
    // The app then encrypts its data with the new key: a share (a reload) before that ends finds the data in the clear
    // and the app unlocked, with only the keys locked
    await page.getByRole('status').filter({ hasText: 'Encrypted your conversations' }).waitFor();
    await share(page, url, { title: '', text: 'Shared while locked', url: '' }, { name: 'locked.md', mimeType: 'text/markdown', text: '# Later' });
    await page.getByRole('heading', { name: 'Locked', exact: true }).waitFor();
    const unlock = vault(page, 'Unlock');
    await unlock.getByLabel('Passphrase').fill(passphrase);
    await unlock.getByRole('button', { name: 'Unlock' }).click();
    await waiting(page, 'Shared while locked', 'locked.md');
  }
};

export const shortcuts: Flow = {
  name: 'shortcuts',
  label: "the manifest's shortcuts (New chat, Files) open where they say, in a window the app already has too",
  async run({ page, url }) {
    // The browser's launch queue, as an installed app's window has it: a launch is an event the flow sends
    await page.addInitScript(() => {
      const launchQueue = {
        setConsumer(consumer: (launch: { targetURL: string }) => void) {
          addEventListener('e2e-launch', (e) => e instanceof CustomEvent && typeof e.detail === 'string' && consumer({ targetURL: e.detail }));
        }
      };
      Object.defineProperty(window, 'launchQueue', { value: launchQueue });
    });
    const launch = (hash: string) => page.evaluate((h) => dispatchEvent(new CustomEvent('e2e-launch', { detail: new URL(h, location.href).href })), hash);
    const filesShown = () => page.getByRole('main').getByRole('tablist', { name: 'Layout' }).waitFor();
    await page.goto(url);
    await addVenice(page);
    const manifest: unknown = await page.evaluate(() => fetch('manifest.webmanifest').then((r) => r.json()));
    const list = listOf(fieldsOf(manifest).shortcuts)
      .map((x) => fieldsOf(x).url)
      .join();
    if (list !== './#/new,./#/files') throw new Error(`The shortcuts go to ${list}`);

    // Opened from a shortcut
    await page.goto(new URL('#/files', url).href);
    await filesShown();
    await page.goto(new URL('#/new', url).href);
    await composer(page).waitFor();
    await until('the address of a new chat', async () => (await page.evaluate(() => location.hash)) === '');

    // In the window already open (launch_handler focus-existing), over Settings: they close, and it goes there
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('dialog', { name: 'Settings' }).waitFor();
    await launch('#/files');
    await page.getByRole('dialog', { name: 'Settings' }).waitFor({ state: 'detached' });
    await filesShown();
    await launch('#/new');
    await composer(page).waitFor();
    // The app's own icon asks for no place: it only comes to the front
    await launch('./');
    if (!(await composer(page).isVisible())) throw new Error('A launch without a place moved the app');
  }
};
