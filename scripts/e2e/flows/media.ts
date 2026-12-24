// Flows of image and video mode
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import type { Page } from 'playwright';
import { fieldsOf, listOf, stringOf } from '../../../src/lib/parse.ts';
import { addVenice, answer, composer, type Flow, type FlowContext, openSettings, pickFiles, previewLayer, samplePng, send, settled, until } from './helpers.ts';

export const images: Flow = {
  name: 'images',
  label:
    "image mode with the mock image model: the model's own settings under Advanced, closed at first → changed, they show beside it and go with the request → the generated image shows, with them under it → it opens in the preview over the chat → its download carries its prompt and settings, the steps too, in a PNG text chunk → regenerating with the same seed sends them again → changed again, \"Use these settings\" on the answer, and in the preview with image mode off, puts the prompt, the seed and the settings back without sending → the download carries nothing once that is turned off in Settings → Images → a tag model: its badge in the picker, its quality tags edited and reset, tag suggestions off and on",
  async run({ page, url, a11y, shot }) {
    const sent: Record<string, unknown>[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/image/generate')) sent.push(fieldsOf(r.postDataJSON()));
    });
    await page.goto(url);
    await addVenice(page);
    await page.getByRole('button', { name: 'Image', exact: true }).click();
    await page.getByRole('button', { name: 'Image model: Mock Image Flux' }).waitFor();
    // The model's own settings, under Advanced
    await page.getByRole('button', { name: /^Image settings/ }).click();
    const options = page.getByRole('dialog', { name: 'Image settings' });
    const advanced = options.getByRole('button', { name: /^Advanced/ });
    await advanced.waitFor();
    if (await options.getByRole('slider', { name: /Steps/ }).count()) throw new Error('Advanced is open at first');
    await advanced.click();
    await options.getByRole('slider', { name: /Steps/ }).fill('20');
    await options.getByRole('tab', { name: 'High' }).click();
    await options.getByRole('tab', { name: 'Transparent' }).click();
    await options.getByRole('switch', { name: /Let the model refine the prompt internally/ }).click();
    const changed = '20 steps · Quality High · Background Transparent · Prompt as written';
    await advanced.getByText(changed).waitFor();
    await a11y('advanced image settings');
    await shot('advanced image settings');
    await page.keyboard.press('Escape');
    const prompt = 'A lighthouse at dawn';
    const box = page.getByPlaceholder('Describe the image');
    await box.fill(prompt);
    await page.getByRole('button', { name: 'Generate' }).click();
    // The mock's PNG, decoded and drawn
    const answer = page.locator('[data-message-id]').last();
    const image = page.locator('[data-message-id] img').first();
    await image.waitFor();
    await until('the image to load', () => image.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth > 0));
    await settled(page);
    await until('the request with the settings', () => sent.length === 1);
    const asked = (body: Record<string, unknown>) => ({ steps: body.steps, quality: body.quality, transparent: body.transparent_background, noRewrite: body.disable_prompt_optimization_thinking });
    const expected = JSON.stringify({ steps: 20, quality: 'high', transparent: true, noRewrite: true });
    const [first] = sent;
    if (!first) throw new Error('No image request was sent');
    if (JSON.stringify(asked(first)) !== expected) throw new Error(`The request asked for ${JSON.stringify(asked(first))}`);
    await answer.getByText(changed).waitFor();
    await a11y('image answer');
    await shot('an answer with its settings');
    await image.click();
    // In the preview over the chat, whose answer stays behind it
    const shownLarge = previewLayer(page).getByRole('img');
    await shownLarge.waitFor();
    await until('the image to load in the preview', () => shownLarge.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth > 0));
    if (!(await page.locator('[data-message-id] img').count())) throw new Error('The chat is not behind the preview');
    await a11y('image view');
    await shot('preview-over-chat');
    // Its download carries the prompt and settings, until that is turned off in Settings → Images
    const downloaded = async () => {
      const download = page.waitForEvent('download');
      await page.getByRole('dialog').getByRole('button', { name: 'Download' }).click();
      return pngParameters(readFileSync(await (await download).path()));
    };
    const written = await downloaded();
    const settingsLine = new RegExp(`^Steps: 20, Seed: ${first.seed}, Size: \\d+x\\d+, Model: .+, Provider: Venice$`, 'm');
    if (!written?.startsWith(`${prompt}\n`) || !settingsLine.test(written)) throw new Error(`The downloaded PNG's parameters are ${JSON.stringify(written)}`);
    await page.keyboard.press('Escape');
    // The same picture again: the same seed, and the same settings
    await answer.getByRole('button', { name: 'Again with the same seed' }).click();
    await until('the second request', () => sent.length === 2, 20_000);
    const [, again] = sent;
    if (!again || JSON.stringify(asked(again)) !== expected || again.seed !== first.seed) throw new Error(`Again with the same seed asked for ${JSON.stringify(again)}`);
    await settled(page);
    // Changed again and the box emptied, then the answer's settings put back, with nothing sent
    await page.getByRole('button', { name: /^Image settings/ }).click();
    await advanced.click();
    await options.getByRole('tab', { name: 'Low' }).click();
    await options.getByRole('slider', { name: /Steps/ }).fill('8');
    await page.keyboard.press('Escape');
    await box.fill('');
    const putBack = async () => {
      await until('the prompt back in the box', async () => (await box.inputValue()) === prompt);
      await page.getByRole('button', { name: /^Image settings/ }).click();
      await advanced.getByText(changed).waitFor();
      const seed = await options.getByRole('textbox', { name: 'Seed' }).inputValue();
      if (seed !== String(first.seed)) throw new Error(`The seed put back is ${seed}, not ${first.seed}`);
    };
    await answer.getByRole('button', { name: 'Use these settings' }).click();
    await putBack();
    await shot('settings put back');
    await page.keyboard.press('Escape');
    // From the preview, with image mode off: it comes on with them
    await page.getByRole('button', { name: /^Image settings/ }).click();
    await advanced.click();
    await options.getByRole('tab', { name: 'Auto' }).click();
    await page.keyboard.press('Escape');
    await box.fill('');
    await page.getByRole('button', { name: 'Image', exact: true }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    await answer.locator('img').first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Use these settings' }).click();
    await page.getByRole('button', { name: 'Generate', exact: true }).waitFor();
    await putBack();
    await a11y('image settings put back');
    await page.keyboard.press('Escape');
    if (sent.length !== 2) throw new Error('Putting the settings back sent a request');
    // Exactly: image mode's options button is named "Image settings"
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Images' }).click();
    await page.getByRole('switch', { name: /^Write the prompt and settings into downloaded images/ }).click();
    await shot('image settings');
    await page.keyboard.press('Escape');
    await image.click();
    if ((await downloaded()) !== undefined) throw new Error('The downloaded PNG carries its parameters with the setting off');
    await page.keyboard.press('Escape');
    await tagModel(page, a11y, shot);
  }
};

/** The text a PNG holds under "parameters" (tEXt, or iTXt uncompressed), with every chunk's CRC checked */
function pngParameters(png: Buffer): string | undefined {
  let found: string | undefined;
  for (let at = 8; at < png.length; ) {
    const len = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + len);
    if (png.readUInt32BE(at + 8 + len) !== crc32(png.subarray(at + 4, at + 8 + len))) throw new Error(`The PNG's ${type} chunk has a wrong CRC`);
    if (type === 'tEXt' && data.toString('latin1').startsWith('parameters\0')) found = data.toString('latin1', 11);
    if (type === 'iTXt' && data.toString('latin1').startsWith('parameters\0')) found = data.toString('utf8', 15);
    at += 12 + len;
  }
  return found;
}

/** Image mode with the mock's tag model (Illustrious family): what the app offers for Danbooru tags */
async function tagModel(page: Page, a11y: FlowContext['a11y'], shot: FlowContext['shot']) {
  // Marked by its family before it is picked
  await page.getByRole('button', { name: /^Image model:/ }).click();
  const anime = page.getByRole('menuitemcheckbox', { name: /^Mock Anime \(WAI\)/ });
  await anime.getByText('Illustrious', { exact: true }).waitFor();
  await shot('tag model in the picker', { phone: false });
  await anime.click();
  await page.getByRole('button', { name: 'Image model: Mock Anime (WAI)' }).waitFor();

  // Its quality tags: the recommended ones, changed, then reset
  const options = page.getByRole('button', { name: /^Image settings/ });
  await options.click();
  const tags = page.getByRole('textbox', { name: 'Quality tags for Illustrious' });
  await until('the recommended quality tags', async () => (await tags.inputValue()) === 'masterpiece, best quality, amazing quality');
  const reset = page.getByRole('button', { name: 'Reset to recommended' });
  await tags.fill('masterpiece, very aesthetic');
  await reset.waitFor();
  await a11y('quality tags edited');
  await shot('quality tags edited');
  await reset.click();
  await until('the quality tags reset', async () => (await tags.inputValue()) === 'masterpiece, best quality, amazing quality');
  await reset.waitFor({ state: 'hidden' });

  // Tag suggestions: shown for a tag model, none once they are off
  const suggestions = page.getByRole('listbox', { name: 'Tag suggestions' });
  await page.getByRole('tab', { name: 'Off', exact: true }).click();
  await page.keyboard.press('Escape');
  await composer(page).fill('1girl, long_h');
  await page.waitForTimeout(500);
  if (await suggestions.isVisible()) throw new Error('Tag suggestions showed while they were off');
  await options.click();
  await page.getByRole('tab', { name: 'Match the model' }).click();
  await page.keyboard.press('Escape');
  await composer(page).fill('1girl, long_ha');
  await suggestions.getByRole('option', { name: /^long hair \d/ }).waitFor();
  await page.keyboard.press('Escape');
}

export const video: Flow = {
  name: 'video',
  label:
    'video mode with the mock video model → its options and price → the job is waited for → the video plays from storage → a first frame, then a model that makes the way to a last one: its options take a last frame, sent after the first',
  async run({ page, url, a11y, shot }) {
    const queued: { image_url?: string; end_image_url?: string }[] = [];
    page.on('request', (r) => {
      if (!r.url().endsWith('/video/queue')) return;
      const { image_url, end_image_url } = fieldsOf(r.postDataJSON());
      queued.push({ image_url: stringOf(image_url), end_image_url: stringOf(end_image_url) });
    });
    await page.goto(url);
    await addVenice(page);
    await page.getByRole('button', { name: 'Video', exact: true }).click();
    await page.getByRole('button', { name: /^Video model: Mock Video/ }).waitFor();
    await page.getByPlaceholder('Describe the video').fill('Waves on a quiet beach');
    await shot('video mode');
    await page.getByRole('button', { name: /^Video settings/ }).click();
    await page.getByRole('dialog', { name: 'Video settings' }).waitFor();
    await shot('video options');
    await a11y('video options');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Generate' }).click();
    await page.getByText('Making the video').waitFor();
    await shot('making the video');
    // The mock answers on its third ask, five seconds apart
    const play = page.getByRole('button', { name: 'Play the video' });
    await play.waitFor({ timeout: 30_000 });
    await settled(page);
    await shot('video made');
    await play.click();
    const clip = page.locator('[data-message-id] video').first();
    await until('the video to load', () => clip.evaluate((e: HTMLVideoElement) => e.readyState >= 1 && e.duration > 0));
    await a11y('video answer');
    // A last frame: offered only after a first, by a model that takes one
    const settings = page.getByRole('dialog', { name: 'Video settings' });
    await pickFiles(page, () => page.getByRole('button', { name: 'First frame', exact: true }).click(), { name: 'dawn.png', mimeType: 'image/png', buffer: samplePng() });
    await page.getByRole('button', { name: /^Video model:/ }).click();
    await page.getByRole('menuitemcheckbox', { name: /Mock Video \(image\)/ }).click();
    await page.getByRole('button', { name: /^Video settings/ }).click();
    if (await settings.getByText('Last frame', { exact: true }).count()) throw new Error('A model that takes no last frame offers one');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Video model:/ }).click();
    await page.getByRole('menuitemcheckbox', { name: /Mock Video Transition/ }).click();
    await page.getByRole('button', { name: /^Video settings/ }).click();
    await pickFiles(page, () => settings.getByRole('button', { name: 'Choose image' }).click(), { name: 'dusk.png', mimeType: 'image/png', buffer: samplePng() });
    await settings.getByRole('button', { name: 'Remove the last frame' }).waitFor();
    await shot('video options with a last frame');
    await a11y('video options with a last frame');
    await page.keyboard.press('Escape');
    await page.getByPlaceholder('Describe the video').fill('From dawn to dusk');
    await page.getByRole('button', { name: 'Generate', exact: true }).click();
    await until('the job to be queued with both frames', () => queued.some((b) => b.image_url?.startsWith('data:image/png') && b.end_image_url?.startsWith('data:image/png')));
    // The first video, played, shows its own controls: this one is the only one still to play
    await page.getByRole('button', { name: 'Play the video' }).waitFor({ timeout: 30_000 });
  }
};

/** Video mode on, and a video asked for */
async function makeVideo(page: Page, prompt: string) {
  const box = page.getByPlaceholder('Describe the video');
  if (!(await box.count())) await page.getByRole('button', { name: 'Video', exact: true }).click();
  await box.fill(prompt);
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await page.locator('[data-message-id]').filter({ hasText: prompt }).first().waitFor();
}

/** The answer that is the card of the video asked for with prompt (its question says it too, so by the card's name) */
const videoCard = (page: Page, prompt: string) => page.locator('[data-message-id]').filter({ hasText: 'Make a video' }).filter({ hasText: prompt });

/** Says how the video of a prompt with #until, which is being made till then, ends */
const videoEnds = (mock: string, prompt: string, how: 'made' | 'refused') => fetch(`${mock}/api/v1/video/ends?${new URLSearchParams({ prompt, how })}`);

export const tasks: Flow = {
  name: 'tasks',
  label:
    'a video asked for runs as a task: its card and the line above the input box say so while the conversation goes on → a second one, and a tool that asks for approval: the line shows the approval first, its list both tasks → "Show" brings a card into view → one stopped from the list can be waited for again → a reload goes on with the rest until it plays, and one closed before its provider answered is shown as interrupted and not asked for again → deleting the conversation says a task stops with it',
  // The refused prompt
  expected: ['status of 422'],
  async run({ page, url, mock, a11y, focus, shot }) {
    // How often the provider was asked for a video since the flow began
    const allAsked = async () => listOf(await (await fetch(`${mock}/api/v1/video/asked`)).json());
    const before = (await allAsked()).length;
    const asked = async (prompt: string) => (await allAsked()).slice(before).filter((p) => p === prompt).length;
    const line = page.getByRole('button', { expanded: false }).filter({ hasText: /Making the video|\d running|Waiting for your approval/ });
    const list = page.getByRole('dialog', { name: 'Running tasks' });
    const both = ['Waves under a pier #until', 'A boat at dawn #until'];
    await page.goto(url);
    await addVenice(page);
    // Each video is being made until the flow says so (#until), however long its steps take on a busy machine
    await makeVideo(page, 'Waves under a pier #until');
    await line.filter({ hasText: 'Making the video' }).waitFor();
    await shot('one running');
    await a11y('one task running');
    // The conversation goes on while it runs
    await page.getByRole('button', { name: 'Video', exact: true }).click();
    await send(page, 'Meanwhile');
    await answer(page, 'Meanwhile').waitFor();
    await line.filter({ hasText: 'Making the video' }).waitFor();
    await makeVideo(page, 'A boat at dawn #until');
    await line.filter({ hasText: '2 running' }).waitFor();
    await page.getByRole('button', { name: 'Video', exact: true }).click();
    await send(page, '#call generate_image {"prompt":"Tides"}');
    await line.filter({ hasText: 'Waiting for your approval' }).waitFor();
    await shot('approval first');
    await line.click();
    await list.waitFor();
    if ((await list.getByRole('button', { name: /^Stop/ }).count()) !== 2) throw new Error('The list does not show both tasks');
    await shot('list');
    await a11y('running tasks');
    await focus('running tasks');
    await list.getByRole('button', { name: /^Show: .*A boat at dawn/ }).click();
    await list.waitFor({ state: 'detached' });
    await until('the card to be in view', () => videoCard(page, 'A boat at dawn').evaluate((e) => e.getBoundingClientRect().top >= 0 && e.getBoundingClientRect().bottom <= innerHeight));
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Deny' }).click();
    await line.filter({ hasText: '2 running' }).click();
    await list.getByRole('button', { name: /^Stop: .*A boat at dawn/ }).click();
    await page.keyboard.press('Escape');
    const boat = videoCard(page, 'A boat at dawn');
    await boat.getByText('Stopped', { exact: false }).first().waitFor();
    await shot('stopped');
    await boat.getByRole('button', { name: 'Wait again' }).click();
    await line.filter({ hasText: '2 running' }).waitFor();
    await page.reload();
    await line.filter({ hasText: '2 running' }).waitFor();
    for (const prompt of both) await videoEnds(mock, prompt, 'made');
    const plays = page.getByRole('button', { name: 'Play the video' });
    await until('both videos to be made', async () => (await plays.count()) === 2, 40_000);
    await line.waitFor({ state: 'detached' });
    for (const prompt of both) if ((await asked(prompt)) !== 1) throw new Error(`Not asked for once: ${prompt}`);
    await shot('done');
    await a11y('finished tasks');
    // Closed while the provider's answer to the request is on its way
    await makeVideo(page, 'Fog over hills #hold');
    await until('the provider to be asked', async () => (await asked('Fog over hills #hold')) === 1);
    await page.reload();
    await videoCard(page, 'Fog over hills').getByText('Interrupted').waitFor();
    await shot('interrupted');
    await a11y('an interrupted task');
    await makeVideo(page, '違反');
    await videoCard(page, '違反').getByText('Failed').waitFor();
    await shot('failed');
    await a11y('a failed task');
    if ((await asked('Fog over hills #hold')) !== 1) throw new Error('An interrupted video was asked for again by itself');
    await makeVideo(page, 'Rain on a lake #until');
    await line.waitFor();
    const chats = page.getByRole('navigation');
    await chats.getByRole('button', { name: 'Waves under a pier' }).first().hover();
    await chats.locator('div').filter({ has: page.getByRole('button', { name: 'Waves under a pier' }) }).last().getByRole('button', { name: 'Delete' }).click();
    await page.getByText('Its running tasks (1) stop too.').waitFor();
    await shot('delete with a task running');
  }
};

/** How many answers to the end of a task are written whole */
const answersAfterTasks = async (page: Page) => {
  const read = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok, fail) => {
      const r = indexedDB.open('nobackend-llm-client');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
    const rows = await new Promise<unknown[]>((ok) => {
      const r = db.transaction('messages').objectStore('messages').getAll();
      r.onsuccess = () => ok(r.result);
    });
    db.close();
    return rows;
  });
  const all = read.map(fieldsOf);
  const wakes = new Set(all.flatMap((m) => (m.wake ? [m.id] : [])));
  return all.filter((m) => wakes.has(m.parentId) && m.status === 'done').length;
};

export const goOn: Flow = {
  name: 'go-on',
  label:
    'two videos end beside a conversation: once both have, it asks whether the model goes on → "Later" takes the question away, also after a reload → another fails: "Always go on" goes on, with a line that opens to what the model was told → four more fail while another conversation is open: it goes on by itself three times, then asks',
  // The videos refused by the provider
  expected: ['status of 422'],
  async run({ page, url, mock, a11y, focus, shot }) {
    // Each video is being made until the flow says how it ends
    const ends = (prompt: string, how: 'made' | 'refused') => videoEnds(mock, prompt, how);
    const ask = page.getByRole('group', { name: 'Whether the model goes on after the task' });
    const went = page.getByRole('button', { name: 'A task ended, and the model went on' });
    // A running task has a Stop button too: the input box's is Send again
    const idle = () => page.getByRole('button', { name: 'Send', exact: true }).waitFor();
    const chatOn = (message: string) => page.getByRole('button', { name: 'Video', exact: true }).click().then(() => send(page, message)).then(() => answer(page, message).waitFor()).then(() => idle());
    const card = (prompt: string, how: string) => videoCard(page, prompt).getByText(how, { exact: false }).first().waitFor({ timeout: 30_000 });
    await page.goto(url);
    await addVenice(page);
    await makeVideo(page, 'Reeds in the wind #until');
    await makeVideo(page, 'A ferry at noon #until');
    await chatOn('Put both on a page once they are ready');
    await ends('Reeds in the wind #until', 'made');
    await card('Reeds in the wind #until', 'Done');
    if (await ask.count()) throw new Error('It asks while another task runs');
    await ends('A ferry at noon #until', 'made');
    await ask.waitFor({ timeout: 30_000 });
    await shot('asked to go on');
    await a11y('asked to go on');
    await focus('asked to go on');
    await ask.getByRole('button', { name: 'Later' }).click();
    await ask.waitFor({ state: 'detached' });
    await page.reload();
    await videoCard(page, 'A ferry at noon #until').waitFor();
    await idle();
    if (await ask.count()) throw new Error('It asks again after "Later"');

    await makeVideo(page, 'Mist over fields #until');
    await chatOn('And that one');
    await ends('Mist over fields #until', 'refused');
    await ask.getByRole('button', { name: 'Always go on' }).click({ timeout: 30_000 });
    await went.waitFor();
    await idle();
    await went.click();
    await page.getByText(/Video task 3 \("Mist over fields #until"\) failed/).waitFor();
    await shot('went on');
    await a11y('went on');

    const more = ['Rain on a lake #until', 'Snow on a roof #until', 'Hail on a car #until', 'Ice on a river #until'];
    for (const prompt of more) await makeVideo(page, prompt);
    await chatOn('These as well');
    await page.getByRole('button', { name: 'New chat' }).click();
    await composer(page).fill('Something else');
    for (const [i, prompt] of more.entries()) {
      await ends(prompt, 'refused');
      // The next one ends once this one's answer is written: the "Always" one, then one for each
      if (i < 3) await until('it to go on by itself', async () => (await answersAfterTasks(page)) === i + 2, 30_000);
    }
    await page.getByRole('navigation').getByRole('button', { name: 'Reeds in the wind #until' }).first().click();
    await ask.getByText(/by itself 3 times/).waitFor({ timeout: 30_000 });
// Counted as saved: the list draws a long conversation a page at a time
    const by = (await answersAfterTasks(page)) - 1;
    if (by !== 3) throw new Error(`It went on ${by} times by itself, not 3`);
    await shot('asks after three times');
  }
};

export const imageReferences: Flow = {
  name: 'image-references',
  label:
    'image mode: a reference image from the device and one pasted → a model that cannot use them keeps them faded, says why and cannot generate → the list offers the edit model, whose price adds the second → the request sends both, the message shows them, the image made is attached for the next edit, regenerating sends them again → a style model labels them as styles with a strength → taken off, the edit model asks for one → "Use as reference" in the preview turns image mode on with the image → generate_image, called by a chat model on a photo attached to the chat, shows it on its card and sends it',
  async run({ page, url, a11y, shot }) {
    const sent: number[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/image/multi-edit')) sent.push(listOf(fieldsOf(r.postDataJSON()).images).length);
    });
    await page.goto(url);
    await addVenice(page);
    await page.getByRole('button', { name: 'Image', exact: true }).click();
    await page.getByRole('button', { name: 'Image model: Mock Image Flux' }).waitFor();
    // One from the device, one pasted into the box
    await page.getByRole('button', { name: 'Reference images', exact: true }).click();
    await pickFiles(page, () => page.getByRole('menuitem', { name: 'From this device…' }).click(), { name: 'room.png', mimeType: 'image/png', buffer: samplePng() });
    await page.getByText('Ref 1', { exact: true }).waitFor();
    await composer(page).evaluate((box, bytes) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], 'chair.png', { type: 'image/png' }));
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [...samplePng()]);
    await page.getByText('Ref 2', { exact: true }).waitFor();
    // Mock Image Flux takes none: they stay, the notice says why, and Generate waits
    await page.getByText("This model can't use reference images. Remove them, or choose a model that can.").waitFor();
    await composer(page).fill('Put the chair in the room');
    if (await page.getByRole('button', { name: 'Generate', exact: true }).isEnabled()) throw new Error('Generate is enabled with references the model cannot use');
    await a11y('references the model cannot use');
    await shot('references the model cannot use');
    // The list shows the edit model while images are attached, and says which models cannot use them
    await page.getByRole('button', { name: /^Image model:/ }).click();
    await page.getByRole('menuitemcheckbox', { name: /^Mock Image Flux/ }).getByText(/Can't use reference images/).waitFor();
    await page.getByRole('menuitemcheckbox', { name: /^Mock Image Edit/ }).click();
    await page.getByRole('button', { name: 'Image model: Mock Image Edit' }).waitFor();
    // $0.05 with one image included, $0.01 for the second
    await page.getByRole('button', { name: /^Image settings: .*2 refs.*\$0\.06/ }).waitFor();
    await page.getByRole('button', { name: 'Generate', exact: true }).click();
    const answer = page.locator('[data-message-id] img').first();
    await answer.waitFor();
    await settled(page);
    await until('the request with both images', () => sent[0] === 2);
    // The message keeps them; regenerating sends them again
    const request = page.locator('[data-message-id]').filter({ hasText: 'Put the chair in the room' }).first();
    await request.getByRole('button', { name: 'Ref 2' }).waitFor();
    // The edit model needs an image: the one it made is attached, so the next prompt edits it
    await page.getByRole('button', { name: 'Reference images: 1' }).waitFor();
    await a11y('a request made from references');
    await shot('a request made from references');
    await page.getByRole('button', { name: 'Regenerate' }).last().click();
    await until('the second request with both images', () => sent[1] === 2, 20_000);
    await settled(page);
    await page.getByRole('list', { name: 'Reference images' }).getByRole('button', { name: /^Remove / }).click();
    // A style model: both used as styles, with their strength
    await page.getByRole('button', { name: 'Reference images', exact: true }).click();
    await pickFiles(page, () => page.getByRole('menuitem', { name: 'From this device…' }).click(), [
      { name: 'ink.png', mimeType: 'image/png', buffer: samplePng() },
      { name: 'paper.png', mimeType: 'image/png', buffer: samplePng() }
    ]);
    await page.getByRole('button', { name: /^Image model:/ }).click();
    await page.getByRole('menuitemcheckbox', { name: /^Mock Image Style/ }).click();
    await until('both labelled as styles', async () => (await page.getByText('Style', { exact: true }).count()) === 2);
    await page.getByRole('button', { name: /^Image settings/ }).click();
    await page.getByRole('slider', { name: /Style strength/ }).waitFor();
    await a11y('style references');
    await page.keyboard.press('Escape');
    // Taken off, the edit model asks for one
    await page.getByRole('button', { name: /^Image model:/ }).click();
    await page.getByRole('menuitemcheckbox', { name: /^Mock Image Edit/ }).click();
    for (const name of ['ink.png', 'paper.png']) await page.getByRole('button', { name: `Remove ${name}` }).click();
    await page.getByText('This model needs a reference image. Attach one, or choose another model.').waitFor();
    if (await page.getByRole('button', { name: 'Generate', exact: true }).isEnabled()) throw new Error('Generate is enabled for an edit model without an image');
    // From the preview, back in chat: image mode comes on with the image attached
    await page.getByRole('button', { name: 'Image', exact: true }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    await page.locator('[data-message-id]').last().locator('img').first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Use as reference' }).click();
    await page.getByRole('button', { name: 'Reference images: 1' }).waitFor();
    await page.getByRole('button', { name: 'Generate', exact: true }).waitFor();
    // A chat model makes one from a photo attached to the chat (with this chat's image model, the edit model): the
    // approval card shows it before anything is sent
    await page.getByRole('button', { name: 'Image', exact: true }).click();
    await page.getByRole('button', { name: 'Attach', exact: true }).click();
    await pickFiles(page, () => page.getByRole('menuitem', { name: 'From this device…' }).click(), { name: 'portrait.png', mimeType: 'image/png', buffer: samplePng() });
    await page.getByRole('button', { name: 'Remove portrait.png' }).waitFor();
    await send(page, 'この写真をイラストにして');
    const card = page.locator('[data-message-id]').last();
    await card.getByText('Reference images').waitFor();
    await card.getByRole('button', { name: 'Ref 1' }).waitFor();
    await a11y('generate_image with a reference image');
    await shot('generate_image with a reference image');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await until('the tool request with the photo', () => sent[2] === 1, 20_000);
    await settled(page);
  }
};

export const imageBookmarks: Flow = {
  name: 'image-bookmarks',
  label:
    'image mode: a star in the model list bookmarks a model, which goes to the top → Settings → Images: a note on it, another added and removed, still there after a reload → list_models lists the model set and the bookmarked one with its note, what its provider marks it as, and how many others there are → with "always allow", the model set and the bookmarked one run without asking, another asks and says why, with its price → a name that is no model is refused, and nothing is made',
  async run({ page, url, a11y, shot }) {
    const chats: string[] = [];
    const made: unknown[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/chat/completions')) chats.push(r.postData() ?? '');
      if (r.url().endsWith('/image/generate')) made.push(fieldsOf(r.postDataJSON()).model);
    });
    await page.goto(url);
    await addVenice(page);
    await page.getByRole('button', { name: /^Image$/ }).first().click();
    await page.getByRole('button', { name: /^Image model: / }).click();
    const menu = page.getByRole('menu', { name: 'Image model' });
    await menu.getByRole('menuitemcheckbox', { name: 'Bookmark Mock Image Aspect' }).click();
    const top = menu.getByRole('group', { name: 'Bookmarks' });
    await top.getByText(/Venice says: highest quality/).waitFor();
    await a11y('a bookmark in the model list');
    await shot('a bookmark in the model list');
    await page.keyboard.press('Escape');
    await openSettings(page, 'Images');
    const panel = page.getByRole('dialog', { name: 'Settings' });
    const note = panel.getByRole('textbox', { name: 'Note on Mock Image Aspect' });
    await note.fill('posters, high quality');
    await panel.getByRole('button', { name: /^Bookmarks: / }).click();
    await panel.getByRole('button', { name: /^Mock Anime/ }).click();
    await panel.getByRole('textbox', { name: 'Note on Mock Anime (WAI)' }).waitFor();
    await a11y('bookmarks in Settings');
    await shot('bookmarks in Settings');
    await panel.getByRole('button', { name: 'Remove bookmark for Mock Anime (WAI)' }).click();
    await panel.getByRole('textbox', { name: 'Note on Mock Anime (WAI)' }).waitFor({ state: 'detached' });
    await page.reload();
    await openSettings(page, 'Images');
    await until('the note to be kept', async () => (await note.inputValue()) === 'posters, high quality');
    await panel.getByRole('combobox', { name: 'Confirm before creating images' }).selectOption('allow');
    await panel.getByRole('button', { name: 'Close' }).click();
    // In a chat, not in image mode
    const last = page.locator('[data-message-id]').last();
    const run = page.getByRole('button', { name: 'Run', exact: true });
    await send(page, '#call list_models {"kind": "image"}');
    const listed = () => chats.find((c) => c.includes('image; the one the user set'));
    await until('the list to go back to the model', async () => listed() !== undefined);
    await settled(page);
    const list = (listed() ?? '').replaceAll('\\', '');
    for (const x of ['mock-image-flux [venice] image; the one the user set', `the user's note: "posters, high quality"`, 'marked by venice: highest quality, recommended', 'image models the user has not bookmarked'])
      if (!list.includes(x)) throw new Error(`list_models does not say: ${x}`);
    await send(page, '#call generate_image {"prompt": "a cat"}');
    await settled(page);
    await send(page, '#call generate_image {"prompt": "a poster", "model": "mock-image-aspect [venice]"}');
    await settled(page);
    await until('both to be made without asking', async () => made.join() === 'mock-image-flux,mock-image-aspect');
    await shot('made with the bookmarked model');
    await send(page, '#call generate_image {"prompt": "a harbour", "model": "mock-image-style"}');
    await last.getByText(/neither the model set in Settings nor a bookmarked one/).waitFor();
    await last.getByText(/Mock Image Style.*\$0\.02/).first().waitFor();
    if (made.length !== 2) throw new Error('A model that is not bookmarked ran without asking');
    await a11y('asks for another model');
    await shot('asks for another model');
    await run.click();
    await settled(page);
    await send(page, '#call generate_image {"prompt": "a cat", "model": "midjourney-v7"}');
    await last.getByText(/No image model the user can use is called/).first().waitFor();
    await settled(page);
    if (made.join() !== 'mock-image-flux,mock-image-aspect,mock-image-style') throw new Error(`Made with: ${made.join()}`);
  }
};
