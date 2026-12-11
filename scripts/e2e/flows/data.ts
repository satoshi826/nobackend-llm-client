// Flows of the data kept in the browser: the passphrase lock, backups (skills' files too), asking the browser to keep
// it, and the offer to install the app
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { addVenice, answer, ask, composer, conversation, deflatedZip, exportBackup, type Flow, importBackup, openSettings, pickFiles, settled, stored, until, vault } from './helpers.ts';

declare global {
  interface Window {
    /** How often the page asked the browser to keep the data (install) */
    keepAsked?: number;
    /** How often the page showed the browser's install dialog (install) */
    installPrompted?: number;
  }
}

export const lock: Flow = {
  name: 'lock',
  label: 'set a passphrase → reload → locked → unlock → the conversation is readable',
  async run({ page, url, a11y }) {
    const message = 'A conversation to encrypt';
    await conversation(page, url, message);
    // So that not finding it later means it is encrypted
    if (!(await stored(page, message))) throw new Error('The unencrypted conversation is not found in IndexedDB');
    await openSettings(page, 'Connections and keys');
    const security = vault(page, 'Key protection');
    const passphrase = `e2e-${randomUUID()}`;
    await security.getByLabel('Passphrase', { exact: true }).fill(passphrase);
    await security.getByLabel('Passphrase (confirm)').fill(passphrase);
    await security.getByRole('button', { name: 'Set passphrase' }).click();
    await security.getByText('encrypted with your passphrase (unlocked)').waitFor();
    // The vault has the passphrase; the app then wraps its data key with it and encrypts the conversations. A reload
    // before that ends leaves them in the clear until the next unlock, so reload once the app says it is done
    await page.getByRole('status').filter({ hasText: 'Encrypted your conversations' }).waitFor();
    await page.reload();
    await page.getByRole('heading', { name: 'Locked' }).waitFor();
    await vault(page, 'Unlock').getByLabel('Passphrase').waitFor();
    await a11y('locked');
    if (await page.getByText(message).count()) throw new Error('The conversation shows while locked');
    const plain = await stored(page, message);
    if (plain) throw new Error(`The conversation is stored unencrypted (${plain})`);
    const unlock = vault(page, 'Unlock');
    await unlock.getByLabel('Passphrase').fill(passphrase);
    await unlock.getByRole('button', { name: 'Unlock' }).click();
    await answer(page, message).waitFor();
  }
};

/**
 * The imported conversation is readable before any key is entered (backups hold no keys); sending from it asks for
 * a provider and key, and the message typed is sent once they are set
 */
async function restored(page: Page, message: string) {
  await page.keyboard.press('Escape');
  await page.getByText(message, { exact: true }).first().click();
  await answer(page, message).waitFor();
  const next = 'After the restore';
  await composer(page).fill(next);
  await page.getByRole('button', { name: 'Send' }).click();
  await addVenice(page);
  if ((await composer(page).inputValue()) !== next) throw new Error('The message typed before the key was set is gone');
  await page.getByRole('button', { name: 'Send' }).click();
  await answer(page, next).waitFor();
  await settled(page);
}

/** Settings → Skills is open: the imported skill lists its files */
async function skillFiles(page: Page) {
  await page.getByRole('button', { name: 'Edit trip-planner' }).click();
  const files = page.getByRole('region', { name: 'Files' });
  await files.getByRole('button', { name: 'Open reference/a.md' }).waitFor();
  await files.getByRole('button', { name: 'Open scripts/b.js' }).waitFor();
  return files;
}

/** The skill came back from the backup with its files, a script's text as it was (WebKit once lost a zip entry's bytes) */
async function skillRestored(page: Page) {
  await openSettings(page, 'Skills');
  const files = await skillFiles(page);
  await files.getByRole('button', { name: 'Open scripts/b.js' }).click();
  const text = page.getByRole('dialog', { name: 'scripts/b.js' }).getByRole('textbox');
  await until("the script's text", async () => (await text.inputValue()) === 'export const days = 2;\n');
}

export const backup: Flow = {
  name: 'backup',
  label: "import a skill from a zip with a SKILL.md and files in folders → every file is shown before saving, a script's text read → the skill lists its files → export a backup, plain and encrypted → import each into an empty app → the conversation reads before a key is set, and sends once it is, and the skill has its files",
  async run({ page, url, newContext, tmp, a11y, shot }) {
    const message = 'A conversation to back up';
    await conversation(page, url, message);
    await openSettings(page, 'Skills');
    const zipFile = deflatedZip({
      'trip-planner/SKILL.md': '---\nname: trip-planner\ndescription: Plans trips day by day.\nlicense: MIT\n---\nRead reference/a.md, then run scripts/b.js.\n',
      'trip-planner/reference/a.md': '# Places\nKyoto',
      'trip-planner/scripts/b.js': 'export const days = 2;\n'
    });
    await pickFiles(page, () => page.getByRole('button', { name: 'Import from files' }).click(), { name: 'trip-planner.zip', mimeType: 'application/zip', buffer: zipFile });
    const review = page.getByRole('dialog', { name: 'Import the skill "trip-planner"' });
    await review.getByText('Files (3, ').waitFor();
    await review.getByRole('button', { name: /^scripts\/b\.js/ }).click();
    await review.getByText('export const days = 2;').waitFor();
    await a11y('skill import review');
    await shot('skill import review');
    await review.getByRole('button', { name: 'Import', exact: true }).click();
    await review.waitFor({ state: 'detached' });
    await skillFiles(page);
    await a11y('skill files');
    await shot('skill files');
    await page.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('tab', { name: 'Privacy and data' }).click();
    // A zip: the skill's files are entries of their own
    const plainFile = join(tmp, 'backup.zip');
    if (!(await exportBackup(page, plainFile)).includes(message)) throw new Error('The plain backup does not hold the conversation');
    const password = `e2e-${randomUUID()}`;
    await page.getByRole('switch', { name: /Encrypt the export/ }).check();
    await page.getByLabel('Backup password', { exact: true }).fill(password);
    await page.getByLabel('Backup password (confirm)').fill(password);
    const encryptedFile = join(tmp, 'backup.encrypted');
    if ((await exportBackup(page, encryptedFile)).includes(message)) throw new Error('The encrypted backup holds the conversation as plain text');

    // The plain one in a browser that has never opened the app
    const other = await (await newContext()).newPage();
    await other.goto(url);
    await openSettings(other, 'Privacy and data');
    await importBackup(other, plainFile);
    await restored(other, message);
    await skillRestored(other);
    await other.close();

    // The encrypted one here, after deleting everything
    await page.getByRole('button', { name: 'Delete all data' }).click();
    const confirm = page.getByRole('alertdialog');
    // Typed once the dialog has focused its field (opening it clears the field)
    await until('the confirmation field to be focused', () => confirm.getByRole('textbox').evaluate((e) => e === document.activeElement));
    await confirm.getByRole('textbox').fill('delete');
    await confirm.getByRole('button', { name: 'Delete everything' }).click();
    await page.getByText('Add your first provider').waitFor();
    await openSettings(page, 'Privacy and data');
    await importBackup(page, encryptedFile, password);
    await restored(page, message);
    await skillRestored(page);
  }
};

/** The browser says no to keeping the data (as Chrome does for a site it does not know well), and counts the asks */
function browserSaysNo() {
  window.keepAsked = 0;
  if (typeof StorageManager === 'undefined') return;
  // On the prototype: WebKit ignores what is set on navigator.storage itself
  Object.defineProperties(StorageManager.prototype, {
    persisted: { value: async () => false },
    persist: {
      value: async () => {
        window.keepAsked = (window.keepAsked ?? 0) + 1;
        return false;
      }
    }
  });
}
const keepAsked = (page: Page) => page.evaluate(() => window.keepAsked);

/** The browser offers to install the app (as Chrome does once it finds the app installable); its prompt is counted */
const offerInstall = (page: Page) =>
  page.evaluate(() => {
    window.installPrompted = 0;
    const e = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: async () => void (window.installPrompted = (window.installPrompted ?? 0) + 1) });
    dispatchEvent(e);
  });
const installPrompted = (page: Page) => page.evaluate(() => window.installPrompted);
const keepNote = (page: Page) => page.getByRole('region', { name: 'If nothing changes, the browser may delete your data' });
/** The caution mark on Settings in the sidebar */
const settingsMark = (page: Page) => page.locator('#settings-mark');
/** Moves the page's clock on from its next load (each call adds to the ones before) */
const daysLater = (page: Page, days: number) =>
  page.addInitScript((ms) => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + ms;
  }, days * 24 * 3600 * 1000);

export const install: Flow = {
  name: 'install',
  label: 'the browser is asked to keep the data once the first conversation is saved, not on load, and Settings is marked while it does not → the note that the browser may delete the data waits until the app is used a while (a week after the first conversation), then offers installing (the folder only to the installed app, where its leave is kept); "Ways to keep it" opens them in Settings → closed, it stays away 5 days, then comes back → Settings asks the browser again and installs → turning the notes off takes the note and the mark away → installed from the offer, the browser is asked again → Chrome on Android with no folder to pick gets the steps from its menu',
  async run({ page, url, newContext, a11y, focus, shot }) {
    await page.context().addInitScript(browserSaysNo);
    await page.goto(url);
    await offerInstall(page);
    await addVenice(page);
    if (await keepAsked(page)) throw new Error('The browser was asked before anything was saved');
    await settingsMark(page).waitFor({ state: 'attached' });
    await ask(page, 'Something worth keeping');
    await until('the browser to be asked to keep the data', async () => (await keepAsked(page)) === 1);
    if (await keepNote(page).count()) throw new Error('The note showed to someone who has just started');

    // A week after the first conversation
    await daysLater(page, 8);
    await page.reload();
    await offerInstall(page);
    await keepNote(page).waitFor();
    // In a tab, installing: the folder is offered to the installed app only, which keeps its leave between visits
    await keepNote(page).getByRole('button', { name: 'Install', exact: true }).waitFor();
    await a11y('keep note');
    await focus('keep note');
    await shot('keep note');
    await keepNote(page).getByRole('button', { name: 'Ways to keep it' }).click();
    await page.getByRole('dialog').getByText('Keeping your data').waitFor();
    await shot('ways to keep the data');
    await page.keyboard.press('Escape');
    await keepNote(page).getByRole('button', { name: 'Close' }).click();
    await keepNote(page).waitFor({ state: 'detached' });
    await until('the closed note to be saved', () => stored(page, '"keepNoteAt":1'));
    await daysLater(page, 4);
    await page.reload();
    await offerInstall(page);
    await answer(page, 'Something worth keeping').waitFor();
    if (await keepNote(page).count()) throw new Error('The note came back within 5 days of being closed');
    await daysLater(page, 2);
    await page.reload();
    await offerInstall(page);
    await keepNote(page).waitFor();

    await openSettings(page, 'Privacy and data');
    await page.getByRole('button', { name: 'Ask to keep it' }).click();
    await page.getByRole('alert').filter({ hasText: "The browser didn't allow persistent storage" }).waitFor();
    if ((await keepAsked(page)) !== 1) throw new Error('The button in Settings did not ask the browser');
    await page.getByRole('button', { name: 'Install the app' }).click();
    await until('the browser to show its install dialog', async () => (await installPrompted(page)) === 1);
    await page.getByRole('button', { name: 'Install the app' }).waitFor({ state: 'detached' });
    await page.getByRole('switch', { name: /Tell me when the data isn't kept safe/ }).uncheck();
    await page.keyboard.press('Escape');
    await keepNote(page).waitFor({ state: 'detached' });
    await settingsMark(page).waitFor({ state: 'detached' });

    // Installed: the browser, which counts installed apps, is asked again at once
    const other = await (await newContext()).newPage();
    await other.context().addInitScript(browserSaysNo);
    await other.goto(url);
    await addVenice(other);
    await ask(other, 'Something worth keeping');
    await until('the browser to be asked to keep the data', async () => (await keepAsked(other)) === 1);
    await other.evaluate(() => dispatchEvent(new Event('appinstalled')));
    await until('the browser to be asked again to keep the data', async () => (await keepAsked(other)) === 2);
    // Opened installed, where the browser still does not keep the data: the folder, where it can be picked (Chromium)
    if (await other.evaluate(() => 'showDirectoryPicker' in window)) {
      await other.context().addInitScript(() => {
        const media = window.matchMedia.bind(window);
        window.matchMedia = (q) => (q === '(display-mode: standalone)' ? Object.defineProperty(media(q), 'matches', { value: true }) : media(q));
      });
      await daysLater(other, 8);
      await other.reload();
      await keepNote(other).getByRole('button', { name: 'Keep in a folder', exact: true }).waitFor();
    }
    await other.close();

    // Chrome on Android, which may not offer to install and has no folder to pick: the steps from its menu
    const android = await (await newContext()).newPage();
    await android.context().addInitScript(browserSaysNo);
    await android.context().addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'userAgent', { get: () => 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' });
      Reflect.deleteProperty(Window.prototype, 'showDirectoryPicker');
      Reflect.deleteProperty(window, 'showDirectoryPicker');
    });
    await android.goto(url);
    await addVenice(android);
    await ask(android, 'Something worth keeping');
    await daysLater(android, 8);
    await android.reload();
    await keepNote(android).getByText('Add to Home screen', { exact: false }).waitFor();
    if (await keepNote(android).getByRole('button', { name: 'Install', exact: true }).count()) throw new Error('Chrome on Android got an Install button with no offer to use');
    await keepNote(android).getByRole('button', { name: 'Close' }).click();
    await keepNote(android).waitFor({ state: 'detached' });
    await android.close();
  }
};

/** Empties IndexedDB as the browser does (every database of the origin), and localStorage too when the whole site is cleared */
const clearSiteData = (page: Page, withLocalStorage: boolean) =>
  page.evaluate(async (all) => {
    if (all) localStorage.clear();
    for (const { name } of await indexedDB.databases()) {
      if (name === undefined) continue;
      await new Promise<void>((done) => {
        const req = indexedDB.deleteDatabase(name);
        // Blocked while a page holds it open: deleted once the reload closes it, before anything opens it again
        req.onsuccess = req.onerror = req.onblocked = () => done();
      });
    }
  }, withLocalStorage);

/** The copy in localStorage holds the text (written a moment after the data changes) */
const copied = (page: Page, text: string) =>
  until(`the copy to hold ${text}`, () => page.evaluate((t) => Object.keys(localStorage).some((k) => /:mirror:/.test(k) && (localStorage.getItem(k) ?? '').includes(t)), text));

export const mirror: Flow = {
  name: 'mirror',
  label: 'make a skill and change a setting → the browser empties IndexedDB but keeps localStorage → reload → the app says the data is gone and offers the copy → restored, the skill and the setting are back; with localStorage cleared too → no notice, the first run mentions backups',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'Skills');
    await page.getByRole('button', { name: 'New skill' }).click();
    const form = page.getByRole('group', { name: 'New skill' });
    await form.getByLabel('Name').fill('meeting-notes');
    await form.getByLabel('Description').fill('Turns rough meeting notes into decisions and to-dos.');
    await form.getByLabel('Instructions (Markdown)').fill('# Steps\n1. List the decisions');
    await a11y('new skill');
    await form.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Edit meeting-notes' }).waitFor();
    await page.getByRole('tab', { name: 'Chat', exact: true }).click();
    const suggestions = page.getByRole('switch', { name: 'Suggest replies after each answer' });
    await suggestions.uncheck();
    await page.keyboard.press('Escape');
    await copied(page, 'meeting-notes');
    await copied(page, '"replySuggestions":false');

    await clearSiteData(page, false);
    await page.reload();
    const note = page.getByRole('region', { name: "This browser's data is gone" });
    await note.getByText('conversations: 0, skills: 1, files: 0').waitFor();
    await a11y('data gone');
    await shot('data gone');
    await note.getByRole('button', { name: 'Restore', exact: true }).click();
    const restored = page.getByRole('region', { name: 'Restored from the copy' });
    await restored.waitFor();
    await shot('restored');
    await restored.getByRole('button', { name: 'Close' }).click();
    await restored.waitFor({ state: 'detached' });
    await openSettings(page, 'Skills');
    await page.getByRole('button', { name: 'Edit meeting-notes' }).waitFor();
    await page.getByRole('tab', { name: 'Chat', exact: true }).click();
    if (await suggestions.isChecked()) throw new Error('The setting did not come back from the copy');
    await page.keyboard.press('Escape');

    // The whole site cleared: nothing tells that there was data, and the first run points to backups
    await clearSiteData(page, true);
    await page.reload();
    await page.getByRole('button', { name: 'Settings → Privacy and data' }).waitFor();
    if (await note.count()) throw new Error('The notice shows with nothing to compare against');
  }
};

export const cleared: Flow = {
  name: 'cleared',
  label: "make a skill, turn a setting off and save a conversation → the browser deletes the site's data while the app is open (Chromium) → the app stops and says so instead of writing into an empty database, and keeps when it happened → what the page held is put back: the skill, the setting, the conversation and its messages",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'Skills');
    await page.getByRole('button', { name: 'New skill' }).click();
    const form = page.getByRole('group', { name: 'New skill' });
    await form.getByLabel('Name').fill('meeting-notes');
    await form.getByLabel('Description').fill('Turns rough meeting notes into decisions and to-dos.');
    await form.getByLabel('Instructions (Markdown)').fill('# Steps\n1. List the decisions');
    await form.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Edit meeting-notes' }).waitFor();
    await page.getByRole('tab', { name: 'Chat', exact: true }).click();
    const suggestions = page.getByRole('switch', { name: 'Suggest replies after each answer' });
    await suggestions.uncheck();
    await page.keyboard.press('Escape');
    await ask(page, 'Something worth keeping');
    await answer(page, 'Something worth keeping').waitFor();
    // Only Chromium deletes a site's data on command (DevTools protocol)
    if (page.context().browser()?.browserType().name() !== 'chromium') return;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'indexeddb,local_storage' });
    const heading = page.getByRole('heading', { name: "The browser deleted this app's data" });
    await heading.waitFor();
    await a11y('data deleted while open');
    await shot('data deleted while open');
    if (!(await page.evaluate(() => Object.keys(localStorage).some((k) => k.endsWith(':cleared'))))) throw new Error('When the data was deleted was not kept');
    await page.getByRole('button', { name: 'Restore what is left' }).click();
    await heading.waitFor({ state: 'detached' });
    await answer(page, 'Something worth keeping').waitFor();
    await page.getByRole('button', { name: 'Something worth keeping' }).first().waitFor();
    await openSettings(page, 'Skills');
    await page.getByRole('button', { name: 'Edit meeting-notes' }).waitFor();
    await page.getByRole('tab', { name: 'Chat', exact: true }).click();
    if (await suggestions.isChecked()) throw new Error('The setting did not come back');
  }
};
