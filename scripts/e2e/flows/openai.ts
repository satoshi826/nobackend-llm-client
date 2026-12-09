// OpenAI's chat, on the Responses API (scripts/mock/openai.mjs)
import { addFirstProvider, type Flow, pickModel, send, settled } from './helpers.ts';

export const openai: Flow = {
  name: 'openai',
  label:
    "OpenAI's chat on the Responses API, never stored there: gpt-6.2-sol offers its page's levels with no Off → at High it calls two tools in one step, shows the summary of its reasoning, and its reasoning goes back encrypted before the calls' outputs and in later turns → an organization not verified for summaries is answered without one",
  // The mock refuses the summary for an organization not verified, and the app asks again without it
  expected: ['status of 400 (Bad Request)'],
  async run({ page, url }) {
    await page.goto(url);
    await addFirstProvider(page, /^OpenAI/, 'mock-oai');
    await pickModel(page, 'gpt-6.2-sol');
    const reply = (text: string) => page.locator('[data-message-id]').filter({ hasText: text });
    // The model page's levels: no Off (the API refuses none for it), and no level named its default
    await page.getByRole('button', { name: 'Tools & output' }).click();
    const effort = page.getByRole('dialog', { name: 'Tools and output for this chat' }).getByRole('combobox', { name: 'Reasoning effort' });
    const levels = await effort.locator('option').allTextContents();
    if (levels.join() !== 'Model default,Low,Medium,High,Extra high,Max') throw new Error(`gpt-6.2-sol's levels: ${levels.join()}`);
    await effort.selectOption({ label: 'High' });
    await page.keyboard.press('Escape');
    // Two calls in one response; the mock refuses (400) their outputs without the reasoning that led to them, any
    // reasoning whose encrypted content changed, and any request that would be stored
    await send(page, '道具を使って答えて');
    const tools = reply('道具の結果 2 件を受け取りました / effort: high / summary: auto / 送り返された推論: 1');
    await tools.waitFor();
    await settled(page);
    await tools.getByRole('button', { name: /^Reasoning [\d,]+ characters/ }).first().click();
    await tools.getByText('質問の要点を確かめます（推論の要約）。').waitFor();
    // A later turn sends the earlier answer's two reasoning items back
    await send(page, 'もう一度');
    await reply('OpenAI モックの応答です / effort: high / summary: auto / 送り返された推論: 2').waitFor();
    await settled(page);
    // Summaries refused: asked again without one; the reasoning shows it was there, with no text
    await send(page, '未認証で答えて');
    const plain = reply('OpenAI モックの応答です / effort: high / summary: - / 送り返された推論: 3');
    await plain.waitFor();
    await settled(page);
    await plain.getByText('Reasoning (not returned)').waitFor();
  }
};
