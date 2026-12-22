// The shell's own commands in the sandbox: sqlite3 on SQLite's WebAssembly (a file of the app's), functions and date, and
// an output too long for the model, cut in its middle; and curl, which asks as fetch_file does (no card of its own) and
// reaches what node's fetch reaches, with what it saves read by node as a Buffer; and pictures, by
// node's canvas and rsvg-convert
import { addVenice, type Flow, openSettings, send, sentMessages, settled, until } from './helpers.ts';

const latest = (page: Parameters<Flow['run']>[0]['page']) => page.locator('[data-message-id]').last();
const bash = (command: string) => `#call bash ${JSON.stringify({ command })}`;

const IMPORT = `sqlite3 people.db <<'EOF'
.import --csv people.csv people
select city, count(*) from people group by city order by 2 desc;
EOF`;

export const shell: Flow = {
  name: 'shell',
  label:
    'a bash line imports a CSV into a database file with sqlite3 and queries it, asking nothing, and the database is saved → the next line queries that file → a line defines a function and counts days with date, asking nothing → a long output keeps its start and its last line, saying what was left out between',
  async run({ page, url }) {
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/db/people.csv', content: 'name,city\nAnn,Oslo\nBob,Rome\nCy,Oslo\n' })}`);
    await settled(page);

    await send(page, bash(IMPORT));
    await latest(page).getByText(/^結果: Oslo\|2\s*Rome\|1\s*\[saved: 1 file made\]$/).waitFor({ timeout: 30_000 });
    await settled(page);
    await send(page, bash("sqlite3 -json people.db 'select name from people where city = \"Oslo\"'"));
    await latest(page).getByText(/^結果: \[\{"name":"Ann"\},\s*\{"name":"Cy"\}\]$/).waitFor({ timeout: 30_000 });
    await settled(page);

    await send(page, bash('days() { local a=$(date -u -d "$1" +%s) b=$(date -u -d "$2" +%s); echo $(( (b - a) / 86400 )); }; echo "$(days 2026-12-12 2026-12-25) days, ending $(date -u -d \'2026-12-12 +13 days\' +%A)"'));
    await latest(page).getByText(/^結果: 13 days, ending Friday$/).waitFor({ timeout: 30_000 });
    await settled(page);

    // What the model is given: the next request to the provider holds the result whole (the mock echoes only its start)
    const sent = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('left out of stdout'), { timeout: 30_000 });
    await send(page, bash('seq 1 100000'));
    const messages = sentMessages(await sent);
    const result = String(messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '');
    await settled(page);
    if (!/^1\n2\n3\n[\s\S]*\n\[… \d+ bytes left out of stdout, in lines \d+-\d+; narrow it, e\.g\. with grep, tail or sed -n\]\n[\s\S]*\n99999\n100000$/.test(result)) throw new Error(`A long output did not keep its start and its end around a note of what was left out: ${JSON.stringify(result.slice(0, 80))} … ${JSON.stringify(result.slice(-200))}`);
  }
};

/** The approval card of the latest tool call, run as it asks */
async function approve(page: Parameters<Flow['run']>[0]['page']) {
  const approval = page.getByRole('group', { name: 'Confirm tool run' });
  await approval.getByRole('button', { name: 'Run', exact: true }).click();
  await approval.waitFor({ state: 'detached' });
}

const CURL = 'curl -fsS -o items.json https://other.example/items.json; echo "curl: $?"';

export const shellCurl: Flow = {
  name: 'shell-curl',
  label:
    'a curl line runs with no card of its own, as fetch_file, while running code asks: it is blocked from a site not on the list, saying why, and the site is asked about on its card: Allow once → run again, it saves the answer in the working folder, with no card → node reads that file as a Buffer, asking on its card as code does',
  // The sandbox's CSP refuses the site until it is allowed, and the browser says so
  expected: ['other.example/', 'net::ERR_'],
  sandboxReach: ['https://other.example'],
  async run({ page, url }) {
    await page.context().route(/^https:\/\/other\.example\//, (route) => route.fulfill({ status: 200, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, body: '[1, 2]' }));
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/web/notes.md', content: '# Items\n' })}`);
    await settled(page);

    await send(page, bash(CURL));
    const ask = latest(page).getByRole('group', { name: 'Allow a site' });
    await ask.getByText('Blocked a request to other.example: not among the allowed sites.').waitFor({ timeout: 30_000 });
    await ask.getByRole('button', { name: 'Allow once' }).click();
    await latest(page).getByText('Allowed other.example for the next run.').waitFor();
    await latest(page).getByText(/curl: \(7\) Failed to fetch https:\/\/other\.example\/items\.json: other\.example is not among the sites the sandbox may reach/).first().waitFor();
    await settled(page);

    await send(page, bash(CURL));
    await latest(page).getByText(/^結果: curl: 0\s*\[saved: 1 file made\]$/).waitFor({ timeout: 30_000 });
    await settled(page);

    await send(page, bash(`node -e "const b = require('fs').readFileSync('items.json'); console.log(Buffer.isBuffer(b), b.length, b.toString('base64'))"`));
    await approve(page);
    await latest(page).getByText(/^結果: true 6 WzEsIDJd$/).waitFor({ timeout: 30_000 });
  }
};

const DRAW = `node -e "const { createCanvas, loadImage } = require('canvas'); (async () => { const c = createCanvas(300, 200), g = c.getContext('2d'); g.fillStyle = 'red'; g.fillRect(0, 0, 300, 200); const i = await loadImage(c.toBuffer('image/jpeg')); const d = createCanvas(60, 40), h = d.getContext('2d'); h.filter = 'grayscale(1)'; h.drawImage(i, 0, 0, 60, 40); h.filter = 'none'; h.font = '20px sans-serif'; h.fillText('絵', 5, 25); require('fs').writeFileSync('a.png', d.toBuffer()); console.log(i.width, Math.abs(h.getImageData(50, 10, 1, 1).data[1] - 54) < 4); })()"`;

export const shellPictures: Flow = {
  name: 'shell-pictures',
  label: 'a bash line’s node draws with canvas, reads the picture back, filters it and saves a PNG → the next draws an SVG that names it into a PNG with rsvg-convert, asking nothing and sending nothing, though the SVG names a site and has a script → an SVG that unfolds into billions of elements is refused, saying why → Settings → Running code lists what drew them, downloaded',
  async run({ page, url, shot }) {
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/pic/a.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 40"><script>fetch("https://other.example/")</script><image href="a.png" width="60" height="40"/><image href="https://other.example/b.png" width="9" height="9"/><foreignObject width="60" height="40"><b xmlns="http://www.w3.org/1999/xhtml">x</b></foreignObject></svg>' })}`);
    await settled(page);
    await send(page, bash(DRAW));
    await approve(page);
    await latest(page).getByText(/^結果: 300 true\s*\[saved: 1 file made\]$/).waitFor({ timeout: 30_000 });
    await settled(page);
    await send(page, bash('rsvg-convert -w 600 -o b.png a.svg'));
    await latest(page).getByText(/^結果: wrote \/user\/pic\/b\.png \(600×400 px\)[\s\S]*its scripts do not run[\s\S]*other\.example\/b\.png/).waitFor({ timeout: 30_000 });
    await settled(page);
    const nested = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><g id="a0"><path d="M0 0h9"/></g>${Array.from({ length: 12 }, (_, i) => `<g id="a${i + 1}">${`<use href="#a${i}"/>`.repeat(9)}</g>`).join('')}</svg>`;
    await send(page, `#call write_file ${JSON.stringify({ path: 'nested.svg', content: nested })}`);
    await settled(page);
    await send(page, bash('rsvg-convert nested.svg -o c.png'));
    await latest(page).getByText(/rsvg-convert: nested\.svg: it is too heavy to draw here: its elements are drawn billions of times/).first().waitFor({ timeout: 30_000 });
    await settled(page);
    await until('the Service Worker to control the page', () => page.evaluate(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller)));
    await openSettings(page, 'Running code');
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const kept = settings.getByRole('button', { name: 'Remove canvas, rsvg-convert' });
    await kept.scrollIntoViewIfNeeded();
    await settings.getByText(/^[\d.]+ KB (· |of [\d.]+ KB )downloaded$/).waitFor();
    await shot('pictures in Running code');
  }
};
