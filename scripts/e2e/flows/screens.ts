// Flows through the app's screens: Settings' accessibility checks and the keyboard, the phone layout
import type { Locator, Page } from 'playwright';
import { addVenice, ask, composer, conversation, type Flow, type FlowContext, modelButton, openSettings, previewLayer, send, settled, until, vault } from './helpers.ts';

/** The name of the focused element, for checks of where the focus went */
const focusedName = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el?.getAttribute('aria-label') || el?.textContent?.trim() || '';
  });

/** Waits for the focus to be on an element whose name starts with name */
const focusMovesTo = (page: Page, step: string, name: string) =>
  until(`the focus on "${name}" after ${step}`, async () => (await focusedName(page)).startsWith(name)).catch(async () => {
    throw new Error(`After ${step}, the focus is on "${await focusedName(page)}", not "${name}"`);
  });

/**
 * The names of the Settings tabs, once they are drawn: Settings load their code as they open, and after the phone size
 * they show their tabs again a moment after the window is wide; read before, the list is empty and nothing is checked
 */
async function tabNames(dialog: Locator) {
  await settingsTabs(dialog).first().waitFor();
  return settingsTabs(dialog).allInnerTexts();
}

/** The Settings tabs, apart from tabs in a page (a segmented control's) */
const settingsTabs = (dialog: Locator, name?: string) => dialog.getByRole('tablist', { name: 'Settings' }).getByRole('tab', name ? { name, exact: true } : {});

/** Where the keyboard flows start: a provider, and a conversation with two complete answers */
async function keyboardStart(page: Page, url: string) {
  await conversation(page, url, 'First question for the keyboard');
  await ask(page, 'Second question for the keyboard');
}

/**
 * The fetch page (its own page and CSP) opens from Settings → Web, its Jina key deletes show the trash icon, and it
 * closes
 */
async function fetchPageSettings(page: Page, a11y: FlowContext['a11y']) {
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  const fetchSettings = page.frameLocator('iframe[title="Fetch page settings"]');
  await fetchSettings.getByText('Jina Reader', { exact: true }).waitFor();
  await a11y('fetch page settings');
  // Both steps of deleting the Jina key carry the trash icon, drawn in its DOM (its CSP loads no images)
  await fetchSettings.getByLabel('API key').fill('mock-jina-key');
  await fetchSettings.getByRole('button', { name: 'Save' }).click();
  for (let step = 0; step < 2; step++) {
    const del = fetchSettings.getByRole('button', { name: 'Delete' });
    const icon = del.locator('svg.icon');
    await icon.waitFor();
    if (!(await icon.boundingBox())?.width) throw new Error("The Jina key's delete button shows no trash icon");
    await del.click();
  }
  await fetchSettings.getByLabel('API key').waitFor();
  await fetchSettings.getByRole('button', { name: 'Close' }).click();
  await page.locator('iframe[title="Fetch page settings"]').waitFor({ state: 'detached' });
}

/**
 * Accessibility checks, and Tab and Shift+Tab, through half of the Settings tabs (the first or the second, in their
 * order; the first half starts with Settings as they open, the list of tabs on a phone), and the fetch page from the
 * Web tab; the dialog stays open
 */
async function settingsHalf(page: Page, url: string, a11y: FlowContext['a11y'], focus: FlowContext['focus'], half: 0 | 1) {
  await keyboardStart(page, url);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog');
  if (!half) {
    await a11y('settings: as they open');
    await focus('settings: as they open');
  }
  const names = await tabNames(dialog);
  const middle = Math.ceil(names.length / 2);
  for (const name of half ? names.slice(middle) : names.slice(0, middle)) {
    await settingsTabs(dialog, name).click();
    // The page changes a frame later where it moves in
    await settingsTabs(dialog, name).and(dialog.locator('[aria-selected="true"]')).waitFor();
    await a11y(`settings: ${name}`);
    await focus(`settings: ${name}`);
    if (name === 'Web') await fetchPageSettings(page, a11y);
  }
  return dialog;
}

const KEYBOARD = 'at both sizes: nothing that takes the focus is under a sticky or floating part, or cut off at the edge of its area';

export const keyboardChatFiles: Flow = {
  name: 'keyboard-chat-files',
  label: `Tab and Shift+Tab through a conversation, the model picker and the Files tab (cards, list, a file in the preview), ${KEYBOARD}`,
  async run({ page, url, focus }) {
    await keyboardStart(page, url);
    await focus('chat');
    await modelButton(page).click();
    await focus('model picker');
    await page.keyboard.press('Escape');
    // More files than a screen holds
    await page.getByRole('tab', { name: 'Files' }).click();
    const main = page.getByRole('main');
    // The chat leaves as this shows, and has a place for files of its own
    await main.getByPlaceholder('Search files').waitFor();
    // The notice of the import lies over the cards for a few seconds, and may be gone before the last card shows
    const notice = page.getByText('Imported 24 files');
    const said = notice.waitFor();
    await main.locator('input[type="file"]').setInputFiles(Array.from({ length: 24 }, (_, i) => ({ name: `note-${i}.md`, mimeType: 'text/markdown', buffer: Buffer.from(`# Note ${i}\n\nSome text.`) })));
    await main.getByText('note-23.md').waitFor();
    await said;
    await notice.waitFor({ state: 'detached' });
    await focus('files: cards');
    await page.getByRole('tab', { name: 'Show as list' }).click();
    await focus('files: list');
    await main.getByText('note-0.md').click();
    await previewLayer(page).getByRole('heading', { name: 'Note 0' }).waitFor();
    await focus('files: a file');
  }
};

const SETTINGS = 'pass the accessibility checks, and Tab and Shift+Tab through them';

export const keyboardSettingsFirst: Flow = {
  name: 'keyboard-settings-first',
  label: `Settings as they open (the list of tabs on a phone) and the first half of their tabs ${SETTINGS}, ${KEYBOARD}`,
  async run({ page, url, a11y, focus }) {
    await settingsHalf(page, url, a11y, focus, 0);
  }
};

export const keyboardSettingsSecond: Flow = {
  name: 'keyboard-settings-second',
  label: `The second half of the Settings tabs and a new skill ${SETTINGS}, ${KEYBOARD}; the fetch page (its own page and CSP) opens from Settings → Web, its Jina key deletes show the trash icon, and it closes; a skill's form and adding a provider take the focus as they open in place of their button, and give it back to that button as they close; the vault's deletes show the trash icon, and deleting a provider's key says the provider goes with it`,
  async run({ page, url, a11y, focus }) {
    const dialog = await settingsHalf(page, url, a11y, focus, 1);
    // What opens in place of its button takes the keyboard (the first field), and gives it back to the button on close
    const focused = () =>
      page.evaluate(() => {
        const el = document.activeElement;
        return `${el?.tagName.toLowerCase()} ${el?.getAttribute('aria-label') || el?.getAttribute('placeholder') || el?.textContent?.trim()}`;
      });
    const focusOn = async (step: string, name: string) => {
      await until(`the focus on "${name}" after ${step}`, async () => (await focused()) === name).catch(async () => {
        throw new Error(`After ${step}, the focus is on "${await focused()}", not "${name}"`);
      });
    };
    await dialog.getByRole('tab', { name: 'Skills', exact: true }).click();
    await dialog.getByRole('button', { name: 'New skill' }).focus();
    await page.keyboard.press('Enter');
    await focusOn('New skill', 'input code-review');
    await page.keyboard.type('keyboard-skill');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Written with the keyboard.');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Answer briefly.');
    await focus('settings: a new skill');
    await dialog.getByRole('group', { name: 'New skill' }).getByRole('button', { name: 'Save' }).focus();
    await page.keyboard.press('Enter');
    await focusOn('saving the skill', 'button New skill');
    await dialog.getByRole('button', { name: 'Edit keyboard-skill' }).focus();
    await page.keyboard.press('Enter');
    await focusOn('Edit', 'input code-review');
    await dialog.getByRole('group', { name: 'Edit skill' }).getByRole('button', { name: 'Cancel' }).focus();
    await page.keyboard.press('Enter');
    await focusOn('Cancel', 'button Edit keyboard-skill');
    await dialog.getByRole('tab', { name: 'Connections and keys', exact: true }).click();
    await dialog.getByRole('button', { name: 'Add provider' }).focus();
    await page.keyboard.press('Enter');
    await focusOn('Add provider', 'div Add provider');
    await dialog.getByRole('group', { name: 'Add provider' }).getByRole('button', { name: 'Cancel' }).focus();
    await page.keyboard.press('Enter');
    await focusOn('Cancel', 'button Add provider');
    // The vault's deletes carry the trash icon, drawn in its DOM (its CSP loads no images); the key is under its connection
    await dialog.getByRole('button', { name: /^Venice/, expanded: false }).click();
    for (const frame of ['Key settings', 'Delete all keys']) {
      const icon = vault(page, frame).getByRole('button', { name: /^Delete/ }).first().locator('svg.icon');
      await icon.waitFor();
      if (!(await icon.boundingBox())?.width) throw new Error(`The delete button in "${frame}" shows no trash icon`);
    }
    // Only where the key is deleted does it say that the provider goes with it
    const keys = vault(page, 'Key settings');
    await keys.getByRole('button', { name: 'Delete' }).click();
    await keys.getByRole('alert').getByText('removes Venice.ai from your providers').waitFor();
  }
};

/** At a phone's width the sidebar is a drawer, opened by the header's Menu button, which every screen has */
export const phone: Flow = {
  name: 'phone',
  label: "on a phone, the first-run screen leads to the sidebar and Settings (a backup can be imported before any key): Settings' list opens a tab's page, whose back button returns to it with the focus on that tab's row → the new chat passes the accessibility checks → Settings opened at a tab (Chat, from the context meter) show its page, and back shows the list",
  async run({ page, url, a11y }) {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(url);
    await page.getByRole('button', { name: /Venice\.ai/ }).waitFor();
    await page.getByRole('button', { name: 'Menu' }).click();
    // Settings open on the list of tabs; a row opens its page, whose back button takes the focus and returns it to the row
    await openSettings(page, 'Privacy and data');
    await page.getByRole('button', { name: 'Import', exact: true }).waitFor();
    await focusMovesTo(page, 'opening a page', 'Back to settings');
    await page.keyboard.press('Enter');
    await focusMovesTo(page, 'going back', 'Privacy and data');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Import', exact: true }).waitFor();
    // Settings, then the sidebar: Esc closes the topmost (from a page, too)
    await page.keyboard.press('Escape');
    // Once focus is back on the sidebar's Settings button, the sidebar is the topmost
    await until('focus to return to Settings', () => page.getByRole('button', { name: 'Settings', exact: true }).evaluate((e) => e === document.activeElement));
    await page.keyboard.press('Escape');
    await addVenice(page);
    await composer(page).waitFor();
    await a11y('new chat');
    // Opened at a tab (Chat, from the context meter), Settings show its page; back shows the list, the focus on its row.
    // At a phone's size again: the accessibility checks end at the desktop's
    await page.setViewportSize({ width: 375, height: 812 });
    await send(page, 'A message for the context meter');
    await settled(page);
    await page.getByRole('button', { name: /^Context usage/ }).click();
    await page.getByRole('dialog', { name: 'Context usage' }).getByRole('button', { name: 'Settings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await dialog.getByRole('heading', { name: 'Chat' }).waitFor();
    await dialog.getByRole('button', { name: 'Back to settings' }).click();
    await focusMovesTo(page, 'going back', 'Chat');
    await a11y('settings: the list');
  }
};
