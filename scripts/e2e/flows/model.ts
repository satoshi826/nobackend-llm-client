// A 3D model made in code: node imports three.js by its bare name (a library the app carries, sent to the sandbox when
// first imported) and writes a .glb with its GLTFExporter, gltf-transform inspects it, preview_3d shows it from its
// sides, and the user turns it in the Files tab; all with the sandbox's network off
import { addVenice, type Flow, openFilesTab, openSettings, pickModel, previewLayer, send, sentMessages, settled, until } from './helpers.ts';

const latest = (page: Parameters<Flow['run']>[0]['page']) => page.locator('[data-message-id]').last();
const bash = (command: string) => `#call bash ${JSON.stringify({ command })}`;

/** A table 1.2 m long, 0.75 m high, standing on the ground at the origin */
const TABLE = `import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { writeFileSync } from 'node:fs';

const wood = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.7 });
const table = new THREE.Group();
const top = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.04, 0.7), wood);
top.position.y = 0.73;
table.add(top);
for (const [x, z] of [[-0.55, -0.3], [0.55, -0.3], [-0.55, 0.3], [0.55, 0.3]]) {
  const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.71, 0.05), wood);
  leg.position.set(x, 0.355, z);
  table.add(leg);
}
// The callback form, as three's examples write it: it reads the .glb with a FileReader after the script's last line
new GLTFExporter().parse(
  table,
  (glb) => {
    writeFileSync('table.glb', Buffer.from(glb));
    console.log('wrote table.glb', THREE.REVISION);
  },
  (e) => {
    throw e;
  },
  { binary: true }
);
`;

/** The table placed as a part in a scene of JSON and its .bin, its wood made to scatter light (an extension the app adds), through glTF-Transform as node imports it and what the app adds to it */
const SCENE = `import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { APP_EXTENSIONS, KHRMaterialsScatter, placePart } from 'app:gltf';

const io = new NodeIO().registerExtensions([...ALL_EXTENSIONS, ...APP_EXTENSIONS]);
const doc = new Document();
doc.createBuffer();
placePart(doc, await io.read('table.glb'), 'table.glb');
doc.getRoot().getDefaultScene().addChild(doc.createNode('Front').setTranslation([0, 0.9, 2.4]).setCamera(doc.createCamera('Front').setYFov(0.6)));
const scatter = doc.createExtension(KHRMaterialsScatter).createScatter().setStrength(0.5);
for (const m of doc.getRoot().listMaterials()) m.setExtension('KHR_materials_scatter', scatter);
await io.write('scene.gltf', doc);
const back = await io.read('scene.gltf');
const [table] = back.getRoot().listNodes();
console.log('scene.gltf', back.getRoot().listExtensionsUsed().map((e) => e.extensionName).join(' '), back.getRoot().listMaterials()[0].getExtension('KHR_materials_scatter').getStrength(), table.getName(), table.getExtras().source);
`;

export const model3d: Flow = {
  name: 'model-3d',
  label:
    "with the sandbox's network on None: a node script imports three and its GLTFExporter by name and writes table.glb → gltf-transform inspect gives its numbers in meters and no warning → another imports glTF-Transform by name and what the app adds to it, places the table as a part in a scene, gives its wood KHR_materials_scatter and writes it as scene.gltf, which it reads back with the extension and the part's source → render draws it through its camera into a PNG, saying the table's legs go past the picture's bottom edge → preview_3d shows it from four sides, its card showing the views → a page imports three and an addon by the same names → ask_user shows the model (with a picture of its view) and the page side by side; the model opens in the pane beside the chat and is edited there (a sphere added), and the answer, which says the user changed it, chosen and typed goes back as its result → the next message tells the model what the user changed in the editor → opened from the Files tab it shows in a 3D view, turned by a drag and by its buttons, and its card then shows a picture of it",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openSettings(page, 'Running code');
    await page.getByRole('tablist', { name: 'Network' }).getByRole('tab', { name: 'None' }).click();
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/table/make.mjs', content: TABLE })}`);
    await settled(page);

    await send(page, bash('node make.mjs'));
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await latest(page).getByText(/wrote table\.glb 187\s*\[saved: 1 file made\]/).waitFor({ timeout: 60_000 });
    await settled(page);

    // What the model is given: the next request to the provider holds the report whole
    const sent = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('BOUNDS (meters'), { timeout: 30_000 });
    await send(page, bash('gltf-transform inspect table.glb'));
    const report = String(sentMessages(await sent).filter((m) => m.role === 'tool').at(-1)?.content ?? '');
    await settled(page);
    if (!report.includes('| (-0.6, 0, -0.35) | (0.6, 0.75, 0.35) | 1.2 m | 0.75 m | 0.7 m |') || !report.includes('WARNINGS\nNone (checked:'))
      throw new Error(`gltf-transform inspect did not give the table's bounds with no warning: ${report.slice(-600)}`);

    // glTF-Transform imported by node, with the extensions the app reads that it lacks: a scene as JSON and its .bin
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/table/scene.mjs', content: SCENE })}`);
    await settled(page);
    await send(page, bash('node scene.mjs'));
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await latest(page).getByText(/scene\.gltf KHR_materials_scatter 0\.5 table table\.glb\s*\[saved: 2 files made\]/).waitFor({ timeout: 60_000 });
    await settled(page);
    // Drawn through its camera into a picture: by the path tracer where the browser has WebGPU, else by three.js
    await send(page, bash('render scene.gltf --shot Front --size 320x240'));
    await latest(page)
      .getByText(/wrote \/user\/table\/scene-Front\.png \(320×240 px, (path traced with \d+ (of its \d+ samples: the line's timeout allowed no more|samples?)|rasterized, without shadows or refraction: [^)]+)\), the scene going past its bottom edge(: read_file shows it to you)?\s*\[saved: 1 file made\]/)
      .waitFor({ timeout: 60_000 });
    await settled(page);

    // A model that sees images gets the views
    await pickModel(page, 'Mock Anonymized Frontier');
    await send(page, `#call preview_3d ${JSON.stringify({ path: 'table.glb' })}`);
    const views = latest(page).getByRole('img', { name: 'table/table.glb seen from each side' }).first();
    await views.waitFor({ timeout: 60_000 });
    await settled(page);
    const size = await views.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]);
    if (size[0] !== 768 || size[1] !== 768) throw new Error(`The views are ${size.join('×')} px, not four of 384 px in a square`);
    await shot('model views');

    // A page imports three by the same name, and gets the same library
    const PAGE = `<!doctype html><meta charset="utf-8"><title>Table</title><h1 id="r">…</h1><script type="module">import * as THREE from 'three';\nimport { OrbitControls } from 'three/addons/controls/OrbitControls.js';\ndocument.getElementById('r').textContent = 'three ' + THREE.REVISION + ' ' + typeof OrbitControls;</script>`;
    await send(page, `#call write_file ${JSON.stringify({ path: 'view.html', content: PAGE })}`);
    await settled(page);
    const tried = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('Text on the page'), { timeout: 30_000 });
    await send(page, `#call preview_page ${JSON.stringify({ path: 'view.html' })}`);
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    const shown = String(sentMessages(await tried).filter((m) => m.role === 'tool').at(-1)?.content ?? '');
    await settled(page);
    if (!shown.includes('three 187 function') || !shown.includes('No console output and no errors.')) throw new Error(`A page did not import three by its name: ${shown.slice(0, 400)}`);

    // The model asks, showing the model and the page side by side: the answer goes back as the call's result
    await send(
      page,
      `#call ask_user ${JSON.stringify({
        questions: [
          { question: 'Which one shows the table better?', options: [{ label: 'The model', files: ['table.glb'] }, { label: 'The page', files: ['view.html'] }] },
          { question: 'What wood should it be?', options: [{ label: 'Oak' }, { label: 'Walnut' }] }
        ]
      })}`
    );
    const asking = latest(page).getByRole('group', { name: 'Which one shows the table better?' });
    await asking.waitFor({ timeout: 30_000 });
    // The model's card gets a picture of its view while the question waits
    await until('the option to show a picture of the model', async () => (await asking.getByRole('button', { name: /The model/ }).locator('img').count()) > 0, 30_000);
    await a11y('question');
    await shot('question');
    // A file shown with an option opens in the pane beside the chat (on a phone, in a sheet over the input box), and the
    // question stays to be answered
    await asking.getByRole('button', { name: /^Open .*table\.glb$/ }).click();
    const pane = page.getByRole('complementary', { name: 'File' });
    await pane.getByText('table.glb', { exact: true }).waitFor({ timeout: 30_000 });
    await a11y('pane');
    await shot('pane');
    // Edited there, the model is written back as the user changes it: the answer then says the user changed it
    await pane.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = pane.getByRole('region', { name: '3D scene editor' });
    await editor.getByRole('application').waitFor({ timeout: 60_000 });
    await editor.getByRole('button', { name: /^Add/ }).first().click();
    await page.getByRole('menuitem', { name: 'Add sphere' }).click();
    await a11y('editor');
    await shot('editor');
    await pane.getByRole('button', { name: 'Done editing' }).click();
    await pane.locator('iframe[title^="3D model"]').waitFor({ timeout: 60_000 });
    await pane.getByRole('button', { name: 'Close', exact: true }).click();
    await pane.waitFor({ state: 'detached' });
    await asking.getByRole('button', { name: /The model/ }).click();
    await latest(page).getByRole('textbox', { name: 'Answer "What wood should it be?" in your own words' }).fill('Pale ash');
    const answered = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('The user answered'), { timeout: 30_000 });
    await latest(page).getByRole('button', { name: 'Send answer' }).click();
    const told = String(sentMessages(await answered).filter((m) => m.role === 'tool').at(-1)?.content ?? '');
    if (!told.includes('1. "Which one shows the table better?" → "The model" (your recommendation)') || !told.includes('2. "What wood should it be?" → in their own words: "Pale ash"'))
      throw new Error(`The answer did not go back as asked: ${told.slice(0, 400)}`);
    if (!told.includes('The user changed these files before answering; read them again before going on: table.glb')) throw new Error(`The answer did not say the user changed the model: ${told.slice(0, 400)}`);
    await settled(page);
    // The next message tells the model what the user changed in the editor, as the panels show it
    const noted = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('The user changed table.glb in the editor'), { timeout: 30_000 });
    await send(page, 'Thanks');
    const note = JSON.stringify(sentMessages(await noted).filter((m) => m.role === 'user').at(-1)?.content ?? '');
    if (!/- object \\"Sphere[^"\\]*\\": added/.test(note)) throw new Error(`The message did not say what the user changed: ${note.slice(0, 600)}`);
    await settled(page);

    await openFilesTab(page);
    await page.getByRole('main').getByText('table', { exact: true }).click();
    await page.getByRole('main').getByText('table.glb', { exact: true }).click();
    const layer = previewLayer(page);
    const frame = layer.frameLocator('iframe[src*="/sandbox/"]');
    const canvas = frame.getByRole('img', { name: /^3D model\./ });
    await canvas.waitFor({ timeout: 30_000 });
    await frame.getByRole('button', { name: 'Front' }).click();
    // A drag turns the model: the camera moves, and the preview stays open
    const camera = () => frame.locator('canvas').evaluate((c: HTMLCanvasElement) => c.toDataURL().length);
    const before = await camera();
    const box = await layer.locator('iframe[src*="/sandbox/"]').boundingBox();
    if (!box) throw new Error('No box for the 3D view');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 30, { steps: 8 });
    await page.mouse.up();
    await until('the model to turn', async () => (await camera()) !== before);
    await layer.waitFor();
    await a11y('3D view');
    await shot('model 3D view');
    // Its card, behind the preview, gets a picture of the view a moment after it shows (later in WebKit)
    const card = page.locator('main [data-entry]', { hasText: 'table.glb' });
    await until('the card to get a picture of the view', async () => (await card.locator('img').count()) > 0, 20_000);
    // The focus is in the frame, whose keys turn the model: the preview closes by its button
    await layer.getByRole('button', { name: 'Close', exact: true }).click();
    await layer.waitFor({ state: 'detached' });
    await card.locator('img').waitFor();
  }
};

/** The paths of three.js the browser's caches hold */
const keptThree = (page: Parameters<Flow['run']>[0]['page']) =>
  page.evaluate(async () => {
    const paths: string[] = [];
    for (const key of await caches.keys()) for (const req of await (await caches.open(key)).keys()) if (new URL(req.url).pathname.startsWith('/lib/three@')) paths.push(new URL(req.url).pathname);
    return paths;
  });

export const keptLibraries: Flow = {
  name: 'kept-libraries',
  label:
    'Settings → Running code lists three.js not downloaded → Download all counts up, and Cancel stops it, keeping what arrived → Download all again keeps the whole → with lib/ unreachable, a page importing three still renders, from what this browser keeps → Remove frees it, and the page then fetches three again',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await until('the Service Worker to control the page', () => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)));
    await openSettings(page, 'Running code');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const three = settings.getByText(/^0\.187\.0 · /);
    await settings.getByText(/^0\.187\.0 · [\d.]+ MB · not downloaded$/).waitFor();
    // WebKit's routes do not see what the Service Worker fetches: the steps that slow lib/ or cut it off are Chromium's
    const routed = page.context().browser()?.browserType().name() !== 'webkit';

    // Slowed down, so the download can be stopped partway (and seen to reach the network, as routes see it)
    if (routed) await stopPartway();
    async function stopPartway() {
      const slow = '**/lib/three@*/**';
      let slowed = 0;
      await page.context().route(slow, async (r) => {
        slowed++;
        await new Promise((ok) => setTimeout(ok, 40));
        await r.continue();
      });
      await settings.getByRole('button', { name: 'Download all of three.js' }).click();
      const cancel = settings.getByRole('button', { name: 'Cancel downloading three.js' });
      await until('some of three.js to arrive', async () => /^0\.187\.0 · (?!0 B)[\d.]+ (KB|MB) of [\d.]+ MB downloaded$/.test((await three.textContent()) ?? ''));
      await shot('kept downloading');
      await cancel.click();
      await cancel.waitFor({ state: 'detached' });
      await settings.getByText(/^0\.187\.0 · [\d.]+ (KB|MB) of [\d.]+ MB downloaded$/).waitFor();
      await settings.getByRole('button', { name: 'Remove three.js' }).waitFor();
      await page.context().unroute(slow);
      if (!slowed) throw new Error('The download reached the network unseen by routes, so a route cannot tell what is fetched');
    }

    await settings.getByRole('button', { name: 'Download all of three.js' }).click();
    await settings.getByText(/^0\.187\.0 · [\d.]+ MB · downloaded$/).waitFor({ timeout: 60_000 });
    await settings.getByRole('button', { name: 'Download all of three.js' }).waitFor({ state: 'detached' });
    await a11y('kept in this browser');
    await shot('kept in this browser');
    await settings.getByRole('button', { name: 'Close' }).click();

    // lib/ unreachable: the page's three and its addon come from what this browser keeps
    const reached: string[] = [];
    if (routed) await page.context().route('**/lib/**', (r) => (reached.push(r.request().url()), r.abort()));
    const PAGE = `<!doctype html><meta charset="utf-8"><title>Kept</title><h1 id="r">…</h1><script type="module">import * as THREE from 'three';\nimport { OrbitControls } from 'three/addons/controls/OrbitControls.js';\ndocument.getElementById('r').textContent = 'three ' + THREE.REVISION + ' ' + typeof OrbitControls;</script>`;
    await openFilesTab(page);
    const main = page.getByRole('main');
    await main.locator('input[type="file"]').setInputFiles([{ name: 'kept.html', mimeType: 'text/html', buffer: Buffer.from(PAGE) }]);
    const shown = page.frameLocator('iframe[src*="/sandbox/"]').getByText('three 187 function');
    const layer = previewLayer(page);
    await main.getByText('kept.html', { exact: true }).click();
    await shown.waitFor({ timeout: 30_000 });
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    if (reached.length) throw new Error(`Kept files were fetched again: ${reached.join(', ')}`);
    if (routed) await page.context().unroute('**/lib/**');

    // Removed: nothing of three is kept, and the next page fetches it again
    await openSettings(page, 'Running code');
    await settings.getByRole('button', { name: 'Remove three.js' }).click();
    await settings.getByText(/^0\.187\.0 · [\d.]+ MB · not downloaded$/).waitFor();
    if ((await keptThree(page)).length) throw new Error('three.js is still kept after Remove');
    await settings.getByRole('button', { name: 'Close' }).click();
    await main.getByText('kept.html', { exact: true }).click();
    await shown.waitFor({ timeout: 30_000 });
    if (!(await keptThree(page)).some((p) => p.endsWith('/build/three.module.js'))) throw new Error('three.js was not kept again once used');
  }
};
