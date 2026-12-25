// Flows of the conversation: answers, models, temporary chats, usage, errors, the sidebar, versions, thinking, built-in search
import type { Page } from 'playwright';
import { addFirstProvider, addVenice, answer, answerEnds, ask, changed, composer, type Flow, modelButton, openSettings, pickFiles, pickModel, previewLayer, send, sentMessages, settled, stored, until } from './helpers.ts';

declare global {
  interface Window {
    /** The lengths the streamed answer was drawn at (chat) */
    replyLengths?: Set<number>;
    /** Whether the conversation open before the Files tab showed on the way to another (switching) */
    leftShown?: boolean;
  }
}

export const chat: Flow = {
  name: 'chat',
  label: 'first run → Venice key in the vault → a streamed answer → still there after a reload',
  async run({ page, url, a11y }) {
    await page.goto(url);
    await page.getByRole('button', { name: /Venice\.ai/ }).waitFor();
    await a11y('first run');
    await addVenice(page, a11y);
    // At the mock's usual pace (#slow), which npm run e2e otherwise cuts short
    const message = 'Hello from the e2e test #slow';
    // Streamed: the answer is seen growing before it is complete. Its lengths are taken in the page as it is drawn:
    // asked for from here, each one takes a round trip, and on a busy runner a few of them outlast the whole answer
    await page.evaluate(() => {
      const lengths = new Set<number>();
      window.replyLengths = lengths;
      new MutationObserver(() => {
        const reply = [...document.querySelectorAll('[data-message-id]')].find((m) => m.textContent.includes('モック応答'));
        if (reply) lengths.add(reply.textContent.length);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await send(page, message);
    await answer(page, message).waitFor();
    const lengths = await page.evaluate(() => {
      if (!window.replyLengths) throw new Error('The page was loaded again: the answer\'s lengths are not watched');
      return window.replyLengths.size;
    });
    if (lengths < 3) throw new Error(`The answer did not stream (seen at ${lengths} lengths)`);
    await settled(page);
    await a11y('chat with an answer');
    await page.reload();
    await answer(page, message).waitFor();
  }
};

/**
 * The reply suggestions under the last answer have arrived: until then the list may still grow under the pointer
 * and scroll, moving what a click aims at
 */
const suggested = (page: Page) => page.locator('[data-message-id]').last().getByRole('group', { name: 'Reply suggestions' }).getByRole('button').first().waitFor();

export const temporary: Flow = {
  name: 'temporary',
  label: 'a temporary chat is answered, written nowhere (conversations, usage records), listed until the tab is reloaded, and gone after → a file uploaded in one goes with it when it is deleted',
  async run({ page, url, shot }) {
    await page.goto(url);
    await addVenice(page);
    await page.getByRole('button', { name: 'Temporary chat', exact: true }).click();
    await page.getByRole('button', { name: 'Temporary chat: on' }).waitFor();
    await shot('temporary new chat');
    const message = 'A message not to keep';
    await ask(page, message);
    await shot('temporary chat answered');
    const plain = await stored(page, message);
    if (plain) throw new Error(`The temporary chat is stored (${plain})`);
    await openSettings(page, 'Usage');
    await page.getByText('No records for this period').waitFor();
    await page.keyboard.press('Escape');
    // Listed, to go back to, while the tab lives
    await page.getByRole('button', { name: 'New chat' }).click();
    await page.getByRole('navigation').getByRole('button', { name: message }).click();
    await answer(page, message).waitFor();
    // A file uploaded in a temporary chat is in the Files tab while the chat is, and goes with it
    await page.getByRole('button', { name: 'New chat' }).click();
    await page.getByRole('button', { name: 'Temporary chat', exact: true }).click();
    await page.getByRole('button', { name: 'Temporary chat: on' }).waitFor();
    await askWithFile(page, 'Read my scratch notes', 'scratch.md');
    await filesTabShows(page, 'scratch.md');
    await deleteChat(page, 'Read my scratch notes');
    await filesTabShows(page, null);
    await page.reload();
    await page.getByText('No conversations yet').waitFor();
    await shot('after a reload');
  }
};

export const usage: Flow = {
  name: 'usage',
  label: 'a few answers → the model picker: search → bookmark → pick → the choice and the bookmark are still there after a reload, and the next answer comes from it → the cost in the context meter opens Usage → its totals, and its split by model and by use',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await shot('new chat');
    // Each answer, and the reply suggestions made after it: two requests
    const answered = async (message: string) => {
      await ask(page, message);
      await suggested(page);
    };
    await answered('First question');
    await answered('Second question');
    await modelButton(page).click();
    const picker = page.getByRole('dialog', { name: 'Choose a model' });
    await picker.getByRole('button', { name: /^Mock Private Reasoner/ }).waitFor();
    await shot('picker');
    await picker.getByRole('textbox', { name: 'Search models' }).fill('reason');
    await until('the search to leave one model', async () => (await picker.getByRole('button', { name: /^Mock / }).count()) === 1);
    await picker.getByRole('button', { name: 'Bookmark Mock Private Reasoner' }).click();
    // Listed under Bookmarks too
    await until('the bookmark to be listed', async () => (await picker.getByRole('button', { name: 'Remove bookmark for Mock Private Reasoner' }).count()) === 2);
    await shot('search and bookmark');
    await a11y('model picker');
    await picker.getByRole('button', { name: /^Mock Private Reasoner/ }).first().click();
    await picker.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Choose a model: Mock Private Reasoner' }).waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Choose a model: Mock Private Reasoner' }).waitFor();
    await modelButton(page).click();
    // The bookmark is listed on its own at the top, with the search cleared
    await picker.getByRole('button', { name: /^Bookmarks/ }).waitFor();
    await shot('bookmarks after a reload');
    await page.keyboard.press('Escape');
    await answered('Third question');
    await page.locator('[data-message-id]').getByText('mock-private-reasoner', { exact: true }).waitFor();
    await shot('answer from the picked model');
    await page.getByRole('button', { name: /^Context usage/ }).click();
    const context = page.getByRole('dialog', { name: 'Context usage' });
    await context.getByText('Estimated cost of this conversation').waitFor();
    await context.getByRole('button', { name: 'Usage' }).click();
    const usageTab = page.getByRole('tabpanel');
    await usageTab.getByText('Cost in this period').waitFor();
    const requests = await usageTab.getByRole('term').filter({ hasText: 'Requests' }).locator('xpath=following-sibling::dd[1]').innerText();
    if (requests !== '6') throw new Error(`Usage shows ${requests} requests, not 6`);
    await shot('usage');
    await a11y('usage');
    const split = usageTab.getByRole('tablist', { name: 'Split by' });
    await split.getByRole('tab', { name: 'Model' }).click();
    await usageTab.getByRole('list', { name: 'Model' }).getByText('Mock Private Reasoner').waitFor();
    await shot('split by model');
    await split.getByRole('tab', { name: 'Use' }).click();
    await usageTab.getByRole('list', { name: 'Use' }).getByText('Reply suggestions').waitFor();
    await shot('split by use');
  }
};

/** Sends a message the mock answers with a failure, and waits until the failure shows */
async function fails(page: Page, message: string) {
  await send(page, message);
  await settled(page);
  await page.locator('[data-message-id]').last().getByRole('alert').waitFor();
}

export const errors: Flow = {
  name: 'errors',
  label: 'a refused key → its button opens Connections and keys; a conversation too long for the model → its button opens the compaction panel → compacted → regenerated, now answered',
  // The browser reports the mock's failures
  expected: ['status of 401 (Unauthorized)', 'status of 400 (Bad Request)'],
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await fails(page, 'Hello #err:auth');
    await shot('key refused');
    await a11y('error');
    await page.getByRole('button', { name: 'Open connections and keys' }).click();
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('tab', { name: 'Connections and keys', selected: true }).waitFor();
    await shot('connections and keys');
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'New chat' }).click();
    for (const n of ['one', 'two', 'three', 'four']) await ask(page, `Message ${n}`);
    await fails(page, 'Message five #err:context');
    await shot('too long');
    await page.getByRole('button', { name: 'Compact conversation' }).click();
    const panel = page.getByRole('dialog', { name: 'Context usage' });
    await panel.getByText(/^Keeps the latest/).waitFor();
    await shot('compaction panel');
    await a11y('compaction panel');
    await panel.getByRole('button', { name: 'Compact now' }).click();
    const failed = page.locator('[data-message-id]').last();
    // The summary goes above the question that failed, so sending it again carries the summary
    await page.getByRole('button', { name: /^Summarized the older messages/ }).waitFor();
    await page.keyboard.press('Escape');
    await shot('compacted');
    // The failed answer now offers to send it again in place of compacting
    await failed.getByRole('button', { name: 'Compact conversation' }).waitFor({ state: 'detached' });
    await failed.getByRole('button', { name: 'Regenerate', exact: true }).first().click();
    await answer(page, 'Message five #err:context').waitFor();
    await settled(page);
    await shot('regenerated');
  }
};

export const sidebar: Flow = {
  name: 'sidebar',
  label: 'three conversations → search finds one → rename it in place → delete another, asked first, with the file uploaded in it',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    for (const message of ['Plans for the weekend', 'Recipe ideas', 'Travel checklist']) {
      await page.getByRole('button', { name: 'New chat' }).click();
      if (message === 'Travel checklist') await askWithFile(page, message, 'packing.md');
      else await ask(page, message);
    }
    const list = page.getByRole('navigation');
    await shot('three conversations');
    await page.getByRole('textbox', { name: 'Search chats' }).fill('Recipe');
    await until('the search to leave one conversation', async () => (await list.getByRole('button', { name: /^Recipe ideas/ }).count()) === 1 && (await list.getByRole('button', { name: /Travel/ }).count()) === 0);
    await shot('search');
    await a11y('sidebar search');
    await page.getByRole('textbox', { name: 'Search chats' }).fill('');
    const row = list.getByRole('button', { name: 'Recipe ideas', exact: true });
    // A row's own buttons show while it is hovered
    const rowOf = (title: string) => list.locator('div').filter({ has: page.getByRole('button', { name: title, exact: true }) }).last();
    await row.hover();
    await rowOf('Recipe ideas').getByRole('button', { name: 'Rename' }).click();
    const name = page.getByRole('textbox', { name: 'Chat name' });
    await name.fill('Dinner recipes');
    // Not at a phone's width, where the sidebar closes, and the name with it
    await shot('rename', { phone: false });
    await name.press('Enter');
    await list.getByRole('button', { name: 'Dinner recipes', exact: true }).waitFor();
    const travel = list.getByRole('button', { name: 'Travel checklist', exact: true });
    await travel.hover();
    await rowOf('Travel checklist').getByRole('button', { name: 'Delete' }).click();
    const confirm = page.getByRole('alertdialog');
    await confirm.getByText('This deletes "Travel checklist".').waitFor();
    // The file uploaded in it is its own, and can go with it
    await confirm.getByRole('checkbox', { name: 'Also delete its images and files (1)' }).check();
    await shot('delete asked');
    await a11y('delete conversation');
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await travel.waitFor({ state: 'detached' });
    await filesTabShows(page, null);
    await page.reload();
    await list.getByRole('button', { name: 'Dinner recipes', exact: true }).waitFor();
    if (await list.getByRole('button', { name: 'Travel checklist' }).count()) throw new Error('The deleted conversation is back after a reload');
    await shot('after a reload');
  }
};

/**
 * Uploads a small text file from the device to the input box, sends it with a message, and waits until the answer is
 * complete and saved (the mock's echo of the message starts with the file, so the answer is the last message)
 */
async function askWithFile(page: Page, message: string, name: string) {
  await pickFiles(page, async () => {
    await page.getByRole('button', { name: 'Attach', exact: true }).click();
    await page.getByRole('menuitem', { name: 'From this device…' }).click();
  }, { name, mimeType: 'text/markdown', buffer: Buffer.from(`# ${name}\n`) });
  await page.getByRole('button', { name: `Remove ${name}` }).locator('xpath=..').getByText(/\d B$/).waitFor();
  await send(page, message);
  await page.locator('[data-message-id]').last().filter({ hasText: 'モック応答' }).getByText('temperature').waitFor();
  await settled(page);
}

/** Waits until the Files tab lists the file, or (none) lists no file at all; then back to the chats */
async function filesTabShows(page: Page, name: string | null) {
  await page.getByRole('tab', { name: 'Files' }).click();
  await page.getByRole('main').getByText(name ?? 'No files yet.', { exact: true }).first().waitFor();
  await page.getByRole('tab', { name: 'Chats' }).click();
  await changed(page);
}

/** Deletes a conversation from the sidebar, as asked */
async function deleteChat(page: Page, title: string) {
  const list = page.getByRole('navigation');
  await list.getByRole('button', { name: title, exact: true }).hover();
  await list.locator('div').filter({ has: page.getByRole('button', { name: title, exact: true }) }).last().getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await list.getByRole('button', { name: title, exact: true }).waitFor({ state: 'detached' });
}

export const leftRunning: Flow = {
  name: 'left-running',
  label: 'a conversation left as its answer is written, and again as it is compacted → another one answers meanwhile, and shows nothing of it → back in the first, the whole answer and the summary are there',
  async run({ page, url, mock, shot }) {
    const chats = page.getByRole('navigation');
    await page.goto(url);
    await addVenice(page);
    for (const n of ['one', 'two', 'three', 'four #slow']) await ask(page, `Message ${n}`);
    await send(page, 'Message five #until');
    await page.getByRole('button', { name: 'New chat' }).click();
    await ask(page, 'Another one');
    await answerEnds(mock, 'Message five #until');
    await chats.getByRole('button', { name: 'Message one', exact: true }).click();
    await answer(page, 'Message five #until').waitFor();
    await settled(page);
    // The summary comes at the usual pace: the message it stops at says #slow, and the ask names it
    await page.getByRole('button', { name: 'Compact conversation' }).or(page.getByRole('button', { name: /^Context usage/ })).first().click();
    await page.getByRole('dialog', { name: 'Context usage' }).getByRole('button', { name: 'Compact now' }).click();
    await page.keyboard.press('Escape');
    await chats.getByRole('button', { name: 'Another one', exact: true }).click();
    await answer(page, 'Another one').waitFor();
    await ask(page, 'And one more');
    if (await page.getByText(/^Summarized the older/).count()) throw new Error('The other conversation shows the summary');
    await chats.getByRole('button', { name: 'Message one', exact: true }).click();
    await page.getByRole('button', { name: /^Summarized the older messages/ }).waitFor();
    await answer(page, 'Message five #until').waitFor();
    await shot('compacted while away');
  }
};

/** The messages of the conversation that still wait: only those can go back to the input box */
const waiting = (page: Page) => page.locator('[data-message-id]').filter({ has: page.getByRole('button', { name: /^Back to the input box/ }) });

/** Types a message and sends it while an answer is being written */
async function sendMeanwhile(page: Page, text: string) {
  await composer(page).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await waiting(page).filter({ hasText: text }).waitFor();
}

export const sentMeanwhile: Flow = {
  name: 'sent-meanwhile',
  label:
    'a message sent while a tool call waits for approval shows below the call, and not as its answer → the call run, the answer is closed there and the message goes to the model as the user\'s own, after the result, the same element on screen → two sent while an answer is written, one with a file: one taken back, changed and sent again, both go when the answer ends → "Stop and send" sends one at once → Stop leaves one unsent, also after a reload, until Send is pressed',
  async run({ page, url, mock, a11y, focus, shot }) {
    await page.goto(url);
    await addVenice(page);
    const box = page.locator('[data-composer-box]');
    const bubbles = page.locator('[data-message-id]');
    const nextRequest = () => page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/chat/completions') && !JSON.stringify(sentMessages(r)).includes('likely to send next'));

    // At an approval: the message does not answer it
    await send(page, `#call bash ${JSON.stringify({ command: "node -e \"console.log('from ' + 'the shell')\"" })}`);
    await page.getByRole('button', { name: 'Run', exact: true }).waitFor();
    await sendMeanwhile(page, 'Only the top folder, please');
    await waiting(page).getByText('Sends after you answer the request above').waitFor();
    if ((await bubbles.count()) !== 3) throw new Error('The message does not show in the conversation at once');
    const runButton = await page.getByRole('button', { name: 'Run', exact: true }).boundingBox();
    const inputBox = await box.boundingBox();
    if (!runButton || !inputBox || runButton.y + runButton.height > inputBox.y) throw new Error('The message pushed the approval away');
    const standing = await bubbles.last().elementHandle();
    await a11y('a message waiting for an approval');
    await focus('a message waiting for an approval');
    await shot('waiting for an approval');
    const asked = nextRequest();
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    const sent = sentMessages(await asked);
    const roles = sent.map((m) => String(m.role)).slice(-4).join(' ');
    if (roles !== 'assistant tool assistant user') throw new Error(`The request ends with ${roles}`);
    const [, result, note, mine] = sent.slice(-4).map((m) => JSON.stringify(m.content));
    if (!result?.includes('from the shell') || result.includes('top folder')) throw new Error(`The call's result: ${result}`);
    if (!note?.includes('This answer stopped here, unfinished')) throw new Error(`The closed answer ends with ${note}`);
    if (!mine?.includes('Only the top folder, please')) throw new Error(`The user's message: ${mine}`);
    await answer(page, 'Only the top folder, please').waitFor();
    await settled(page);
    if (await waiting(page).count()) throw new Error('The message still waits after it was sent');
    if (!(await standing?.evaluate((e) => e.isConnected))) throw new Error('The message was drawn anew as it was taken in');
    await shot('sent at the pause');

    // An answer with no calls: they go when it ends
    await send(page, 'Tell me about the shore 長文 #until');
    await sendMeanwhile(page, 'Second thought');
    await box.locator('input[type="file"]').setInputFiles({ name: 'shore.md', mimeType: 'text/markdown', buffer: Buffer.from('# Shore\n\nTwo hours of walking.\n') });
    await page.getByRole('button', { name: 'Remove shore.md' }).waitFor();
    await sendMeanwhile(page, 'And read this');
    await waiting(page).getByText('shore.md').waitFor();
    await waiting(page).getByText('Sends when the answer pauses').first().waitFor();
    await composer(page).fill('Something else');
    await a11y('two messages waiting');
    await shot('two messages waiting');
    await composer(page).fill('');
    await page.getByRole('button', { name: 'Back to the input box: Second thought' }).click();
    await until('the message to be back in the input box', async () => (await composer(page).inputValue()) === 'Second thought');
    await composer(page).fill('Third thought');
    await composer(page).press('Enter');
    await waiting(page).filter({ hasText: 'Third thought' }).waitFor();
    if ((await waiting(page).count()) !== 2) throw new Error('Not two messages wait');
    const next = nextRequest();
    await answerEnds(mock, 'Tell me about the shore 長文 #until');
    const both = await next;
    const last = sentMessages(both).slice(-3);
    if (last.map((m) => String(m.role)).join(' ') !== 'assistant user user' || !JSON.stringify(last[1]).includes('And read this') || !JSON.stringify(last[1]).includes('Two hours of walking') || !JSON.stringify(last[2]).includes('Third thought'))
      throw new Error(`The request ends with ${JSON.stringify(last)}`);
    await answer(page, 'Third thought').waitFor();
    await settled(page);

    // Now, not when it ends
    await send(page, 'One more list 長文 #until');
    await sendMeanwhile(page, 'No, a short one');
    await waiting(page).getByRole('button', { name: 'Stop and send' }).click();
    await answer(page, 'No, a short one').waitFor();
    await settled(page);
    await page.getByText('(Stopped)').waitFor();

    // Stopped: it stays, and outlives the page
    await send(page, 'The last list 長文 #until');
    await sendMeanwhile(page, 'Keep this for me');
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await waiting(page).getByText('Not sent yet').waitFor();
    await settled(page);
    await a11y('a message not sent');
    await shot('not sent after Stop');
    await page.reload();
    await waiting(page).filter({ hasText: 'Keep this for me' }).getByText('Not sent yet').waitFor();
    if (await answer(page, 'Keep this for me').count()) throw new Error('The message was sent by itself');
    await waiting(page).getByRole('button', { name: 'Send', exact: true }).click();
    await answer(page, 'Keep this for me').waitFor();
    await settled(page);
    if (await waiting(page).count()) throw new Error('The message still waits after it was sent');
  }
};

/** Messages of the long conversation the switching flow puts in the database */
const LONG = 2000;

export const switching: Flow = {
  name: 'switching',
  label: `a conversation of ${LONG.toLocaleString('en')} messages, stored → it opens at its last message, older ones show scrolling up → another chosen while it is read shows only its own → back from the Files tab it shows again → from the Files tab another never shows the one before → a message sent right after opening goes with the whole history`,
  async run({ page, url, shot }) {
    await page.goto(url);
    await addVenice(page);
    await ask(page, 'A short one');
    // How many messages the mock is sent in a conversation of one question (the instructions with it)
    const count = (await page.locator('[data-message-id]').last().getByText(/履歴の件数: \d+/).textContent())?.match(/\d+/)?.[0];
    if (!count) throw new Error('The answer gives no 履歴の件数');
    const alone = Number(count) - 1;
    // The long conversation, written in the database as the app writes one, beside the short one
    await page.evaluate(async (n) => {
      const db = await new Promise<IDBDatabase>((ok, fail) => {
        const r = indexedDB.open('nobackend-llm-client');
        r.onsuccess = () => ok(r.result);
        r.onerror = () => fail(r.error);
      });
      const read = (store: string) =>
        new Promise<unknown[]>((ok) => {
          const r = db.transaction(store).objectStore(store).getAll();
          r.onsuccess = () => ok(r.result);
        });
      const [short] = await read('conversations');
      if (typeof short !== 'object' || short === null || !('updatedAt' in short) || typeof short.updatedAt !== 'number') throw new Error('No conversation with an updatedAt is stored');
      const at = short.updatedAt - n - 10;
      const tx = db.transaction(['conversations', 'messages'], 'readwrite');
      tx.objectStore('conversations').put({ ...short, id: 'long', title: 'Long conversation', createdAt: at, updatedAt: at, currentLeafId: `long-${n - 1}`, workDirId: undefined });
      for (let i = 0; i < n; i++) {
        tx.objectStore('messages').put({ id: `long-${i}`, conversationId: 'long', parentId: i ? `long-${i - 1}` : null, role: i % 2 ? 'assistant' : 'user', parts: [{ type: 'text', text: `Message ${i} of the long one` }], createdAt: at + i, status: 'done' });
      }
      await new Promise((ok) => (tx.oncomplete = ok));
      db.close();
    }, LONG);
    await page.reload();
    const list = page.getByRole('navigation');
    const row = (title: string) => list.getByRole('button', { name: title, exact: true });
    const message = (i: number) => page.locator(`[data-message-id="long-${i}"]`);
    await row('Long conversation').click();
    await message(LONG - 1).waitFor();
    await page.getByRole('heading', { name: 'Long conversation' }).waitFor();
    // The copy of the conversation it took the place of gone
    await changed(page);
    // Scrolled up, page by page, past the messages read first
    await until('older messages to show while scrolling up', async () => {
      await page.locator('.chat-scroll').evaluate((el) => (el.scrollTop = 0));
      return (await message(LONG - 40).count()) > 0;
    });
    await shot('long conversation scrolled up', { phone: false });
    // Chosen one after the other: only the last one shows, nothing of the long one
    await row('Long conversation').waitFor();
    await row('A short one').click();
    await page.locator('[data-message-id]').filter({ hasText: 'A short one' }).first().waitFor();
    await row('Long conversation').click();
    await row('A short one').click();
    await page.getByRole('heading', { name: 'A short one' }).waitFor();
    await page.locator('[data-message-id]').filter({ hasText: 'A short one' }).first().waitFor();
    await page.waitForTimeout(500);
    if (await page.locator('[data-message-id^="long-"]').count()) throw new Error('Messages of the conversation left behind show in the one chosen after it');
    const short = new URL(page.url()).hash;
    if (!short) throw new Error('The address names no conversation');
    // To the Files tab and back: the same conversation shows again
    await row('Long conversation').click();
    await message(LONG - 1).waitFor();
    await page.getByRole('tab', { name: 'Files' }).click();
    await page.getByRole('main').getByText('No files yet.', { exact: true }).waitFor();
    await page.getByRole('tab', { name: 'Chats' }).click();
    await message(LONG - 1).waitFor();
    // From the Files tab to another conversation, as a link there opens one: what was open before never shows on the way
    await page.getByRole('tab', { name: 'Files' }).click();
    await page.getByRole('main').getByText('No files yet.', { exact: true }).waitFor();
    await page.evaluate(() => {
      window.leftShown = false;
      new MutationObserver(() => (window.leftShown ||= !!document.querySelector('[data-message-id^="long-"]'))).observe(document.body, { subtree: true, childList: true });
    });
    await page.evaluate((hash) => (location.hash = hash), short);
    await page.getByRole('heading', { name: 'A short one' }).waitFor();
    await page.locator('[data-message-id]').filter({ hasText: 'A short one' }).first().waitFor();
    if (await page.evaluate(() => window.leftShown)) throw new Error('The conversation open before the Files tab showed on the way to another');
    // Sent at once after opening: the question goes with every message before it
    await row('Long conversation').click();
    await ask(page, 'After the long history');
    const sent = await page.locator('[data-message-id]').last().getByText(/履歴の件数: \d+/).textContent();
    if (sent !== `履歴の件数: ${alone + LONG + 1}`) throw new Error(`The question went with ${sent}, not with the ${LONG} messages before it`);
    await shot('answered after the long history');
  }
};

export const drafts: Flow = {
  name: 'drafts',
  label:
    "text typed and a file attached in one conversation → another opened shows its own input box, empty → back, the text and the file are there → from the Files tab, Attach in a file's preview asks where: a new chat, then the conversations, searched as the sidebar does → Esc changes nothing and the focus is back on Attach → a conversation chosen opens with the file attached and its own text",
  async run({ page, url, a11y, focus, shot }) {
    await page.goto(url);
    await addVenice(page);
    await ask(page, 'First conversation');
    await page.getByRole('button', { name: 'New chat' }).click();
    await ask(page, 'Second conversation');
    const list = page.getByRole('navigation');
    const row = (title: string) => list.getByRole('button', { name: title, exact: true });
    const chip = (name: string) => page.getByRole('button', { name: `Remove ${name}` });
    const box = composer(page);
    // Typed and attached in the first
    await row('First conversation').click();
    await page.getByRole('heading', { name: 'First conversation' }).waitFor();
    await box.fill('Half-written for the first');
    await pickFiles(page, async () => {
      await page.getByRole('button', { name: 'Attach', exact: true }).click();
      await page.getByRole('menuitem', { name: 'From this device…' }).click();
    }, { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# notes\n') });
    await chip('notes.md').locator('xpath=..').getByText(/\d B$/).waitFor();
    // The second has its own, empty, as soon as it is chosen
    await row('Second conversation').click();
    await page.getByRole('heading', { name: 'Second conversation' }).waitFor();
    if ((await box.inputValue()) !== '') throw new Error(`The second conversation's input box shows "${await box.inputValue()}"`);
    if (await chip('notes.md').count()) throw new Error("The first conversation's attachment shows in the second");
    await box.fill('Own text of the second');
    // Back in the first: its text and its file
    await row('First conversation').click();
    await page.getByRole('heading', { name: 'First conversation' }).waitFor();
    if ((await box.inputValue()) !== 'Half-written for the first') throw new Error(`The first conversation's input box shows "${await box.inputValue()}"`);
    await chip('notes.md').waitFor();
    // From the Files tab, the file's preview asks where to attach it
    await page.getByRole('tab', { name: 'Files' }).click();
    await page.getByRole('main').getByText('notes.md', { exact: true }).click();
    const layer = previewLayer(page);
    const attach = layer.getByRole('button', { name: 'Attach', exact: true });
    await attach.click();
    const chooser = page.getByRole('dialog', { name: 'Attach to' });
    const choice = (name: string) => chooser.getByRole('button', { name: new RegExp(`^${name}`) });
    await choice('Second conversation').waitFor();
    const names = await chooser.getByRole('listitem').allInnerTexts();
    const [fresh, second, first] = names;
    if (!fresh?.startsWith('New chat') || !second?.startsWith('Second conversation') || !first?.startsWith('First conversation'))
      throw new Error(`The chooser lists ${names.join(' | ')}, not a new chat and then the conversations, the most recent first`);
    await shot('attach-chooser');
    await a11y('attach chooser');
    await focus('attach chooser');
    // Searched as the sidebar searches: a new chat stays
    await chooser.getByRole('textbox', { name: 'Search chats' }).fill('second');
    await until('the search to leave the second conversation', async () => (await choice('First conversation').count()) === 0 && (await choice('Second conversation').count()) === 1);
    await choice('New chat').waitFor();
    // Esc: nothing changes, and the focus is back on Attach in the preview
    await page.keyboard.press('Escape');
    await chooser.waitFor({ state: 'detached' });
    await layer.waitFor();
    await until('the focus to be back on Attach', () => attach.evaluate((el) => el === document.activeElement));
    // Chosen: the preview closes, and the conversation opens with the file and its own text
    await attach.click();
    await choice('Second conversation').click();
    await layer.waitFor({ state: 'detached' });
    await page.getByRole('heading', { name: 'Second conversation' }).waitFor();
    await chip('notes.md').locator('xpath=..').getByText(/\d B$/).waitFor();
    if ((await box.inputValue()) !== 'Own text of the second') throw new Error(`The second conversation's input box shows "${await box.inputValue()}"`);
    // The first keeps its own
    await row('First conversation').click();
    await page.getByRole('heading', { name: 'First conversation' }).waitFor();
    if ((await box.inputValue()) !== 'Half-written for the first') throw new Error(`The first conversation's input box shows "${await box.inputValue()}"`);
    await chip('notes.md').waitFor();
  }
};

export const branches: Flow = {
  name: 'branches',
  label: 'regenerate an answer and edit a message → each makes a version → switch between versions, back to the answer last seen under one, also after a reload',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await ask(page, 'Tell me a story');
    await suggested(page);
    const reply = page.locator('[data-message-id]').filter({ hasText: 'モック応答' }).last();
    await reply.getByRole('button', { name: 'Regenerate', exact: true }).click();
    await settled(page);
    await reply.getByText('2/2').waitFor();
    await suggested(page);
    await shot('regenerated');
    await reply.getByRole('button', { name: 'Previous version' }).click();
    await reply.getByText('1/2').waitFor();
    // By its id: while edited, its text is in a text box
    const id = await page.locator('[data-message-id]').filter({ hasText: 'Tell me a story' }).first().getAttribute('data-message-id');
    const mine = page.locator(`[data-message-id="${id}"]`);
    await mine.hover();
    await mine.getByRole('button', { name: 'Edit' }).click();
    const edit = mine.getByRole('textbox');
    await edit.fill('Tell me a short story');
    await shot('editing');
    await a11y('editing a message');
    await mine.getByRole('button', { name: 'Send' }).click();
    await answer(page, 'Tell me a short story').waitFor();
    await settled(page);
    await suggested(page);
    const edited = page.locator('[data-message-id]').filter({ hasText: 'Tell me a short story' }).first();
    await edited.getByText('2/2').waitFor();
    await shot('edited');
    await edited.getByRole('button', { name: 'Previous version' }).click();
    await mine.getByText('1/2').waitFor();
    // With the answer last seen under that version (the first), not its newest
    await reply.getByText('1/2').waitFor();
    // Reloaded once the version shown is saved
    const leaf = await reply.getAttribute('data-message-id');
    await until('the version shown to be saved', () => stored(page, `"currentLeafId":"${leaf}"`));
    await page.reload();
    // The versions last shown are the ones shown again
    await mine.getByText('1/2').waitFor();
    await reply.getByText('1/2').waitFor();
    await shot('after a reload');
  }
};

export const thinking: Flow = {
  name: 'thinking',
  label:
    'an Anthropic model that thinks by default is asked for a summary of its thinking: the answer shows it with its length and opens to its text → thinking that comes back with no text shows that the model thought, with no count and nothing to open → its thinking goes back unchanged with every later request: before the tool call it led to, in later turns, and to another model → one menu sets how much a model thinks: Off first, the model\'s default marked; Off on a model that thinks by default sends thinking turned off, a level on one that thinks only when asked turns it on',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addFirstProvider(page, /^Anthropic/, 'mock-ant');
    await pickModel(page, 'Claude Mock 5');
    const reply = (message: string) => page.locator('[data-message-id]').filter({ hasText: 'Anthropic モックの応答' }).filter({ hasText: message });
    // The request asks for the summary (display "summarized"): the mock gives one only then
    await send(page, 'Think it over');
    await reply('Think it over').waitFor();
    await settled(page);
    const summary = reply('Think it over').getByRole('button', { name: /^Reasoning [\d,]+ characters/ });
    await summary.click();
    await reply('Think it over').getByText('思考の要約').waitFor();
    // A model that leaves the text out whatever was asked
    await send(page, '思考を省略して答えて');
    await reply('思考を省略して').waitFor();
    await settled(page);
    await reply('思考を省略して').getByText('Reasoning (not returned)').waitFor();
    if (await reply('思考を省略して').getByRole('button', { name: /Reasoning/ }).count()) throw new Error('Thinking with no text can be opened');
    if (await reply('思考を省略して').getByText(/\b0 characters/).count()) throw new Error('Thinking with no text shows a count of 0');
    await a11y('answers with thinking');
    // The mock refuses a turn continued after a tool call without the thinking that led to it, and any thinking changed
    // on the way; it counts the blocks sent back: the two earlier answers' and the first step's
    await send(page, '道具を使って答えて');
    await page.locator('[data-message-id]').filter({ hasText: '道具の結果を受け取りました / 送り返された思考: 3' }).waitFor();
    await settled(page);
    // Another model gets them too (its API drops what it cannot read): the four of the three answers
    await modelButton(page).click();
    await page.getByRole('dialog', { name: 'Choose a model' }).getByRole('button', { name: /^Claude Mock(?! \d)/ }).click();
    await page.getByRole('button', { name: /^Choose a model: Claude Mock$/ }).waitFor();
    await send(page, '別のモデルで');
    await reply('別のモデルで').filter({ hasText: '送り返された思考: 4' }).waitFor();
    await settled(page);
    // A model with no levels has no menu
    const options = page.getByRole('button', { name: 'Tools & output' });
    const effort = page.getByRole('dialog', { name: 'Tools and output for this chat' }).getByRole('combobox', { name: 'Reasoning effort' });
    await options.click();
    if (await effort.count()) throw new Error('A model that cannot be told how much to think has the menu');
    await page.keyboard.press('Escape');
    // The menu, as the model list gives the levels: Off first, the default marked; Off sends thinking turned off
    const levels = () => effort.locator('option').allTextContents();
    await pickModel(page, 'Claude Mock 5');
    await options.click();
    const five = await levels();
    if (five.join() !== 'Off,Low,Medium,High (default),Extra high,Max') throw new Error(`Claude Mock 5's levels: ${five.join()}`);
    await effort.selectOption({ label: 'Off' });
    await shot('thinking off and levels', { phone: true });
    await a11y('the thinking menu');
    await page.keyboard.press('Escape');
    await send(page, 'オフで答えて');
    await reply('オフで答えて').filter({ hasText: 'thinking: disabled / effort: -' }).waitFor();
    await settled(page);
    if (await reply('オフで答えて').getByText(/^Reasoning/).count()) throw new Error('An answer with thinking turned off shows thinking');
    // A model that thinks only when asked: Off is its default; a level turns adaptive thinking on
    await pickModel(page, 'Claude Mock 4.6');
    await options.click();
    const four = await levels();
    if (four.join() !== 'Off (default),Low,Medium,High,Max') throw new Error(`Claude Mock 4.6's levels: ${four.join()}`);
    await effort.selectOption({ label: 'High' });
    await page.keyboard.press('Escape');
    await send(page, '高で答えて');
    await reply('高で答えて').filter({ hasText: 'thinking: adaptive / effort: high' }).waitFor();
    await settled(page);
  }
};

export const builtinSearch: Flow = {
  name: 'builtin-search',
  label:
    "Anthropic's own search on a model that filters the results in code (web_search_20260209): the search shows as a line with its query and its number of results, not the code run → the answer lists its sources → a turn paused inside the code run goes on in the container the code ran in",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addFirstProvider(page, /^Anthropic/, 'mock-ant');
    await pickModel(page, 'Claude Mock 5');
    const reply = (text: string) => page.locator('[data-message-id]').filter({ hasText: text });
    await send(page, '天気を検索して');
    const answer = reply('検索した結果、モックでは晴れの予報です（web_search_20260209）');
    await answer.waitFor();
    await settled(page);
    await answer.getByText('Web search', { exact: true }).waitFor();
    await answer.getByText('天気を検索して', { exact: true }).waitFor();
    await answer.getByText('3 results').waitFor();
    if (await answer.getByText(/code_execution/).count()) throw new Error('The code run that filters the results is shown');
    await answer.getByText('Sources').waitFor();
    const sources = answer.getByRole('link', { name: /モックの検索結果/ });
    await until('the three sources to be listed', async () => (await sources.count()) === 3);
    await a11y('built-in search');
    await shot('built-in search with sources');
    // The mock goes on only in the container the paused code ran in
    await send(page, '天気を検索して 一時停止');
    await reply('（一時停止のあと続けました）検索結果によると晴れです。').waitFor();
    await settled(page);
  }
};

export const instructions: Flow = {
  name: 'instructions',
  label: "Settings → Chat: instructions for every chat → a model's write of AGENTS.md in its working folder, and a command line that changes it, are asked with no Always allow → the next reply is sent the instructions, then the AGENTS.md, then the app's note → the chat's header and the context meter say the AGENTS.md is in effect",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    // Not the sidebar's Chats tab
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('tab', { name: 'Chat', exact: true }).click();
    await page.getByRole('textbox', { name: 'Instructions for every chat' }).fill('Answer briefly.');
    await a11y('instructions setting');
    await shot('instructions setting');
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    const call = (tool: string, args: object) => send(page, `#call ${tool} ${JSON.stringify(args)}`);
    await call('write_file', { path: '/user/guide/notes.md', content: '# Notes\n' });
    await settled(page);
    // A change to an AGENTS.md is asked every time, whatever the settings say
    await call('write_file', { path: 'AGENTS.md', content: 'Use tabs.\n' });
    await approval.getByText('/user/guide/AGENTS.md').first().waitFor();
    if (await approval.getByRole('button', { name: 'Always allow' }).count()) throw new Error('A write to AGENTS.md offers Always allow');
    await a11y('write AGENTS.md');
    await shot('write AGENTS.md');
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await approval.waitFor({ state: 'detached' });
    await settled(page);
    await call('bash', { command: 'echo "Use spaces." >> AGENTS.md' });
    await approval.getByText('/user/guide/AGENTS.md').first().waitFor();
    if (await approval.getByRole('button', { name: 'Always allow' }).count()) throw new Error('A command line changing AGENTS.md offers Always allow');
    await approval.getByRole('button', { name: 'Deny', exact: true }).click();
    await settled(page);
    await send(page, '指示の順番');
    await page.locator('[data-message-id]').last().getByText('指示の順番: instructions → AGENTS.md → its text → note').waitFor();
    await settled(page);
    await page.getByRole('button', { name: 'AGENTS.md is sent as instructions' }).waitFor();
    await page.getByRole('button', { name: /^Context usage/ }).click();
    await page.getByRole('dialog', { name: 'Context usage' }).getByText('Of which AGENTS.md').waitFor();
    await a11y('context with AGENTS.md');
    await shot('context with AGENTS.md');
  }
};

export const newChatEntries: Flow = {
  name: 'new-chat-entries',
  label:
    "a new chat's empty screen offers image mode, attaching and skills → each does what its control under the input box does → the skill chosen is sent with the message",
  async run({ page, url, a11y, focus, shot }) {
    await page.goto(url);
    await addVenice(page);
    const entry = (name: string) => page.getByRole('main').getByRole('button', { name, exact: true });
    await entry('Create an image').waitFor();
    await shot('new chat');
    await a11y('new chat');
    await focus('new chat');
    // Image mode, as the Image chip turns it on. The other ways in go with the chat's controls they open, and the
    // focus, with the entry pressed, goes on to the input box
    await entry('Create an image').click();
    await page.getByRole('button', { name: 'Image model: Mock Image Flux' }).waitFor();
    const prompt = page.getByPlaceholder('Describe the image');
    await until('the focus to move to the input box', () => prompt.evaluate((e) => e === document.activeElement));
    await entry('Attach a file').waitFor({ state: 'detached' });
    await shot('image mode from the new chat');
    await page.getByRole('button', { name: 'Image', exact: true }).click();
    // Attaching: the attach menu of the input box
    await pickFiles(page, async () => {
      await entry('Attach a file').click();
      await page.getByRole('menuitem', { name: 'From this device…' }).click();
    }, { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes\n') });
    await page.getByRole('button', { name: 'Remove notes.md' }).waitFor();
    // A skill: the skills menu of the input box
    await entry('Use a skill').click();
    await page.getByRole('menuitemcheckbox', { name: /skill-creator/ }).click();
    await page.getByRole('button', { name: 'Skills: 1' }).waitFor();
    await page.keyboard.press('Escape');
    await shot('a file and a skill from the new chat');
    await send(page, 'Notes from today');
    // The mock lists the skills sent with the message
    await page.locator('[data-message-id]').filter({ hasText: 'モック応答' }).getByText('指定スキル: skill-creator').waitFor();
    await settled(page);
  }
};
