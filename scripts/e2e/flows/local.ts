// The server on the user's machine, at the address set at runtime (scripts/mock/local.mjs)
import { type Flow, openSettings, pickModel, send, settled, vault } from './helpers.ts';

export const local: Flow = {
  name: 'local',
  label:
    'Local: an address off this machine is refused → one whose server does not allow this site is added, and the model picker says how to allow it → the address changed in Settings lists the models → chat without a key, then with one kept in the key vault',
  // The server that does not allow this site: the browser's own lines for the refused model list
  expected: ['blocked by CORS policy', 'net::ERR_FAILED', 'not allowed by Access-Control-Allow-Origin', 'due to access control checks'],
  async run({ page, url, mock, a11y, shot }) {
    await page.goto(url);
    await page.getByRole('button', { name: /^Local/ }).click();
    const address = page.getByRole('textbox', { name: 'Server address' });
    if ((await address.inputValue()) !== 'http://localhost:11434/v1') throw new Error(`The address offered: ${await address.inputValue()}`);
    await address.fill('http://192.168.1.5:11434/v1');
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.getByRole('alert').filter({ hasText: 'Only an address on this computer (localhost or 127.0.0.1) can be used.' }).waitFor();
    await a11y('address step');
    await shot('address step');
    // Not allowing this site: added all the same, and the model picker tells how to allow it
    await address.fill(`${mock}/local-nocors/v1/`);
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.getByRole('button', { name: /^Choose a model/ }).click();
    const picker = page.getByRole('dialog', { name: 'Choose a model' });
    await picker.getByText(/allows connections from this site \(CORS\).*OLLAMA_ORIGINS.*Enable CORS/).waitFor();
    await page.keyboard.press('Escape');
    // The right address, set in Settings: its models are listed there
    await openSettings(page, 'Connections and keys');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    // The only connection: open already
    const set = settings.getByRole('textbox', { name: 'Server address' });
    if ((await set.inputValue()) !== `${mock}/local-nocors/v1`) throw new Error(`The address kept: ${await set.inputValue()}`);
    await settings.getByText(/allows connections from this site \(CORS\)/).waitFor();
    await set.fill(`${mock}/local/v1`);
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await settings.getByText('Models found: 1').waitFor();
    await a11y('local connection');
    await shot('local connection');
    await page.keyboard.press('Escape');
    // Chat without a key, sent from the app itself
    await pickModel(page, 'mock-llama:8b');
    await send(page, 'こんにちは');
    await page.locator('[data-message-id]').filter({ hasText: 'ローカルモックの応答です / model: mock-llama:8b / key: なし' }).waitFor();
    await settled(page);
    // With a key kept in the vault: the vault sends it to the address set
    await openSettings(page, 'Connections and keys');
    const keys = vault(page, 'Key settings');
    await keys.getByRole('textbox').fill('mock-local');
    await keys.getByRole('button', { name: /save/i }).click();
    await settings.getByText('Key set').waitFor();
    await page.keyboard.press('Escape');
    await send(page, 'もう一度');
    await page.locator('[data-message-id]').filter({ hasText: 'ローカルモックの応答です / model: mock-llama:8b / key: あり' }).waitFor();
    await settled(page);
  }
};
