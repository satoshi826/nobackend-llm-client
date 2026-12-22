// Flows of the browser's Back (a phone's Back button or gesture): it closes the topmost layer, one at a time, and a
// layer closed another way leaves no place of its own in the history
import type { Page } from 'playwright';
import { ask, addVenice, type Flow, openFilesTab, openSettings, until } from './helpers.ts';

/**
 * The browser's Back, as a person presses it: a moment after what it closes showed (the history follows a layer in a
 * moment of its own), and answered once the history has settled again
 */
export async function back(page: Page) {
  await page.waitForTimeout(100);
  await page.evaluate(() => new Promise<void>((r) => {
    addEventListener('popstate', () => r(), { once: true });
    history.back();
  }));
  await page.waitForTimeout(100);
}

export const settings = (page: Page) => page.getByRole('dialog', { name: 'Settings' });
export const sidebar = (page: Page) => page.locator('aside[aria-label="Sidebar"]');
/** On a phone, the drawer is out of reach (inert) while it is closed */
export const drawerOpen = (page: Page) => sidebar(page).evaluate((el) => !el.hasAttribute('inert'));

/** Whether the main area shows the Files tab */
const filesShown = (page: Page) => page.getByRole('main').getByRole('tablist', { name: 'Layout' }).isVisible();

export const backCloses: Flow = {
  name: 'back-closes',
  label:
    'Back closes the topmost layer, leaving the screen under it as it was: a confirmation over Settings first, then Settings → Settings closed with Esc leave no place behind, so Back goes to the screen before → a menu closes on Back → reloaded with Settings open, the app opens without them and Back still closes them → on a phone, Back closes the drawer, and from a page of Settings returns to their list before closing them',
  async run({ page, url }) {
    await page.goto(url);
    await addVenice(page);
    await ask(page, 'A conversation to go back to');
    const chat = await page.evaluate(() => location.hash);
    await openFilesTab(page);

    // A confirmation over Settings: Back closes it, then Settings, and the Files tab under them is where it was
    await openSettings(page, 'Privacy and data');
    await settings(page).getByRole('button', { name: 'Delete all data' }).click();
    const confirm = page.getByRole('alertdialog');
    await confirm.waitFor();
    await back(page);
    await confirm.waitFor({ state: 'detached' });
    if (!(await settings(page).isVisible())) throw new Error('Back closed Settings with the confirmation');
    await back(page);
    await settings(page).waitFor({ state: 'detached' });
    if (!(await filesShown(page))) throw new Error('Back from Settings left the Files tab');
    if ((await page.evaluate(() => location.hash)) !== '#/files') throw new Error('The address is not the Files tab after Settings');

    // Closed with Esc, Settings leave no place: Back goes from the Files tab to the conversation
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await settings(page).waitFor();
    await page.keyboard.press('Escape');
    await settings(page).waitFor({ state: 'detached' });
    await back(page);
    await until('the conversation after Back', async () => (await page.evaluate(() => location.hash)) === chat && !(await filesShown(page)));

    // A menu
    await page.getByRole('button', { name: 'Attach', exact: true }).click();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    await back(page);
    await menu.waitFor({ state: 'detached' });
    if ((await page.evaluate(() => location.hash)) !== chat) throw new Error('Back from a menu left the conversation');

    // Reloaded with Settings open: they do not come back, no place of theirs is left, and Back closes them again
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await settings(page).waitFor();
    // Their place too, which follows in a moment: a reload before it has the history a step ahead of the browser's
    await page.waitForFunction(() => history.state !== null);
    await page.reload();
    await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
    if (await settings(page).count()) throw new Error('Settings reopened after a reload');
    if ((await page.evaluate(() => `${location.hash} ${JSON.stringify(history.state)}`)) !== `${chat} null`) throw new Error('A reload left the place of a layer gone');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await settings(page).waitFor();
    await back(page);
    await settings(page).waitFor({ state: 'detached' });

    // On a phone: the drawer, and Settings' list, then one of their pages
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole('button', { name: 'Menu' }).click();
    await until('the drawer to open', () => drawerOpen(page));
    await back(page);
    await until('the drawer to close on Back', async () => !(await drawerOpen(page)));
    if ((await page.evaluate(() => location.hash)) !== chat) throw new Error('Back from the drawer left the conversation');
    await page.getByRole('button', { name: 'Menu' }).click();
    await openSettings(page, 'Privacy and data');
    await settings(page).getByRole('button', { name: 'Back to settings' }).waitFor();
    await back(page);
    await settings(page).getByRole('button', { name: /^Privacy and data/ }).waitFor();
    await back(page);
    await settings(page).waitFor({ state: 'detached' });
    if (!(await drawerOpen(page))) throw new Error('Back from Settings closed the drawer under them');
  }
};

export const phoneBack: Flow = {
  name: 'phone-back',
  label:
    'on a phone, the page holds still and controls do not select their text, while a message and the input box do → Back from a conversation shows the chat list, whose conversation opens it again → Back from the Files tab shows the list too → Back from the list leaves the app',
  async run({ page, url, shot }) {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(url);
    await addVenice(page);
    await ask(page, 'A conversation on a phone');
    const chat = await page.evaluate(() => location.hash);

    // The page holds still, and controls do not select their text, while a message and the input box do
    const touch = await page.evaluate(() => {
      const style = (el: Element | null) => (el ? getComputedStyle(el) : null);
      const message = document.querySelector('[data-message-id] .md');
      return [
        style(document.documentElement)?.overscrollBehaviorY,
        style(document.querySelector('button'))?.userSelect,
        style(message)?.userSelect,
        style(document.querySelector('textarea'))?.userSelect,
        style(document.querySelector('.chat-scroll'))?.overscrollBehaviorY
      ].join();
    });
    if (touch !== 'none,none,auto,text,contain') throw new Error(`The page, a button, a message, the input box and the conversation's scrolling are ${touch}`);

    // Back from the conversation: the list, the conversation still under it
    await back(page);
    await until('the chat list on Back', () => drawerOpen(page));
    if ((await page.evaluate(() => location.hash)) !== chat) throw new Error('Back to the list changed the conversation under it');
    await shot('chat-list-on-back', { phone: false });
    // Chosen from the list, the conversation opens again, and Back shows the list again
    await sidebar(page).getByRole('button', { name: /A conversation on a phone/ }).first().click();
    await until('the list to close', async () => !(await drawerOpen(page)));
    await back(page);
    await until('the chat list on Back again', () => drawerOpen(page));

    // The Files tab, chosen in the list: Back shows the list
    await sidebar(page).getByRole('tab', { name: 'Files' }).click();
    await sidebar(page).getByRole('button', { name: 'All files' }).click();
    await until('the Files tab', async () => !(await drawerOpen(page)) && (await filesShown(page)));
    await back(page);
    await until('the chat list on Back from the Files tab', () => drawerOpen(page));

    // Back from the list leaves the app
    await page.goBack();
    await until('the app to be left', () => !page.url().startsWith(url));
  }
};
