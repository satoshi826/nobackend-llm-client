// Flows of a file in the preview: shown as what it is or as its code, edited in place, saved, and asked about before
// changes not saved are lost
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright';
import { back } from './back.ts';
import { addVenice, type Flow, found, openFilesTab, previewLayer, samplePdf, send, settled, until } from './helpers.ts';

const MD = '# Trip notes\n\nA plan for the **weekend**.\n\n- Train at 9:00\n- Museum\n- Dinner by the river\n';
const HTML = '<!doctype html><html><head><title>Hello</title></head><body style="font-family:sans-serif"><h1>Hello page</h1><p>A page in the sandbox.</p></body></html>';
const JS = 'export function total(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price;\n  return sum;\n}\n';
const CSV = 'city,days\nKyoto,3\nNara,1\n';

/** The question asked before changes not saved are lost, answered */
async function answerDiscard(page: Page, discard: boolean) {
  const ask = page.getByRole('alertdialog').filter({ hasText: 'Discard changes?' });
  await ask.waitFor();
  await ask.getByRole('button', { name: discard ? 'Discard' : 'Cancel', exact: true }).click();
  await ask.waitFor({ state: 'detached' });
}

/** Whether a box is as wide as the preview, but for small margins, and reaches down to its bottom */
async function fillsBody(layer: Locator, box: Locator) {
  const outer = found(await layer.boundingBox(), "preview's box");
  const inner = found(await box.boundingBox(), 'box in the preview');
  return inner.width >= outer.width - 40 && outer.y + outer.height - (inner.y + inner.height) <= 24;
}

export const filePreview: Flow = {
  name: 'file-preview',
  label:
    'a script shows only as its code, with its tools in the strip over it and no Save → a Markdown file opens as it reads, with a View / Code switch; edited in Code, Save shows in the bar, and View renders the change before it is saved; back in Code the edit can still be undone and redone → Save saves it → with a change not saved, closing (its button, Esc, Back) and stepping to the next file ask first: Cancel keeps the change (after Back, at the address of the file again), Discard drops it → ⌘S / Ctrl+S saves → Discard changes in the menu drops the change, which Undo brings back → deleting with a change not saved says it goes too → an HTML page and a CSV table fill the body → a PDF has Pages / Text in the same strip → an mv by a model of the file open with a change not saved: the preview shows its new name, the change kept (in Chromium) → an rm of it by the model waits on its approval card, behind the preview: Back asks, Cancel keeps the change at the address of the file, Discard closes the preview back to the folder, and Run deletes the file',
  async run({ page, url, tmp, a11y, focus, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openFilesTab(page);
    const pdfFile = join(tmp, 'guide.pdf');
    writeFileSync(pdfFile, samplePdf());
    const main = page.getByRole('main');
    await main.locator('input[type="file"]').setInputFiles([
      { name: 'app.js', mimeType: 'text/javascript', buffer: Buffer.from(JS) },
      { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from(MD) },
      { name: 'hello.html', mimeType: 'text/html', buffer: Buffer.from(HTML) },
      { name: 'trip.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) }
    ]);
    await main.locator('input[type="file"]').setInputFiles([pdfFile]);
    for (const name of ['app.js', 'notes.md', 'hello.html', 'trip.csv']) await main.getByText(name, { exact: true }).waitFor();
    const layer = previewLayer(page);
    const switcher = layer.getByRole('tablist', { name: 'Show as' });
    const save = layer.getByRole('button', { name: 'Save', exact: true });
    const code = layer.getByRole('textbox', { name: 'File contents' });

    // A script has no view: only its code, its tools in the strip, nothing to save
    await main.getByText('app.js', { exact: true }).click();
    await code.getByText('let sum = 0;').waitFor();
    await layer.getByRole('button', { name: 'Wrap lines' }).waitFor();
    if (await switcher.count()) throw new Error('A script offers a view besides its code');
    if (await save.count()) throw new Error('Save shows before anything changed');
    if (!(await fillsBody(layer, layer.locator('.cm-editor')))) throw new Error('The code does not fill the preview');
    await shot('code-file');
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });

    // Markdown opens as it reads; edited in its code, the change shows in its view before it is saved
    await main.getByText('notes.md', { exact: true }).click();
    await layer.getByRole('heading', { name: 'Trip notes' }).waitFor();
    if ((await switcher.getByRole('tab', { selected: true }).textContent())?.trim() !== 'View') throw new Error('Markdown does not open in its view');
    // Measured once the preview has risen into place
    await layer.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    const stripAt = found(await switcher.boundingBox(), "View/Code switch's box");
    await a11y('markdown in the preview');
    await shot('markdown-view');
    await switcher.getByRole('tab', { name: 'Code' }).click();
    await code.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('## Added later');
    await save.waitFor();
    const movedTo = found(await switcher.boundingBox(), "View/Code switch's box");
    if (Math.abs(movedTo.x - stripAt.x) > 0.5 || Math.abs(movedTo.y - stripAt.y) > 0.5) throw new Error('The switch moved between View and Code');
    await a11y('markdown edited');
    await focus('markdown edited');
    await shot('markdown-code-save');
    await switcher.getByRole('tab', { name: 'View' }).click();
    await layer.getByRole('heading', { name: 'Added later' }).waitFor();
    // Back in its code, the editor is as it was: the edit is undone and done again
    await switcher.getByRole('tab', { name: 'Code' }).click();
    await code.click();
    await page.keyboard.press('ControlOrMeta+z');
    await until('the edit to be undone', async () => !(await code.textContent())?.includes('Added later'));
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await code.getByText('## Added later').waitFor();
    await save.click();
    await page.getByText('Saved (Undo brings back the text before)').waitFor();
    await save.waitFor({ state: 'detached' });

    // A change not saved is asked about before it is lost: closing, Esc, stepping; Cancel keeps it
    await code.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' (draft)');
    await save.waitFor();
    await layer.getByRole('button', { name: 'Close', exact: true }).click();
    await answerDiscard(page, false);
    await code.click();
    await page.keyboard.press('Escape');
    await answerDiscard(page, false);
    await layer.getByRole('button', { name: 'Next', exact: true }).click();
    await answerDiscard(page, false);
    // Back too: kept, the address is the file's again, so Back asks again
    const fileAt = page.url();
    await back(page);
    await answerDiscard(page, false);
    await until("the address to be the file's again", () => page.url() === fileAt);
    await code.getByText('(draft)').waitFor();
    await save.waitFor();
    // Discarded, it goes; opened again, the file is as saved
    await layer.getByRole('button', { name: 'Close', exact: true }).click();
    await answerDiscard(page, true);
    await layer.waitFor({ state: 'detached' });
    await main.getByText('notes.md', { exact: true }).click();
    await layer.getByRole('heading', { name: 'Added later' }).waitFor();
    await switcher.getByRole('tab', { name: 'Code' }).click();
    await code.getByText('## Added later').waitFor();
    if (await code.getByText('(draft)').count()) throw new Error('A change discarded was kept');

    // ⌘S / Ctrl+S saves
    await code.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' by keys');
    await save.waitFor();
    await page.keyboard.press('ControlOrMeta+s');
    await save.waitFor({ state: 'detached' });
    // Discard changes in the menu drops a change, as a change Undo brings back
    await page.keyboard.type(' dropped');
    await layer.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Discard changes' }).click();
    await save.waitFor({ state: 'detached' });
    if (await code.getByText('dropped').count()) throw new Error('Discard changes left the change');
    await code.click();
    await page.keyboard.press('ControlOrMeta+z');
    await code.getByText('dropped').waitFor();
    await save.waitFor();
    // Deleting it says the change goes too
    await layer.getByRole('button', { name: 'Delete file', exact: true }).click();
    const del = page.getByRole('alertdialog');
    await del.getByText('Your unsaved changes will be lost too.').waitFor();
    await del.getByRole('button', { name: 'Cancel', exact: true }).click();
    await layer.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Discard changes' }).click();
    await save.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });

    // An HTML page fills the body, with its tools in the strip
    await main.getByText('hello.html', { exact: true }).click();
    await page.frameLocator('iframe[src*="/sandbox/"]').getByRole('heading', { name: 'Hello page' }).waitFor();
    await layer.getByRole('button', { name: 'Reload the page' }).waitFor();
    if (!(await fillsBody(layer, layer.locator('iframe[src*="/sandbox/"]')))) throw new Error('The page does not fill the preview');
    await a11y('page in the preview');
    await shot('html-page');
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });

    // A CSV table takes the body's width
    await main.getByText('trip.csv', { exact: true }).click();
    const table = layer.getByRole('table');
    await table.getByRole('cell', { name: 'Kyoto' }).waitFor();
    if (!(await table.evaluate((t) => t.getBoundingClientRect().width >= (t.closest('[role="dialog"]')?.getBoundingClientRect().width ?? Infinity) - 40)))
      throw new Error('The table does not take the width of the preview');
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });

    // A PDF: Pages / Text in the same strip, at the same place
    await page.getByRole('button', { name: /^Other files/ }).click();
    await main.getByText('guide.pdf').click();
    await layer.getByRole('img', { name: 'Page 1' }).waitFor();
    await layer.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    const pdfAt = found(await switcher.boundingBox(), "PDF switch's box");
    if (Math.abs(pdfAt.x - stripAt.x) > 1 || Math.abs(pdfAt.y - stripAt.y) > 1) throw new Error('The PDF switch is not where a text file has its');
    await page.waitForTimeout(500);
    await a11y('pdf in the preview');
    await shot('pdf');
    await switcher.getByRole('tab', { name: 'Text' }).click();
    await layer.getByText(/Hello from a PDF/).waitFor();
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });

    // A model's mv of the file open with a change not saved: the preview follows it to its new name, the change kept.
    // The model's call is held until the file is open and changed: in Chromium, where routes see what goes through
    // the service worker
    await page.getByRole('tab', { name: 'Chats' }).click();
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/drafts/plan.md', content: '# Plan\n' })}`);
    await settled(page);
    const mv = `#call bash ${JSON.stringify({ command: 'mv /user/drafts/plan.md /user/drafts/trip.md' })}`;
    if (page.context().browser()?.browserType().name() === 'chromium') {
      let letGo!: () => void;
      const held = new Promise<void>((r) => (letGo = r));
      await page.context().route('**/chat/completions', async (route) => {
        if (route.request().postData()?.includes('trip.md')) await held;
        await route.continue();
      });
      await send(page, mv);
      await openFilesTab(page);
      await page.getByText('drafts', { exact: true }).first().click();
      await main.getByText('plan.md', { exact: true }).click();
      await switcher.getByRole('tab', { name: 'Code' }).click();
      await code.click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type('Moved with me');
      await save.waitFor();
      letGo();
      await layer.getByText('trip.md', { exact: true }).waitFor();
      await code.getByText('Moved with me').waitFor();
      await save.waitFor();
      await page.context().unroute('**/chat/completions');
      await page.keyboard.press('ControlOrMeta+s');
      await save.waitFor({ state: 'detached' });
      await page.keyboard.press('Escape');
      await layer.waitFor({ state: 'detached' });
      await page.getByRole('tab', { name: 'Chats' }).click();
    } else await send(page, mv);
    await settled(page);

    // Its rm waits on the approval card, which the preview covers: leaving the preview asks first
    await send(page, `#call bash ${JSON.stringify({ command: 'rm /user/drafts/trip.md' })}`);
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    await approval.waitFor();
    await openFilesTab(page);
    await page.getByText('drafts', { exact: true }).first().click();
    // Its address is the folder's once it shows (a frame later where it moves in)
    const folderAt = await until("the folder's address", () => page.url().endsWith('#/files/drafts/') && page.url());
    await main.getByText('trip.md', { exact: true }).click();
    await switcher.getByRole('tab', { name: 'Code' }).click();
    await code.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('Not saved yet');
    await save.waitFor();
    const tripAt = page.url();
    await back(page);
    await page.getByRole('alertdialog').filter({ hasText: 'Discard changes?' }).waitFor();
    await shot('back-with-unsaved-change');
    await answerDiscard(page, false);
    await until("the address to be the file's again", () => page.url() === tripAt);
    await code.getByText('Not saved yet').waitFor();
    await back(page);
    await answerDiscard(page, true);
    await layer.waitFor({ state: 'detached' });
    // The history follows the preview a moment after it goes
    await until('Back with the change discarded to go to the folder', () => page.url() === folderAt);
    await page.getByRole('tab', { name: 'Chats' }).click();
    await approval.getByText('/user/drafts/trip.md').first().waitFor();
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await settled(page);
    await openFilesTab(page);
    await main.getByText('trip.md', { exact: true }).waitFor({ state: 'detached' });
  }
};
