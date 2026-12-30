// A 3D model made in code: node imports three.js by its bare name (a library the app carries, sent to the sandbox when
// first imported) and writes a .glb with its GLTFExporter, gltf-transform inspects it, preview_3d shows it from its
// sides, and the user turns it in the Files tab; all with the sandbox's network off
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import type { Locator, Page } from 'playwright';
import { fieldsOf, listOf } from '../../../src/lib/parse.ts';
import { everything, NOTES } from '../everything.ts';
import { answerDiscard } from './preview.ts';
import { addVenice, composer, entryName, type Flow, found, openFilesTab, openSettings, pickModel, previewLayer, send, sentMessages, settled, until } from './helpers.ts';

const latest = (page: Parameters<Flow['run']>[0]['page']) => page.locator('[data-message-id]').last();
/** Unfolds the list of the files the last answer changed, and waits until it has opened: a row pressed while it still slides can move from under the pointer between down and up, which is no press of it */
async function unfoldChanges(page: Parameters<Flow['run']>[0]['page']) {
  await latest(page).getByRole('button', { name: /^Files changed: / }).click();
  const row = latest(page).getByRole('button', { name: /^Open / }).first();
  await row.waitFor();
  await row.evaluate(async (el) => {
    const moving = document.getAnimations().filter((a) => a.effect instanceof KeyframeEffect && a.effect.target?.contains(el));
    await Promise.allSettled(moving.map((a) => a.finished));
  });
}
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
  draws3d: true,
  label:
    "with the sandbox's network on None: a node script imports three and its GLTFExporter by name and writes table.glb → gltf-transform inspect gives its numbers in meters and no warning → another imports glTF-Transform by name and what the app adds to it, places the table as a part in a scene, gives its wood KHR_materials_scatter and writes it as scene.gltf, which it reads back with the extension and the part's source → render draws it through its camera into a PNG, saying the table's legs go past the picture's bottom edge → preview_3d shows it from four sides, its card showing the views, and lays the scene's lines over the picture render drew, through its camera and from 45° round and 30° up → a page imports three and an addon by the same names → ask_user shows the model (with a picture of its view) and the page side by side; the model opens in the pane beside the chat and is edited there (a sphere added), and the answer, which says the user changed it, chosen and typed goes back as its result → the next message tells the model what the user changed in the editor → opened from the Files tab it shows in a 3D view, turned by a drag and by its buttons, and its card then shows a picture of it",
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
    await latest(page).getByText(/wrote table\.glb 187\s*\[saved: 1 file made\]/).first().waitFor({ timeout: 60_000 });
    await settled(page);

    // What the model is given: the next request to the provider holds the report whole
    const sent = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('BOUNDS (meters'));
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
    await latest(page).getByText(/scene\.gltf KHR_materials_scatter 0\.5 table table\.glb\s*\[saved: 2 files made\]/).first().waitFor({ timeout: 60_000 });
    await settled(page);
    // Drawn through its camera into a picture: by the path tracer where the browser has WebGPU, or a WebGL2 that is
    // fast enough, else by three.js
    // (in the shell's output: the mock provider's echo of the line is cut where it is long)
    await send(page, bash('render scene.gltf --shot Front --size 320x240'));
    await latest(page)
      .getByText(/wrote \/user\/table\/scene-Front\.png \(320×240 px, (path traced with \d+ (of its \d+ samples: the line's timeout allowed no more|samples?)(, the scene's [^)]+ left out)?|rasterized, without shadows or refraction: [^)]+)\), the scene going past its bottom edge/)
      .first()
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

    // Laid over a picture: what render drew through the scene's camera, by that camera and by degrees with one object
    await send(page, `#call preview_3d ${JSON.stringify({ path: 'scene.gltf', views: ['Front', '45,30'], object: 'table', over: 'scene-Front.png', boxes: [[0, 0, 320, 240], [0, 0, 320, 240]] })}`);
    const over = latest(page).getByRole('img', { name: 'table/scene.gltf seen from each side' }).first();
    await over.waitFor({ timeout: 60_000 });
    await settled(page);
    const lines = await over.evaluate((img: HTMLImageElement) => {
      const c = document.createElement('canvas');
      [c.width, c.height] = [img.naturalWidth, img.naturalHeight];
      const g = c.getContext('2d');
      g?.drawImage(img, 0, 0);
      let [left, right] = [0, 0];
      const { data } = g?.getImageData(0, 0, c.width, c.height) ?? { data: [] };
      for (let i = 0; i < data.length; i += 4) {
        // Red, thinned by the picture's compression; not the table's wood, which is more green than blue
        const [r = 0, green = 0, blue = 0] = data.slice(i, i + 3);
        if (r < green + 60 || Math.abs(green - blue) > 40) continue;
        if ((i / 4) % c.width < c.width / 2) left++;
        else right++;
      }
      return { size: [c.width, c.height], red: [left, right] };
    });
    if (lines.size.join() !== '1280,640' || lines.red.some((n) => n < 300)) throw new Error(`The table's lines are not over the picture in both views: ${JSON.stringify(lines)}`);
    await shot('model lines over a picture');

    // A page imports three by the same name, and gets the same library
    const PAGE = `<!doctype html><meta charset="utf-8"><title>Table</title><h1 id="r">…</h1><script type="module">import * as THREE from 'three';\nimport { OrbitControls } from 'three/addons/controls/OrbitControls.js';\ndocument.getElementById('r').textContent = 'three ' + THREE.REVISION + ' ' + typeof OrbitControls;</script>`;
    await send(page, `#call write_file ${JSON.stringify({ path: 'view.html', content: PAGE })}`);
    await settled(page);
    const tried = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('Text on the page'));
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
    await asking.waitFor();
    // The model's card gets a picture of its view while the question waits
    await until('the option to show a picture of the model', async () => (await asking.getByRole('button', { name: /The model/ }).locator('img').count()) > 0);
    await a11y('question');
    await shot('question');
    // A file shown with an option opens in the pane beside the chat (on a phone, in a sheet over the input box), and the
    // question stays to be answered
    await asking.getByRole('button', { name: /^Open .*table\.glb$/ }).click();
    const pane = page.getByRole('complementary', { name: 'File' });
    await pane.getByText('table.glb', { exact: true }).waitFor();
    await a11y('pane');
    await shot('pane');
    // Edited there, the model is written back as the user saves it: the answer then says the user changed it
    await pane.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = pane.getByRole('region', { name: '3D scene editor' });
    await editor.getByRole('application').waitFor({ timeout: 60_000 });
    await editor.getByRole('button', { name: /^Add/ }).first().click();
    await page.getByRole('menuitem', { name: 'Add sphere' }).click();
    await a11y('editor');
    await shot('editor');
    await saveScene(pane);
    await pane.getByRole('button', { name: 'Done editing' }).click();
    await pane.locator('iframe[title^="3D model"]').waitFor({ timeout: 60_000 });
    await pane.getByRole('button', { name: 'Close', exact: true }).click();
    await pane.waitFor({ state: 'detached' });
    await asking.getByRole('button', { name: /The model/ }).click();
    await latest(page).getByRole('textbox', { name: 'Answer "What wood should it be?" in your own words' }).fill('Pale ash');
    const answered = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('The user answered'));
    await latest(page).getByRole('button', { name: 'Send answer' }).click();
    const told = String(sentMessages(await answered).filter((m) => m.role === 'tool').at(-1)?.content ?? '');
    if (!told.includes('1. "Which one shows the table better?" → "The model" (your recommendation)') || !told.includes('2. "What wood should it be?" → in their own words: "Pale ash"'))
      throw new Error(`The answer did not go back as asked: ${told.slice(0, 400)}`);
    if (!told.includes('The user changed these files before answering; read them again before going on: table.glb')) throw new Error(`The answer did not say the user changed the model: ${told.slice(0, 400)}`);
    await settled(page);
    // The next message tells the model what the user changed in the editor, as the panels show it
    const noted = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('The user changed table.glb in the editor'));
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
    await canvas.waitFor();
    await layer.getByRole('button', { name: 'Front' }).click();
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
    await until('the card to get a picture of the view', async () => (await card.locator('img').count()) > 0);
    // The drag put the focus in the frame, whose keys turn the model: the preview closes by its button
    await layer.getByRole('button', { name: 'Close', exact: true }).click();
    await layer.waitFor({ state: 'detached' });
    await card.locator('img').waitFor();
  }
};

/**
 * A wall 2 m wide and high, its texture red above and blue below, with a camera before it: wall.glb holds the picture,
 * linked.gltf names it beside itself, inline.gltf has it as a data: URI
 */
const WALL = `import { Document, NodeIO } from '@gltf-transform/core';
import { createCanvas } from 'canvas';
import { mkdirSync, writeFileSync } from 'node:fs';

const c = createCanvas(64, 64), g = c.getContext('2d');
g.fillStyle = '#e02010';
g.fillRect(0, 0, 64, 32);
g.fillStyle = '#1030e0';
g.fillRect(0, 32, 64, 32);
const doc = new Document();
const buffer = doc.createBuffer();
const accessor = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
const picture = doc.createTexture('paint').setImage(c.toBuffer('image/png')).setMimeType('image/png').setURI('textures/paint.png');
const wall = doc.createPrimitive()
  .setAttribute('POSITION', accessor('VEC3', new Float32Array([-1, 0, 0, 1, 0, 0, 1, 2, 0, -1, 2, 0])))
  .setAttribute('NORMAL', accessor('VEC3', new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])))
  .setAttribute('TEXCOORD_0', accessor('VEC2', new Float32Array([0, 1, 1, 1, 1, 0, 0, 0])))
  .setIndices(accessor('SCALAR', new Uint16Array([0, 1, 2, 0, 2, 3])))
  .setMaterial(doc.createMaterial('Paint').setBaseColorTexture(picture).setMetallicFactor(0).setRoughnessFactor(1));
const camera = doc.createNode('Front').setTranslation([0, 1, 4]).setCamera(doc.createCamera('Front').setYFov(0.6));
doc.createScene().addChild(doc.createNode('Wall').setMesh(doc.createMesh('Wall').addPrimitive(wall))).addChild(camera);
const io = new NodeIO();
await io.write('wall.glb', doc);
mkdirSync('textures', { recursive: true });
await io.write('linked.gltf', doc);
const { json, resources } = await io.writeJSON(doc);
for (const x of [...json.buffers, ...json.images]) x.uri = 'data:' + (x.mimeType ?? 'application/octet-stream') + ';base64,' + Buffer.from(resources[x.uri]).toString('base64');
writeFileSync('inline.gltf', JSON.stringify(json));
console.log('wrote', json.images.length);
`;

/** The colours at points of a picture (0 to 1 across and down) */
const colours = (page: Parameters<Flow['run']>[0]['page'], src: string, at: [number, number][]) =>
  page.evaluate(
    async ({ src: from, at: points }) => {
      const img = new Image();
      img.src = from;
      await img.decode();
      const c = document.createElement('canvas');
      [c.width, c.height] = [img.naturalWidth, img.naturalHeight];
      const g = c.getContext('2d');
      g?.drawImage(img, 0, 0);
      return points.map(([x, y]) => [...(g?.getImageData(Math.round(x * c.width), Math.round(y * c.height), 1, 1).data ?? [])].slice(0, 3));
    },
    { src, at }
  );

export const modelPictures: Flow = {
  name: 'model-pictures',
  draws3d: true,
  label: "a wall painted with a picture, red above and blue below, that a .glb holds, a .gltf names beside itself and another has as a data: URI: the scene editor, preview_3d, render and the 3D view of the Files tab each draw it, right way up; an editor whose WebGL the browser takes away says so, and draws again",
  // It makes 27 WebGL contexts in half a minute, each view and picture its own. WebKit counts one until its memory is
  // collected (scene-editor/viewport/renderers.ts) and allows 16: on a busy machine it takes the oldest away, a closed view's
  expected: ['There are too many active WebGL contexts on this page', 'WebGL: INVALID_OPERATION: loseContext: context already lost'],
  async run({ page, url, shot }) {
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/wall/make.mjs', content: WALL })}`);
    await settled(page);
    await send(page, bash('node make.mjs'));
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Run', exact: true }).click();
    await latest(page).getByText(/結果: wrote 1/).waitFor({ timeout: 60_000 });
    await settled(page);
    const wrong: string[] = [];
    const check = async (what: string, src: string, at: [number, number][]) => {
      const [above = [], below = []] = await colours(page, src, at);
      const [r = 0, , b = 0] = above;
      const [r2 = 0, , b2 = 0] = below;
      if (r < b + 60 || b2 < r2 + 60) wrong.push(`${what}: ${above.join(',')} above and ${below.join(',')} below`);
    };
    const FILES = ['wall.glb', 'linked.gltf', 'inline.gltf'];
    // By the page's own screenshot, whose <style> the run knows (webkitNoise)
    const seen = async (what: string, on: ReturnType<typeof page.locator>) => {
      const clip = await on.boundingBox();
      if (!clip) throw new Error(`No box for the ${what}`);
      await check(what, `data:image/png;base64,${(await page.screenshot({ clip })).toString('base64')}`, [[0.5, 0.4], [0.5, 0.6]]);
    };
    const pane = page.getByRole('complementary', { name: 'File' });
    await unfoldChanges(page);
    for (const file of FILES) {
      await latest(page).getByRole('button', { name: `Open wall/${file}` }).click();
      await pane.getByText(file, { exact: true }).waitFor();
      await pane.getByRole('button', { name: 'Edit', exact: true }).click();
      const view = pane.getByRole('region', { name: '3D scene editor' }).getByRole('application');
      await view.waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1500);
      await seen(`editor ${file}`, view);
      if (file === 'wall.glb') {
        await shot('a picture in a model, editor');
        // The browser takes the view's contexts away and gives them back; then away for good, and the button makes others
        // (what takes a context away does it once: it goes with the context)
        const lose = () =>
          view.evaluateHandle((overlay) => {
            const contexts = [...(overlay.parentElement?.querySelectorAll('canvas') ?? [])].flatMap((c) => c.getContext('webgl2')?.getExtension('WEBGL_lose_context') ?? []);
            for (const c of contexts) c.loseContext();
            return contexts;
          });
        const said = pane.getByRole('alert').filter({ hasText: 'the browser stopped drawing 3D' });
        const taken = await lose();
        await said.waitFor();
        await taken.evaluate((contexts) => contexts.forEach((c) => c.restoreContext()));
        await said.waitFor({ state: 'detached' });
        await page.waitForTimeout(500);
        await seen('editor after its context came back', view);
        await lose();
        await said.getByRole('button', { name: 'Show again' }).click();
        await said.waitFor({ state: 'detached' });
        await page.waitForTimeout(500);
        await seen('editor made again', view);
        // (last: the shot's change of size makes the view anew)
        await lose();
        await said.waitFor();
        await shot('the editor while the browser draws no 3D');
        await said.waitFor({ state: 'detached' });
      }
      await pane.getByRole('button', { name: 'Done editing' }).click();
      await pane.getByRole('button', { name: 'Close', exact: true }).click();
      await pane.waitFor({ state: 'detached' });
    }

    await pickModel(page, 'Mock Anonymized Frontier');
    for (const file of FILES) {
      await send(page, `#call preview_3d ${JSON.stringify({ path: file, views: ['front'] })}`);
      const views = latest(page).getByRole('img', { name: `wall/${file} seen from each side` }).first();
      await views.waitFor({ timeout: 60_000 });
      await settled(page);
      await check(`preview_3d ${file}`, await views.evaluate((img: HTMLImageElement) => img.src), [[0.5, 0.4], [0.5, 0.6]]);
      if (file === 'wall.glb') await shot('a picture in a model, preview_3d');
      // The picture render wrote, read as a data: URL by a script that prints it: small, so that the path tracer's
      // picture, whose noise a PNG hardly packs, fits in the output the shell keeps whole
      await send(page, bash(`render ${file} --shot Front --size 32x24 -o shot.png && base64 -w0 shot.png`));
      const said = latest(page).locator('pre').filter({ hasText: 'iVBOR' }).first();
      await said.waitFor({ timeout: 60_000 });
      await check(`render ${file}`, `data:image/png;base64,${/iVBOR[\w+/=]+/.exec((await said.textContent()) ?? '')?.[0] ?? ''}`, [[0.5, 0.35], [0.5, 0.65]]);
      await settled(page);
    }

    await openFilesTab(page);
    const main = page.getByRole('main');
    await main.getByText('wall', { exact: true }).click();
    const layer = previewLayer(page);
    for (const file of FILES) {
      await main.getByText(file, { exact: true }).click();
      const frame = layer.frameLocator('iframe[src*="/sandbox/"]');
      await frame.getByRole('img', { name: /^3D model\./ }).waitFor();
      // Its first frame fades in, and it turns to the side over a moment
      await until('the view to be shown', () => frame.locator('canvas').evaluate((c) => getComputedStyle(c).opacity === '1'));
      await layer.getByRole('button', { name: 'Front' }).click();
      await page.waitForTimeout(500);
      await seen(`3D view ${file}`, frame.locator('canvas'));
      if (file === 'wall.glb') await shot('a picture in a model, 3D view');
      await layer.getByRole('button', { name: 'Close', exact: true }).click();
      await layer.waitFor({ state: 'detached' });
    }
    if (wrong.length) throw new Error(`Not painted: ${wrong.join('; ')}`);
  }
};

/** Run in every frame: a WebGPU device goes at its submission `loseAt`, and the frame's WebGL contexts with it, as where the browser's GPU process ends */
function losingGpu() {
  const contexts: WebGL2RenderingContext[] = [];
  const context = HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    value(this: HTMLCanvasElement, ...given: Parameters<typeof context>) {
      const got = context.apply(this, given);
      if (got instanceof WebGL2RenderingContext) contexts.push(got);
      return got;
    }
  });
  if (!('GPUAdapter' in self)) return;
  // (on the prototypes: WebKit makes the object of a device's queue anew, without what was put on it)
  const requestDevice = GPUAdapter.prototype.requestDevice;
  const submit = GPUQueue.prototype.submit;
  let device: GPUDevice | undefined;
  let left = 0;
  GPUAdapter.prototype.requestDevice = async function (d) {
    device = await requestDevice.call(this, d);
    left = Number(Reflect.get(self, 'loseAt') ?? 1);
    return device;
  };
  GPUQueue.prototype.submit = function (buffers) {
    submit.call(this, buffers);
    if ((left -= 1) !== 0) return;
    device?.destroy();
    for (const gl of contexts) gl.getExtension('WEBGL_lose_context')?.loseContext();
  };
}

export const gpuLost: Flow = {
  name: 'gpu-lost',
  draws3d: true,
  pathTracer: true,
  label:
    "the GPU is lost while the path tracer draws, the WebGL context with it: render's picture is drawn by three.js in another, not blank, and the line says why → the next picture is not path traced, and says why → after a reload, lost partway through a video: the video is made by three.js",
  async run({ newContext, url }) {
    // (a phone's browser: where this happened, and in Chromium the one of the two that has WebGPU)
    const page = await (await newContext({ phone: true })).newPage();
    await page.addInitScript(losingGpu);
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/wall/make.mjs', content: WALL })}`);
    await settled(page);
    await send(page, bash('node make.mjs'));
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Run', exact: true }).click();
    await latest(page).getByText(/結果: wrote 1/).waitFor({ timeout: 60_000 });
    await settled(page);
    const gpu = await page.evaluate(async () => 'gpu' in navigator && !!(await navigator.gpu.requestAdapter()));
    for (const [i, why] of [/The GPU was lost[^(]*\)/, /The GPU was lost.* \(path tracing an earlier picture; it is not tried again until the app is reloaded\)/].entries()) {
      await send(page, bash(`render wall.glb --shot Front --size 32x24 -o shot${i}.png && base64 -w0 shot${i}.png`));
      const said = latest(page).locator('pre').filter({ hasText: 'iVBOR' }).first();
      await said.waitFor({ timeout: 60_000 });
      const text = (await said.textContent()) ?? '';
      const [above = [], below = []] = await colours(page, `data:image/png;base64,${/iVBOR[\w+/=]+/.exec(text)?.[0] ?? ''}`, [[0.5, 0.35], [0.5, 0.65]]);
      if (!(gpu ? why : /path traced with \d+ samples?\)|rasterized, without shadows or refraction: this browser draws WebGL2 without a GPU/).test(text)) throw new Error(`The line does not say why it was rasterized: ${text.slice(0, 200)} (${above.join(',')} above and ${below.join(',')} below)`);
      if ((above[0] ?? 0) < (above[2] ?? 0) + 60 || (below[2] ?? 0) < (below[0] ?? 0) + 60) throw new Error(`Not painted: ${above.join(',')} above and ${below.join(',')} below`);
      await settled(page);
    }

    if (!gpu || !(await page.evaluate(async () => typeof VideoEncoder !== 'undefined' && (await VideoEncoder.isConfigSupported({ codec: 'avc1.42e028', width: 160, height: 120 })).supported))) return;
    await page.addInitScript(() => Reflect.set(self, 'loseAt', 30));
    await page.reload();
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/wall/scene.gltf', content: flight() })}`);
    await settled(page);
    await send(page, bash('render scene.gltf --frames 0-11 --samples 2 --size 160x120 -o fly.mp4 &'));
    await page.getByRole('button', { name: 'Play the video' }).waitFor({ timeout: 120_000 });
    await settled(page);
    const told = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('And another'));
    await send(page, 'And another');
    const text = JSON.stringify(sentMessages(await told).at(-1)?.content);
    if (!/12 frames, .*rasterized.*The GPU was lost/.test(text)) throw new Error(`The model is not told that the video was rasterized, and why: ${/12 frames.{0,300}/.exec(text)?.[0] ?? text}`);
  }
};

export const renderWebgl2: Flow = {
  name: 'render-webgl2',
  draws3d: true,
  pathTracer: true,
  label: "in a browser without WebGPU, render's picture is path traced by WebGL2, or by three.js at once where the browser draws without a GPU, and is painted as the wall is",
  async run({ page, url }) {
    // (in every frame: the sandbox's page draws)
    await page.addInitScript(() => Reflect.deleteProperty(Navigator.prototype, 'gpu'));
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/wall/make.mjs', content: WALL })}`);
    await settled(page);
    await send(page, bash('node make.mjs'));
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Run', exact: true }).click();
    await latest(page).getByText(/wrote 1/).first().waitFor({ timeout: 60_000 });
    await settled(page);
    await send(page, bash('render wall.glb --shot Front --size 32x24 -o shot.png && base64 -w0 shot.png'));
    const said = latest(page).locator('pre').filter({ hasText: 'iVBOR' }).first();
    await said.waitFor({ timeout: 60_000 });
    const text = (await said.textContent()) ?? '';
    if (!/\((32×24 px, )?(path traced with \d+ samples?|rasterized, without shadows or refraction: this browser draws WebGL2 without a GPU)\)/.test(text)) throw new Error(`The line does not say that WebGL2 path traced the picture, or why not: ${text.slice(0, 300)}`);
    const [above = [], below = []] = await colours(page, `data:image/png;base64,${/iVBOR[\w+/=]+/.exec(text)?.[0] ?? ''}`, [[0.5, 0.35], [0.5, 0.65]]);
    if ((above[0] ?? 0) < (above[2] ?? 0) + 60 || (below[2] ?? 0) < (below[0] ?? 0) + 60) throw new Error(`Not painted: ${above.join(',')} above and ${below.join(',')} below`);
    await settled(page);
  }
};

/** A thing of a scene: a box where it stands, its size, and the material it is made of */
type Thing = [name: string, at: number[], size: number[], material: number];

/** A .gltf of boxes, whole in its JSON, as a model writes one by hand */
export function boxScene(things: Thing[], colors: [name: string, color: number[]][]): string {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let axis = 0; axis < 3; axis++)
    for (const side of [-1, 1]) {
      const first = positions.length / 3;
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const p = [0, 0, 0];
        p[axis] = side / 2;
        p[(axis + 1) % 3] = (side * (u ?? 0)) / 2;
        p[(axis + 2) % 3] = (v ?? 0) / 2;
        positions.push(...p);
        normals.push(...[0, 1, 2].map((i) => (i === axis ? side : 0)));
      }
      indices.push(...[0, 1, 2, 0, 2, 3].map((i) => first + i));
    }
  const bin = Buffer.concat([Buffer.from(new Float32Array([...positions, ...normals]).buffer), Buffer.from(new Uint16Array(indices).buffer)]);
  return JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: things.map((_, i) => i) }],
    nodes: things.map(([name, translation, scale, material]) => ({ name, translation, scale, mesh: material })),
    meshes: colors.map(([name], material) => ({ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material }] })),
    materials: colors.map(([name, color]) => ({ name, pbrMetallicRoughness: { baseColorFactor: [...color, 1], metallicFactor: 0, roughnessFactor: 0.6 } })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR' }
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 288 },
      { buffer: 0, byteOffset: 288, byteLength: 288 },
      { buffer: 0, byteOffset: 576, byteLength: 72 }
    ],
    buffers: [{ byteLength: bin.length, uri: `data:application/octet-stream;base64,${bin.toString('base64')}` }]
  });
}

const WOOD: [string, number[]] = ['Wood', [0.35, 0.2, 0.1]];
const CLOTH: [string, number[]] = ['Cloth', [0.1, 0.25, 0.5]];
const FLOOR: Thing = ['Floor', [0, -0.02, 0], [4, 0.04, 3], 0];
/** A room before and after a model's change: the vase gone, the chair moved, a lamp added, the cloth in another colour */
export const ROOM = boxScene([FLOOR, ['Table', [0, 0.35, 0], [1.4, 0.7, 0.8], 0], ['Vase', [0, 0.85, 0], [0.2, 0.3, 0.2], 1], ['Chair', [-1.3, 0.25, 0.3], [0.5, 0.5, 0.5], 1]], [WOOD, CLOTH]);
export const ROOM_CHANGED = boxScene([FLOOR, ['Table', [0, 0.35, 0], [1.4, 0.7, 0.8], 0], ['Chair', [0.2, 0.25, 1.1], [0.5, 0.5, 0.5], 1], ['Lamp', [1.4, 0.6, -0.4], [0.2, 1.2, 0.2], 0]], [WOOD, ['Cloth', [0.6, 0.1, 0.1]]]);

/** Saves the scene in the pane's editor, which then has nothing more to save */
async function saveScene(pane: ReturnType<Page['locator']>) {
  const save = pane.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await until('the scene to be saved', () => save.isDisabled());
}

export const sceneSave: Flow = {
  name: 'scene-save',
  draws3d: true,
  label:
    "a scene edited reaches its file only when the user saves it: Save is on while something is unsaved, and undoing turns it off → a message being written says that the AI does not know the changes yet, and is sent without them → done, closing the pane and opening another file ask first (Cancel keeps the scene, Discard drops the changes), and so does leaving the page; another conversation, another screen and the model writing the file keep them unsaved → ⌘S / Ctrl+S saves, once, and the next message tells the model",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    const write = (content: string) => send(page, `#call write_file ${JSON.stringify({ path: '/user/room/scene.gltf', content })}`);
    await write(ROOM);
    await settled(page);
    await unfoldChanges(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/room/notes.md', content: 'Notes' })}`);
    await settled(page);
    await unfoldChanges(page);
    const pane = page.getByRole('complementary', { name: 'File' });
    const editor = pane.getByRole('region', { name: '3D scene editor' });
    const save = pane.getByRole('button', { name: 'Save', exact: true });
    const done = pane.getByRole('button', { name: 'Done editing' });
    const objects = editor.getByRole('list', { name: 'Objects' });
    const x = editor.getByRole('slider', { name: 'Position X', exact: true });
    const at = async () => Number(await x.getAttribute('aria-valuenow'));
    const open = page.getByRole('button', { name: 'Open room/scene.gltf' }).first();
    const edit = async () => {
      await pane.getByRole('button', { name: 'Edit', exact: true }).click();
      await editor.getByRole('application').waitFor({ timeout: 60_000 });
    };
    const choose = async (name: string) => {
      if (!(await objects.isVisible())) await editor.getByRole('button', { name: 'Scene', exact: true }).click();
      await objects.getByRole('button', { name }).click();
      if (!(await x.isVisible())) await editor.getByRole('button', { name: 'Object', exact: true }).click();
    };
    const move = async (steps = 5) => {
      await choose('Table');
      await x.focus();
      for (let i = 0; i < steps; i++) await x.press('ArrowRight');
    };
    /** The user messages' texts of the request a message makes */
    const sentWith = async (text: string) => {
      const asked = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes(text));
      await send(page, text);
      const said = JSON.stringify(sentMessages(await asked).at(-1)?.content);
      await settled(page);
      return said;
    };
    await open.click();
    await edit();
    if (await save.isEnabled()) throw new Error('There is something to save before anything is changed');
    await choose('Table');
    const from = await at();

    // Undone, there is nothing to save
    await move(1);
    await until('something to save', () => save.isEnabled());
    await editor.getByRole('button', { name: 'Undo' }).click();
    await until('nothing to save once undone', () => save.isDisabled());

    // Said where a message is written, and the message goes without them
    await move();
    const to = await at();
    if (to === from) throw new Error('The table did not move');
    await shot('a scene changed');
    const note = page.getByRole('status').getByText("The AI won't know your changes to the scene until you save them.");
    if (await note.isVisible()) throw new Error('The input box speaks of unsaved changes though nothing is written in it');
    await composer(page).fill('What is on the table?');
    await note.waitFor();
    await a11y('unsaved changes');
    await shot('unsaved changes');
    const without = await sentWith('What is on the table?');
    if (without.includes('The user changed')) throw new Error(`The model is told of what is not saved: ${without.slice(0, 600)}`);
    await until('the changes still unsaved', () => save.isEnabled());

    // Asked before they go
    await done.click();
    await answerDiscard(page, false);
    await pane.getByRole('button', { name: 'Close', exact: true }).click();
    await answerDiscard(page, false);
    await page.getByRole('button', { name: 'Open room/notes.md' }).first().click();
    await answerDiscard(page, false);
    await choose('Table');
    if ((await at()) !== to) throw new Error('A change kept is gone');
    const leaving = page.waitForEvent('dialog');
    // (the page stays: the reload is not waited for)
    const reload = page.reload({ timeout: 5000 }).catch(() => null);
    const ask = await leaving;
    if (ask.type() !== 'beforeunload') throw new Error(`Leaving the page asks with ${ask.type()}`);
    await ask.dismiss();
    await reload;

    // Kept while another conversation or another screen shows
    const { hash } = new URL(page.url());
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await choose('Table');
    if ((await at()) !== to) throw new Error('Another conversation lost the changes');
    await openFilesTab(page);
    await editor.waitFor({ state: 'detached' });
    await page.evaluate((to) => (location.hash = to), hash);
    await editor.getByRole('application').waitFor({ timeout: 60_000 });
    await until('the changes unsaved after another screen', () => save.isEnabled());
    await choose('Table');
    if ((await at()) !== to) throw new Error('Another screen lost the changes');

    // Dropped, the file is as it was
    await done.click();
    await answerDiscard(page, true);
    await edit();
    await choose('Table');
    if ((await at()) !== from) throw new Error('Discarded changes are in the scene');
    if (await save.isEnabled()) throw new Error('Discarded changes are still to be saved');

    // The model's version keeps what is unsaved so; saved by the keys, from the input box too, it goes with the next message
    await move();
    await write(ROOM_CHANGED);
    await settled(page);
    await editor.getByRole('button', { name: /^AI changes: / }).waitFor();
    if (!(await save.isEnabled())) throw new Error("The model's version made the user's changes saved");
    await choose('Table');
    if ((await at()) !== to) throw new Error("The model's version took the user's change away");
    await composer(page).focus();
    await page.keyboard.press('ControlOrMeta+s');
    await page.getByText('Saved', { exact: true }).waitFor();
    await until('nothing left to save', () => save.isDisabled());
    const told = await sentWith('I moved the table');
    if (!told.includes('The user changed scene.gltf in the editor') || !told.includes('- object \\"Table\\": translation')) throw new Error(`The model is not told of what was saved: ${told.slice(0, 900)}`);
    if (told.includes('Lamp')) throw new Error(`The model is told of its own change: ${told.slice(0, 900)}`);
    await done.click();
    await pane.locator('iframe[title^="3D model"]').waitFor({ timeout: 60_000 });
  }
};

export const sceneTogether: Flow = {
  name: 'scene-together',
  draws3d: true,
  label:
    'a model writes a scene, opened from its answer and edited in the pane → the vase, selected, is pointed at: the input box shows it, and the message sent names it to the model as "this" → the model writes the scene again: the editor says what changed (the list: a lamp added, the vase deleted, the chair moved, the cloth in another colour) and marks it in the view → the user adds a sphere, then takes the model\'s changes back as one thing: the vase is back, the lamp gone, the sphere stays → undo brings them back, redo takes them back again → the next message tells the model they were taken back',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    const write = (content: string) => send(page, `#call write_file ${JSON.stringify({ path: '/user/room/scene.gltf', content })}`);
    await write(ROOM);
    await settled(page);
    await unfoldChanges(page);
    await latest(page).getByRole('button', { name: 'Open room/scene.gltf' }).click();
    const pane = page.getByRole('complementary', { name: 'File' });
    await pane.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = pane.getByRole('region', { name: '3D scene editor' });
    await editor.getByRole('application').waitFor({ timeout: 60_000 });

    // Pointed at: chosen in the scene's list, shown in the input box, named to the model before the text
    const point = editor.getByRole('button', { name: 'Ask about this' });
    if (await point.count()) throw new Error('With nothing selected there is something to point at');
    const objects = editor.getByRole('list', { name: 'Objects' });
    if (!(await objects.isVisible())) await editor.getByRole('button', { name: 'Scene', exact: true }).click();
    await objects.getByRole('button', { name: 'Vase' }).click();
    await point.click();
    const chip = page.getByText('This: Vase', { exact: true });
    await chip.waitFor();
    await a11y('pointed at');
    await shot('pointed at');
    const asked = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('Make this bigger'));
    await send(page, 'Make this bigger');
    const text = JSON.stringify(sentMessages(await asked).at(-1)?.content);
    if (!text.includes('[Selected in the 3D view, meant by \\"this\\": object \\"Vase\\" in /user/room/scene.gltf]')) throw new Error(`The message did not say what "this" is: ${text.slice(0, 600)}`);
    await settled(page);
    // Gone from the input box, shown with the message sent
    if ((await chip.count()) !== 1) throw new Error('What was pointed at does not show once, with the message');

    // The model's change, told by thing and marked in the view
    await write(ROOM_CHANGED);
    await settled(page);
    const changes = editor.getByRole('button', { name: 'AI changes: 4' });
    await changes.waitFor();
    await until('the marks in the view', () => editor.locator('[data-marks] p').evaluateAll((l) => l.filter((x) => x instanceof HTMLElement && x.style.visibility === 'visible').length >= 2));
    await a11y('model changed the scene');
    await shot('model changed the scene');
    await changes.click();
    const list = page.getByRole('dialog', { name: "The AI's changes" });
    for (const row of [/^Lamp\s*Added$/, /^Vase\s*Deleted$/, /^Chair\s*Moved$/, /^Cloth\s*→?\s*Color$/]) await list.getByRole('listitem').filter({ hasText: row }).waitFor();
    await a11y('list of the changes');
    await shot('list of the changes');
    await page.keyboard.press('Escape');

    // Taken back as one thing, the user's own sphere kept
    await editor.getByRole('button', { name: /^Add/ }).first().click();
    await page.getByRole('menuitem', { name: 'Add sphere' }).click();
    // A selection made by an edit or its undo turns the panel from the scene's list to the object
    const names = async () => {
      if (!(await objects.isVisible())) await editor.getByRole('button', { name: 'Scene', exact: true }).click();
      return (await objects.getByRole('button').allTextContents()).filter(Boolean).sort().join(' ');
    };
    await until('the sphere in the scene', async () => (await names()).includes('Sphere'));
    await editor.getByRole('button', { name: 'Take back', exact: true }).click();
    await editor.getByText("The AI's changes are taken back.").waitFor();
    await until('the scene without the changes', async () => (await names()) === 'Chair Floor Sphere Table Vase');
    await a11y('taken back');
    await shot('taken back');
    await editor.getByRole('button', { name: 'Undo' }).click();
    await changes.waitFor();
    await until('the changes back', async () => (await names()) === 'Chair Floor Lamp Sphere Table');
    await editor.getByRole('button', { name: 'Redo' }).click();
    await until('the changes taken back again', async () => (await names()) === 'Chair Floor Sphere Table Vase');
    await saveScene(pane);

    const noted = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('The user took back what your last answer changed in scene.gltf'));
    await send(page, 'Keep it as it was');
    const note = JSON.stringify(sentMessages(await noted).at(-1)?.content);
    for (const line of ['object \\"Vase\\": added', 'object \\"Lamp\\": removed', 'object \\"Sphere\\": added']) if (!note.includes(line)) throw new Error(`The note does not say ${line}: ${note.slice(0, 900)}`);
    await settled(page);
  }
};

/**
 * Each request of the answers from here on waits until it is let go, or stopped (in the key vault, which makes them:
 * WebKit gives Playwright no request of a page with a Service Worker)
 */
async function holdAnswers(page: Page) {
  const keyVault = found(page.frames().find((f) => new URL(f.url()).pathname.endsWith('/vault/')), 'the key vault');
  const held = await keyVault.evaluateHandle(() => {
    const real = window.fetch;
    const requests: { sent: number; go: (() => void)[] } = { sent: 0, go: [] };
    window.fetch = async (input, init) => {
      if (String(input instanceof Request ? input.url : input).endsWith('/chat/completions')) {
        requests.sent++;
        await new Promise<void>((go) => {
          requests.go.push(go);
          init?.signal?.addEventListener('abort', () => go());
        });
      }
      return real(input, init);
    };
    return requests;
  });
  const sent = () => held.evaluate((h) => h.sent);
  const letGo = () => held.evaluate((h) => h.go.shift()?.());
  return { sent, letGo };
}

export const sceneLocked: Flow = {
  name: 'scene-locked',
  draws3d: true,
  label:
    'a scene is edited while a model answers: a number being typed as the model writes the scene is not lost, and once it is typed the scene is locked, which its view says → dragging a number, a key on one, Undo and Delete change nothing: a dialog where each was tried says why, and Esc gives the focus back; choosing an object goes on → "Stop the AI and edit" in it stops the answer, and the number can be dragged → the next answer locks the scene again, the lock goes as it ends, and undo takes back what it changed',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    const write = (content: string) => send(page, `#call write_file ${JSON.stringify({ path: '/user/room/scene.gltf', content })}`);
    await write(ROOM);
    await settled(page);
    await unfoldChanges(page);
    await latest(page).getByRole('button', { name: 'Open room/scene.gltf' }).click();
    const pane = page.getByRole('complementary', { name: 'File' });
    await pane.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = pane.getByRole('region', { name: '3D scene editor' });
    const view = editor.getByRole('application');
    await view.waitFor({ timeout: 60_000 });
    const objects = editor.getByRole('list', { name: 'Objects' });
    const choose = async (name: string) => {
      if (!(await objects.isVisible())) await editor.getByRole('button', { name: 'Scene', exact: true }).click();
      await objects.getByRole('button', { name }).click();
      if (!(await x.isVisible())) await editor.getByRole('button', { name: 'Object', exact: true }).click();
    };
    const x = editor.getByRole('slider', { name: 'Position X', exact: true });
    const at = async () => Number(await x.getAttribute('aria-valuenow'));
    const locked = editor.getByRole('status').getByText('Editing waits until the AI is done');
    const answer = page.getByRole('dialog', { name: 'Editing waits until the AI is done' });
    await choose('Table');

    const { sent, letGo } = await holdAnswers(page);

    // Typed as the model writes: kept, and then the lock
    await write(ROOM_CHANGED);
    await until('the first request', async () => (await sent()) === 1);
    await x.click();
    const typed = editor.getByRole('textbox', { name: 'Position X' });
    await typed.fill('0.5');
    await letGo();
    await until("the request with the write's result", async () => (await sent()) === 2);
    if (await locked.count()) throw new Error('The scene is locked while a number is typed');
    if ((await typed.inputValue()) !== '0.5') throw new Error('What was typed is gone');
    await typed.press('Enter');
    await locked.waitFor();
    await until("the model's lamp", async () => {
      await choose('Lamp');
      return true;
    });
    await choose('Table');
    await until('the number typed', async () => (await at()) === 0.5);
    await a11y('locked');
    await shot('locked');
    // At a phone's size the pane is another, which opens with nothing selected
    await choose('Table');

    // Tried: told where, nothing changed
    const box = found(await x.boundingBox(), 'the field');
    await page.mouse.move(box.x + 20, box.y + 8);
    await page.mouse.down();
    await answer.waitFor();
    await page.mouse.move(box.x + 60, box.y + 8);
    await page.mouse.up();
    await shot('an edit tried while locked', { phone: false });
    await a11y('an edit tried while locked');
    await choose('Table');
    await x.focus();
    await page.keyboard.press('ArrowRight');
    await answer.waitFor();
    await page.keyboard.press('Escape');
    await until('the focus back on the number', () => x.evaluate((el) => el === document.activeElement));
    await page.keyboard.press('Delete');
    await answer.waitFor();
    await page.keyboard.press('Escape');
    await answer.waitFor({ state: 'detached' });
    await editor.getByRole('button', { name: 'Undo' }).click();
    await answer.waitFor();
    if ((await at()) !== 0.5) throw new Error('An edit was made while the scene was locked');

    // The one way in
    await answer.getByRole('button', { name: 'Stop the AI and edit' }).click();
    await locked.waitFor({ state: 'detached' });
    await settled(page);
    await letGo();
    await editor.getByRole('button', { name: /^AI changes: / }).waitFor();
    await page.mouse.move(box.x + 20, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + 8);
    await page.mouse.up();
    if ((await at()) === 0.5) throw new Error('The number was not dragged once the model was stopped');
    const mine = await at();
    await shot('edited after stopping the model');
    await choose('Table');

    // The next answer: locked until it ends by itself, then undone
    await write(ROOM);
    await until('the next answer', async () => (await sent()) === 3);
    await letGo();
    await locked.waitFor();
    await until("the request with the next write's result", async () => (await sent()) === 4);
    await letGo();
    await locked.waitFor({ state: 'detached' });
    await settled(page);
    await until("the user's own number undone with what the model wrote", async () => {
      await editor.getByRole('button', { name: 'Undo' }).click();
      return (await at()) === mine;
    });
    await shot('undone once it ended');
  }
};

/** A post turned a quarter, a sign fixed to it two meters along its own X, and a stone apart from both */
const POST = boxScene([['Post', [0, 0.5, 0], [1, 1, 1], 0], ['Sign', [2, 0, 0], [1, 1, 1], 1], ['Stone', [2, 0.5, 0], [1, 1, 1], 0]], [WOOD, CLOTH])
  .replace('"nodes":[0,1,2]', '"nodes":[0,2]')
  .replace('"name":"Post",', `"name":"Post","rotation":[0,${Math.SQRT1_2},0,${Math.SQRT1_2}],"children":[1],`);

/** The room seen from a camera that goes round it by a quarter in five seconds */
function flight(seconds = 5): string {
  const scene = fieldsOf(JSON.parse(ROOM));
  const nodes = listOf(scene.nodes);
  const views = listOf(scene.bufferViews);
  const accessors = listOf(scene.accessors);
  const [halfSin, halfCos] = [Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)];
  const bin = Buffer.from(new Float32Array([0, seconds, 0, 0, 0, 1, 0, halfSin * 2 * halfCos, 0, halfCos ** 2 - halfSin ** 2]).buffer);
  return JSON.stringify({
    ...scene,
    scenes: [{ nodes: [...nodes.keys(), nodes.length + 1] }],
    cameras: [{ type: 'perspective', perspective: { yfov: 0.7, znear: 0.1 } }],
    nodes: [...nodes, { name: 'Camera', camera: 0, translation: [0, 1.6, 5], rotation: [-0.12, 0, 0, 0.993] }, { name: 'Rig', children: [nodes.length] }],
    buffers: [...listOf(scene.buffers), { byteLength: bin.length, uri: `data:application/octet-stream;base64,${bin.toString('base64')}` }],
    bufferViews: [...views, { buffer: 1, byteOffset: 0, byteLength: 8 }, { buffer: 1, byteOffset: 8, byteLength: 32 }],
    accessors: [...accessors, { bufferView: views.length, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [seconds] }, { bufferView: views.length + 1, componentType: 5126, count: 2, type: 'VEC4' }],
    animations: [{ name: 'Flight', samplers: [{ input: accessors.length, output: accessors.length + 1 }], channels: [{ sampler: 0, target: { node: nodes.length + 1, path: 'rotation' } }] }]
  });
}

export const sceneExport: Flow = {
  name: 'scene-export',
  draws3d: true,
  label:
    "a scene that moves, opened in the editor: Export video says what it will be (size, stretch, time) → started, the scene's file shows how it goes, also with the editor closed, and the line above the input box once the file is closed → stopped, nothing is left → a shorter one is made: it opens from the scene, is a new file beside it, and the next message lists the file but tells the model of no task → put away",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    // Long enough not to end before it is stopped
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/room/scene.gltf', content: flight(60) })}`);
    await settled(page);
    await unfoldChanges(page);
    await latest(page).getByRole('button', { name: 'Open room/scene.gltf' }).click();
    const pane = page.getByRole('complementary', { name: 'File' });
    const edit = async () => {
      await pane.getByRole('button', { name: 'Edit', exact: true }).click();
      await pane.getByRole('application').waitFor({ timeout: 60_000 });
    };
    await edit();
    const dialog = page.getByRole('dialog', { name: 'Export video' });
    const ask = () => pane.getByRole('button', { name: 'Export video…' }).click();
    const start = dialog.getByRole('button', { name: 'Export', exact: true });
    await ask();
    await dialog.getByText('960×720, 24 fps, 60 s').waitFor();
    await shot('a video asked for', { phone: false });
    if (!(await page.evaluate(async () => typeof VideoEncoder !== 'undefined' && (await VideoEncoder.isConfigSupported({ codec: 'avc1.42e028', width: 640, height: 480 })).supported))) {
      await dialog.getByRole('alert').getByText("This browser can't make a video").waitFor();
      if (await start.isEnabled()) throw new Error('A video this browser cannot make can be started');
      return;
    }
    await a11y('a video asked for');
    // Where the check ran, it went through a phone's width, which draws the editor anew without the dialog
    if (await dialog.isVisible()) await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await ask();
    await dialog.getByRole('tab', { name: '1080p' }).click();
    await dialog.getByText('1440×1080, 24 fps, 60 s').waitFor();
    await start.click();
    await dialog.waitFor({ state: 'detached' });

    // Under way with the editor closed, and with the pane closed too: said once, by the file where it is open
    const running = pane.getByText('Make a video of a 3D scene');
    await running.waitFor();
    await a11y('a video under way');
    await shot('a video under way');
    await pane.getByRole('button', { name: 'Done editing' }).click();
    await running.waitFor();
    const line = page.getByRole('button', { expanded: false }).filter({ hasText: 'Making a video of a 3D scene' });
    if (await line.count()) throw new Error('The line above the input box says what the open file says');
    await pane.getByRole('button', { name: 'Close', exact: true }).click();
    await line.waitFor();
    await shot('a video under way, its scene closed');
    await line.click();
    await page.getByRole('dialog', { name: 'Running tasks' }).getByRole('button', { name: /^Show: / }).click();
    await running.waitFor();
    await line.waitFor({ state: 'detached' });
    await pane.getByRole('button', { name: 'Stop', exact: true }).click();
    await running.waitFor({ state: 'detached' });

    await edit();
    await ask();
    await dialog.getByRole('tab', { name: '480p' }).click();
    const last = dialog.getByLabel('Last frame');
    await last.press('Enter');
    await last.fill('7');
    await last.press('Enter');
    await dialog.getByText('640×480, 24 fps, 0.3 s').waitFor();
    await start.click();
    await pane.getByRole('button', { name: 'Play scene.mp4' }).click({ timeout: 120_000 });
    await page.getByRole('dialog').getByText('scene.mp4').first().waitFor();
    const made = page.getByRole('dialog').locator('video');
    // (to its end: WebKit logs an error for a video closed while it still reads its file)
    await until('the video to have played as asked for', () => made.evaluate((v) => v instanceof HTMLVideoElement && v.ended && v.videoWidth === 640 && v.videoHeight === 480 && Math.abs(v.duration - 8 / 24) < 0.05));
    await page.keyboard.press('Escape');
    await shot('a video made');
    await a11y('a video made');
    const asked = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('Thank you'));
    await send(page, 'Thank you');
    const told = JSON.stringify(sentMessages(await asked).at(-1)?.content);
    // Its file is listed as any other in the working folder
    if (!told.includes('scene.mp4') || /\bTask \d|ended after/.test(told)) throw new Error(`The model is told of a video the user made: ${told.slice(0, 800)}`);
    await pane.getByRole('button', { name: 'Dismiss' }).click();
    await running.waitFor({ state: 'detached' });
  }
};

export const sceneVideo: Flow = {
  name: 'scene-video',
  draws3d: true,
  label:
    "a model's line starts a video of a scene's animation: it goes on as a task under the line's card after the answer, then plays there with the frames asked for, and the next message tells the model → two longer ones: one runs and one waits, the line above the input box lists both, jobs gives them to the model and kill stops one → a reload shows the one that ran as interrupted, and nothing is started again",
  async run({ page, url, a11y, focus, shot }) {
    const bash = (command: string) => send(page, `#call bash ${JSON.stringify({ command })}`);
    // A running task's card has a Stop button too: the input box's is Send again
    const idle = () => page.getByRole('button', { name: 'Send', exact: true }).waitFor();
    const line = page.getByRole('button', { expanded: false }).filter({ hasText: /Making a video of a 3D scene|\d running/ });
    const card = (out: string) => page.locator('[data-message-id]').filter({ hasText: 'Make a video of a 3D scene' }).filter({ hasText: out });
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/room/scene.gltf', content: flight() })}`);
    await idle();
    if (!(await page.evaluate(async () => typeof VideoEncoder !== 'undefined' && (await VideoEncoder.isConfigSupported({ codec: 'avc1.42e028', width: 160, height: 120 })).supported))) {
      // Said, and nothing is started
      await bash('render scene.gltf --frames 0-7 --size 160x120 -o fly.mp4 &');
      await latest(page).getByText(/Not started: render scene\.gltf .* This browser cannot make an H\.264 video/).first().waitFor();
      return;
    }
    await bash('render scene.gltf --frames 0-11 --samples 2 --size 160x120 -o fly.mp4 &');
    await latest(page).getByText(/\[Task 1 started: render scene\.gltf/).first().waitFor();
    await idle();
    await card('fly.mp4').getByRole('button', { name: 'Play the video' }).click({ timeout: 120_000 });
    const video = card('fly.mp4').locator('video');
    await until('the video to play as asked for', () => video.evaluate((v) => v instanceof HTMLVideoElement && v.videoWidth === 160 && v.videoHeight === 120 && Math.abs(v.duration - 0.5) < 0.05 && v.currentTime > 0));
    await shot('made');
    await a11y('a video of a scene');
    const told = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('And another'));
    await send(page, 'And another');
    const text = JSON.stringify(sentMessages(await told).at(-1)?.content);
    if (!/Task 1 \(.{0,8}render scene\.gltf .*ended after .* It wrote \/user\/room\/fly\.mp4 \(12 frames, 0\.5 s, 160×120/.test(text)) throw new Error(`The model is not told that the video ended: ${text.slice(0, 800)}`);
    await idle();

    // Long and large enough not to end before the reload, also where three.js draws them
    const long = (out: string) => `render scene.gltf --frames 0-2999 --fps 60 --samples 2 --size 1280x720 -o ${out} &`;
    await bash(`${long('long.mp4')} ${long('later.mp4')}`);
    await line.filter({ hasText: '2 running' }).waitFor();
    await idle();
    await until('the first to be under way', async () => /[1-9]% · /.test(await card('long.mp4').innerText()), 60_000);
    await shot('one runs and one waits');
    await a11y('videos of a scene running');
    await line.click();
    const list = page.getByRole('dialog', { name: 'Running tasks' });
    if ((await list.getByRole('button', { name: /^Stop: / }).count()) !== 2) throw new Error('The list does not show both videos');
    await focus('running videos');
    await page.keyboard.press('Escape');
    const listed = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('Task 3 stopped'));
    await bash('jobs; kill 3');
    const result = String(sentMessages(await listed).filter((m) => m.role === 'tool').at(-1)?.content ?? '');
    if (!/^\[2\] \d+% after .*long\.mp4 *\n\[3\] waiting .*later\.mp4\n/.test(result)) throw new Error(`jobs does not list the two: ${result}`);
    await line.filter({ hasText: 'Making a video of a 3D scene' }).waitFor();
    await idle();
    await page.reload();
    await card('long.mp4').getByText('Interrupted').first().waitFor();
    await shot('interrupted');
    if (await line.count()) throw new Error('A video goes on after the reload');
  }
};

export const sceneDrag: Flow = {
  name: 'scene-drag',
  draws3d: true,
  label:
    'an object, one fixed to it and one apart are chosen together and dragged by the gizmo: moved along X, those apart go the same way by as much; turned, they turn; and the fixed one stays where it was on its parent → each drag is one step of undo',
  async run({ page, url }) {
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/post/scene.gltf', content: POST })}`);
    await settled(page);
    await unfoldChanges(page);
    await latest(page).getByRole('button', { name: 'Open post/scene.gltf' }).click();
    const pane = page.getByRole('complementary', { name: 'File' });
    await pane.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = pane.getByRole('region', { name: '3D scene editor' });
    const view = editor.getByRole('application');
    await view.waitFor({ timeout: 60_000 });
    const objects = editor.getByRole('list', { name: 'Objects' });
    const show = async (name: string) => {
      const body = editor.locator(`div[aria-label="${name}"]`);
      if (!(await body.isVisible())) await editor.getByRole('button', { name, exact: true }).click();
      await body.waitFor();
      return body;
    };
    const press = async (name: string, more = false) => {
      await show('Scene');
      const closed = objects.locator('button[aria-expanded="false"]');
      while ((await closed.count()) > 0) await closed.first().click();
      await objects.getByRole('button', { name: new RegExp(`^${name}( Parent: .*)?$`) }).click(more ? { modifiers: ['Shift'] } : {});
      // Choosing turns a narrow pane from the list to the object: the next press waits for that
      await show('Object');
    };
    const chooseAll = async () => {
      await press('Post');
      await press('Sign', true);
      await press('Stone', true);
    };
    /** Each object's position and rotation, as the panel has them */
    const places = async () => {
      const all: Record<string, number[]> = {};
      for (const name of ['Post', 'Sign', 'Stone']) {
        await press(name);
        const panel = await show('Object');
        const values: number[] = [];
        all[name] = values;
        for (const value of ['Position', 'Rotation']) for (const axis of 'XYZ') values.push(Number(await panel.getByRole('slider', { name: `${value} ${axis}`, exact: true }).getAttribute('aria-valuenow')));
      }
      await chooseAll();
      return all;
    };
    /** Where the view draws a handle's own color: the tip of X's arrow (the rightmost red), the front of Y's ring (the lowest green) */
    const handle = async (axis: 'X' | 'Y') => {
      await page.waitForTimeout(300);
      const box = await view.boundingBox();
      if (!box) throw new Error('No view');
      const picture = (await page.screenshot({ clip: box, scale: 'css' })).toString('base64');
      const at = await page.evaluate(
        async ({ picture, axis }) => {
          const channel = axis === 'X' ? 0 : 1;
          const image = await createImageBitmap(new Blob([Uint8Array.from(atob(picture), (c) => c.charCodeAt(0))], { type: 'image/png' }));
          const g = new OffscreenCanvas(image.width, image.height).getContext('2d');
          if (!g) return null;
          g.drawImage(image, 0, 0);
          const { data } = g.getImageData(0, 0, image.width, image.height);
          const found: [number, number][] = [];
          for (let i = 0; i < data.length; i += 4) if ([0, 1, 2].every((c) => (c === channel ? (data[i + c] ?? 0) > 235 : (data[i + c] ?? 255) < 25))) found.push([(i / 4) % image.width, Math.floor(i / 4 / image.width)]);
          if (found.length === 0) return null;
          return axis === 'X' ? found.reduce((a, b) => (b[0] > a[0] ? b : a)) : found.at(-1);
        },
        { picture, axis }
      );
      if (!at) throw new Error('The gizmo is not in the view');
      return { x: box.x + at[0] - (axis === 'X' ? 3 : 0), y: box.y + at[1] };
    };
    const drag = async (from: { x: number; y: number }, by: { x: number; y: number }) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 8 });
      await page.mouse.up();
    };
    const near = (a: number[] = [], b: number[] = [], by = 0.02) => a.length === b.length && a.every((v, i) => Math.abs(v - (b[i] ?? NaN)) <= by);
    const minus = (a: number[] = [], b: number[] = []) => a.map((v, i) => v - (b[i] ?? 0));
    const check = (ok: boolean, what: string, all: unknown) => {
      if (!ok) throw new Error(`${what}: ${JSON.stringify(all)}`);
    };

    await chooseAll();
    const start = await places();
    await editor.getByRole('button', { name: 'Move', exact: true }).click();
    await drag(await handle('X'), { x: 60, y: 0 });
    const moved = await places();
    const by = minus(moved.Post, start.Post);
    check((by[0] ?? 0) !== 0 && near(by.slice(1), [0, 0, 0, 0, 0]), 'Dragged along X, the post did not move along X alone', { start, moved });
    check(near(minus(moved.Stone, start.Stone), by), 'The stone did not move as the post did', { start, moved });
    check(near(moved.Sign, start.Sign), 'The sign moved on the post that carries it', { start, moved });
    await editor.getByRole('button', { name: 'Undo' }).click();
    check(Object.entries(await places()).every(([k, v]) => near(v, start[k])), 'One undo did not take the move back', start);

    await chooseAll();
    await editor.getByRole('button', { name: 'Rotate', exact: true }).click();
    await drag(await handle('Y'), { x: 40, y: 0 });
    const turned = await places();
    const angle = minus(turned.Stone, start.Stone)[4] ?? 0;
    check(Math.abs(angle) > 5, 'Dragged on the Y ring, the stone did not turn', { start, turned });
    const middle = (all: Record<string, number[]>) => [0, 1, 2].map((i) => ((all.Post?.[i] ?? NaN) + (all.Stone?.[i] ?? NaN)) / 2);
    check(near(middle(turned), middle(start)) && !near(turned.Post?.slice(0, 3), start.Post?.slice(0, 3)), 'The post and the stone did not turn about their middle', { start, turned });
    check(near(turned.Sign, start.Sign), 'The sign turned on the post that carries it', { start, turned });
    await editor.getByRole('button', { name: 'Undo' }).click();
    check(Object.entries(await places()).every(([k, v]) => near(v, start[k])), 'One undo did not take the turn back', start);
  }
};

/**
 * Compares two .gltf files by what they set: leaves out where the numbers of the arrays and pictures are, and what glTF
 * says is so when it is not said, both of which the writer may put its own way
 */
const COMPARE = `import { readFileSync } from 'node:fs';
const [was, now] = ['original.gltf', 'scene.gltf'].map((f) => JSON.parse(readFileSync(f, 'utf8')));
const PLACES = new Set(['accessors', 'bufferViews', 'buffers', 'images', 'textures', 'samplers', 'extensionsUsed', 'index', 'generator']);
const plain = (k, v) => (k === 'interpolation' && v === 'LINEAR') || (k === 'mode' && v === 4) || (k === 'translation' && String(v) === '0,0,0') || (k === 'scale' && String(v) === '1,1,1');
const leaves = (v, path = '', out = new Map()) => {
  if (v === null || typeof v !== 'object') out.set(path, v);
  else for (const [k, x] of Object.entries(v)) if (!PLACES.has(k) && !plain(k, x)) leaves(x, path + '/' + k, out);
  return out;
};
const [a, b] = [leaves(was), leaves(now)];
const other = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k) && !k.startsWith('/nodes/0/translation'));
console.log('moved to', now.nodes[0].translation?.[0] > 0 ? 'the right' : 'nowhere', '| compared', a.size > 150 ? 'all' : 'little', '| other changes:', other.join(' ') || 'none');
`;

export const sceneEverything: Flow = {
  name: 'scene-everything',
  draws3d: true,
  label:
    'a scene that sets one of everything glTF can hold, opened in the editor: its lights, cameras, morphs, skeleton, hidden objects, opacity, textures, animation, notes and unknown extensions each show with their values → the table is moved and the file saved: everything else in it is as it was → the easing chosen for the face\'s first key, and keys made of another of its morphs, of a material, of the sun and of a whole skeleton, are there when the file is edited again',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    for (const name of ['original', 'scene']) {
      await send(page, `#call write_file ${JSON.stringify({ path: `/user/all/${name}.gltf`, content: everything() })}`);
      await settled(page);
    }
    await unfoldChanges(page);
    await latest(page).getByRole('button', { name: 'Open all/scene.gltf' }).click();
    const pane = page.getByRole('complementary', { name: 'File' });
    await pane.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = pane.getByRole('region', { name: '3D scene editor' });
    await editor.getByRole('application').waitFor({ timeout: 60_000 });

    const objects = editor.getByRole('list', { name: 'Objects' });
    // Beside the view, or under it in a narrow pane
    const panel = async (name: string) => {
      const body = editor.locator(`div[aria-label="${name}"]`);
      if (!(await body.isVisible())) await editor.getByRole('button', { name, exact: true }).click();
      await body.waitFor();
      return body;
    };
    // One opened may hold others that are closed
    const unfold = async (closed: ReturnType<typeof page.locator>) => {
      while ((await closed.count()) > 0) await closed.first().click();
    };
    const missing: string[] = [];
    let told = '';
    /** What a panel must show: words of it, and controls by name with what they say */
    const shows = async (where: string, name: string, words: string[], values: Record<string, string> = {}) => {
      const region = await panel(name);
      await unfold(region.locator('h3 button[aria-expanded="false"]'));
      // What was opened comes in over a moment
      let text = '';
      const lacks = () => words.filter((w) => !text.includes(w));
      for (let tries = 0; tries < 20 && (tries === 0 || lacks().length > 0); tries++) {
        if (tries > 0) await page.waitForTimeout(100);
        text = await region.innerText();
      }
      told += text;
      missing.push(...lacks().map((w) => `${where}: ${w}`));
      for (const [label, value] of Object.entries(values)) {
        const said = await region.getByRole('slider', { name: label, exact: true }).getAttribute('aria-valuetext');
        if (said !== value) missing.push(`${where}: ${label} ${value} (${said})`);
      }
    };
    const select = async (name: string) => {
      await panel('Scene');
      await unfold(objects.locator('button[aria-expanded="false"]'));
      await objects.getByRole('button', { name: new RegExp(`^${name}( Parent: .*)?$`) }).click();
    };

    await shows('scene', 'Scene', ['Lamp', 'Ghost', 'Storage', 'Spare chair', 'Unused paint', 'Marker', 'perspective/yfov', 'Close-up lens']);
    await a11y('everything, scene');
    await shot('everything, scene');
    await select('Lamp');
    await shows('Lamp', 'Object', ['Point light'], { Brightness: '20 cd', Range: '8 m' });
    await select('Marker');
    await shows('Marker', 'Object', ['Parent', 'Linear', 'Greeting']);
    await select('Spot');
    await shows('Spot', 'Object', ['Spotlight'], { Brightness: '60 cd', 'Inner cone angle': '11.5°', 'Outer cone angle': '28.6°' });
    await select('Close-up');
    await shows('Close-up', 'Object', ['Perspective']);
    await select('Plan');
    await shows('Plan', 'Object', ['Orthographic']);
    await select('Face');
    await shows('Face', 'Object', ['Linear', 'Greeting'], { Smile: '0.50', Blink: '0.00' });
    await select('Arm');
    await shows('Arm', 'Object', ['Stepped']);
    await select('Body');
    await shows('Body', 'Object', ['Rig', 'Hips & Arm']);
    await select('Leaf');
    await shows('Leaf', 'Material', ['Mask'], { Opacity: '0.90', 'Alpha cutoff': '0.30' });
    await select('Ghost');
    const drawn = (await panel('Object')).getByRole('switch', { name: 'Visible' });
    if (await drawn.isChecked()) missing.push('Ghost: hidden');
    await select('Table');
    await shows('Table', 'Material', ['planks', '64 × 64', 'UV 1', 'dents', 'Strength 0.5', 'wearTexture', 'ACME_wear.amount', 'Roughness', 'Offset (Base color)', 'Greeting']);
    await a11y('everything, material');
    await shot('everything, material');
    // A picture at a phone's width opens the editor anew
    await select('Table');
    await shows('Table', 'Object', ['ACME_furniture.style', 'note of the table', 'note of the mesh', 'made by hand']);
    await a11y('everything, object');
    await shot('everything, object');
    await shows('cameras', 'Camera', ['Close-up', 'Plan']);
    await shows('lights', 'Light', ['Lamp', 'Spot', 'Rim', 'Daylight', 'Direction', 'Greeting']);
    for (const note of NOTES) if (!told.includes(note)) missing.push(note);
    if (missing.length) throw new Error(`Set in the file and not shown: ${missing.join('; ')}`);

    // One thing changed, and the file it is saved in
    await select('Table');
    const x = (await panel('Object')).getByRole('slider', { name: 'Position X' });
    await x.focus();
    for (let i = 0; i < 5; i++) await x.press('ArrowRight');
    await saveScene(pane);
    await pane.getByRole('button', { name: 'Done editing' }).click();
    await pane.getByRole('button', { name: 'Close', exact: true }).click();
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/all/compare.mjs', content: COMPARE })}`);
    await settled(page);
    await send(page, bash('cd /user/all && node compare.mjs'));
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Run', exact: true }).click();
    const said = latest(page).getByText(/other changes: /).first();
    await said.waitFor({ timeout: 60_000 });
    const result = (await said.textContent()) ?? '';
    if (!result.includes('moved to the right | compared all | other changes: none')) throw new Error(`Saving changed what the user did not: ${result.slice(0, 900)}`);
    await settled(page);

    // An ease chosen for a key reads as chosen once the file is saved and opened again
    const edit = async () => {
      await pane.getByRole('button', { name: 'Edit', exact: true }).click();
      await editor.getByRole('application').waitFor({ timeout: 60_000 });
      await select('Face');
      await editor.getByRole('button', { name: 'Layout', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Animation', exact: true }).click();
    };
    await page.getByRole('button', { name: 'Open all/scene.gltf' }).click();
    await edit();
    await editor.getByRole('button', { name: 'Easing: Linear', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Ease in and out', exact: true }).click();
    await editor.getByRole('button', { name: 'Easing: Ease in and out', exact: true }).waitFor();
    // A morph target of its own, a material and the sun are keyed by the mark beside a value
    await (await panel('Object')).getByRole('button', { name: 'Add a key for Blink', exact: true }).click();
    await select('Table');
    await (await panel('Material')).getByRole('button', { name: 'Add a key for Metallic', exact: true }).click();
    await (await panel('Light')).getByRole('button', { name: 'Add a key for Sun brightness', exact: true }).click();
    // The whole pose of the skeleton a mesh hangs on, whose bones stay as long as it does
    await select('Body');
    await (await panel('Object')).getByRole('button', { name: 'Select all bones', exact: true }).click();
    if (await (await panel('Object')).getByRole('button', { name: 'Delete', exact: true }).isEnabled()) throw new Error('A bone can be deleted from under its mesh');
    await editor.getByRole('button', { name: 'Add key', exact: true }).click();
    await saveScene(pane);
    await pane.getByRole('button', { name: 'Done editing' }).click();
    await edit();
    await (await panel('Object')).getByRole('button', { name: 'Remove the key for Blink', exact: true }).waitFor();
    await select('Table');
    await (await panel('Material')).getByRole('button', { name: 'Remove the key for Metallic', exact: true }).waitFor();
    await (await panel('Light')).getByRole('button', { name: 'Remove the key for Sun brightness', exact: true }).waitFor();
    for (const bone of ['Hips', 'Arm']) {
      await select(bone);
      await (await panel('Object')).getByRole('button', { name: 'Remove the key for Rotation', exact: true }).waitFor();
    }
    // Last, as it opens the editor anew at a phone's width
    await a11y('everything, easing');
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
      let held = 0;
      await page.context().route(slow, async (r) => {
        slowed++;
        held++;
        await new Promise((ok) => setTimeout(ok, 40));
        await r.continue();
        held--;
      });
      await settings.getByRole('button', { name: 'Download all of three.js' }).click();
      const cancel = settings.getByRole('button', { name: 'Cancel downloading three.js' });
      await until('some of three.js to arrive', async () => /^0\.187\.0 · (?!0 B)[\d.]+ (KB|MB) of [\d.]+ MB downloaded$/.test((await three.textContent()) ?? ''));
      await shot('kept downloading');
      await cancel.click();
      await cancel.waitFor({ state: 'detached' });
      await settings.getByText(/^0\.187\.0 · [\d.]+ (KB|MB) of [\d.]+ MB downloaded$/).waitFor();
      await settings.getByRole('button', { name: 'Remove three.js' }).waitFor();
      // Taking the route away answers what it still holds, and going on with that one would then throw
      await until('the requests held back to go on', () => !held);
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
    await entryName(page, 'kept.html').click();
    await shown.waitFor();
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
    await shown.waitFor();
    if (!(await keptThree(page)).some((p) => p.endsWith('/build/three.module.js'))) throw new Error('three.js was not kept again once used');
  }
};

/** A scene's JSON with more in it */
const withMore = (scene: string, more: (json: Record<string, unknown>) => Record<string, unknown>) => {
  const json = fieldsOf(JSON.parse(scene));
  return JSON.stringify({ ...json, ...more(json) });
};
const BLOCKS = boxScene([['Block', [0, 0.25, 0], [0.5, 0.5, 0.5], 0], ['Post', [0.6, 0.5, 0], [0.2, 1, 0.2], 1]], [WOOD, CLOTH]);
/** The blocks with a light and a background of their own */
const LIT = withMore(BLOCKS, (json) => ({ scenes: [{ ...fieldsOf(listOf(json.scenes)[0]), extras: { environment: { type: 'studio', intensity: 0.5 }, background: { type: 'color', color: [0.02, 0.1, 0.4] } } }] }));
/** The blocks with two clips: the block slides, the post rises */
const MOVING = withMore(BLOCKS, (json) => {
  const values = Buffer.from(new Float32Array([0, 1, 0, 0.25, 0, -1.5, 0.25, 0, 0.6, 0.5, 0, 0.6, 2, 0]).buffer);
  const [buffers, bufferViews, accessors] = [listOf(json.buffers), listOf(json.bufferViews), listOf(json.accessors)];
  const clip = (name: string, node: number, output: number) => ({ name, samplers: [{ input: accessors.length, output }], channels: [{ sampler: 0, target: { node, path: 'translation' } }] });
  return {
    buffers: [...buffers, { byteLength: values.length, uri: `data:application/octet-stream;base64,${values.toString('base64')}` }],
    bufferViews: [...bufferViews, ...[[0, 8], [8, 24], [32, 24]].map(([byteOffset, byteLength]) => ({ buffer: buffers.length, byteOffset, byteLength }))],
    accessors: [
      ...accessors,
      { bufferView: bufferViews.length, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: bufferViews.length + 1, componentType: 5126, count: 2, type: 'VEC3' },
      { bufferView: bufferViews.length + 2, componentType: 5126, count: 2, type: 'VEC3' }
    ],
    animations: [clip('Slide', 0, accessors.length + 1), clip('Rise', 1, accessors.length + 2)]
  };
});

const tools = (on: Locator, tab: string) => on.getByRole('tab', { name: tab, exact: true }).click();
const lights = (on: Locator) => on.getByRole('group', { name: 'Light', exact: true });
const chosen = (on: Locator) => lights(on).locator('[aria-current]').textContent();
const choose = (on: Locator, name: string) => lights(on).getByRole('button', { name, exact: true }).click();
/** The text of the file a press downloads */
const downloaded = async (page: Page, press: () => Promise<void>) => {
  const download = page.waitForEvent('download');
  await press();
  return readFileSync(await (await download).path(), 'utf8');
};

/** A cube with rounded edges, whose wood is painted by a Wave Texture, which a glTF cannot hold, under a sky, which it cannot hold either; saved by the app's own bpy */
const BLOCK = readFileSync(new URL('../block.blend', import.meta.url));
/** The same with its modifier of a type that is not worked out here: the view shows the block without it, and says so */
const UNWORKED = readFileSync(new URL('../block-unworked.blend', import.meta.url));

export const sceneBlend: Flow = {
  name: 'scene-blend',
  draws3d: true,
  label:
    'a .blend beside the chat opens in the scene editor: the block moved and a ball added are put into the file when the user saves, and the model is told; they are there when the page is loaded again, and an undo saved is',
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await page.locator('input[type="file"]').first().setInputFiles({ name: 'part.blend', mimeType: '', buffer: BLOCK });
    await send(page, 'A part');
    await settled(page);
    await send(page, bash('mkdir -p /user/made && cp /attachments/part.blend /user/made/'));
    await settled(page);
    await unfoldChanges(page);
    const pane = page.getByRole('complementary', { name: 'File' });
    const editor = pane.getByRole('region', { name: '3D scene editor' });
    const save = pane.getByRole('button', { name: 'Save', exact: true });
    const objects = editor.getByRole('list', { name: 'Objects' });
    const x = editor.getByRole('slider', { name: 'Position X', exact: true });
    const at = async () => Number(await x.getAttribute('aria-valuenow'));
    const edit = async () => {
      if (!(await pane.isVisible())) await page.getByRole('button', { name: 'Open made/part.blend' }).first().click();
      await pane.getByRole('button', { name: 'Edit', exact: true }).click({ timeout: 60_000 });
      await editor.getByRole('application').waitFor({ timeout: 60_000 });
    };
    const choose = async (name: string) => {
      if (!(await objects.isVisible())) await editor.getByRole('button', { name: 'Scene', exact: true }).click();
      await objects.getByRole('button', { name }).click();
      if (!(await x.isVisible())) await editor.getByRole('button', { name: 'Object', exact: true }).click();
    };
    const saved = async () => {
      await save.click();
      await until('the scene to be saved', () => save.isDisabled(), 60_000);
    };
    await edit();
    if (await save.isEnabled()) throw new Error('There is something to save before anything is changed');
    await choose('Block');
    const from = await at();
    await x.focus();
    for (let i = 0; i < 5; i++) await x.press('ArrowRight');
    const to = await at();
    if (to === from) throw new Error('The block did not move');
    await editor.getByRole('button', { name: /^Add/ }).first().click();
    await page.getByRole('menuitem', { name: 'Add sphere' }).click();
    const names = async () => {
      if (!(await objects.isVisible())) await editor.getByRole('button', { name: 'Scene', exact: true }).click();
      return (await objects.getByRole('button').allTextContents()).filter(Boolean).sort().join(' ');
    };
    await until('the sphere in the scene', async () => (await names()).includes('Sphere'));
    await shot('a .blend edited');
    await saved();
    await a11y('a .blend edited and saved');
    if (await editor.getByText(/^Not saved/).count()) throw new Error(`The file did not take: ${await editor.getByText(/^Not saved/).innerText()}`);
    const asked = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('I moved it'));
    await send(page, 'I moved it');
    const told = JSON.stringify(sentMessages(await asked).at(-1)?.content);
    if (!told.includes('The user changed part.blend in the editor') || !told.includes('- object \\"Block\\": translation')) throw new Error(`The model is not told of what was saved: ${told.slice(0, 900)}`);
    await settled(page);

    // Opened again it is read from the file, which has it; another save goes into that
    await page.reload();
    await page.getByRole('button', { name: /^Files changed: / }).click();
    await edit();
    if (!(await names()).includes('Sphere')) throw new Error(`The sphere is not in the file: ${await names()}`);
    await choose('Block');
    if (Math.abs((await at()) - to) > 0.001) throw new Error(`The block is at ${await at()}, and was saved at ${to}`);
    await x.focus();
    await x.press('ArrowRight');
    await saved();
    await editor.getByRole('button', { name: 'Undo' }).click();
    await saved();
    await pane.getByRole('button', { name: 'Done editing' }).click();
    await pane.frameLocator('iframe[src*="/sandbox/"]').getByRole('img', { name: /^3D model\./ }).waitFor({ timeout: 60_000 });
    await edit();
    await choose('Block');
    if (Math.abs((await at()) - to) > 0.001) throw new Error(`Undone and saved, the block is at ${await at()}, not at ${to}`);
  }
};

export const blendViewer: Flow = {
  name: 'blend-viewer',
  draws3d: true,
  label:
    "a .blend in the Files tab opens in the 3D view as a .glb does, no Python installed and what reads it fetched only then; its wood is there as a picture, one line says what the view cannot show and opens to the list; its card gets the picture, and its menu saves it as a .glb for another program, without what only the app reads of a model; one of an older Blender and a broken one say so; attached to a message, preview_3d and render take it",
  async run({ page, url, a11y, focus, shot }) {
    const fetched: string[] = [];
    page.on('request', (r) => fetched.push(new URL(r.url()).pathname));
    const reader = () => fetched.filter((path) => /bpy|manifold|blend-view/.test(path));
    // As a page slow to load finds it: the plain model and the one with its pictures told by then, as one
    await page.addInitScript(() => {
      type Told = { told?: { model?: unknown; better?: unknown } };
      const own = MessagePort.prototype.postMessage;
      let plain: Told['told'];
      MessagePort.prototype.postMessage = function (this: MessagePort, message: Told, more?: Transferable[] | StructuredSerializeOptions) {
        if (message?.told?.model && !message.told.better) plain = message.told;
        else Reflect.apply(own, this, [message?.told?.better ? { ...message, told: { ...plain, ...message.told } } : message, more]);
      };
    });
    await page.goto(url);
    await addVenice(page);
    await openFilesTab(page);
    const main = page.getByRole('main');
    await main.locator('input[type="file"]').setInputFiles([
      { name: 'block.blend', mimeType: '', buffer: UNWORKED },
      { name: 'old.blend', mimeType: '', buffer: gzipSync(Buffer.from(`BLENDER-v293${'\0'.repeat(64)}`)) },
      { name: 'broken.blend', mimeType: '', buffer: Buffer.concat([BLOCK.subarray(0, 4000), Buffer.from('not the rest')]) }
    ]);
    await entryName(page, 'broken.blend').waitFor();
    if (reader().length) throw new Error(`Fetched before a .blend was shown: ${reader().join(', ')}`);

    const layer = previewLayer(page);
    const close = async () => {
      await layer.getByRole('button', { name: 'Close', exact: true }).click();
      await layer.waitFor({ state: 'detached' });
    };
    await entryName(page, 'block.blend').click();
    await layer.frameLocator('iframe[src*="/sandbox/"]').getByRole('img', { name: /^3D model\./ }).waitFor({ timeout: 60_000 });
    if (!reader().length) throw new Error('What reads a .blend was not fetched');
    if (fetched.some((path) => path.includes('pyodide'))) throw new Error('Python was fetched to show a .blend');
    const line = layer.getByRole('button', { name: 'Not shown here: 1' });
    await line.click();
    await layer.getByText('Block (Round)').waitFor();
    await a11y('a .blend, what is not shown');
    await focus('a .blend, what is not shown');
    await shot('blend view');
    await line.click();
    const card = page.locator('main [data-entry]', { hasText: 'block.blend' });
    await until('the card to get a picture of the view', async () => (await card.locator('img').count()) > 0);
    await close();

    await card.click({ button: 'right' });
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Export as GLB' }).click();
    const saved = await download;
    const glb = readFileSync(await saved.path());
    if (saved.suggestedFilename() !== 'block.glb' || glb.toString('latin1', 0, 4) !== 'glTF') throw new Error(`The export is ${saved.suggestedFilename()}, ${glb.length} bytes`);
    if (!glb.includes('"Wood color"')) throw new Error('The export has no picture of the wood');
    // Made anew for another program: nothing of what only this app's views read of a model
    const told = glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8');
    if (/"(environment|render|radius|area|subsurface)"/.test(told)) throw new Error(`The export tells what only this app reads: ${told.slice(0, 600)}`);

    for (const [name, said] of [
      ['old.blend', "Files saved by Blender 2.93 can't be shown. Open it in Blender 5 and save it again."],
      ['broken.blend', "This file couldn't be read. Check that Blender can open it."]
    ] as const) {
      await entryName(page, name).click();
      await layer.getByRole('alert').getByText(said).waitFor({ timeout: 30_000 });
      await close();
    }

    // A model that sees images gets the views, and is told what they are without
    await page.getByRole('tab', { name: 'Chats' }).click();
    await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
    await page.locator('input[type="file"]').first().setInputFiles({ name: 'part.blend', mimeType: '', buffer: UNWORKED });
    await pickModel(page, 'Mock Anonymized Frontier');
    await send(page, 'A part');
    await settled(page);
    await send(page, bash('mkdir -p /user/made && cp /attachments/part.blend /user/made/'));
    await settled(page);
    const sent = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('Not shown of the .blend'));
    await send(page, `#call preview_3d ${JSON.stringify({ path: 'part.blend' })}`);
    const report = String(sentMessages(await sent).filter((m) => m.role === 'tool').at(-1)?.content ?? '');
    if (!report.includes('Not shown of the .blend, which Blender shows: modifiers: Block (Round).')) throw new Error(`preview_3d did not say what is not shown: ${report.slice(0, 600)}`);
    await settled(page);
    await send(page, bash('render part.blend --size 320x240'));
    await latest(page).getByText(/wrote \S*part\.png \(320×240 px/).first().waitFor({ timeout: 60_000 });
    await settled(page);
  }
};

export const modelViewer: Flow = {
  name: 'model-viewer',
  draws3d: true,
  // What is not a model, as Chromium and WebKit say it
  expected: ['is not valid JSON', 'JSON Parse error'],
  label:
    "a model without a light is seen in the studio's, drawn only when something changes; another light, the light turned by the keys and by a drag, and its scenery each change the picture; the cube turns to a side, then to the one behind it; a picture of it is saved beside it; its numbers are told; Esc closes the tools and gives the focus back → one with a light and a background of its own is seen in those → one with two clips that move different things plays both at once, pauses, is put at a time and shows one alone → none of it is written to a file → a file that is no model says so",
  async run({ page, url, a11y, focus, shot }) {
    await page.goto(url);
    await addVenice(page);
    await openFilesTab(page);
    const main = page.getByRole('main');
    const models = { 'blocks.gltf': BLOCKS, 'lit.gltf': LIT, 'moving.gltf': MOVING };
    await main.locator('input[type="file"]').setInputFiles(Object.entries(models).map(([name, text]) => ({ name, mimeType: 'model/gltf+json', buffer: Buffer.from(text) })));
    const layer = previewLayer(page);
    const canvas = layer.frameLocator('iframe[src*="/sandbox/"]').locator('canvas');
    const picture = () => canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
    /** The picture once it holds still */
    const still = async () => {
      let last = '';
      await until('the view to hold still', async () => {
        const now = await picture();
        const same = now === last;
        last = now;
        if (!same) await page.waitForTimeout(150);
        return same;
      });
      return last;
    };
    const changes = async (what: string, act: () => Promise<unknown>) => {
      const before = await still();
      await act();
      await until(`${what} to change the view`, async () => (await picture()) !== before);
      await still();
    };
    const open = async (name: string) => {
      await entryName(page, name).click();
      await canvas.waitFor();
      // Until its first picture the canvas is empty
      await until('the first picture', async () => ((await colours(page, await picture(), [[0.5, 0.05]]))[0] ?? []).some((c) => c > 0));
    };
    const unchanged = async (name: string, text: string) => {
      if ((await downloaded(page, () => layer.getByRole('button', { name: 'Download', exact: true }).click())) !== text) throw new Error(`${name} was written by looking at it`);
    };
    const close = async () => {
      await layer.getByRole('button', { name: 'Close', exact: true }).click();
      await layer.waitFor({ state: 'detached' });
    };
    const direction = layer.getByRole('slider', { name: 'Light direction' });
    const views = layer.getByRole('group', { name: 'Views' });

    await open('blocks.gltf');
    if (await layer.getByRole('button', { name: 'Play' }).count()) throw new Error('A model that does not move offers to play');
    // Its card, behind the preview, gets a picture of the view a moment after it shows, which draws it once more
    const card = main.locator('[data-entry]', { hasText: 'blocks.gltf' });
    await until('the card to get a picture of the view', async () => (await card.locator('img').count()) > 0);
    await still();
    const drawn = await canvas.evaluate(async () => {
      let count = 0;
      const draw = WebGL2RenderingContext.prototype.drawElements;
      WebGL2RenderingContext.prototype.drawElements = function (...a) {
        count++;
        draw.apply(this, a);
      };
      await new Promise((r) => setTimeout(r, 500));
      WebGL2RenderingContext.prototype.drawElements = draw;
      return count;
    });
    if (drawn) throw new Error(`The view at rest drew ${drawn} times in half a second`);
    await shot('viewer');
    await layer.getByRole('button', { name: 'Light', exact: true }).click();
    if ((await chosen(layer)) !== 'Studio' || (await lights(layer).getByRole('button').count()) !== 4) throw new Error('A model without a light is not seen in the studio, or offers a light of its own');
    await a11y('viewer');
    // What says the files were added goes by itself
    await page.getByText('Imported 3 files').waitFor({ state: 'detached' });
    await focus('viewer');
    await shot('viewer studio');
    for (const name of ['Sky', 'Evening', 'Dark room']) {
      await changes(`the light ${name}`, () => choose(layer, name));
      await shot(`viewer ${name}`);
    }
    const from = await direction.getAttribute('aria-valuetext');
    await changes('an arrow key on the light', () => direction.press('ArrowRight'));
    const at = found(await direction.boundingBox(), "light dial's box");
    await changes('a drag of the light', async () => {
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
      await page.mouse.down();
      await page.mouse.move(at.x + at.width / 2 + 60, at.y + at.height / 2 - 40, { steps: 5 });
      await page.mouse.up();
    });
    if ((await direction.getAttribute('aria-valuetext')) === from) throw new Error('The dial does not tell where the light is');
    await changes("the light's scenery", () => layer.getByRole('tab', { name: 'Scenery' }).click());
    await tools(layer, 'Info');
    await layer.getByText('0.95 × 1.00 × 0.50 m').waitFor();
    await a11y('viewer info');
    await tools(layer, 'Views');
    await changes('the view from the left', () => layer.getByRole('button', { name: 'Left', exact: true }).click());
    await a11y('viewer views');
    await tools(layer, 'Picture');
    await layer.getByRole('tab', { name: 'Wide' }).click();
    await layer.getByRole('button', { name: 'Make picture' }).click();
    await layer.getByText('Saved in the same folder').waitFor({ timeout: 30_000 });
    await a11y('viewer picture');
    await shot('viewer picture');
    await page.keyboard.press('Escape');
    const opener = layer.getByRole('button', { name: 'Light', exact: true });
    await until('the focus to go back to what opened the tools', () => opener.evaluate((el) => el === document.activeElement));
    await changes('the front', () => views.getByRole('button', { name: 'Front', exact: true }).click());
    await changes('the side behind it', () => views.getByRole('button', { name: 'Back', exact: true }).click());
    await unchanged('blocks.gltf', BLOCKS);
    await close();
    await entryName(page, 'blocks.png').click();
    const made = layer.getByRole('img', { name: 'Image' });
    await made.waitFor();
    const [wide, high] = await made.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]);
    if (wide !== 2048 || high !== 1152) throw new Error(`The picture is ${wide}×${high} px`);
    await close();

    await open('lit.gltf');
    await layer.getByRole('button', { name: 'Light', exact: true }).click();
    if ((await chosen(layer)) !== 'File') throw new Error('A model with a light of its own is not seen in it');
    await still();
    const [behind = []] = await colours(page, await picture(), [[0.5, 0.05]]);
    const [r = 0, , b = 0] = behind;
    if (b < r + 60) throw new Error(`The background is not the file's blue: ${behind.join(',')}`);
    await changes('the studio', () => choose(layer, 'Studio'));
    await changes("the file's light", () => choose(layer, 'File'));
    await unchanged('lit.gltf', LIT);
    await close();

    await open('moving.gltf');
    const clips = layer.getByRole('button', { name: /^Choose a motion/ });
    const menu = page.getByRole('menu', { name: 'Choose a motion' });
    if ((await clips.textContent()) !== 'All motions') throw new Error('Clips that move different things do not start as one');
    const first = await still();
    await layer.getByRole('button', { name: 'Play' }).click();
    await until('the clip to move', async () => (await picture()) !== first);
    await layer.getByRole('button', { name: 'Pause' }).click();
    await still();
    await changes('another time', () => layer.getByRole('slider', { name: 'Playback position' }).fill('0.5'));
    await clips.click();
    if ((await menu.getByRole('menuitemcheckbox').allTextContents()).join() !== 'All motions,Slide,Rise') throw new Error('The clips are not offered by their names');
    await a11y('viewer clips');
    await shot('viewer clips');
    await changes('one clip alone', () => menu.getByText('Rise').click());
    await unchanged('moving.gltf', MOVING);
    await close();

    await openFilesTab(page);
    await main.locator('input[type="file"]').setInputFiles([{ name: 'broken.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('not a model') }]);
    await entryName(page, 'broken.glb').click();
    await layer.getByRole('alert').getByText("This model can't be shown.").waitFor({ timeout: 30_000 });
    await close();
  }
};

export const modelViewerChat: Flow = {
  name: 'model-viewer-chat',
  draws3d: true,
  label:
    "beside the chat, a light chosen is offered in the editor, which writes it only once the user takes it → a part pressed in the view, or chosen from its list, is named to the model with the next message → while an answer that wrote it goes on, its view says so, and only editing and going back wait; then it goes back to what an answer had made → on a phone, the half sheet's tools raise it over the chat's header and closing them lowers it, the handle does the same by the keyboard, and its name's menu folds it",
  async run({ page, url, a11y, shot, newContext }) {
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/room/blocks.gltf', content: BLOCKS })}`);
    await settled(page);
    await latest(page).getByRole('button', { name: 'Files changed: 1' }).click();
    await latest(page).getByRole('button', { name: 'Open room/blocks.gltf' }).click();
    const pane = page.getByRole('complementary', { name: 'File' });
    const editor = pane.getByRole('region', { name: '3D scene editor' });
    const main = page.getByRole('main');
    /** The file as it is, from the menu of its name */
    const saved = () =>
      downloaded(page, async () => {
        await pane.getByRole('button', { name: 'blocks.gltf', exact: true, expanded: false }).click();
        await page.getByRole('menuitem', { name: 'Download' }).click();
      });
    const seenIn = pane.getByRole('button', { name: 'Light', exact: true });
    /** The tools opened at the light, once its view shows */
    const openLight = async () => {
      await seenIn.click();
      await lights(pane).waitFor();
    };
    const edit = async () => {
      await pane.getByRole('button', { name: 'Edit', exact: true }).click();
      await editor.getByRole('application').waitFor({ timeout: 60_000 });
    };
    const done = async () => {
      await pane.getByRole('button', { name: 'Done editing' }).click();
      await seenIn.waitFor({ timeout: 60_000 });
    };
    const offer = pane.getByRole('button', { name: 'Use this light' });
    await seenIn.waitFor({ timeout: 60_000 });
    await edit();
    if (await offer.count()) throw new Error('The editor offers a light nobody chose');
    await done();
    await openLight();
    await choose(pane, 'Evening');
    await edit();
    await offer.waitFor();
    await a11y('editor offers the light');
    await shot('editor offers the light');
    await done();
    if ((await saved()) !== BLOCKS) throw new Error('room/blocks.gltf was written by looking at it');
    await openLight();
    await choose(pane, 'Evening');
    await edit();
    await offer.click();
    await offer.waitFor({ state: 'detached' });
    await saveScene(pane);
    await done();
    await openLight();
    await until("the file's own light to be the one shown", async () => (await chosen(pane)) === 'File');
    const text = await saved();
    // The sun as it arrives, orange (its sky is a new scene's own, which goes without saying)
    const [sun] = listOf(fieldsOf(fieldsOf(fieldsOf(JSON.parse(text)).extensions).KHR_lights_punctual).lights).map(fieldsOf);
    const [red = 0, , blue = 0] = listOf(sun?.color).map(Number);
    if (sun?.type !== 'directional' || !(blue < red / 2)) throw new Error(`The evening's light was not written: ${JSON.stringify(sun)}`);
    await shot('viewer with the light written');
    // A part pressed goes with the next message; the list of the parts does the same by the keyboard
    await pane.getByRole('button', { name: 'Point', exact: true }).click();
    const parts = pane.getByRole('group', { name: 'Part to ask about' });
    const paneCanvas = pane.frameLocator('iframe[src*="/sandbox/"]').locator('canvas');
    await parts.getByRole('button', { name: 'Tap a part to ask about' }).waitFor();
    // The block stands left of the middle and below it
    const seen = found(await paneCanvas.boundingBox(), "the view's box");
    await until('a press on the block to point at it', async () => {
      await page.mouse.click(seen.x + seen.width * 0.4, seen.y + seen.height * 0.5);
      return (await page.getByText('This: Block').count()) > 0;
    });
    await shot('viewer pointing', { phone: false });
    await parts.getByRole('button', { name: 'Block' }).press('Enter');
    await page.getByRole('menuitemcheckbox', { name: 'Post' }).press('Enter');
    await page.getByText('This: Post').waitFor();
    const asked = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('Make this taller'), { timeout: 30_000 });
    await send(page, 'Make this taller');
    const question = JSON.stringify(sentMessages(await asked).filter((m) => m.role === 'user').at(-1)?.content ?? '');
    if (!question.includes('object \\"Post\\" in /user/room/blocks.gltf')) throw new Error(`The message did not say which part was pointed at: ${question.slice(0, 400)}`);
    await settled(page);
    await parts.getByRole('button', { name: 'Tap a part to ask about' }).waitFor();
    await a11y('viewer pointing');
    // The tools close with the pane that a11y() makes anew at a phone's width; in WebKit it does nothing
    await seenIn.or(pane.getByRole('button', { name: 'Close tools' })).waitFor();
    if (await seenIn.isVisible()) await seenIn.click();
    await tools(pane, 'Style');
    for (const style of ['See-through', 'Wireframe']) {
      await pane.getByRole('group', { name: 'Style' }).getByRole('button', { name: style }).click();
      await shot(`viewer ${style.toLowerCase()}`, { phone: false });
    }
    // While an answer that wrote it goes on, only what would write it waits
    const { sent, letGo } = await holdAnswers(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/room/blocks.gltf', content: `${BLOCKS}\n` })}`);
    await until('the first request', async () => (await sent()) === 1);
    await letGo();
    await until("the request with the write's result", async () => (await sent()) === 2);
    const working = pane.getByRole('status').getByText('Editing waits until the AI is done');
    await working.waitFor();
    await a11y('viewer while the AI works');
    // On the answer that made it
    const back = main.getByRole('button', { name: 'Go back to this point in room/blocks.gltf' }).first();
    const waiting = [pane.getByRole('button', { name: 'Edit', exact: true }), back];
    const changed = main.getByRole('button', { name: /^Files changed: / }).first();
    if ((await changed.getAttribute('aria-expanded')) !== 'true') await changed.click();
    await main.getByText('Going back waits until the AI is done').first().waitFor();
    for (const button of waiting) if (!(await button.isDisabled())) throw new Error('The model can be written while the answer that wrote it goes on');
    await shot('viewer while the AI works', { phone: false });
    await letGo();
    await settled(page);
    await working.waitFor({ state: 'detached' });
    for (const button of waiting) await until('editing and going back to wait no more', () => button.isEnabled());
    await back.click();
    await until('the version it made to be the current one', async () => (await saved()) === BLOCKS);
    await pane.getByRole('button', { name: 'Close', exact: true }).click();

    // In the sheet of a phone
    const phone = await (await newContext({ phone: true })).newPage();
    await phone.goto(url);
    await addVenice(phone);
    await send(phone, `#call write_file ${JSON.stringify({ path: '/user/room/moving.gltf', content: MOVING })}`);
    await settled(phone);
    await latest(phone).getByRole('button', { name: 'Files changed: 1' }).click();
    await latest(phone).getByRole('button', { name: 'Open room/moving.gltf' }).click();
    const sheet = phone.getByRole('region', { name: 'File' });
    await sheet.getByRole('button', { name: 'Play', exact: true }).and(phone.locator(':enabled')).waitFor({ timeout: 30_000 });
    /** The share of the screen the sheet takes, once it holds still */
    const share = async (what: string, fits: (share: number) => boolean) => {
      const { height } = found(phone.viewportSize(), 'the size of the screen');
      await until(what, async () => fits(((await sheet.boundingBox())?.height ?? 0) / height));
    };
    const half = (x: number) => x > 0.4 && x < 0.6;
    const full = (x: number) => x > 0.75;
    await share('the sheet to take half the screen', half);
    await sheet.getByRole('button', { name: 'Open tools' }).click();
    await tools(sheet, 'Light');
    await lights(sheet).waitFor();
    await share('the tools to raise the sheet', full);
    await sheet.getByRole('button', { name: 'Close tools' }).click();
    await share('the sheet to go back', half);
    await sheet.getByRole('button', { name: 'Full screen' }).press('Enter');
    await share('the handle to raise the sheet', full);
    await sheet.getByRole('button', { name: 'Back to half' }).press('Enter');
    await share('the handle to lower the sheet', half);
    await sheet.getByRole('button', { name: 'moving.gltf', exact: true }).click();
    await phone.getByRole('menuitem', { name: 'Fold', exact: true }).click();
    await share('the sheet to fold', (x) => x < 0.2);
    await phone.close();
  }
};

export const modelRealistic: Flow = {
  name: 'model-realistic',
  draws3d: true,
  pathTracer: true,
  label:
    "a model seen in the style Realistic: the path tracer's picture is over the view → turned, it stays, drawn anew as the view turns → at rest it has its samples again, of the other side → another style ends it; a .blend whose pictures come while the path tracer shows it plain is drawn with them, and plain no more; in a browser without WebGPU the style is not offered",
  async run({ newContext, url }) {
    // (a phone's browser, on a wide screen: in Chromium the one of the two that has WebGPU)
    const page = await (await newContext({ phone: true })).newPage();
    await page.setViewportSize({ width: 1280, height: 860 });
    // The pictures of a .blend are held back until the event 'let-go': else they may come before the path tracer draws
    await page.addInitScript(() => {
      const own = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (this: MessagePort, message: { told?: { better?: unknown } }, more?: Transferable[] | StructuredSerializeOptions) {
        const send = () => void Reflect.apply(own, this, [message, more]);
        if (message?.told?.better) addEventListener('let-go', send, { once: true });
        else send();
      };
    });
    await page.goto(url);
    await addVenice(page);
    await openFilesTab(page);
    await page.getByRole('main').locator('input[type="file"]').setInputFiles({ name: 'blocks.gltf', mimeType: 'model/gltf+json', buffer: Buffer.from(BLOCKS) });
    await entryName(page, 'blocks.gltf').click();
    const layer = previewLayer(page);
    const frame = layer.frameLocator('iframe[src*="/sandbox/"]');
    const view = frame.locator('canvas:not([aria-hidden])');
    const traced = frame.locator('canvas[aria-hidden]');
    await view.waitFor();
    await layer.getByRole('button', { name: 'Light', exact: true }).click();
    await layer.getByRole('tab', { name: 'Style', exact: true }).click();
    const styles = layer.getByRole('group', { name: 'Style', exact: true });
    const realistic = styles.getByRole('button', { name: 'Realistic', exact: true });
    await styles.getByRole('button', { name: 'Wireframe', exact: true }).waitFor();
    const gpu = await page.evaluate(async () => 'gpu' in navigator && !!(await navigator.gpu.requestAdapter()));
    if (!gpu) {
      if (await realistic.count()) throw new Error('The path tracer is offered where the browser has no WebGPU');
      return;
    }
    await realistic.click();
    const over = () => traced.evaluate((c) => c.style.opacity === '1' && Number(c.dataset.samples) > 0);
    await until("the path tracer's picture to be over the view", async () => (await traced.count()) > 0 && (await over()), 60_000);
    // From here on, whether it was ever taken away, and whether a frame of a view that moved was drawn (it has none of
    // the samples of one that stands): a turn may be over before it is looked for
    const watched = () =>
      traced.evaluate((c) => {
        delete c.dataset.away;
        delete c.dataset.anew;
        new MutationObserver(() => {
          if (c.style.opacity !== '1') c.dataset.away = 'yes';
          else if (c.dataset.samples === '0') c.dataset.anew = 'yes';
        }).observe(c, { attributes: true, attributeFilter: ['style', 'data-samples'] });
      });
    await watched();
    await layer.getByRole('tab', { name: 'Views', exact: true }).click();
    await layer.getByRole('button', { name: 'Left', exact: true }).click();
    await until("the path tracer to draw the view as it turns, and the samples of the one that stands", async () => (await traced.getAttribute('data-anew')) === 'yes' && Number(await traced.getAttribute('data-samples')) >= 16, 60_000);
    if ((await traced.getAttribute('data-away')) === 'yes') throw new Error("The path tracer's picture was taken away while the view turned");
    await layer.getByRole('tab', { name: 'Style', exact: true }).click();
    await styles.getByRole('button', { name: 'As it is', exact: true }).click();
    await until("the path tracer's picture to go", async () => !(await over()));
    await page.waitForTimeout(1000);
    if (await over()) throw new Error('The path tracer draws in another style');

    // The striped wood of a .blend: plain at first, its pictures while the path tracer's is seen
    await layer.getByRole('button', { name: 'Close', exact: true }).click();
    await layer.waitFor({ state: 'detached' });
    await page.getByRole('main').locator('input[type="file"]').setInputFiles({ name: 'block.blend', mimeType: '', buffer: BLOCK });
    await entryName(page, 'block.blend').click();
    await view.waitFor();
    await layer.getByRole('button', { name: 'Light', exact: true }).click();
    await layer.getByRole('tab', { name: 'Style', exact: true }).click();
    await realistic.click();
    // (its first samples are grainy, which counts as edges: a slow machine takes seconds over them)
    const clean = async () => (await over()) && Number(await traced.getAttribute('data-samples')) >= 16;
    await until("the path tracer's picture of the .blend", async () => (await traced.count()) > 0 && (await clean()), 60_000);
    await page.waitForTimeout(300);
    /**
     * The most edges a line across the view meets on the screen: the box alone has its own few. Wherever it stands: with
     * a phone's pixels emulated, Chromium draws a sandbox's frame smaller than its place
     */
    const edges = async () => {
      const clip = await view.boundingBox();
      if (!clip) throw new Error('The view has no place');
      const across = 400;
      const lines = Array.from({ length: 25 }, (_, y) => Array.from({ length: across }, (_, x): [number, number] => [x / across, (y + 1) / 50]));
      const reds = (await colours(page, `data:image/png;base64,${(await page.screenshot({ clip })).toString('base64')}`, lines.flat())).map(([red = 0]) => red);
      return Math.max(...lines.map((_, y) => reds.slice(y * across, (y + 1) * across).filter((red, x, line) => x > 0 && Math.abs(red - (line[x - 1] ?? red)) > 40).length));
    };
    const plain = await edges();
    if (plain < 1 || plain > 6) throw new Error(`The .blend is not shown plain first: ${plain} edges`);
    await watched();
    await page.evaluate(() => void dispatchEvent(new Event('let-go')));
    await until("the path tracer's picture of the wood", async () => (await traced.getAttribute('data-anew')) === 'yes' && (await clean()), 60_000);
    // (drawn anew as each of its pictures comes: the last drawing counts)
    await page.waitForTimeout(1000);
    await until("the path tracer's picture of the wood to stand", clean, 60_000);
    await page.waitForTimeout(300);
    const striped = await edges();
    if (striped < plain + 6) throw new Error(`The path tracer does not show the pictures of the .blend: ${striped} edges, ${plain} before`);
  }
};
