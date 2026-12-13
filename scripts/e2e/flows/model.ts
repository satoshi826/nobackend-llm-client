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
const glb = await new GLTFExporter().parseAsync(table, { binary: true });
writeFileSync('table.glb', Buffer.from(glb));
console.log('wrote table.glb', THREE.REVISION);
`;

export const model3d: Flow = {
  name: 'model-3d',
  label:
    "with the sandbox's network on None: a node script imports three and its GLTFExporter by name and writes table.glb → gltf-transform inspect gives its numbers in meters and no warning → preview_3d shows it from four sides, its card showing the views → a page imports three and an addon by the same names → opened from the Files tab it shows in a 3D view, turned by a drag and by its buttons, and its card then shows a picture of it",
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

    await openFilesTab(page);
    await page.getByRole('main').getByText('table', { exact: true }).click();
    await page.getByRole('main').getByText('table.glb').click();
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
