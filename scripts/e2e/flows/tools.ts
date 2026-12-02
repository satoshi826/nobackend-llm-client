// Flows of how a model uses tools: the limit per answer, tools sent only by name, the app's own tools
import { addVenice, type Flow, openSettings, send, settled, until } from './helpers.ts';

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

export const shellCalls: Flow = {
  name: 'bash',
  label: 'a model renames a file with bash, made without asking → a line that changes a built-in skill is refused by the table and changes nothing → its rm shows the approval card with the file, and once approved the file is gone',
  async run({ page, url, shot }) {
    await page.goto(url);
    await addVenice(page);
    await send(page, 'レポートにまとめて');
    await page.getByText('research-report/調査レポート.md').first().waitFor();
    await settled(page);
    // The mock renames with bash's mv, then answers with the tools it was sent for that last step: a rename in the
    // working folder is made without asking
    await send(page, '名前を変えて');
    const renamed = page.locator('[data-message-id]').last();
    await renamed.getByText(/^名前を変えました \(.*\bbash\b.*\): report\.md/).waitFor();
    await renamed.getByText(/\[saved: 1 moved or renamed\. Pages that refer to what moved by its old path need editing\]/).waitFor();
    await settled(page);
    await renamed.getByText('Shell', { exact: true }).waitFor();
    // A line the table refuses one change of (a built-in skill's file) changes nothing, and says what to do instead
    await send(page, `#call bash ${JSON.stringify({ command: 'echo more >> report.md && rm /skills/skill-creator/SKILL.md' })}`);
    await page.locator('[data-message-id]').last().getByText(/^結果: .*\[Nothing was changed: "\/skills\/skill-creator\/SKILL\.md" is a file of a built-in skill/s).waitFor();
    await settled(page);
    if (await page.getByRole('group', { name: 'Confirm tool run' }).count()) throw new Error('A refused line was asked about');
    // rm asks every time: the card shows the file it deletes, and once approved it is gone
    await send(page, '消して');
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    await approval.getByText('/user/research-report/report.md').waitFor();
    await approval.getByText('Removed', { exact: true }).waitFor();
    await shot('bash delete card');
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await page.locator('[data-message-id]').last().getByText(/^消しました \(.*\bbash\b.*\): \[saved: 1 deleted\]$/).waitFor();
    await settled(page);
  }
};

export const aboutApp: Flow = {
  name: 'about-app',
  label: 'with Settings → About letting models use about_app, the model loads it with load_tools and calls it → its card shows, and the answer quotes the app\'s text and this session\'s setup',
  async run({ page, url, a11y }) {
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'About');
    await page.getByRole('switch', { name: /about_app/ }).check();
    await a11y('settings: about_app on');
    await page.keyboard.press('Escape');
    await send(page, 'このアプリについて教えて');
    const answer = page.locator('[data-message-id]').last();
    await answer.getByText(/^このアプリ: # This app: nobackend-llm-client \/ - Setup: standard /).waitFor();
    await settled(page);
    await answer.getByText('How this app works', { exact: true }).waitFor();
    if (await answer.getByText(/^(load_tools|Load tools)$/).count()) throw new Error('Loading tools is shown as a tool card');
  }
};

export const listModels: Flow = {
  name: 'list-models',
  label: 'with Settings → About letting models use list_models and the image models loaded by Settings → Images, the model loads it and asks for image models that take style references → its card shows, and the answer names the one the list gave',
  async run({ page, url }) {
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'About');
    await page.getByRole('switch', { name: /list_models/ }).check();
    await page.getByRole('tab', { name: 'Images' }).click();
    await page.getByRole('dialog').getByText('Mock Image Flux').first().waitFor();
    await page.keyboard.press('Escape');
    await send(page, 'スタイル参照を使える画像モデルは？');
    const answer = page.locator('[data-message-id]').last();
    await answer.getByText('画像モデル: mock-image-style', { exact: true }).waitFor();
    await settled(page);
    await answer.getByText('Model list', { exact: true }).waitFor();
  }
};
