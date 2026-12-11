// Flows of how a model uses tools: the limit per answer, tools sent only by name, the app's own tools
import type { Page } from 'playwright';
import { addVenice, type Flow, openSettings, send, sentMessages, settled, until } from './helpers.ts';

export const stepLimit: Flow = {
  name: 'step-limit',
  label: 'with the tool use limit set to 10 in Settings → Chat, an answer that uses tools 12 times stops at 10 and says so → Continue goes on with the same answer, followed to its end, which has its text and the usage of every step',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('dialog').getByRole('tab', { name: 'Chat', exact: true }).click();
    await page.getByRole('combobox', { name: 'Tool uses per answer' }).selectOption('10');
    await shot('tool use limit in settings');
    await page.keyboard.press('Escape');
    // The mock calls write_file 12 times (each step reports 200 / 20 tokens), then answers
    await send(page, 'ツールを何度も使って');
    await settled(page);
    const reply = page.locator('[data-message-id]').last();
    await reply.getByText('Stopped after using tools 10 times.').waitFor();
    await reply.getByText('2,000 / 200 tokens').waitFor();
    await a11y('stopped at the tool use limit');
    await shot('stopped at the limit');
    await reply.getByRole('button', { name: 'Continue' }).click();
    await reply.getByText('ツールを 12 回使い終えました。').waitFor();
    await settled(page);
    await reply.getByText('2,400 / 240 tokens').waitFor();
    // The list followed the answer as it went on
    await until('the list to show the end of the answer', () => page.locator('.chat-scroll').evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 2));
    if (await reply.getByText('Stopped after using tools').count()) throw new Error('The note stayed after the answer went on to its end');
    if ((await page.locator('[data-message-id]').count()) !== 2) throw new Error('Continue made another message instead of going on with the answer');
    const files = new Set((await reply.innerText()).match(/step-\d+\.txt/g));
    if (files.size !== 12) throw new Error(`The answer shows ${files.size} files written, not 12`);
    await shot('went on to the end');
  }
};

/** Puts the page in the background or back in front, as a phone's browser does when the user leaves the app */
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((hidden) => {
    if (hidden) {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    } else {
      Reflect.deleteProperty(document, 'hidden');
      Reflect.deleteProperty(document, 'visibilityState');
    }
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

export const backgroundCut: Flow = {
  name: 'background-cut',
  label:
    'an answer that wrote a file, whose connection drops while the app is in the background → back in front, it says it stopped in the background, with Continue and no error → Continue asks again from the file written, without the text that was cut off, and writes the rest on the same answer',
  // The browser reports the connection the mock drops
  expected: ['net::ERR_INCOMPLETE_CHUNKED_ENCODING', 'The network connection was lost'],
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    // The mock writes a file, starts the answer, and drops the connection 2 s later the first time
    await send(page, `続きを書いて #background ${Date.now()}`);
    const reply = page.locator('[data-message-id]').last();
    await reply.getByText('途中まで書いた回答の始まり').waitFor();
    await setHidden(page, true);
    await reply.getByText('Stopped while the app was in the background.').waitFor({ timeout: 15_000 });
    await setHidden(page, false);
    await settled(page);
    if (await reply.getByText(/connection was lost/).count()) throw new Error('The answer cut off in the background shows the error of its broken request');
    await a11y('stopped in the background');
    await shot('stopped in the background');
    const asked = page.waitForRequest((r) => r.url().endsWith('/chat/completions') && r.method() === 'POST');
    await reply.getByRole('button', { name: 'Continue' }).click();
    const sent = sentMessages(await asked);
    if (sent.at(-1)?.role !== 'tool') throw new Error(`Continue asked again from ${JSON.stringify(sent.at(-1))}, not from the file written`);
    if (JSON.stringify(sent).includes('途中まで書いた')) throw new Error('Continue sent the text that was cut off');
    await reply.getByText('続きを書き終えました。').waitFor();
    await settled(page);
    if (await reply.getByText('Stopped while the app was in the background.').count()) throw new Error('The note stayed after the answer went on to its end');
    if (await reply.getByText('途中まで書いた').count()) throw new Error('The text that was cut off stayed');
    if ((await page.locator('[data-message-id]').count()) !== 2) throw new Error('Continue made another message instead of going on with the answer');
    await shot('went on');
  }
};

export const aboutApp: Flow = {
  name: 'about-app',
  label: "with Settings → About letting models use about_app and list_models, and the image models loaded by Settings → Images, the model loads about_app with load_tools and calls it → its card shows, and the answer quotes the app's text and this session's setup → in a new chat the model loads list_models and asks for image models that take style references → its card shows, and the answer names the one the list gave",
  async run({ page, url, a11y }) {
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'About');
    await page.getByRole('switch', { name: /about_app/ }).check();
    await page.getByRole('switch', { name: /list_models/ }).check();
    await a11y('settings: about_app on');
    await page.getByRole('tab', { name: 'Images' }).click();
    await page.getByRole('dialog').getByText('Mock Image Flux').first().waitFor();
    await page.keyboard.press('Escape');
    await send(page, 'このアプリについて教えて');
    const answer = page.locator('[data-message-id]').last();
    await answer.getByText(/^このアプリ: # This app: nobackend-llm-client \/ - Setup: standard /).waitFor();
    await settled(page);
    await answer.getByText('How this app works', { exact: true }).waitFor();
    if (await answer.getByText(/^(load_tools|Load tools)$/).count()) throw new Error('Loading tools is shown as a tool card');
    // In a new chat, which has loaded no tools yet
    await page.getByRole('button', { name: 'New chat' }).click();
    await send(page, 'スタイル参照を使える画像モデルは？');
    const listed = page.locator('[data-message-id]').last();
    await listed.getByText('画像モデル: mock-image-style', { exact: true }).waitFor();
    await settled(page);
    await listed.getByText('Model list', { exact: true }).waitFor();
  }
};
