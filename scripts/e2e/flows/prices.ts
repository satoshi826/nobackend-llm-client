// The prices of the providers whose model lists have none, read from the public list models.dev (scripts/mock/web.mjs)
import { addFirstProvider, type Flow, modelButton } from './helpers.ts';

export const prices: Flow = {
  name: 'prices',
  label:
    "model prices: with OpenAI connected the picker shows the app's own list's, and a model not in it none → Refresh list reads models.dev once, with nothing of the user, and its newer prices show with where they are from; an odd one is left out → a reload keeps them and asks for nothing → a list that cannot be read leaves them as they were and says so, and the model list is read all the same",
  async run({ page, url, a11y, shot }) {
    const asked: Record<string, string>[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/models-dev/api.json')) asked.push(r.headers());
    });
    // Later than the date of the app's own list, whichever day this runs
    await page.clock.setSystemTime(Date.now() + 86_400_000);
    await page.goto(url);
    await addFirstProvider(page, /^OpenAI/, 'mock-oai');
    const picker = page.getByRole('dialog', { name: 'Choose a model' });
    /** Waits until a model's row (its last: the chosen one is at the top too) shows this price, or none */
    const priced = async (model: string, price: string | null) => {
      const row = picker.getByRole('listitem').filter({ hasText: model }).last();
      await row.waitFor();
      if (price) await row.getByText(price, { exact: true }).waitFor();
      else if (await row.getByText('≈').count()) throw new Error(`${model} has a price: ${await row.innerText()}`);
      return row;
    };
    await modelButton(page).click();
    await priced('gpt-6-sol', '≈ $2.00 / $10.00');
    await priced('gpt-mock-4o', null);
    if (asked.length) throw new Error('The prices were read before Refresh list was pressed');

    const refresh = picker.getByRole('button', { name: 'Refresh list' });
    await refresh.click();
    const read = await priced('gpt-6-sol', '≈ $1.50 / $7.50');
    await priced('gpt-mock-4o', '≈ $0.40 / $1.60');
    await priced('gpt-6.2-sol', '≈ $2.00 / $10.00');
    if (asked.length !== 1) throw new Error(`models.dev was asked ${asked.length} times`);
    for (const h of ['authorization', 'x-api-key', 'cookie', 'referer']) if (asked[0]?.[h]) throw new Error(`The request to models.dev carried ${h}`);
    await read.getByText('≈ $1.50 / $7.50').hover();
    await page.getByText(/public price list models\.dev \(read on \d{4}-\d{2}-\d{2}\)/).waitFor();
    await a11y('prices read');
    await shot('prices read');

    await page.reload();
    await modelButton(page).click();
    await priced('gpt-6-sol', '≈ $1.50 / $7.50');
    if (asked.length !== 1) throw new Error('A start of the app asked models.dev');

    // Played in the page: WebKit routes no request of a page a Service Worker controls
    await page.evaluate(() => {
      const real = window.fetch;
      window.fetch = (input, init) => (String(input instanceof Request ? input.url : input).endsWith('/models-dev/api.json') ? Promise.reject(new TypeError('Failed to fetch')) : real(input, init));
    });
    await refresh.click();
    await page.getByRole('status').getByText("Couldn't update the prices. The earlier ones are still shown.").waitFor();
    await priced('gpt-6-sol', '≈ $1.50 / $7.50');
    if (await picker.getByRole('alert').count()) throw new Error('Prices that could not be read show as an error of the list');
    await a11y('prices not read');
    await shot('prices not read');
  }
};
