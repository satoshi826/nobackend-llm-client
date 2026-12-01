// Flows of the data kept in the browser: the passphrase lock, backups, and asking the browser to keep it
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { addVenice, answer, ask, composer, conversation, exportBackup, type Flow, importBackup, openSettings, settled, stored, until, vault } from './helpers.ts';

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

export const backup: Flow = {
  name: 'backup',
  label: 'export a backup, plain and encrypted → import each into an empty app → the conversation reads before a key is set, and sends once it is',
  async run({ page, url, newContext, tmp }) {
    const message = 'A conversation to back up';
    await conversation(page, url, message);
    await openSettings(page, 'Privacy and data');
    const plainFile = join(tmp, 'backup.json');
    if (!(await exportBackup(page, plainFile)).includes(message)) throw new Error('The plain backup does not hold the conversation');
    const password = `e2e-${randomUUID()}`;
    await page.getByRole('switch', { name: /Encrypt the export/ }).check();
    await page.getByLabel('Backup password', { exact: true }).fill(password);
    await page.getByLabel('Backup password (confirm)').fill(password);
    const encryptedFile = join(tmp, 'backup-encrypted.json');
    if ((await exportBackup(page, encryptedFile)).includes(message)) throw new Error('The encrypted backup holds the conversation as plain text');

    // The plain one in a browser that has never opened the app
    const other = await (await newContext()).newPage();
    await other.goto(url);
    await openSettings(other, 'Privacy and data');
    await importBackup(other, plainFile);
    await restored(other, message);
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
  }
};

/** The browser says no to keeping the data (as Chrome does for a site it does not know well), and counts the asks */
function browserSaysNo() {
  const w = window as unknown as { keepAsked: number };
  w.keepAsked = 0;
  if (typeof StorageManager === 'undefined') return;
  // On the prototype: WebKit ignores what is set on navigator.storage itself
  Object.defineProperties(StorageManager.prototype, {
    persisted: { value: async () => false },
    persist: {
      value: async () => {
        w.keepAsked++;
        return false;
      }
    }
  });
}
const keepAsked = (page: Page) => page.evaluate(() => (window as unknown as { keepAsked: number }).keepAsked);

export const keep: Flow = {
  name: 'keep',
  label: 'the browser is asked to keep the data when the first conversation is saved, not on load → not again after a reload → again from Settings',
  async run({ page, url }) {
    await page.context().addInitScript(browserSaysNo);
    await page.goto(url);
    await addVenice(page);
    if (await keepAsked(page)) throw new Error('The browser was asked before anything was saved');
    await ask(page, 'Something worth keeping');
    await until('the browser to be asked to keep the data', async () => (await keepAsked(page)) === 1);
    // A week has not passed since the browser said no
    await page.reload();
    await answer(page, 'Something worth keeping').waitFor();
    await page.getByRole('button', { name: 'New chat' }).click();
    await ask(page, 'A second conversation');
    if (await keepAsked(page)) throw new Error('The browser was asked again within a week');
    await openSettings(page, 'Privacy and data');
    await page.getByRole('button', { name: 'Request persistent storage' }).click();
    await page.getByRole('alert').filter({ hasText: "The browser didn't allow persistent storage" }).waitFor();
    if ((await keepAsked(page)) !== 1) throw new Error('The button in Settings did not ask the browser');
  }
};
