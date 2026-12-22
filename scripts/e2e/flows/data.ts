// Flows of the data kept in the browser: backups (skills' files too), asking the browser to keep it, and the offer to
// install the app
import { join } from 'node:path';
import type { Page } from 'playwright';
import { addVenice, answer, ask, composer, conversation, deflatedZip, exportBackup, type Flow, found, importBackup, openSettings, pickFiles, settled, stored, until } from './helpers.ts';
import { fieldsOf, listOf, stringsOf } from '../../../src/lib/parse.ts';

declare global {
  interface Window {
    /** How often the page asked the browser to keep the data (install) */
    keepAsked?: number;
    /** How often the page showed the browser's install dialog (install) */
    installPrompted?: number;
  }
}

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

/** Settings → Privacy and data is open: deletes everything, and waits for the first run's screen */
async function deleteEverything(page: Page) {
  await page.getByRole('button', { name: 'Delete all data' }).click();
  const confirm = page.getByRole('alertdialog');
  // Typed once the dialog has focused its field (opening it clears the field)
  await until('the confirmation field to be focused', () => confirm.getByRole('textbox').evaluate((e) => e === document.activeElement));
  await confirm.getByRole('textbox').fill('delete');
  await confirm.getByRole('button', { name: 'Delete everything' }).click();
  await page.getByText('Add your first provider').waitFor();
}

export const backup: Flow = {
  name: 'backup',
  label: "import a skill from a zip with a SKILL.md and files in folders → every file is shown before saving, a script's text read → the skill lists its files → export a backup → import it into a browser that never opened the app, and here after deleting everything → the conversation reads before a key is set, and sends once it is, and the skill has its files",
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

    // The plain one in a browser that has never opened the app
    const other = await (await newContext()).newPage();
    await other.goto(url);
    await openSettings(other, 'Privacy and data');
    await importBackup(other, plainFile);
    await restored(other, message);
    await skillRestored(other);
    await other.close();

    // Here, after deleting everything
    await deleteEverything(page);
    await openSettings(page, 'Privacy and data');
    await importBackup(page, plainFile);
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
    await page.getByRole('dialog').getByText('Data protection').waitFor();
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

/** Empties IndexedDB as the browser does (every database of the origin), and localStorage and Cache Storage too when the whole site is cleared */
const clearSiteData = (page: Page, withLocalStorage: boolean) =>
  page.evaluate(async (all) => {
    if (all) {
      localStorage.clear();
      for (const name of await caches.keys()) await caches.delete(name);
    }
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

/** The conversations the copy in localStorage holds, as JSON */
const conversationCopies = (page: Page) =>
  page.evaluate(async () => {
    const out: string[] = [];
    for (const k of Object.keys(localStorage)) {
      // An empty entry stands for one too large
      if (!k.includes(':conversation:') || !localStorage.getItem(k)) continue;
      const bytes = Uint8Array.from(atob(localStorage.getItem(k) ?? ''), (c) => c.charCodeAt(0));
      out.push(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text());
    }
    return out;
  });
/** The copy of conversations holds the text (written a moment after the data changes) */
const conversationCopied = (page: Page, text: string) => until(`the conversation copy to hold ${text}`, async () => (await conversationCopies(page)).some((c) => c.includes(text)));

/** Removes all the browser keeps for the site but localStorage, the Service Worker too, with no page of the app open */
async function loseAllButLocalStorage(page: Page, url: string) {
  // A file of the app's origin, which runs none of its code
  await page.goto(`${url}favicon.svg`);
  await clearSiteData(page, false);
  await page.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name);
    const files = await navigator.storage.getDirectory();
    for await (const name of files.keys()) await files.removeEntry(name, { recursive: true });
    for (const name of (await navigator.storageBuckets?.keys()) ?? []) await navigator.storageBuckets?.delete(name);
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
  });
  // The registration goes once no page is under it
  await page.goto('about:blank');
}

/** The app's logs of starts or losses in localStorage, the newest last */
const logged = async (page: Page, log: 'starts' | 'losses') => {
  const text = await page.evaluate((k) => localStorage.getItem(`nobackend-llm-client:log:${k}`), log);
  return listOf(JSON.parse(text ?? '[]')).map(fieldsOf);
};

export const mirror: Flow = {
  name: 'mirror',
  label: 'make a skill, change a setting and save a conversation → the browser empties IndexedDB (the key vault\'s too) but keeps localStorage → reload → the key is back at once, the app says the data is gone and offers the copy → restored, the skill, the setting and the conversation are back, and sending needs no key again; with localStorage cleared too → no notice, the first run mentions backups',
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
    await ask(page, 'Something worth keeping');
    await copied(page, 'meeting-notes');
    await copied(page, '"replySuggestions":false');
    await conversationCopied(page, 'Something worth keeping');

    await clearSiteData(page, false);
    await page.reload();
    const note = page.getByRole('region', { name: "This browser's data is gone" });
    await note.getByText('conversations: 1, skills: 1, files: 0').waitFor();
    await note.getByText('Conversations (1), skills (1) and settings can be restored').waitFor();
    await a11y('data gone');
    await shot('data gone');
    await note.getByRole('button', { name: 'Restore', exact: true }).click();
    const restored = page.getByRole('region', { name: 'Restored from the copy' });
    await restored.getByText('Conversations (1), skills (1) and settings are back.').waitFor();
    await shot('restored');
    await restored.getByRole('button', { name: 'Close' }).click();
    await restored.waitFor({ state: 'detached' });
    // The conversation is back, and the key came back from the vault's own copy: sending asks for none
    await page.getByRole('button', { name: 'Something worth keeping' }).first().click();
    await answer(page, 'Something worth keeping').waitFor();
    await ask(page, 'After the loss');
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

export const storageLost: Flow = {
  name: 'storage-lost',
  deploys: true,
  label: 'save two conversations and have a temporary chat → a new release, and the browser empties all it keeps for the site but localStorage, the Service Worker too → the new release says so, both conversations come back with their messages and can be gone on with, and the log says which storage was gone → a deleted conversation leaves the copy, the temporary chat was never in it, and deleting everything leaves nothing in localStorage',
  async run({ page, url, deploy, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await ask(page, 'Plan three days in Kyoto');
    await ask(page, 'Make the second day slower');
    await page.getByRole('button', { name: 'New chat' }).click();
    await ask(page, 'Name five short novels');
    await page.getByRole('button', { name: 'New chat' }).click();
    await page.getByRole('button', { name: 'Temporary chat', exact: true }).click();
    await ask(page, 'A message not to keep');
    await conversationCopied(page, 'Make the second day slower');
    await conversationCopied(page, 'Name five short novels');
    // The marks are left once the Service Worker is there, at the second start
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.reload();
    const kinds = await until('the marks to be left', async () => {
      const left = stringsOf(JSON.parse((await page.evaluate(() => localStorage.getItem('nobackend-llm-client:marks'))) ?? '[]'));
      return left.includes('worker') ? left : null;
    });
    await until('the start to be logged as a reload', async () => (await logged(page, 'starts')).at(-1)?.opened === 'reload');

    // One too large for the copy: said in Settings, and in the notice
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((ok, fail) => {
        const req = indexedDB.open('nobackend-llm-client');
        req.onsuccess = () => ok(req.result);
        req.onerror = () => fail(new Error('The database did not open'));
      });
      const tx = db.transaction(['conversations', 'messages'], 'readwrite');
      const at = Date.now() - 1000;
      // Random letters hardly compress
      const text = Array.from({ length: 40 }, () => String.fromCharCode(...crypto.getRandomValues(new Uint8Array(65_536)).map((b) => 33 + (b % 90)))).join('');
      tx.objectStore('conversations').put({ id: 'large', title: 'Notes on a long book', createdAt: at, updatedAt: at, currentLeafId: 'large-1', providerId: 'venice', modelId: 'm', pinned: 0, tags: [] });
      tx.objectStore('messages').put({ id: 'large-1', conversationId: 'large', parentId: null, createdAt: at, status: 'done', role: 'user', parts: [{ type: 'text', text }] });
      await new Promise<void>((ok) => (tx.oncomplete = () => ok()));
      db.close();
    });
    await page.reload();
    await openSettings(page, 'Privacy and data');
    await page.getByText('Conversations copied: 2 of 3').scrollIntoViewIfNeeded();
    await a11y('conversations without a copy');
    await shot('conversations without a copy');
    await page.keyboard.press('Escape');

    await deploy();
    await loseAllButLocalStorage(page, url);
    await page.goto(url);
    const note = page.getByRole('region', { name: "This browser's data is gone" });
    await note.getByText('conversations: 3, skills: 0, files: 0').waitFor();
    const renamed = (await page.evaluate(() => [...document.scripts].map((s) => s.src))).some((src) => src.endsWith('-r1.js'));
    if (!renamed) throw new Error('The page does not run the new release');
    const lost = found((await logged(page, 'losses')).at(-1), 'loss in the log');
    if (stringsOf(lost.gone).sort().join() !== kinds.sort().join() || listOf(lost.kept).length) throw new Error(`Of ${JSON.stringify(kinds)}, the log says gone ${JSON.stringify(lost.gone)}, kept ${JSON.stringify(lost.kept)}`);
    await note.getByText('The other conversations (1) are not in the copy').waitFor();
    if ((await conversationCopies(page)).some((c) => c.includes('A message not to keep'))) throw new Error('The temporary chat is in the copy');
    await a11y('all storage gone');
    await shot('all storage gone');
    await note.getByRole('button', { name: 'Restore', exact: true }).click();
    const restored = page.getByRole('region', { name: 'Restored from the copy' });
    await restored.getByText('Conversations (2), skills (0) and settings are back.').waitFor();
    await restored.getByText('Conversations that were not in the copy (1) are not back.').waitFor();
    await shot('all storage gone, restored');
    await restored.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('navigation').getByRole('button', { name: 'Plan three days in Kyoto', exact: true }).click();
    await answer(page, 'Make the second day slower').waitFor();
    await ask(page, 'And a fourth day');
    await shot('conversation back');
    await conversationCopied(page, 'And a fourth day');

    await page.getByRole('navigation').getByRole('button', { name: 'Plan three days in Kyoto', exact: true }).hover();
    await page.getByRole('navigation').locator('div').filter({ has: page.getByRole('button', { name: 'Plan three days in Kyoto', exact: true }) }).last().getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await until('the deleted conversation to leave the copy', async () => !(await conversationCopies(page)).some((c) => c.includes('Kyoto')));

    await openSettings(page, 'Privacy and data');
    await deleteEverything(page);
    // The new start writes its own settings and marks; nothing of before is left, compressed or not
    const left = await page.evaluate(() => Object.keys(localStorage).filter((k) => /:conversation|:lost$|key-vault/.test(k) || localStorage.getItem(k)?.includes('mock-key')));
    if (left.length) throw new Error(`Left in localStorage after deleting everything: ${left.join(', ')}`);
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
