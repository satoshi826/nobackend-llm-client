// Flows of files: pages and files a model writes and tries, files attached, uploaded and saved from the web
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import type { Page } from 'playwright';
import { drawerOpen, sidebar } from './back.ts';
import { swipe } from './drawer.ts';
import { addVenice, answer, ask, askNewFolder, entryName, type Flow, found, openFilesTab, openSettings, pickFiles, pickModel, previewLayer, samplePdf, samplePng, send, settled, toolResult, until } from './helpers.ts';
import { calm } from './nav.ts';

declare global {
  interface Window {
    /** Set in the page shown in the preview: gone if the page is loaded again (files) */
    kept?: boolean;
    /** The long animation frames seen, in ms (long-text) */
    frames_?: number[];
    /** What window.print would have printed (code-editor) */
    printed?: string | null;
    /** The browser's leave to use the picked folder, and how often it was asked for (folder-backup) */
    leave_?: { granted: boolean; asked: number };
  }
}

export const files: Flow = {
  name: 'files',
  label: 'a model writes an HTML page and its script with a tool → open the page from the Files tab: it shows in the preview over the folder view, whose entries stay behind → it is shown in standards mode, and the script it loads by a relative path runs, logs, and keeps its count in localStorage.json for the next showing → Esc closes the preview, back to the same folder view at its address, where the page\'s card shows a picture of it → tried by the model with a localStorage given, it starts from that, and tried again without, from localStorage.json, the click of the first try not kept, and with a selector, its text is that of the element it matches → a script imports a site file by a relative path, and the PNG it returns is saved where save_as says → a script with a syntax error is told, and its fix shows the changed line → an image is saved at the path the model gives → one made in a chat without a working folder: the approval card of its delete says it is shown in an answer of this chat, and it is moved in by its /attachments/ path, making the folder, and the page next to it shows it → tried by the model with layout, the result tells which images loaded, with their size, and which did not → in a phone\'s browser, tried with layout at a phone\'s and a desktop\'s width, it is laid out at that width, its elements with their real sizes → a page the model tries with preview_page runs its animation frames, and its card shows a picture of it → stopped while a call waits for approval, the chat goes on → a page that loads modules through an import map runs with no error',
  // The image a tried page adds that is no file of its site: the sandbox's CSP refuses its URL, and the browser says so
  expected: ["assets/none.png' violates", 'assets/none.png because it does not appear in the img-src directive'],
  async run({ page, url, newContext, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    // The mock answers this with write_file twice: a counter's script, then the page that loads it
    await send(page, 'ページを作って');
    await page.getByText('counter-page/counter.html').first().waitFor();
    await settled(page);
    await openFilesTab(page);
    await page.getByRole('main').getByText('counter-page').waitFor();
    await a11y('files tab');
    await page.getByRole('main').getByText('counter-page').click();
    await page.getByRole('main').getByText('counter.html').click();
    // It opens in the preview, over the folder view, whose entries stay behind it
    const layer = previewLayer(page);
    const preview = page.frameLocator('iframe[src*="/sandbox/"]');
    await preview.getByRole('heading', { name: 'Counter' }).waitFor();
    const behind = await page.getByRole('main').locator('[data-entry]').count();
    if (behind < 2) throw new Error(`The folder view behind the preview holds ${behind} entries`);
    await preview.getByRole('button', { name: '+1' }).click();
    await preview.getByRole('button', { name: '+1' }).click();
    await preview.getByText('2', { exact: true }).waitFor();
    const frame = await page.locator('iframe[src*="/sandbox/"]').elementHandle();
    const content = found(await frame.contentFrame(), "preview's frame");
    const mode = await content.evaluate(() => document.compatMode);
    if (mode !== 'CSS1Compat') throw new Error(`The page is shown in ${mode}, not in the standards mode its doctype asks for`);
    await layer.getByRole('button', { name: 'Log: 1' }).waitFor();
    await a11y('file view');
    // Filling the window, the page goes on where it was: the same frame, not loaded again; Esc gives back its place
    const kept = () => content.evaluate(() => window.kept === true);
    await content.evaluate(() => (window.kept = true));
    await layer.getByRole('button', { name: 'Fill the window' }).click();
    const back = page.getByRole('button', { name: 'Back to normal size' });
    await back.waitFor();
    const box = found(await frame.boundingBox(), "preview frame's box");
    const view = found(page.viewportSize(), 'viewport size');
    if (box.width < view.width - 1 || box.height < view.height - 1) throw new Error(`The page fills ${box.width}×${box.height} of a ${view.width}×${view.height} window`);
    if (!(await kept())) throw new Error('Filling the window loaded the page again');
    await a11y('page filling the window');
    await shot('page-fills-window');
    await page.keyboard.press('Escape');
    await back.waitFor({ state: 'detached' });
    if (!(await kept())) throw new Error('Back to its place, the page was loaded again');
    await preview.getByText('2', { exact: true }).waitFor();
    // Shown again, the page starts from the count it kept, which is in its folder as localStorage.json
    await layer.getByRole('button', { name: 'Reload the page' }).click();
    await until('the page shown again', () => frame.evaluate((f) => !f.isConnected));
    await preview.getByText('2', { exact: true }).waitFor();
    await shot('preview-over-folder');
    // Shown for 1.5 s, the page is pictured: its card behind the preview shows the picture in place of its code
    const card = page.getByRole('main').locator('[data-entry]', { hasText: 'counter.html' });
    await card.locator('img').waitFor();
    // Esc closes it: the same folder view is there, at the same address
    const folderHash = '#/files/counter-page/';
    await until('the address of the file over its folder', () => page.evaluate(() => location.hash.startsWith('#/f/')));
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    await until('the address of the folder', async () => (await page.evaluate(() => location.hash)) === folderHash);
    await page.getByRole('main').getByText('localStorage.json').waitFor();
    await page.getByRole('main').getByText('counter.html').waitFor();
    await card.locator('img').waitFor();
    await shot('page-card-picture');
    await page.getByRole('tab', { name: 'Chats' }).click();
    // Tried by the model with a localStorage of its own, the page starts from it, and what it stores there is not kept:
    // tried again without one, it starts from its site's localStorage.json
    const count = "return document.getElementById('n').textContent";
    const given = await toolResult(page, 'preview_page', { path: 'counter.html', storage: { count: '7' }, script: `document.getElementById('b').click(); ${count}` });
    if (!given.includes('The script returned: 8')) throw new Error(`The page tried with storage did not start from it: ${given}`);
    // With a selector, its text is that of the element it matches only
    const again = await toolResult(page, 'preview_page', { path: 'counter.html', script: count, selector: '#n' });
    if (!again.includes('The script returned: 2')) throw new Error(`The page tried again did not start from its localStorage.json: ${again}`);
    if (!again.includes('Text of the element matching "#n":\n2')) throw new Error(`The page's text was not that of the element the selector matches: ${again}`);
    // What a script returns is saved where save_as says: a canvas's PNG as its bytes. Its import() of a site file
    // resolves as the page's own modules' do
    const png = "await import('./counter.js'); const c = document.createElement('canvas'); c.width = 4; c.height = 4; return await new Promise((r) => c.toBlob(r));";
    const pngSaved = await toolResult(page, 'preview_page', { path: 'counter.html', script: png, save_as: 'dot.png', include_text: false });
    if (!/The script returned: a Blob \(\d+ bytes, image\/png\)/.test(pngSaved) || !/Saved what the script returned as "\/user\/[^"]+\/dot\.png" \(\d+ bytes\)\./.test(pngSaved)) throw new Error(`The PNG the script returned was not saved: ${pngSaved}`);
    // Back in the chat, a script with a syntax error: the write tells where (WebKit tells no column); the fix shows the
    // changed line and no error
    await send(page, 'スクリプトを書いて');
    await page.getByText(/Syntax error at \/user\/counter-page\/score\.js:3(:10)?: /).waitFor();
    await settled(page);
    await send(page, 'スクリプトを直して');
    const fixed = page.locator('[data-message-id]').last();
    await fixed.getByText(/\+\s+3\s+score\+\+;/).waitFor();
    await settled(page);
    if ((await fixed.textContent())?.includes('Syntax error')) throw new Error('The fixed script is still told as broken');
    // An image the model names goes into the working folder at that path
    await send(page, '絵を描いて');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByText(/Saved in the working folder as "\/user\/counter-page\/assets\/cat\.(png|webp|jpg)"/).waitFor();
    await settled(page);
    // In a chat with no working folder the image goes to /attachments/; bash's mv moves it in from there later,
    // making the folder, and the page written next to it shows it
    await page.getByRole('button', { name: 'New chat' }).click();
    await send(page, '絵を描いて');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    const saved = page.getByText(/Saved as "\/attachments\/[^"]+", outside any working folder/);
    await saved.waitFor();
    await settled(page);
    // Its delete's approval card says that, deleted, it no longer shows in this chat's answer
    const made = found(/Saved as "(\/attachments\/[^"]+)"/.exec(await saved.innerText())?.[1], 'path the image was saved at');
    await send(page, `#call bash ${JSON.stringify({ command: `rm "${made}"` })}`);
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    await approval.getByText('This file is shown in an answer in this conversation. Deleted, it no longer shows there unless you restore it.').waitFor();
    await a11y('delete card of an image shown in this chat');
    await approval.getByRole('button', { name: 'Deny', exact: true }).click();
    await settled(page);
    await send(page, '絵をページに入れて');
    await page.getByText('cat-page/index.html').first().waitFor();
    await settled(page);
    await page.getByRole('tab', { name: 'Files' }).click();
    // The Files tab opens where it was left (counter-page): the new folder is in the list of folders
    await page.getByText('cat-page', { exact: true }).first().click();
    await page.getByRole('main').getByText('index.html').click();
    const shown = page.frameLocator('iframe[title="Preview"]').getByRole('img', { name: 'A cat' });
    await shown.waitFor();
    await until('the moved image to load in the page', () => shown.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth > 0));
    await page.keyboard.press('Escape');
    await previewLayer(page).waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: 'Chats' }).click();
    // Tried with layout, the result tells which images loaded, with their natural size, and which did not
    const missing = "const i = new Image(); i.src = 'assets/none.png'; document.body.append(i); await new Promise((r) => (i.onerror = r));";
    const images = await toolResult(page, 'preview_page', { path: 'index.html', layout: true, include_text: false, script: missing });
    if (!/\nImages \(2\):\n\S*assets\/cat\.\w+: loaded, [1-9]\d*×[1-9]\d*\n\S*assets\/none\.png: did not load(\n|$)/.test(images)) throw new Error(`The result did not tell which images loaded: ${images}`);
    // In a phone's browser (Chromium's puts the sandbox's frame in a process of its own, sized by the browser), a page
    // tried with layout is laid out at the width asked, a phone's or a desktop's, its elements with their real sizes
    const phone = await (await newContext({ phone: true })).newPage();
    await phone.goto(url);
    await addVenice(phone);
    const html = '<!doctype html><title>Hello</title><h1>Hello</h1><button id="go">Go</button>';
    await send(phone, `#call write_file ${JSON.stringify({ path: '/user/phone-page/index.html', content: html })}`);
    await phone.getByText('phone-page/index.html').first().waitFor();
    await settled(phone);
    for (const [viewport, width, height] of [['phone', 375, 812], ['desktop', 1024, 768]] as const) {
      const laid = await toolResult(phone, 'preview_page', { path: 'index.html', layout: true, include_text: false, viewport });
      const real = new RegExp(`\\nLayout in the ${width}×${height} view \\(page ${width}×${height};.*\\nh1 "Hello" at 8,\\d+ ${width - 16}×[1-9]\\d*\\nbutton#go "Go" at 8,\\d+ [1-9]\\d*×[1-9]\\d*\\n`);
      if (!real.test(laid)) throw new Error(`In a phone's browser, the ${viewport} layout did not give the elements' real sizes: ${laid}`);
    }
    await phone.close();
    // A page tried with preview_page is drawn out of sight, so its requestAnimationFrame loop runs (a game's would
    // otherwise stand still): the mock's page takes the time between its first frames
    await send(page, 'ゲームを作って');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    const tried = page.locator('[data-message-id]').last().getByText(/ページを試しました。/);
    await tried.waitFor();
    await settled(page);
    const between = Number(/ms between frames: (\d+)/.exec((await tried.textContent()) ?? '')?.[1] ?? Infinity);
    // A frame the browser does not draw gets none in Chromium and WebKit (at most one a second where hidden frames are
    // throttled). The middle one of five times, not a count over a second: a busy machine may draw nothing for most of
    // one, as the page opens, and then go on
    if (between >= 500) throw new Error(`The tried page's animation frames came ${between} ms apart, not under 500`);
    // Tried for the first time, it was pictured for its card too
    await page.getByRole('tab', { name: 'Files' }).click();
    await page.getByRole('main').locator('[data-entry]', { hasText: 'game.html' }).locator('img').waitFor();
    await page.getByRole('tab', { name: 'Chats' }).click();
    // Stopped while a call waits for approval, the chat still goes on: the call goes to the next request with a result
    // saying it did not run (the mock, like the real APIs, refuses a call without one)
    await send(page, 'ゲームを作って');
    await page.getByRole('button', { name: 'Run', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await settled(page);
    await send(page, 'こんにちは');
    await page.locator('[data-message-id]').last().getByText('モック応答').waitFor();
    await settled(page);
    // A page whose module loads libraries through an import map (an exact key, a prefix key, an addon that imports
    // 'three' by name) runs in the sandbox with no error, the addon and the page sharing one module
    await page.getByRole('button', { name: 'New chat' }).click();
    await send(page, 'モジュールのページを試して');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    const result = page.locator('[data-message-id]').last();
    await result.getByText('three 160-stand-in, one module: true').waitFor();
    await settled(page);
    if (!(await result.textContent())?.includes('No console output and no errors.')) throw new Error(`The import map page logged: ${await result.textContent()}`);
  }
};

/** A folder's row in the sidebar of the Files tab, holding nothing */
const emptyInSidebar = (page: Page, name: string) => page.getByRole('navigation', { name: 'File views' }).getByRole('button', { name: new RegExp(`^${name}\\s*0$`) });

export const workingFolder: Flow = {
  name: 'working-folder',
  label:
    "a new empty folder in the Files tab, listed in the sidebar with a count of 0 → a chat with a message and no working folder → its header offers one; the folder chooser (Esc gives the focus back) gives it that folder → renamed in the Files tab, the folder stays the chat's working folder, by its new name, and the model's next reply lists it under /user/ → a new chat makes a new folder from the chooser, which is the chat's → after a reload the empty folder is there, in the sidebar too → its delete says nothing is inside, and deleted, it leaves both lists at once; the header says so and offers the chooser again → the first folder in the Files tab lists the first chat, which opens from there",
  async run({ page, url, a11y, focus, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openFilesTab(page);
    const main = page.getByRole('main');
    await askNewFolder(page);
    // Sent from the field: the dialog's Save button may still be rising into place
    await page.getByLabel('Folder name').fill('travel-notes');
    await page.getByLabel('Folder name').press('Enter');
    await main.getByText('travel-notes', { exact: true }).waitFor();
    // An empty folder is listed in the sidebar too, holding nothing
    await emptyInSidebar(page, 'travel-notes').waitFor();
    await page.getByRole('tab', { name: 'Chats' }).click();
    // The empty screen leaves the folder to the header
    await page.getByRole('main').getByRole('button', { name: 'Attach a file', exact: true }).waitFor();
    // The header is inside main: only its own control offers a folder
    const header = page.locator('header');
    const offered = { name: 'Choose a working folder', exact: true };
    if ((await page.getByRole('main').getByRole('button', offered).count()) > (await header.getByRole('button', offered).count())) throw new Error('The empty screen offers a working folder');
    await send(page, 'こんにちは');
    await settled(page);
    const none = header.getByRole('button', offered);
    await none.waitFor();
    await shot('header-no-folder');
    await none.click();
    const chooser = page.getByRole('dialog', { name: 'Choose a working folder' });
    // Among the folders used last, and among those of the top
    await chooser.getByRole('button', { name: 'travel-notes', exact: true }).last().waitFor();
    await a11y('folder chooser');
    await focus('folder chooser');
    await shot('folder-chooser');
    // Closed without a choice, it changes nothing and gives the focus back to the control
    await page.keyboard.press('Escape');
    await chooser.waitFor({ state: 'detached' });
    await until('the focus to go back to the folder control', () => none.evaluate((e) => e === document.activeElement));
    await none.click();
    await chooser.getByRole('button', { name: 'travel-notes', exact: true }).last().click();
    await chooser.getByRole('button', { name: 'Use "travel-notes"' }).click();
    await header.getByRole('button', { name: 'Working folder: travel-notes', exact: true }).waitFor();
    await shot('header-folder');
    // Renamed in the Files tab, the folder stays the chat's working folder
    await openFilesTab(page);
    await main.getByText('travel-notes', { exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename folder' }).click();
    await page.getByRole('dialog').getByRole('textbox').fill('travel-journal');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await main.getByText('travel-journal', { exact: true }).waitFor();
    await page.getByRole('tab', { name: 'Chats' }).click();
    await header.getByRole('button', { name: 'Working folder: travel-journal', exact: true }).waitFor();
    // The folder's files reach the model in the note sent with the next message: its listing of /user/ has it
    await send(page, `#call bash ${JSON.stringify({ command: 'ls /user/' })}`);
    await settled(page);
    const listed = await page.locator('[data-message-id]').last().textContent();
    if (!/結果:[\s\S]*travel-journal/.test(listed ?? '')) throw new Error(`The model's listing of /user/ does not have the folder: ${listed}`);

    // A new chat: a new folder made in the chooser is its own
    await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
    await none.click();
    await chooser.getByRole('button', { name: 'New folder', exact: true }).click();
    await chooser.getByRole('textbox', { name: 'Folder name' }).fill('trip-plan');
    await chooser.getByRole('textbox', { name: 'Folder name' }).press('Enter');
    await chooser.getByRole('button', { name: 'Use "trip-plan"' }).click();
    await header.getByRole('button', { name: 'Working folder: trip-plan', exact: true }).waitFor();
    await send(page, '旅の計画');
    await settled(page);
    // Folders are kept, an empty one too
    await page.reload();
    await openFilesTab(page);
    await main.getByText('trip-plan', { exact: true }).waitFor();
    await emptyInSidebar(page, 'trip-plan').waitFor();
    // Deleted in the Files tab, it leaves the folder view and the sidebar at once; the header says so, and the chooser
    // gives it another
    await main.getByText('trip-plan', { exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    // Its confirmation says there is nothing inside, not a count of files
    await page.getByRole('alertdialog').getByText('This deletes the folders "trip-plan": no files are inside.', { exact: true }).waitFor();
    await shot('delete-empty-folder');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await main.getByText('trip-plan', { exact: true }).waitFor({ state: 'detached' });
    await emptyInSidebar(page, 'trip-plan').waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: 'Chats' }).click();
    const deleted = header.getByRole('button', { name: 'Working folder deleted', exact: true });
    await deleted.click();
    await chooser.getByRole('button', { name: 'travel-journal', exact: true }).last().waitFor();
    await page.keyboard.press('Escape');
    await chooser.waitFor({ state: 'detached' });
    await shot('header-deleted');

    // The first folder lists its chat, which opens from there
    await openFilesTab(page);
    await main.getByText('travel-journal', { exact: true }).click();
    // Before the folder's sort, with no label of their own
    const chats = page.getByRole('list', { name: 'Chats in this folder' });
    await chats.getByRole('button', { name: 'こんにちは' }).waitFor();
    if (await chats.getByRole('button', { name: '旅の計画' }).count()) throw new Error("A chat whose folder was deleted is listed in another folder");
    await a11y('folder chats');
    await shot('folder-chats');
    await chats.getByRole('button', { name: 'こんにちは' }).click();
    await header.getByRole('button', { name: 'Working folder: travel-journal', exact: true }).waitFor();
    await main.getByText('こんにちは', { exact: true }).first().waitFor();
  }
};

export const filesMove: Flow = {
  name: 'files-move',
  label:
    'files picked in the Files tab are moved from the bar at the bottom, in a folder browser: into a folder opened there, and into one made there → a file dragged with the mouse moves onto a folder, and onto one inside another opened in the sidebar → on a phone, a long press picks a file, and the finger carries it onto a folder without lifting',
  async run({ page, url, newContext, a11y, focus, shot }) {
    const text = (name: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(name) });
    const names = ['a.txt', 'b.txt', 'c.txt', 'd.txt'];
    /** The Files tab with the files above beside a folder, "notes" */
    const start = async (p: Page) => {
      await p.goto(url);
      await addVenice(p);
      await p.evaluate(() => (location.hash = '#/files'));
      await askNewFolder(p);
      await p.getByLabel('Folder name').fill('notes');
      await p.getByLabel('Folder name').press('Enter');
      const main = p.getByRole('main');
      await main.getByRole('button', { name: 'Add here' }).click();
      await pickFiles(p, () => p.getByRole('menuitem', { name: 'Upload files' }).click(), names.map(text));
      // Every file in, and at its place: a finger is put down where an entry is
      await main.getByText('5 items', { exact: true }).waitFor();
      await calm(p);
    };
    const entry = (p: Page, name: string) => p.getByRole('main').locator('[data-entry]').filter({ hasText: name });
    const gone = (p: Page, name: string) => entry(p, name).waitFor({ state: 'detached' });
    /** What a folder holds, by its address */
    const holds = async (p: Page, folder: string, name: string) => {
      await p.evaluate((f) => (location.hash = `#/files/${f}`), folder);
      await entry(p, name).waitFor();
      await p.evaluate(() => (location.hash = '#/files'));
    };

    await start(page);
    const bar = page.getByRole('toolbar', { name: 'Actions for selected items' });
    const browser = page.getByRole('dialog');
    await entry(page, 'a.txt').getByRole('checkbox').check();
    await bar.getByText('1 selected').waitFor();
    await a11y('entries selected');
    await shot('entries-selected');
    await bar.getByRole('button', { name: 'Move', exact: true }).click();
    // Where they are is no choice
    if (await browser.getByRole('button', { name: 'Open the folder to move to' }).isEnabled()) throw new Error('A file can be moved to where it is');
    await a11y('folder to move to');
    await focus('folder to move to');
    await browser.getByRole('button', { name: 'notes', exact: true }).click();
    await browser.getByRole('button', { name: 'Move here' }).click();
    await gone(page, 'a.txt');
    await bar.waitFor({ state: 'detached' });
    await holds(page, 'notes/', 'a.txt');

    await entry(page, 'b.txt').getByRole('checkbox').check();
    await bar.getByRole('button', { name: 'Move', exact: true }).click();
    await browser.getByRole('button', { name: 'notes', exact: true }).click();
    await browser.getByRole('button', { name: 'New folder', exact: true }).click();
    await browser.getByLabel('Folder name').fill('deep');
    await browser.getByLabel('Folder name').press('Enter');
    await browser.getByRole('button', { name: 'Move here' }).click();
    await gone(page, 'b.txt');
    await holds(page, 'notes/deep/', 'b.txt');

    await entry(page, 'c.txt').dragTo(entry(page, 'notes'));
    await gone(page, 'c.txt');
    await holds(page, 'notes/', 'c.txt');
    const views = page.getByRole('navigation', { name: 'File views' });
    await views.getByRole('button', { name: 'Folders in notes' }).click();
    await entry(page, 'd.txt').dragTo(views.getByRole('button', { name: /^deep/ }));
    await gone(page, 'd.txt');
    await holds(page, 'notes/deep/', 'd.txt');

    const phone = await (await newContext({ phone: true })).newPage();
    await start(phone);
    const middle = async (name: string) => {
      const box = found(await entry(phone, name).boundingBox(), `${name}'s box`);
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + Math.min(box.height / 2, 60)) };
    };
    const from = await middle('a.txt');
    await swipe(phone, from, from, { ms: 700, steps: 1, lift: false });
    await phone.getByRole('toolbar', { name: 'Actions for selected items' }).getByText('1 selected').waitFor();
    await swipe(phone, from, await middle('notes'), { ms: 400, down: false });
    await gone(phone, 'a.txt');
    await holds(phone, 'notes/', 'a.txt');
  }
};

export const trash: Flow = {
  name: 'trash',
  label:
    "a model writes two files in its working folder → one deleted in the Files tab: the confirmation says it stays in Recently deleted, and it leaves the folder → Recently deleted lists it with where it was → restored, it is back in its folder → the model deletes the other with rm: its card offers Always allow for deleting files, chosen → the model's next rm runs without asking, and Settings → Files shows deleting without asking on → Recently deleted lists both → one deleted now there, asked first and said to be for good, is gone → a picture made in a chat is deleted, and the chat cannot show it → restored, it opens whole from the Files tab, and the chat shows it",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call bash ${JSON.stringify({ command: 'mkdir -p /user/notes && echo one > /user/notes/a.md && echo two > /user/notes/b.md' })}`);
    await settled(page);
    await openFilesTab(page);
    const main = page.getByRole('main');
    await main.getByText('notes', { exact: true }).click();
    await main.getByText('a.md', { exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const confirm = page.getByRole('alertdialog');
    await confirm.getByText(/They stay in Recently deleted for 30 days, where you can restore them\./).waitFor();
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await main.getByText('a.md', { exact: true }).waitFor({ state: 'detached' });
    const views = page.getByRole('navigation', { name: 'File views' });
    await views.getByRole('button', { name: /^Recently deleted\s*1$/ }).click();
    const row = main.getByRole('row', { name: /a\.md/ });
    await row.getByText('notes', { exact: true }).waitFor();
    await a11y('recently deleted');
    await shot('recently-deleted');
    await row.getByRole('button', { name: 'Restore "a.md"' }).click();
    await page.getByText('Restored "a.md"').waitFor();
    await main.getByText('No recently deleted files.').waitFor();
    await views.getByRole('button', { name: /^notes/ }).click();
    await main.getByText('a.md', { exact: true }).waitFor();
    // A model's delete goes there too
    await page.getByRole('tab', { name: 'Chats' }).click();
    await send(page, `#call bash ${JSON.stringify({ command: 'rm /user/notes/b.md' })}`);
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    await approval.getByText('With "Always allow", models delete files without asking from now on.', { exact: false }).waitFor();
    const always = approval.getByRole('button', { name: 'Always allow' });
    if ((await always.getAttribute('data-tip')) !== 'Don\'t ask again for "Deleting files" (you can change this in settings)') throw new Error(`Always allow says ${await always.getAttribute('data-tip')}`);
    await a11y('delete approval');
    await shot('delete-approval');
    await always.click();
    await settled(page);
    // Deleting goes without asking now
    await send(page, `#call bash ${JSON.stringify({ command: 'rm /user/notes/a.md' })}`);
    await settled(page);
    if (await approval.count()) throw new Error('A delete asks after Always allow');
    await filesSettings(page);
    const freely = page.getByRole('switch', { name: /^Delete files without asking/ });
    if (!(await freely.isChecked())) throw new Error('Deleting without asking is not on in Settings → Files');
    await a11y('files settings');
    await shot('files-settings');
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();
    await openFilesTab(page);
    await views.getByRole('button', { name: /^Recently deleted\s*2$/ }).click();
    const other = main.getByRole('row', { name: /b\.md/ });
    await other.waitFor();
    await other.getByRole('button', { name: 'Actions for b.md' }).click();
    await page.getByRole('menuitem', { name: 'Delete now' }).click();
    await confirm.getByText(/This deletes "b\.md" for good\. You can't undo this\./).waitFor();
    await confirm.getByRole('button', { name: 'Delete now' }).click();
    await other.waitFor({ state: 'detached' });
    await main.getByRole('row', { name: /a\.md/ }).waitFor();
    // A picture the chat could not show while it was in the trash shows again once it is back
    await page.getByRole('tab', { name: 'Chats' }).click();
    await page.getByRole('button', { name: 'Image', exact: true }).click();
    await page.getByPlaceholder('Describe the image').fill('A lighthouse at dawn');
    await page.getByRole('button', { name: 'Generate', exact: true }).click();
    const inChat = page.locator('[data-message-id] img');
    await inChat.waitFor();
    await settled(page);
    const pictures = views.getByRole('button', { name: /^Images & videos/ });
    await page.getByRole('tab', { name: 'Files' }).click();
    await pictures.click();
    await main.locator('img').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await main.locator('img').waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: 'Chats' }).click();
    await page.locator('[data-message-id]').getByText("Can't load image").waitFor();
    await page.getByRole('tab', { name: 'Files' }).click();
    await views.getByRole('button', { name: /^Recently deleted/ }).click();
    await main.getByRole('button', { name: /^Restore ".*\.(webp|png)"$/ }).click();
    await pictures.click();
    await main.locator('img').first().click();
    const whole = previewLayer(page).getByRole('img');
    await whole.waitFor();
    await until('the restored picture to load', () => whole.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth > 0));
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Chats' }).click();
    await inChat.waitFor();
  }
};

export const triedPage: Flow = {
  name: 'tried-page',
  label: "a model tries a page with preview_page whose module imports a saved library that imports another by a bare name no import map maps, and that warns and makes a sound, with a script that waits past its time limit → the result tells the warning, that its AudioContext stays suspended (its resume() does not end), the browser's error on that name with the import map to add, and says the script had not ended after 10 s while the page answered, with what the script logged and the page's text as it was then → it tries a page whose module imports a saved library that imports a file not saved beside it, and whose classic script has a syntax error → the result tells that file by its /user path and its importer's, and nothing for the module script that failed with it, and the syntax error as it is, with the page's /user path, which inline script and the line in it → one whose videos, sound and picture are there but broken has them told as there and not usable, and only the ones that are not there as missing",
  expected: [
    // The browser's own error on the bare name (Chromium's words, and WebKit's)
    'Failed to resolve module specifier "lil-gui"',
    "Module name, 'lil-gui' does not resolve",
    // The sandbox's CSP refuses a missing file's URL, and the browser says so; the page's syntax error is the
    // browser's too (in Chromium's words, and WebKit's)
    "vendor/three.core.js' violates",
    'vendor/three.core.js because it does not appear in the script-src directive',
    "/gone.png' violates",
    "/gone.mp4' violates",
    'gone.png because it does not appear in the img-src directive',
    'gone.mp4 because it does not appear in the media-src directive',
    'missing ) after argument list',
    "Expected ')' to end an argument list"
  ],
  async run({ page, url }) {
    await page.goto(url);
    await addVenice(page);
    await send(page, '長く待つページを試して');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    const result = page.locator('[data-message-id]').last();
    await result.getByText('Text on the page:').waitFor();
    await settled(page);
    const text = (await result.textContent()) ?? '';
    const lines = [
      ' → "lil-gui" (imported by /user/long-wait/vendor/addon.js) is a bare module name that no import map of the page maps: map it to its file in the page\'s import map, e.g. <script type="importmap">{"imports": {"lil-gui": "./<path of its file from the page>"}}</script> before the page\'s module scripts',
      '[warn] low on memory',
      '[info] Sound: an AudioContext is "suspended" (sound starts only after a click or key press of the user',
      '[log] waiting', 'The script had not ended after 10 s, its time limit', 'The page answered all along', 'Text on the page:\nready'];
    for (const line of lines) if (!text.includes(line)) throw new Error(`The result did not say ${JSON.stringify(line)}: ${text}`);
    // The error on the bare name is placed by its importer, in the next step: not at a line of the page's module script
    if (/line \d+\) → "lil-gui"/.test(text)) throw new Error(`The result placed the error on the bare name at a line: ${text}`);
    // Nothing of its sound starts: its resume() does not end
    if (text.includes('[log] resumed')) throw new Error(`The tried page's sound started: ${text}`);

    // In a chat of its own: the mock writes into the chat's working folder, where this page would replace the first
    await page.getByRole('button', { name: 'New chat' }).click();
    await send(page, '欠けたライブラリを試して');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    const missing = page.locator('[data-message-id]').last();
    await missing.getByText('Console and errors (2):').waitFor();
    await settled(page);
    // The error's words are the browser's
    const missingLines = [
      /\[exception\] (Uncaught )?SyntaxError: .+? \(\/user\/missing-library\/index\.html, inline script 2, line 2\)/,
      '[resource] Did not load: /user/missing-library/vendor/three.core.js, imported by /user/missing-library/vendor/three.module.js (no such file in the site: save it at that path, e.g. with fetch_file from the folder of the address /user/missing-library/vendor/three.module.js came from)'
    ];
    const missingText = (await missing.textContent()) ?? '';
    for (const line of missingLines) if (typeof line === 'string' ? !missingText.includes(line) : !line.test(missingText)) throw new Error(`The page did not log ${line}: ${missingText}`);

    // A file that is there but cannot be used is told as that, and only one that is not there as missing
    await page.getByRole('button', { name: 'New chat' }).click();
    await send(page, '壊れたファイルのページを試して');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    const broken = page.locator('[data-message-id]').last();
    await broken.getByText('Text on the page:').waitFor();
    await settled(page);
    const brokenText = (await broken.textContent()) ?? '';
    const told = (name: string, why: string) => `[resource] Did not load: /user/broken-files/${name} (${why}`;
    const unusable = [
      ...['clip.mp4', 'more.webm', 'tone.mp3'].map((n) => told(n, 'the file is there, but this browser cannot play it: it is broken, or of a format or codec the browser does not support')),
      told('photo.png', 'the file is there, but this browser cannot show it as an image: it is broken, or of a format the browser does not support)'),
      ...['gone.png', 'gone.mp4'].map((n) => told(n, 'no such file in the site)'))
    ];
    for (const line of unusable) if (!brokenText.includes(line)) throw new Error(`The page did not log ${line}: ${brokenText}`);
  }
};

// A short tone as a WAV file (16-bit PCM, mono, 8 kHz), which every browser plays
function sampleWav() {
  const rate = 8000;
  const data = Buffer.alloc(rate / 5);
  for (let i = 0; i < data.length / 2; i++) data.writeInt16LE(Math.round(Math.sin(i / 4) * 8000), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

// A font file to serve as a site's binary file (a real one, so the browser loads it)
const sampleFont = () => readFileSync(join(import.meta.dirname, '../../../node_modules/@fontsource-variable/inter/files/inter-vietnamese-wght-normal.woff2'));

export const siteFiles: Flow = {
  name: 'site-files',
  label: 'a model saves a font, a WebAssembly module, a sound, an image and a module sent as application/javascript with fetch_file and writes a page next to them → the page tried with preview_page reads its site files as it runs (a JSON with fetch and XMLHttpRequest, the font\'s bytes, the module with instantiateStreaming), imports the fetched module, which imports a site file, starts a module worker of a site file that imports another, uses the font through @font-face and FontFace, plays the sound with new Audio, draws the image set as an img src on a canvas and sets it as a background-image from script, adds a classic and a module script (which imports another), and puts the image in as HTML text (innerHTML, insertAdjacentHTML as a background-image, createContextualFragment) with nothing blocked and the innerHTML script not run, with no error',
  reach: ['https://files.example'],
  async run({ page, url }) {
    const font = sampleFont();
    const served = new Map<string, [string, Buffer]>([
      ['woff2', ['font/woff2', font]],
      // An empty WebAssembly module: its magic number and version
      ['wasm', ['application/wasm', Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])]],
      ['wav', ['audio/wav', sampleWav()]],
      ['png', ['image/png', samplePng()]],
      // A module as a CDN sends it (cdnjs: application/javascript), importing a site file
      ['js', ['application/javascript', Buffer.from("import { sum } from './js/sum.js';\nexport const total = sum([4, 5]);\n")]]
    ]);
    await page.context().route('https://files.example/**', (route) => {
      const ext = route.request().url().split('.').pop() ?? '';
      const file = served.get(ext);
      if (!file) throw new Error(`No file is served for ${route.request().url()}`);
      const [type, body] = file;
      return route.fulfill({ status: 200, headers: { 'Content-Type': type, 'Access-Control-Allow-Origin': '*' }, body });
    });
    await page.goto(url);
    await addVenice(page);
    await send(page, 'サイトのページを試して');
    const fetchPage = page.frameLocator('iframe[title="Fetching from the web"]');
    for (let i = 0; i < 5; i++) await fetchPage.getByRole('button', { name: 'Fetch' }).click();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    const result = page.locator('[data-message-id]').last();
    await result.getByText(`fetch 3, xhr 3, font bytes ${font.length}, wasm true, worker 6, @font-face 1, FontFace loaded, audio 4, sprite 16 128, background true, scripts 1 6, fetched 9, html 16 16 true false`).waitFor();
    await settled(page);
    if (!(await result.textContent())?.includes('No console output and no errors.')) throw new Error(`The page logged: ${await result.textContent()}`);
  }
};

export const vision: Flow = {
  name: 'vision',
  label: 'an image attached for a model that cannot see is marked so on its chip → for a model that sees it is sent as an image, and shows as a thumbnail on the message → that model saves a png and a PDF with fetch_file and reads each with read_file: the png as an image, the PDF\'s first page drawn as one → it tries a page with preview_page and a screenshot: the picture reaches it as an image, and the card shows it with what the page\'s WebGL canvas drew, and opens it in the preview, which only shows it',
  reach: ['https://files.example'],
  async run({ page, url, tmp, a11y, shot }) {
    const png = samplePng();
    await page.context().route('https://files.example/**', (route) => {
      const pdf = route.request().url().endsWith('.pdf');
      return route.fulfill({ status: 200, headers: { 'Content-Type': pdf ? 'application/pdf' : 'image/png', 'Access-Control-Allow-Origin': '*' }, body: pdf ? Buffer.from(samplePdf()) : png });
    });
    await page.goto(url);
    await addVenice(page);
    const file = join(tmp, 'photo.png');
    writeFileSync(file, png);
    await pickFiles(page, async () => {
      await page.getByRole('button', { name: 'Attach', exact: true }).click();
      await page.getByRole('menuitem', { name: 'From this device…' }).click();
    }, file);
    const chip = page.getByRole('button', { name: 'Remove photo.png' }).locator('xpath=..');
    await until('the chip to say the model cannot see it', async () => (await chip.getAttribute('data-tip'))?.includes("can't see images"));
    await shot('image for a model that cannot see');
    await pickModel(page, 'Mock Anonymized Frontier');
    await until('the chip to be plain', async () => !(await chip.getAttribute('data-tip')));
    await send(page, '画像を見て');
    await page.locator('[data-message-id]').last().getByText('見えた画像: 1 枚').waitFor();
    await settled(page);
    await page.locator('[data-message-id]').filter({ hasText: '画像を見て' }).first().getByRole('button', { name: /photo\.png/ }).waitFor();
    await a11y('image sent');
    // read_file shows a png, and a PDF's first page, as images
    const fetchPage = page.frameLocator('iframe[title="Fetching from the web"]');
    for (const name of ['shot.png', 'guide.pdf']) {
      await send(page, `${name} を見て`);
      await fetchPage.getByRole('button', { name: 'Fetch' }).click();
      await page.locator('[data-message-id]').last().getByText('見えた画像: 1 枚').waitFor();
      await settled(page);
    }
    await shot('read_file shows images');
    // preview_page with a screenshot: the picture goes to the model as an image (the mock tells its size), and the card
    // shows it, with what the page's WebGL canvas drew once (red)
    await send(page, 'ページの見た目を確かめて');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    const looked = page.locator('[data-message-id]').last();
    await looked.getByText(/スクリーンショット: 1024×768 \(image\/(webp|png)\)/).waitFor();
    await settled(page);
    const picture = looked.getByRole('img', { name: /Screenshot of .*look\.html/ });
    const [red, green, blue] = await picture.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d');
      if (!g) throw new Error('No 2d context on a canvas');
      g.drawImage(img, 0, 0);
      return [...g.getImageData(100, 100, 1, 1).data];
    });
    if (red === undefined || green === undefined || blue === undefined) throw new Error('No pixel was read from the screenshot');
    if (red < 200 || green > 60 || blue > 60) throw new Error(`The screenshot shows rgb(${red}, ${green}, ${blue}) where the canvas drew red`);
    await a11y('screenshot on the card');
    await shot('preview_page screenshot');
    // Pressed, it opens large in the preview, which only shows it: it is no file, so nothing deletes it
    await looked.getByRole('button', { name: /^Enlarge Screenshot of .*look\.html/ }).click();
    const viewer = previewLayer(page);
    await viewer.getByRole('img', { name: /Screenshot of .*look\.html/ }).waitFor();
    await viewer.getByRole('button', { name: 'Download' }).waitFor();
    if (await viewer.getByRole('button', { name: 'Delete this image' }).count()) throw new Error('The preview offers to delete a screenshot that is no file');
    await a11y('screenshot in the preview');
    await shot('preview_page screenshot in the preview');
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'detached' });
  }
};

/** A small zip archive (one stored entry), as bytes */
function sampleZip(): Buffer {
  const name = Buffer.from('day1.txt');
  const data = Buffer.from('Higashiyama');
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

export const binaryFiles: Flow = {
  name: 'binary-files',
  label: 'a zip and a PDF uploaded in the Files tab are kept as they are, under "Other files" → the zip downloads byte for byte → in the preview the zip says what it is, and the PDF, stepped to, shows its pages drawn, and its text → a model saves a zip from the web with fetch_file and is told its type, and ls -l lists it',
  reach: ['https://files.example'],
  async run({ page, url, tmp, a11y, shot }) {
    const zip = sampleZip();
    await page.context().route('https://files.example/**', (route) =>
      route.fulfill({ status: 200, headers: { 'Content-Type': 'application/zip', 'Access-Control-Allow-Origin': '*' }, body: zip })
    );
    await page.goto(url);
    await addVenice(page);
    const zipFile = join(tmp, 'photos.zip');
    const pdfFile = join(tmp, 'guide.pdf');
    writeFileSync(zipFile, zip);
    writeFileSync(pdfFile, samplePdf());
    await page.getByRole('tab', { name: 'Files' }).click();
    await page.getByRole('main').locator('input[type="file"]').setInputFiles([zipFile, pdfFile]);
    await page.getByRole('button', { name: /^Other files/ }).click();
    const main = page.getByRole('main');
    await entryName(page, 'photos.zip').waitFor();
    await entryName(page, 'guide.pdf').waitFor();
    await a11y('other files');
    // Downloaded, it is the same bytes
    await main.locator('[data-entry]').filter({ hasText: 'photos.zip' }).click({ button: 'right' });
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Download' }).click();
    const got = readFileSync(await (await download).path());
    if (!got.equals(zip)) throw new Error(`The downloaded zip is ${got.length} bytes, not the ${zip.length} uploaded`);
    // In the preview it says what it is; stepped to, the PDF shows its pages, drawn by pdf.js, and its text
    await main.getByText('photos.zip').click();
    const layer = previewLayer(page);
    await layer.getByText('application/zip').waitFor();
    await a11y('other file in the preview');
    await layer.getByRole('button', { name: 'Next', exact: true }).click();
    const first = layer.getByRole('img', { name: 'Page 1' });
    await first.waitFor();
    await until('the first page to be drawn', () =>
      first.evaluate((c) => {
        if (!(c instanceof HTMLCanvasElement) || !c.width) return false;
        const g = c.getContext('2d');
        if (!g) throw new Error("No 2d context on the page's canvas");
        const px = g.getImageData(0, 0, c.width, c.height).data;
        // Something darker than the white page: the text
        return px.some((v, i) => i % 4 === 0 && v < 128 && (px[i + 3] ?? 0) > 0);
      })
    );
    await shot('pdf page');
    await a11y('pdf page');
    await layer.getByRole('tab', { name: 'Text' }).click();
    await layer.getByText(/Hello from a PDF/).waitFor();
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    // A model saves one from the web: kept as it is, and the tool says its type
    await page.getByRole('tab', { name: 'Chats' }).click();
    await send(page, 'ファイルを保存して');
    const fetchPage = page.frameLocator('iframe[title="Fetching from the web"]');
    // The question names what will be kept and its kind, from the address
    await fetchPage.getByText('Saved as data.zip (a ZIP file).', { exact: false }).waitFor();
    await shot('fetch save question');
    await fetchPage.getByRole('button', { name: 'Fetch' }).click();
    const answer = page.locator('[data-message-id]').last();
    await answer.getByText(/保存の結果: Saved "\/user\/[^"]+\/data\.zip" .*application\/zip/).waitFor();
    // ls -l lists it with its size
    await answer.getByText(/一覧: -rw-r--r-- work \d+ .* data\.zip/).waitFor();
    await settled(page);
  }
};

/** A script of a few lines, all in view, with a word it uses several times */
const SAMPLE_JS = `// Adds up the prices of a list
export function total(items) {
  let count = 0;
  for (const item of items) count += item.price;
  return count;
}

const items = [{ price: 3 }, { price: 4 }];
console.log('count', total(items));
`;

/** A text as long as a file holds (2,000,000 characters), whose last line is far below what is drawn */
function longText(): { text: string; last: string } {
  const lines: string[] = [];
  let length = 0;
  let last = '';
  for (let i = 1; length < 1_990_000; i++) {
    last = `Line ${i} of a long text: the quick brown fox jumps over the lazy dog, again and again.`;
    lines.push(last);
    length += last.length + 1;
  }
  return { text: lines.join('\n'), last };
}

export const codeEditor: Flow = {
  name: 'code-editor',
  label:
    'a script uploaded in the Files tab shows in the preview as code with line numbers, highlighted as in the chat, under a strip that names its language and its lines → the strip unwraps and wraps the lines, and copies the whole text (in Chromium) → Ctrl/Cmd+F in the code opens the search box: the count says which match is selected among how many, and follows Enter, Shift+Enter and the step buttons; match case, whole word and regular expression change what matches, and a regular expression that is not valid is told; Esc closes the box, not the preview → a change shows Save in the bar; the search box opens a replace row, whose field takes the focus, and replaces all; Esc closes the box, and undoing the changes takes Save away → a change saved shows in the preview',
  async run({ page, url, a11y, focus, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openFilesTab(page);
    const main = page.getByRole('main');
    await main.locator('input[type="file"]').setInputFiles([
      { name: 'app.js', mimeType: 'text/javascript', buffer: Buffer.from(SAMPLE_JS) }
    ]);
    await entryName(page, 'app.js').waitFor();

    // The script as code: line numbers, and its keywords coloured as a code block in the chat colours them
    await main.getByText('app.js', { exact: true }).click();
    const layer = previewLayer(page);
    const code = layer.getByRole('textbox', { name: 'File contents' });
    await code.locator('.hljs-keyword').first().waitFor();
    await layer.locator('.cm-lineNumbers').getByText('10', { exact: true }).waitFor();
    await a11y('code in the preview');
    await focus('code in the preview');
    await shot('script in the preview');
    // Its strip: what the text is, and its lines wrapped until the toggle unwraps them
    await layer.getByText('JavaScript', { exact: true }).waitFor();
    await layer.getByText('10 lines', { exact: true }).waitFor();
    const wrap = layer.getByRole('button', { name: 'Wrap lines' });
    const pressed = (l: typeof wrap) => l.getAttribute('aria-pressed');
    const wrapped = () => code.evaluate((e) => e.classList.contains('cm-lineWrapping'));
    if ((await pressed(wrap)) !== 'true' || !(await wrapped())) throw new Error('Lines are not wrapped at first');
    await wrap.click();
    await until('the lines to be unwrapped', async () => (await pressed(wrap)) === 'false' && !(await wrapped()));
    await wrap.click();
    await until('the lines to be wrapped again', async () => (await pressed(wrap)) === 'true' && (await wrapped()));
    // Its copy button copies the whole text (in Chromium, which lets the page read the clipboard)
    const chromium = page.context().browser()?.browserType().name() === 'chromium';
    if (chromium) {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await layer.getByRole('button', { name: 'Copy contents' }).click();
      await page.getByText('Copied', { exact: true }).waitFor();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      if (copied !== SAMPLE_JS) throw new Error(`The copy button copied "${copied}"`);
    }

    // Its search box, from the keyboard in the code: the count follows the steps, and the toggles change what matches
    await code.click();
    await page.keyboard.press('ControlOrMeta+f');
    const find = layer.getByRole('textbox', { name: 'Find' });
    await until('the search field to take the focus', () => find.evaluate((e) => e === document.activeElement));
    const box = layer.getByRole('search');
    const count = async () => (await box.locator('span.tabular-nums').textContent())?.trim();
    const countIs = (text: string | RegExp) => until(`the count to say ${text}`, async () => ((c) => (typeof text === 'string' ? c === text : text.test(c ?? '')))(await count()));
    await page.keyboard.type('count');
    await countIs(/^[1-4] \/ 4$/);
    await code.locator('.cm-searchMatch-selected').waitFor();
    const at = Number(found(await count(), 'search count').split(' / ')[0]);
    await page.keyboard.press('Enter');
    await countIs(`${(at % 4) + 1} / 4`);
    await page.keyboard.press('Shift+Enter');
    await countIs(`${at} / 4`);
    await box.getByRole('button', { name: 'Next match' }).click();
    await countIs(`${(at % 4) + 1} / 4`);
    await box.getByRole('button', { name: 'Previous match' }).click();
    await countIs(`${at} / 4`);
    const toggle = async (name: string, search: string, off: string | RegExp, on: string | RegExp) => {
      await find.fill(search);
      await countIs(off);
      const button = box.getByRole('button', { name });
      await button.click();
      if ((await pressed(button)) !== 'true') throw new Error(`${name} is not shown pressed`);
      await countIs(on);
      await button.click();
      await countIs(off);
    };
    await toggle('Match case', 'COUNT', /\/ 4$/, 'None');
    await toggle('Whole word', 'price', /\/ 4$/, /\/ 3$/);
    await toggle('Regular expression', 'c.unt', 'None', /\/ 4$/);
    // A regular expression that is not valid is told, not searched for
    await box.getByRole('button', { name: 'Regular expression' }).click();
    await find.fill('(');
    await box.getByText('Not a valid regular expression').waitFor();
    await find.fill('count');
    await countIs(/\/ 4$/);
    await box.getByRole('button', { name: 'Regular expression' }).click();
    await a11y('search in the preview');
    await shot('search in the preview');
    // Esc closes the box and leaves the preview open, with the focus back in the code
    await page.keyboard.press('Escape');
    await find.waitFor({ state: 'detached' });
    await until('the focus back in the code', () => code.evaluate((e) => e === document.activeElement));

    // Edited where it shows: a change shows Save in the bar, and undone, takes it away again
    const save = layer.getByRole('button', { name: 'Save', exact: true });
    const isFocused = (l: typeof save) => l.evaluate((e) => e === document.activeElement);
    if (await save.count()) throw new Error('Save shows before anything changed');
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('// added');
    await page.keyboard.press('Enter');
    await save.waitFor();
    await layer.getByText('11 lines', { exact: true }).waitFor();
    // Its search box replaces, in a row opened on demand
    await page.keyboard.press('ControlOrMeta+f');
    await find.fill('count');
    await countIs(/\/ 4$/);
    await box.getByRole('button', { name: 'Find and replace' }).click();
    const replaceWith = box.getByRole('textbox', { name: 'Replace with' });
    await until('the replace field to take the focus', () => isFocused(replaceWith));
    await page.keyboard.type('sum');
    await a11y('search in the editor');
    await shot('search in the editor');
    await box.getByRole('button', { name: 'Replace all' }).click();
    await countIs('None');
    await code.getByText('let sum = 0;').waitFor();
    await page.keyboard.press('Escape');
    await find.waitFor({ state: 'detached' });
    await until('the code to take the focus back', () => isFocused(code));
    await page.keyboard.press('ControlOrMeta+z');
    await code.getByText('let count = 0;').waitFor();
    await until('Save to go once the changes are undone', async () => {
      await page.keyboard.press('ControlOrMeta+z');
      return !(await save.count());
    });
    // Saved: the preview shows the new text, with nothing left to save
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('// saved');
    await save.click();
    await save.waitFor({ state: 'detached' });
    await code.getByText('// saved').waitFor();
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
  }
};

export const longTexts: Flow = {
  name: 'long-text',
  label:
    'a text of 2,000,000 characters opens and is searched with no long frame (in Chromium, on a 4× slower CPU), copies whole once all is selected (in Chromium) and prints whole, its last line too, though only the lines in view are drawn → a Markdown file prints as it is shown',
  alone: true,
  async run({ page, url }) {
    await page.goto(url);
    await addVenice(page);
    const long = longText();
    await openFilesTab(page);
    const main = page.getByRole('main');
    await main.locator('input[type="file"]').setInputFiles([
      { name: 'app.js', mimeType: 'text/javascript', buffer: Buffer.from(SAMPLE_JS) },
      { name: 'long.txt', mimeType: 'text/plain', buffer: Buffer.from(long.text) },
      { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes\n\nPrinted as shown.\n') }
    ]);
    for (const name of ['app.js', 'long.txt', 'notes.md']) await entryName(page, name).waitFor();
    const layer = previewLayer(page);
    const code = layer.getByRole('textbox', { name: 'File contents' });
    const find = layer.getByRole('textbox', { name: 'Find' });
    const chromium = page.context().browser()?.browserType().name() === 'chromium';
    // The editor's code has run once: what is measured is the text
    await main.getByText('app.js', { exact: true }).click();
    await code.locator('.hljs-keyword').first().waitFor();
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });

    // A long text: no long frame as it opens or as a word is searched for in it (Chromium measures frames), and printed whole
    const cdp = chromium ? await page.context().newCDPSession(page) : null;
    await cdp?.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.evaluate((measure) => {
      const frames: number[] = [];
      window.frames_ = frames;
      if (measure) new PerformanceObserver((l) => frames.push(...l.getEntries().map((e) => e.duration))).observe({ type: 'long-animation-frame' });
      // What would be printed, and not the browser's print dialog
      window.printed = null;
      window.print = () => {
        const root = document.getElementById('print-root');
        if (!root) throw new Error('No #print-root to print');
        window.printed = root.textContent;
        root.remove();
      };
    }, chromium);
    await main.getByText('long.txt', { exact: true }).click();
    await code.getByText('Line 1 of a long text', { exact: false }).waitFor();
    await page.waitForTimeout(1000);
    const longest = () =>
      page.evaluate(() => {
        if (!window.frames_) throw new Error('The page was loaded again: its long frames are not watched');
        return Math.max(0, ...window.frames_.splice(0));
      });
    const opening = await longest();
    if (opening > 400) throw new Error(`Opening a long text held the page for a frame of ${Math.round(opening)} ms`);
    // Typing a word found nowhere in it: the whole text is searched, a part at a time
    await code.click();
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('zebra', { delay: 50 });
    await until('the count to say None', async () => (await layer.getByRole('search').locator('span.tabular-nums').textContent())?.trim() === 'None');
    const searching = await longest();
    if (searching > 400) throw new Error(`Searching a long text held the page for a frame of ${Math.round(searching)} ms`);
    await cdp?.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await page.keyboard.press('Escape');
    await find.waitFor({ state: 'detached' });
    if (await code.getByText(long.last).count()) throw new Error('The last line of the long text is drawn though it is out of view');
    // Selected whole and copied, it is the whole text (in Chromium, which lets the page read the clipboard)
    if (chromium) {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await code.click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('ControlOrMeta+c');
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      if (copied !== long.text) throw new Error(`Copied ${copied.length} characters of the ${long.text.length} the long text holds`);
    }
    const printed = async () => {
      await layer.getByRole('button', { name: 'More actions' }).click();
      await page.getByRole('menuitem', { name: 'Print or save as PDF' }).click();
      return await until('the print', () => page.evaluate(() => window.printed));
    };
    if (!(await printed()).includes(long.last)) throw new Error('The print of the long text leaves out its last line');
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    // Markdown prints as it is shown
    await page.evaluate(() => (window.printed = null));
    await main.getByText('notes.md', { exact: true }).click();
    await layer.getByRole('heading', { name: 'Notes' }).waitFor();
    const md = await printed();
    if (!md.includes('Printed as shown.') || md.includes('# Notes')) throw new Error(`The Markdown file prints as "${md}", not as it is shown`);
  }
};

/**
 * The files of the folder that stands in for the one the user picks (in the site's private file system), with their
 * texts. One the app removes while they are read (a write's temporary file, a group of the data's copy) is left out
 */
const pickedTexts = (page: Page) =>
  page.evaluate(async () => {
    const out: Record<string, string> = {};
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      for await (const h of dir.values()) {
        if (h instanceof FileSystemDirectoryHandle) await walk(h, `${prefix}${h.name}/`).catch(() => {});
        else if (h instanceof FileSystemFileHandle) {
          const text = await h
            .getFile()
            .then((f) => f.text())
            .catch(() => null);
          if (text !== null) out[prefix + h.name] = text;
        }
      }
    };
    await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('picked', { create: true }), '');
    return out;
  });

/** Settings → Files (its tab's name is also one of the sidebar's lists) */
async function filesSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tablist', { name: 'Settings' }).getByRole('tab', { name: 'Files' }).click();
}

export const pickedFolder: Flow = {
  name: 'picked-folder',
  label: "a model writes a page → the files are moved to a folder the user picks (Chromium; a folder of the site's private file system stands in for the picker) → after the reload the folder holds them as they are → a conversation is copied into the folder → the browser deletes the site's data while the app is open → restored from the folder: the conversation and the files are back → the Files tab shows them from the folder → a file another program puts in the folder shows up → one too large to open is said to be → moved back to the browser, the files stay in the app, and in the folder; the one too large only there, and the app says which",
  async run({ page, url, a11y, shot }) {
    if (page.context().browser()?.browserType().name() !== 'chromium') return;
    await page.addInitScript(() => {
      globalThis.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('picked', { create: true });
    });
    await page.goto(url);
    await addVenice(page);
    // The mock answers this with write_file twice: a counter's script, then the page that loads it
    await send(page, 'ページを作って');
    await page.getByText('counter-page/counter.html').first().waitFor();
    await settled(page);

    await filesSettings(page);
    await a11y('where files are kept');
    await page.getByRole('button', { name: 'Move to a folder' }).click();
    const confirm = page.getByRole('alertdialog');
    await confirm.getByText('A copy of your conversations, skills and settings is kept there as well.', { exact: false }).waitFor();
    await shot('move to a folder');
    const reloaded = page.waitForEvent('load');
    await confirm.getByRole('button', { name: 'Move to a folder' }).click();
    await reloaded;
    const kept = await pickedTexts(page);
    if (!kept['counter-page/counter.html']?.includes('Counter')) throw new Error(`The folder holds ${JSON.stringify(Object.keys(kept))}`);

    // The data is copied into the folder a moment after it changes: when the browser deletes it, all of it comes back
    await page.keyboard.press('Escape');
    await ask(page, 'Something worth keeping');
    await until(
      'the conversation copied into the folder',
      async () => Object.entries(await pickedTexts(page)).some(([path, text]) => path.startsWith('.nobackend-llm-client/conversations/') && text.includes('Something worth keeping')),
      15_000
    );
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'indexeddb,local_storage' });
    await page.getByRole('heading', { name: "The browser deleted this app's data" }).waitFor();
    await a11y('data deleted, kept in a folder');
    await shot('data deleted, kept in a folder');
    const restored = page.waitForEvent('load');
    await page.getByRole('button', { name: 'Restore from the folder' }).click();
    await restored;
    // Asked in the page's conversation, which comes back with all its messages
    await page.getByRole('button', { name: 'ページを作って' }).first().click();
    await answer(page, 'Something worth keeping').waitFor();
    await page.getByText('counter-page/counter.html').first().waitFor();
    await openFilesTab(page);
    await page.getByRole('main').getByText('counter-page').waitFor();
    // Another program puts a file in the folder: it shows up when the app hears of it
    await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked');
      const w = await (await dir.getFileHandle('from-outside.md', { create: true })).createWritable();
      await w.write('# Made elsewhere');
      await w.close();
      dispatchEvent(new Event('focus'));
    });
    await page.getByRole('main').getByText('from-outside.md').waitFor();

    // And one larger than the app opens: it is listed, its card says so, and it stays where the app has no copy to keep
    await page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked');
      const w = await (await dir.getFileHandle('movie.mp4', { create: true })).createWritable();
      await w.write(new Uint8Array(31 * 1024 * 1024));
      await w.close();
      dispatchEvent(new Event('focus'));
    });
    await page.getByRole('main').getByText('movie.mp4').click();
    await page.getByText("This file is larger than 30 MB, so the app can't open it.", { exact: false }).waitFor();
    await shot('a file too large to open');
    await a11y('a file too large to open');
    await page.keyboard.press('Escape');

    await filesSettings(page);
    await page.getByText('picked', { exact: true }).waitFor();
    await shot('files in a folder');
    await page.getByRole('button', { name: 'Move back to the browser' }).click();
    const back = page.waitForEvent('load');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Move back to the browser' }).click();
    await back;
    // What stayed behind is said once the app is loaded again
    const stayed = page.getByRole('alertdialog', { name: 'Some files stayed in the folder' });
    await stayed.getByText('movie.mp4').waitFor();
    await shot('a file left in the folder');
    await a11y('a file left in the folder');
    await stayed.getByRole('button', { name: 'Close' }).click();
    await stayed.waitFor({ state: 'detached' });
    await openFilesTab(page);
    await page.getByRole('main').getByText('from-outside.md').waitFor();
    if (await page.getByRole('main').getByText('movie.mp4').count()) throw new Error('A file too large to open came into the browser');
    await page.getByRole('main').getByText('counter-page').waitFor();
    if (!(await pickedTexts(page))['from-outside.md']) throw new Error('Moving the files back took them out of the folder');
  }
};

/** The files of a folder of the site's private file system (standing in for one the user picks): each one's text and when it was written */
const folderFiles = (page: Page, name: string) =>
  page.evaluate(async (name) => {
    const out: Record<string, { text: string; at: number }> = {};
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      for await (const h of dir.values()) {
        if (h instanceof FileSystemDirectoryHandle) await walk(h, `${prefix}${h.name}/`);
        else if (h instanceof FileSystemFileHandle) {
          const f = await h.getFile();
          out[prefix + h.name] = { text: await f.text(), at: f.lastModified };
        }
      }
    };
    await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true }), '');
    return out;
  }, name);

/** The Files tab's files of a folder's listing, without the copy of the data */
const userFiles = (all: Record<string, { text: string; at: number }>) => Object.keys(all).filter((p) => !p.startsWith('.nobackend-llm-client/')).sort();

/** A phone's size */
const PHONE = { width: 375, height: 812 };

/** After the accessibility checks (which end wide): Settings closed, and back at a phone's size, on the conversation */
async function toPhone(page: Page) {
  await closePhoneSettings(page);
  await page.setViewportSize(PHONE);
  // The drawer, under the conversation at a phone's size, may show once the page has taken the new size
  await page.waitForTimeout(300);
  await closePhoneSettings(page);
}

/** On a phone: opens a tab of Settings from the drawer */
async function phoneSettings(page: Page, tab: string) {
  if (!(await drawerOpen(page))) await page.getByRole('button', { name: 'Menu' }).click();
  await until('the drawer to open', () => drawerOpen(page));
  await openSettings(page, tab);
}

/** On a phone: closes Settings (the tab's page, then their list), and goes back from the drawer to the conversation */
async function closePhoneSettings(page: Page) {
  const settings = page.getByRole('dialog', { name: 'Settings' });
  while (await settings.count()) {
    await page.keyboard.press('Escape');
    await settings.last().waitFor({ state: 'detached', timeout: 1000 }).catch(() => {});
  }
  // At a phone's width, the drawer is under them (a wide window has none)
  if (page.viewportSize()?.width !== PHONE.width) return;
  // Chosen from the drawer, unless it closes meanwhile (a resize moves it)
  await until('the drawer to close', async () => {
    if (!(await drawerOpen(page))) return true;
    await sidebar(page).getByRole('button', { name: /^#call bash/ }).first().click({ timeout: 1000 }).catch(() => {});
    return false;
  });
}

export const folderBackup: Flow = {
  name: 'folder-backup',
  label:
    "Chrome on Android at a phone's size (its user agent and client hints; a folder of the site's private file system stands in for the picker, and the browser forgets its leave at every load) → Settings offers no folder to keep the files in, but a backup to a folder → a folder picked: the files are written there as they are, beside the copy of the data, and the time of the backup is shown → a file changed and another deleted → backed up again: only the changed file is written, and the deleted one leaves the folder → after a reload, Back up now asks the leave once and writes",
  async run({ page, url, a11y, shot }) {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'userAgent', { get: () => 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' });
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ platform: 'Android', mobile: true, brands: [] }) });
      // The leave to use the folder, forgotten at every load as Chrome on Android does at every start
      const leave = { granted: false, asked: 0 };
      window.leave_ = leave;
      Object.assign(FileSystemHandle.prototype, {
        queryPermission: async () => (leave.granted ? 'granted' : 'prompt'),
        requestPermission: async () => {
          leave.asked++;
          leave.granted = true;
          return 'granted';
        }
      });
      globalThis.showDirectoryPicker = async () => {
        leave.granted = true;
        return (await navigator.storage.getDirectory()).getDirectoryHandle('backup', { create: true });
      };
    });
    await page.setViewportSize(PHONE);
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call bash ${JSON.stringify({ command: 'mkdir -p /user/notes && echo one > /user/notes/a.md && echo two > /user/notes/b.md && echo three > /user/notes/c.md' })}`);
    await settled(page);

    await phoneSettings(page, 'Files');
    await page.getByRole('switch', { name: /^Let models create and edit files/ }).waitFor();
    if (await page.getByRole('button', { name: 'Move to a folder' }).count()) throw new Error('Chrome on Android was offered to keep the files in a folder');
    await closePhoneSettings(page);
    await phoneSettings(page, 'Privacy and data');
    if (await page.getByRole('button', { name: 'Keep in a folder' }).count()) throw new Error('Chrome on Android was offered to keep the data in a folder');
    await page.getByRole('heading', { name: 'Back up to a folder' }).scrollIntoViewIfNeeded();
    await page.getByText('No folder chosen').waitFor();
    await shot('back up to a folder, none chosen');
    // Checked at every width (ending wide), then at a phone's again
    await a11y('back up to a folder, none chosen');
    await toPhone(page);
    await phoneSettings(page, 'Privacy and data');

    await page.getByRole('button', { name: 'Choose a folder' }).click();
    await page.getByText('Backed up', { exact: true }).waitFor();
    await page.getByText(/^Last backup: /).waitFor();
    const first = await folderFiles(page, 'backup');
    if (userFiles(first).join() !== 'notes/a.md,notes/b.md,notes/c.md' || first['notes/a.md']?.text !== 'one\n') throw new Error(`The backup folder holds ${JSON.stringify(Object.keys(first))}`);
    if (!Object.keys(first).some((p) => p.startsWith('.nobackend-llm-client/conversations/'))) throw new Error('The backup holds no copy of the conversation');
    await shot('backed up to a folder');
    await a11y('backed up to a folder');
    await toPhone(page);

    // One file changed, one deleted (asked, as every delete), one left as it is
    await send(page, `#call bash ${JSON.stringify({ command: 'echo changed > /user/notes/a.md && rm /user/notes/b.md' })}`);
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Run', exact: true }).click();
    await settled(page);
    await phoneSettings(page, 'Privacy and data');
    // The first backup's note gone, so the one waited for is the second's
    await page.getByText('Backed up', { exact: true }).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Back up now' }).click();
    await page.getByText('Backed up', { exact: true }).waitFor();
    const second = await folderFiles(page, 'backup');
    if (userFiles(second).join() !== 'notes/a.md,notes/c.md') throw new Error(`After the second backup, the folder holds ${JSON.stringify(userFiles(second))}`);
    if (second['notes/a.md']?.text !== 'changed\n') throw new Error('The changed file was not written again');
    if (second['notes/c.md']?.at !== first['notes/c.md']?.at) throw new Error('A file the same as at the last backup was written again');

    // A new start: the leave is forgotten, and the press of Back up now asks it once
    await page.reload();
    await phoneSettings(page, 'Privacy and data');
    await page.getByText(/^Last backup: /).waitFor();
    await closePhoneSettings(page);
    await send(page, `#call bash ${JSON.stringify({ command: 'echo four > /user/notes/d.md' })}`);
    await settled(page);
    await phoneSettings(page, 'Privacy and data');
    if (await page.evaluate(() => window.leave_?.asked)) throw new Error('The leave was asked before the press');
    await page.getByRole('button', { name: 'Back up now' }).click();
    await page.getByText('Backed up', { exact: true }).waitFor();
    if ((await page.evaluate(() => window.leave_?.asked)) !== 1) throw new Error('Back up now did not ask the leave once');
    const third = await folderFiles(page, 'backup');
    if (third['notes/d.md']?.text !== 'four\n') throw new Error(`After the reload, the backup holds ${JSON.stringify(userFiles(third))}`);
  }
};
