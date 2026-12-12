// Models' use of the web (Settings → Web), apart from the sandbox's network (Settings → Running code): turned off, a
// model gets no web tool, no curl, and its code no network, while the user's own Run keeps the sandbox's network
import type { Page } from 'playwright';
import { addVenice, type Flow, openFilesTab, openSettings, previewLayer, send, settled } from './helpers.ts';

const latest = (page: Page) => page.locator('[data-message-id]').last();
const bash = (command: string) => `#call bash ${JSON.stringify({ command })}`;
const settingsDialog = (page: Page) => page.getByRole('dialog', { name: 'Settings' });
const closeSettings = (page: Page) => settingsDialog(page).getByRole('button', { name: 'Close' }).click();
/** The switch of models' use of the web, in Settings → Web */
const webSwitch = (page: Page) => settingsDialog(page).getByRole('switch', { name: /^Let models use the web/ });
const GET_JS = "try { const r = await fetch('https://other.example/items.json'); const items = await r.json(); console.log('got', items.length, 'items from', r.url); } catch (e) { console.log('failed:', e.message); }\n";

export const modelWeb: Flow = {
  name: 'model-web',
  label:
    "on Allow all, Settings → Web: models' use of the web turned off hides search and reading pages → the next request offers no web_search, fetch_url or fetch_file → a model's curl is not in its shell, saying the user turned off its use of the web → a model's node line asks as code does, and its fetch fails saying why → the user's Run of the same file in the Files tab reaches the site → turned on again, curl reaches the site with no card",
  // The sandbox's CSP refuses the site on the page with no network, and the browser says so
  expected: ['other.example/', 'net::ERR_'],
  sandboxReach: ['https://other.example'],
  async run({ page, url, a11y, shot }) {
    await page.context().route(/^https:\/\/other\.example\//, (route) => route.fulfill({ status: 200, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, body: '[1, 2]' }));
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'Running code');
    await page.getByRole('tablist', { name: 'Network' }).getByRole('tab', { name: 'Allow all' }).click();
    await closeSettings(page);

    // Off: what only matters while models use the web is not shown
    await openSettings(page, 'Web');
    await webSwitch(page).waitFor();
    if (!(await webSwitch(page).isChecked())) throw new Error("Models' use of the web is not on by default");
    await settingsDialog(page).getByRole('switch', { name: /^Let models read pages/ }).waitFor();
    await webSwitch(page).click();
    await settingsDialog(page).getByRole('switch', { name: /^Let models read pages/ }).waitFor({ state: 'detached' });
    if (await settingsDialog(page).getByRole('switch', { name: /^Use web search/ }).count()) throw new Error('Search settings are shown while models may not use the web');
    await a11y('web settings with models off the web');
    await shot('web settings with models off the web');
    await closeSettings(page);

    // No web tool is offered
    const sent = page.waitForRequest((r) => r.method() === 'POST' && /chat\/completions/.test(r.url()), { timeout: 30_000 });
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/net/get.js', content: GET_JS })}`);
    const body: unknown = JSON.parse((await sent).postData() ?? '{}');
    const tools = (typeof body === 'object' && body && 'tools' in body && Array.isArray(body.tools) ? body.tools : []).map((t: { function?: { name?: string } }) => t.function?.name);
    if (!tools.includes('bash') || tools.some((n) => n === 'web_search' || n === 'fetch_url' || n === 'fetch_file')) throw new Error(`Tools offered: ${tools.join(', ')}`);
    await settled(page);

    // No curl, and why
    await send(page, bash('curl -fsS https://other.example/items.json'));
    await latest(page).getByText(/curl: not in this shell, which has file and text commands, python3 and node only .*The user turned off your use of the web \(Settings → Web\): nothing here reaches the network\./).first().waitFor({ timeout: 30_000 });
    await settled(page);

    // The model's code: asked as code is, and its fetch fails saying why
    await send(page, bash('node get.js'));
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await latest(page).getByText("failed: fetch failed: https://other.example/items.json: the user turned off models' use of the web (Settings → Web)").first().waitFor({ timeout: 30_000 });
    await settled(page);

    // The user's own Run of the same file reaches the site, on the sandbox's network
    await openFilesTab(page);
    await page.getByText('net', { exact: true }).first().click();
    await page.getByRole('main').getByText('get.js', { exact: true }).click();
    const layer = previewLayer(page);
    await layer.getByRole('button', { name: 'Run', exact: true }).click();
    await layer.getByRole('region', { name: 'Result' }).getByText('got 2 items from https://other.example/items.json').waitFor({ timeout: 30_000 });
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: 'Chats', exact: true }).click();

    // On again: curl is there, and asks nothing of its own
    await openSettings(page, 'Web');
    await webSwitch(page).click();
    await settingsDialog(page).getByRole('switch', { name: /^Let models read pages/ }).waitFor();
    await closeSettings(page);
    await send(page, bash('curl -fsS https://other.example/items.json'));
    await latest(page).getByText(/^結果: \[1, 2\]$/).waitFor({ timeout: 30_000 });
    await settled(page);
  }
};
