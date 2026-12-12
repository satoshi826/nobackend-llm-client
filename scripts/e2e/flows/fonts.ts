// Settings → Appearance → Fonts: the device's families for the conversation's text and for code, listed by the Local
// Font Access API (stubbed here with families no device has: the computed font-family is what is checked), or, where
// the browser has no such API, the built-in fonts this device draws
import type { Locator, Page } from 'playwright';
import { addVenice, composer, type Flow, openSettings, send, settled, until } from './helpers.ts';

const settingsDialog = (page: Page) => page.getByRole('dialog', { name: 'Settings' });
const closeSettings = async (page: Page) => {
  await settingsDialog(page).getByRole('button', { name: 'Close' }).click();
  await settingsDialog(page).waitFor({ state: 'detached' });
};
/** The first family an element is drawn in, without its quotes */
const firstFamily = (el: Locator) => el.evaluate((e) => (getComputedStyle(e).fontFamily.split(',')[0] ?? '').trim().replace(/^"|"$/g, ''));
const drawnIn = (what: string, el: Locator, family: string) =>
  until(`${what} drawn in ${family}`, async () => (await firstFamily(el)) === family).catch(async () => {
    throw new Error(`${what} is drawn in ${await firstFamily(el)}, not ${family}`);
  });
/** A font's field, and the list it opens */
const fontField = (page: Page, name: string) => settingsDialog(page).getByRole('button', { name: new RegExp(`^${name}:`) });
const fontList = (page: Page, name: string) => settingsDialog(page).getByRole('list', { name });
/** The name of each entry of a list, read as text: entries away from the view are not laid out */
const entryNames = (list: Locator) => list.getByRole('button').locator('span[style] > span:first-child').allTextContents();

export const fonts: Flow = {
  name: 'fonts',
  label:
    "Settings → Appearance → Fonts: the device's families listed (the API stubbed), one entry per family → a family picked for messages, one found by search for code → the answer's text, the user's message and the composer in the first, a code block in the second, the Send button in the app's font → Default goes back → with no API, the built-in fonts this device draws are listed after Default, and one picked sets it",
  async run({ page, url, a11y, shot }) {
    await page.addInitScript(() => {
      const fonts = ['Stub Serif', 'Stub Mono', 'Stub Sans'].flatMap((family) => ['Regular', 'Bold'].map((style) => ({ family, style, fullName: `${family} ${style}`, postscriptName: `${family}-${style}` })));
      Reflect.set(window, 'queryLocalFonts', () => Promise.resolve(fonts));
    });
    await page.goto(url);
    await addVenice(page);
    await send(page, 'コードの例を見せて');
    await settled(page);
    const answer = page.locator('[data-message-id] .md').filter({ has: page.locator('pre code') }).first();
    const code = answer.locator('pre code').first();
    const question = page.locator('[data-message-id]').getByText('コードの例を見せて', { exact: true }).locator('..');
    const appFont = await firstFamily(page.getByRole('button', { name: 'Send' }));

    // Listed: one entry per family, each drawn in its own font
    await openSettings(page, 'Appearance');
    const dialog = settingsDialog(page);
    await fontField(page, 'Messages').click();
    const list = fontList(page, 'Messages');
    await list.getByRole('button').nth(3).waitFor();
    const names = await entryNames(list);
    if (names.join() !== 'Default,Stub Mono,Stub Sans,Stub Serif') throw new Error(`The list holds ${names.join(', ')}`);
    await drawnIn('An entry of the list', list.getByText('Stub Sans', { exact: true }), 'Stub Sans');
    await a11y('font list');
    await shot('font list');
    await list.getByRole('button', { name: /^Stub Serif/ }).click();
    await dialog.getByRole('button', { name: /^Messages: Stub Serif/ }).waitFor();

    await fontField(page, 'Code').click();
    const codeList = fontList(page, 'Code');
    await dialog.getByRole('textbox', { name: 'Filter by name' }).fill('MONO');
    await until('only the matching family listed', async () => (await codeList.getByRole('button').count()) === 1);
    await codeList.getByRole('button', { name: /^Stub Mono/ }).click();
    await dialog.getByRole('button', { name: /^Code: Stub Mono/ }).waitFor();
    await shot('fonts picked');
    await closeSettings(page);

    await drawnIn("The answer's text", answer, 'Stub Serif');
    await drawnIn("The user's message", question, 'Stub Serif');
    await drawnIn('The composer', composer(page), 'Stub Serif');
    await drawnIn('A code block', code, 'Stub Mono');
    await drawnIn('The Send button', page.getByRole('button', { name: 'Send' }), appFont);
    await shot('chat in the picked fonts');

    // Default goes back to the app's font
    await openSettings(page, 'Appearance');
    await fontField(page, 'Messages').click();
    await list.getByRole('button', { name: /^Default/ }).click();
    await dialog.getByRole('button', { name: /^Messages: Default/ }).waitFor();
    await closeSettings(page);
    await drawnIn("The answer's text", answer, appFont);
    await drawnIn('A code block', code, 'Stub Mono');

    // No API (Safari, Firefox, Android): Default, then the built-in fonts this device draws, measured; or a line saying
    // there are no others
    await page.evaluate(() => {
      Reflect.deleteProperty(window, 'queryLocalFonts');
      Reflect.deleteProperty(Window.prototype, 'queryLocalFonts');
    });
    for (const [label, el] of [
      ['Messages', answer],
      ['Code', code]
    ] as const) {
      await openSettings(page, 'Appearance');
      await fontField(page, label).click();
      const detected = fontList(page, label);
      await detected.getByRole('button').first().waitFor();
      const [first, ...rest] = await entryNames(detected);
      if (first !== 'Default' || rest.some((n) => n.startsWith('Stub'))) throw new Error(`The ${label} list holds ${[first, ...rest].join(', ')}`);
      await a11y(`detected ${label} fonts`);
      await shot(`detected ${label} fonts`);
      const [family] = rest;
      if (family) {
        await detected.getByRole('button', { name: new RegExp(`^${family}`) }).first().click();
        await dialog.getByRole('button', { name: new RegExp(`^${label}: ${family}`) }).waitFor();
      } else await detected.getByText('This device has no other fonts to choose.').waitFor();
      await closeSettings(page);
      if (family) await drawnIn(label === 'Messages' ? "The answer's text" : 'A code block', el, family);
    }
  }
};
