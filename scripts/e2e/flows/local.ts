// The servers on the user's machine, at the address set at runtime (scripts/mock/local.mjs)
import { type Flow, openSettings, pickModel, send, settled, vault } from './helpers.ts';

export const local: Flow = {
  name: 'local',
  label:
    'Local: an address off this machine is refused → a search of the usual ports finds no server and says what to do for each, then finds LM Studio → one whose server does not allow this site is added, and the model picker says how to allow it → the address changed in Settings lists the chat models of LM Studio, with the context each is loaded with → chat without a key, then with one kept in the key vault; tools are off where the context is too short for them, until the chat turns some on → a model the server still has to load says so, and its answer how fast it was written → input longer than the context is an error → a server that refuses tools answers without, and is sent none after that → the models of Ollama, with their sizes and the one that runs in the cloud marked → thinking turned off',
  // The server that does not allow this site: the browser's own lines for the refused model list
  // And its lines for the paths a server that is neither LM Studio nor Ollama does not have, and for the tools it refuses
  expected: ['blocked by CORS policy', 'net::ERR_FAILED', 'not allowed by Access-Control-Allow-Origin', 'due to access control checks', 'status of 404', 'status of 400'],
  async run({ page, url, mock, a11y, shot }) {
    // Loaded by an earlier run
    for (const id of ['mock-gemma-vl', 'mock-devstral']) await fetch(`${mock}/lmstudio/api/v1/models/unload`, { method: 'POST', body: JSON.stringify({ instance_id: id }) });
    await page.goto(url);
    await page.getByRole('button', { name: /^Local/ }).click();
    const address = page.getByRole('textbox', { name: 'Server address' });
    if ((await address.inputValue()) !== 'http://localhost:11434/v1') throw new Error(`The address offered: ${await address.inputValue()}`);
    await address.fill('http://192.168.1.5:11434/v1');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Only an address on this computer (localhost or 127.0.0.1) can be used.' }).waitFor();
    await a11y('address step');
    await shot('address step');
    // The usual ports, played in the page: whatever this machine runs at them is not asked
    const running = (port: string) =>
      page.evaluate((port) => {
        const real = window.fetch;
        window.fetch = async (input, init) => {
          const u = new URL(input instanceof Request ? input.url : input, location.href);
          if (!['11434', '1234', '8080', '8000'].includes(u.port)) return real(input, init);
          if (u.port !== port || u.pathname !== '/v1/models') throw new TypeError('Failed to fetch');
          return Response.json({ object: 'list', data: [] });
        };
      }, port);
    await running('');
    const find = page.getByRole('button', { name: 'Look for a server' });
    await find.click();
    await page.getByRole('alert').filter({ hasText: 'No server was found at the default ports.' }).getByText(/^Ollama: .*OLLAMA_ORIGINS[^]*LM Studio: [^]*llama\.cpp: [^]*vLLM: /).waitFor();
    await a11y('no server found');
    await shot('no server found');
    await running('1234');
    await find.click();
    await page.getByRole('list', { name: 'Servers found' }).getByRole('button', { name: /^LM Studio http:\/\/localhost:1234\/v1/ }).waitFor();
    await a11y('server found');
    await shot('server found');
    // Not allowing this site: added all the same, and the model picker tells how to allow it
    await address.fill(`${mock}/local-nocors/v1/`);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByRole('button', { name: /^Choose a model/ }).click();
    const picker = page.getByRole('dialog', { name: 'Choose a model' });
    await picker.getByText(/doesn't allow connections from this site \(CORS\)/).waitFor();
    await picker.getByText(/OLLAMA_ORIGINS[^]*Enable CORS/).waitFor();
    await page.keyboard.press('Escape');
    // The right address, set in Settings: its models are listed there
    await openSettings(page, 'Connections and keys');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    // The only connection: open already
    const set = settings.getByRole('textbox', { name: 'Server address' });
    if ((await set.inputValue()) !== `${mock}/local-nocors/v1`) throw new Error(`The address kept: ${await set.inputValue()}`);
    await settings.getByText(/doesn't allow connections from this site \(CORS\)/).waitFor();
    /** Changes the address in Settings, open: the server there says how many chat models it has */
    const connect = async (address: string, found: number) => {
      await set.fill(address);
      await settings.getByRole('button', { name: 'Save', exact: true }).click();
      await settings.getByText(`Models found: ${found}`).waitFor();
    };
    await connect(`${mock}/lmstudio/v1`, 3);
    await a11y('local connection');
    await shot('local connection');
    await page.keyboard.press('Escape');
    /** The answer of a model, which tells whether a key came and how many tools */
    const answered = async (model: string, key: string, tools: RegExp) => {
      await page.locator('[data-message-id]').filter({ hasText: new RegExp(`ローカルモックの応答です / model: ${model} / key: ${key} / tools: ${tools.source}`) }).last().waitFor();
      await settled(page);
    };
    /** Waits for the context length a model is loaded with, on its row (its first: it may be among the recent ones too) of the picker, opened for it */
    const context = async (name: string, length: string) => {
      await page.getByRole('button', { name: /^Choose a model/ }).click();
      await picker.getByRole('listitem').filter({ hasText: name }).first().getByText(length, { exact: true }).waitFor();
    };
    const options = page.getByRole('dialog', { name: 'Tools and output for this chat' });
    const openOptions = () => page.getByRole('button', { name: 'Tools & output', exact: true }).click();
    // Chat without a key, sent from the app itself. LM Studio says that the model has tools, and its loaded context, too
    // short for them: off until the chat turns them on
    await context('Mock Qwen3 4B', '4K');
    await shot('local models');
    await page.keyboard.press('Escape');
    await pickModel(page, 'Mock Qwen3 4B');
    await send(page, 'こんにちは');
    await answered('mock-qwen3-4b', 'なし', /0/);
    await openOptions();
    await options.getByText('the context is only 4,096 tokens long').waitFor();
    await a11y('tools off for a short context');
    await shot('tools off for a short context');
    await options.getByRole('switch', { name: 'Skills' }).click();
    await page.keyboard.press('Escape');
    await send(page, '道具を使って');
    await answered('mock-qwen3-4b', 'なし', /[1-9]\d*/);
    // Loaded by the first request, which carries tools: how long its context is, and that it is too short for them, is known after
    await pickModel(page, 'Mock Devstral');
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await send(page, 'はじめまして #slow');
    await page.getByRole('status').getByText('The server is loading the model').waitFor();
    await answered('mock-devstral', 'なし', /[1-9]\d*/);
    await context('Mock Devstral', '4K');
    await page.keyboard.press('Escape');
    await page.getByText(/^[\d.]+ tokens\/s$/).waitFor();
    await send(page, 'もう一度');
    await answered('mock-devstral', 'なし', /0/);
    await pickModel(page, 'Mock Qwen3 4B');
    // Longer than that context: LM Studio's error event, after HTTP 200, whose data is a bare string
    await send(page, 'とても長い文章です。'.repeat(2000));
    const failed = page.getByRole('alert').filter({ hasText: "longer than this model's context length" });
    await failed.waitFor();
    await failed.getByRole('button', { name: 'Details' }).click();
    await failed.getByText(/loaded with context length of only 4096 tokens/).waitFor();
    await settled(page);
    await a11y('context too long');
    await shot('context too long');
    // With a key kept in the vault: the vault sends it to the address set. A model with no tools is sent none, and the
    // first chat with it loads it
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await openSettings(page, 'Connections and keys');
    const keys = vault(page, 'Key settings');
    await keys.getByRole('textbox').fill('mock-local');
    await keys.getByRole('button', { name: /save/i }).click();
    await settings.getByText('Key set').waitFor();
    await page.keyboard.press('Escape');
    await pickModel(page, 'Mock Gemma VL');
    await send(page, 'もう一度');
    await answered('mock-gemma-vl', 'あり', /0/);
    await context('Mock Gemma VL', '8K');
    await page.keyboard.press('Escape');
    // A server with no API of its own, which refuses the tools offered: answered without them
    await openSettings(page, 'Connections and keys');
    await connect(`${mock}/local/v1`, 1);
    await page.keyboard.press('Escape');
    await pickModel(page, 'mock-llama:8b');
    const refused = page.waitForResponse((r) => r.url().endsWith('/local/v1/chat/completions') && r.status() === 400);
    await send(page, '道具なしで');
    await refused;
    await answered('mock-llama:8b', 'あり', /0/);
    // Remembered, and said in the chat's options
    await openOptions();
    await options.getByText('the server refused them').waitFor();
    await shot('tools refused');
    await page.keyboard.press('Escape');
    let again = 0;
    page.on('response', (r) => {
      if (r.url().endsWith('/local/v1/chat/completions') && r.status() === 400) again++;
    });
    await send(page, 'もう一度道具なしで');
    await answered('mock-llama:8b', 'あり', /0/);
    if (again) throw new Error('Tools were sent again to a server that had refused them');
    // Ollama: the embedding model left out, and the cloud model marked as one whose conversation leaves this machine
    await openSettings(page, 'Connections and keys');
    await connect(`${mock}/ollama/v1`, 3);
    await page.keyboard.press('Escape');
    await context('mock-llama:8b', '4K');
    await picker.getByRole('listitem').filter({ hasText: 'mock-llama:8b' }).first().getByText('8.0B · Q4_K_M · 4.6 GB').waitFor();
    await picker.getByRole('listitem').filter({ hasText: 'mock-gpt:120b-cloud' }).getByText('Cloud', { exact: true }).waitFor();
    await picker.getByText("Models marked Cloud run on Ollama's servers").waitFor();
    await a11y('models of Ollama');
    await shot('models of Ollama');
    await page.keyboard.press('Escape');
    // Thinking turned off, where the server says that the model thinks
    await pickModel(page, 'mock-llama:8b');
    await openOptions();
    await page.getByRole('combobox', { name: 'Reasoning effort' }).selectOption('none');
    await page.keyboard.press('Escape');
    await send(page, '考えずに');
    await answered('mock-llama:8b', 'あり', /\d+ \/ effort: none/);
  }
};
