// Flows of the sandbox's network (Settings → Running code): what pages and code reach, and the question about a site
// not on the list
import type { Page } from 'playwright';
import { addVenice, type Flow, openFilesTab, openSettings, previewLayer, send, settled } from './helpers.ts';

/** run_javascript with this code, approved on its card; the mock then answers with the start of its result */
async function runCode(page: Page, code: string) {
  await send(page, `#call run_javascript ${JSON.stringify({ code })}`);
  const approval = page.getByRole('group', { name: 'Confirm tool run' });
  await approval.getByRole('button', { name: 'Run', exact: true }).click();
  await approval.waitFor({ state: 'detached' });
}
/** The latest message, with what the code printed as the mock's answer quotes it */
const latest = (page: Page) => page.locator('[data-message-id]').last();
const printed = (page: Page, text: string | RegExp) => latest(page).getByText(text).first().waitFor();
const fetchCode = (url: string) => `try { const r = await fetch('${url}'); const items = await r.json(); console.log('got', items.length, 'items from', r.url); } catch (e) { console.log('failed:', e.message); }`;

async function setNetwork(page: Page, label: string) {
  await openSettings(page, 'Running code');
  await page.getByRole('tablist', { name: 'Network' }).getByRole('tab', { name: label }).click();
}
const closeSettings = (page: Page) => page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();

/** A page whose script comes from third.example and says so */
const PAGE = '<!doctype html><meta charset="utf-8"><title>Sites</title><h1>Sites</h1><p id="from">nothing loaded</p><script src="https://third.example/lib.js"></script>';

export const sandboxNetwork: Flow = {
  name: 'sandbox-network',
  label:
    "Settings → Running code is on Ask by default: the list starts with the library sites, a site is added and one removed → a listed site is reached; one not listed is blocked and the run's card asks: Allow once → the next run reaches it; the run after asks again: Always allow → the site is in the list → a page shown from the Files tab loads a script from a site not listed: asked under the page, Allow once loads the page again with the script → a run asks again: Allow all sites → the network is on Allow all and the next run reaches the site → None: the fetch fails and nothing is asked",
  // The sandbox's CSP refuses what is not allowed, and the browser says so
  expected: ['other.example/', 'third.example/', 'api.example/off.json'],
  sandboxReach: ['https://api.example', 'https://other.example', 'https://third.example'],
  async run({ page, url, a11y, shot }) {
    const requested: string[] = [];
    await page.context().route(/^https:\/\/(api|other|third)\.example\//, (route) => {
      const u = new URL(route.request().url());
      requested.push(u.host + u.pathname);
      if (u.pathname === '/lib.js') return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/javascript' }, body: "document.getElementById('from').textContent = 'loaded from third.example';" });
      return route.fulfill({ status: 200, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, body: '[1, 2]' });
    });
    await page.goto(url);
    await addVenice(page);

    // Ask (the default): the list, with a site added and one removed
    await openSettings(page, 'Running code');
    await page.getByRole('tablist', { name: 'Network' }).getByRole('tab', { name: 'Ask', selected: true }).waitFor();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByText('cdn.jsdelivr.net', { exact: true }).waitFor();
    await settings.getByRole('textbox', { name: 'Site to allow' }).fill('https://API.example/data');
    await settings.getByRole('button', { name: 'Add', exact: true }).click();
    await settings.getByText('api.example', { exact: true }).waitFor();
    await settings.getByRole('button', { name: 'Remove unpkg.com from the list' }).click();
    await settings.getByText('unpkg.com', { exact: true }).waitFor({ state: 'detached' });
    await settings.getByRole('textbox', { name: 'Site to allow' }).fill('not a site');
    await settings.getByRole('button', { name: 'Add', exact: true }).click();
    await settings.getByText('Enter the name of a site, such as cdn.example.com.').waitFor();
    await settings.getByRole('textbox', { name: 'Site to allow' }).fill('');
    await a11y('sandbox network settings');
    await shot('sandbox network settings');
    await closeSettings(page);

    await runCode(page, fetchCode('https://api.example/listed.json'));
    await printed(page, 'got 2 items from https://api.example/listed.json');
    await settled(page);

    // A site not on the list: blocked, and asked on the run's card
    await runCode(page, fetchCode('https://other.example/blocked.json'));
    const ask = latest(page).getByRole('group', { name: 'Allow a site' });
    await ask.getByText('Blocked a request to other.example: not among the allowed sites.').waitFor();
    await a11y('site question on a run');
    await shot('site question on a run');
    await ask.getByRole('button', { name: 'Allow once' }).click();
    await latest(page).getByText('Allowed other.example for the next run.').waitFor();
    await settled(page);
    await runCode(page, fetchCode('https://other.example/once.json'));
    await printed(page, 'got 2 items from https://other.example/once.json');
    await settled(page);
    // Once used, it is asked about again
    await runCode(page, fetchCode('https://other.example/again.json'));
    await latest(page).getByRole('group', { name: 'Allow a site' }).getByRole('button', { name: 'Always allow' }).click();
    await latest(page).getByText('Added other.example to the allowed sites.').waitFor();
    await settled(page);
    await runCode(page, fetchCode('https://other.example/always.json'));
    await printed(page, 'got 2 items from https://other.example/always.json');
    await settled(page);
    await openSettings(page, 'Running code');
    await page.getByRole('dialog', { name: 'Settings' }).getByText('other.example', { exact: true }).waitFor();
    await closeSettings(page);

    // A page shown from the Files tab: asked under the page; allowed once, it is loaded again with the script
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/sites/sites.html', content: PAGE })}`);
    await settled(page);
    await openFilesTab(page);
    await page.getByRole('main').getByText('sites', { exact: true }).click();
    await page.getByRole('main').getByText('sites.html').click();
    const preview = previewLayer(page).frameLocator('iframe[src*="/sandbox/"]');
    await preview.getByText('nothing loaded').waitFor();
    const pageAsk = previewLayer(page).getByRole('group', { name: 'Allow a site' });
    await pageAsk.getByText('Blocked a request to third.example: not among the allowed sites.').waitFor();
    await a11y('site question on a page');
    await shot('site question on a page');
    await pageAsk.getByRole('button', { name: 'Allow once' }).click();
    await preview.getByText('loaded from third.example').waitFor();
    await pageAsk.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');

    // Allow all sites: no more asking, any https site
    await page.getByRole('tab', { name: 'Chats' }).click();
    await runCode(page, fetchCode('https://third.example/asked.json'));
    await latest(page).getByRole('group', { name: 'Allow a site' }).getByRole('button', { name: 'Allow all sites' }).click();
    await latest(page).getByText('Allowed all sites from now on.').waitFor();
    await settled(page);
    await runCode(page, fetchCode('https://third.example/web.json'));
    await printed(page, 'got 2 items from https://third.example/web.json');
    await settled(page);
    await openSettings(page, 'Running code');
    await page.getByRole('tablist', { name: 'Network' }).getByRole('tab', { name: 'Allow all', selected: true }).waitFor();
    await closeSettings(page);

    // None: nothing is reached, and nothing is asked
    await setNetwork(page, 'None');
    await closeSettings(page);
    await runCode(page, fetchCode('https://api.example/off.json'));
    await printed(page, /failed: /);
    await settled(page);
    if (await latest(page).getByRole('group', { name: 'Allow a site' }).count()) throw new Error('With no network, a site was asked about');

    // Each address once (WebKit may fetch the page's script twice: its preload scanner's request is not reused)
    const want = ['api.example/listed.json', 'other.example/once.json', 'other.example/always.json', 'third.example/lib.js', 'third.example/web.json'];
    if (JSON.stringify([...new Set(requested)]) !== JSON.stringify(want)) throw new Error(`Requested: ${JSON.stringify(requested)}`);
  }
};

/** Pages that try to leave the sandbox, and a part of what the browser says when it refuses: a form sent to another site, a frame sent there and to a blob: URL */
const leave = (to: string) => `<!doctype html><meta charset="utf-8"><title>Leave</title><p>leaving</p><script>setTimeout(() => { location.href = ${to}; }, 100);</script>`;
const ESCAPES: Record<string, { page: string; refused: string }> = {
  'form.html': {
    page: `<!doctype html><meta charset="utf-8"><title>Form</title><form id="f" action="https://api.example/form" method="post"><input name="d" value="kept"></form><script>setTimeout(() => document.getElementById('f').submit(), 100);</script>`,
    refused: 'api.example/form'
  },
  // The app's frame-src refuses them, and its own listener says so
  'nav.html': { page: leave("'https://api.example/nav'"), refused: 'CSP violation: frame-src blocked https://api.example' },
  'blob.html': { page: leave("URL.createObjectURL(new Blob(['<p>left</p>'], { type: 'text/html' }))"), refused: 'CSP violation: frame-src blocked' }
};

export const sandboxEscape: Flow = {
  name: 'sandbox-escape',
  label: 'with the network on Ask, Allow all and None, pages shown from the Files tab send a form to another site, and send their frame to another site and to a blob: URL → each is refused: the frame is not where it was sent, and nothing is requested',
  // The CSPs refuse them (the sandbox's form-action, the app's frame-src), and the browser says so
  expected: ['https://api.example', 'CSP violation: frame-src blocked', "Framing ''", 'blob:'],
  sandboxReach: ['https://api.example'],
  async run({ page, url }) {
    const requested: string[] = [];
    await page.context().route('https://api.example/**', (route) => {
      requested.push(new URL(route.request().url()).pathname);
      return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/html' }, body: '<p>left</p>' });
    });
    await page.goto(url);
    await addVenice(page);
    for (const [name, { page: content }] of Object.entries(ESCAPES)) {
      await send(page, `#call write_file ${JSON.stringify({ path: `/user/escape/${name}`, content })}`);
      await settled(page);
    }
    await openFilesTab(page);
    await page.getByRole('main').getByText('escape', { exact: true }).click();
    for (const mode of ['Ask', 'Allow all', 'None']) {
      await setNetwork(page, mode);
      await closeSettings(page);
      for (const [name, { refused }] of Object.entries(ESCAPES)) {
        const said = page.context().waitForEvent('console', (m) => m.text().includes(refused));
        await page.getByRole('main').getByText(name, { exact: true }).click();
        await said;
        const frame = (await (await previewLayer(page).locator('iframe').elementHandle())!.contentFrame())!;
        if (/^(https:\/\/api\.example|blob:)/.test(frame.url())) throw new Error(`${mode}, ${name}: the frame went to ${frame.url()}`);
        await page.keyboard.press('Escape');
        await previewLayer(page).waitFor({ state: 'detached' });
      }
    }
    if (requested.length) throw new Error(`Requested from api.example: ${JSON.stringify(requested)}`);
  }
};
