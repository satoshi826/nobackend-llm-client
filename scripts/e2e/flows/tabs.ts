// Flows of the app opened in more than one tab: one uses the data at a time
import { addVenice, type Flow, send, until } from './helpers.ts';

export const takenOver: Flow = {
  name: 'taken-over',
  label: 'an answer is being written → the app is opened in a second tab, which offers to use it there → once it does, the first tab stops its request and says so, writes nothing more, and the second shows the answer as cut off when the app was closed, not as stopped by the user',
  async run({ page, url }) {
    await page.goto(url);
    await addVenice(page);
    const cut = page.waitForEvent('requestfailed', { predicate: (r) => r.url().endsWith('/chat/completions') });
    await send(page, '長文 #until');
    await page.getByText('これは長い出力の 3 行目です').waitFor();
    const second = await page.context().newPage();
    await second.goto(page.url());
    await second.getByRole('button', { name: 'Use in this tab' }).click();
    await page.getByText('It is now used in another tab').waitFor();
    await cut;
    const answer = second.locator('[data-message-id]').last();
    await answer.getByText('Stopped when the app was closed or reloaded.').waitFor();
    await until('the second tab to be ready to send', () => second.getByRole('button', { name: 'Send' }).isVisible());
  }
};
