// The shell's python3: Pyodide in the sandbox, run on copies of the files a line reaches, giving back what it changed;
// installed in the browser when its first line is approved, its packages kept as they first load
import type { Page } from 'playwright';
import { pyodidePackage, PYODIDE_CDN } from '../../pyodide-packages.ts';
import { PYTHON_PACKAGES } from '../../../src/lib/sandbox/python-packages.ts';
import { cachedAssets, swReady } from './offline.ts';
import { addVenice, type Flow, openFilesTab, openSettings, previewLayer, send, settled, until } from './helpers.ts';

const latest = (page: Page) => page.locator('[data-message-id]').last();
const bash = (command: string) => `#call bash ${JSON.stringify({ command })}`;

const ANALYZE = `import csv, sys
rows = list(csv.DictReader(open(sys.argv[1])))
total = sum(int(r["score"]) for r in rows)
print(sys.argv[2], total)
with open("summary.txt", "w") as f:
    f.write(f"total {total}\\n")
`;

const PNG = `python3 - <<'EOF'
import struct, zlib
def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
rows = b"".join(b"\\x00" + b"\\x80\\x40\\x20" * 4 for _ in range(4))
png = b"\\x89PNG\\r\\n\\x1a\\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 4, 4, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")
open("chart.png", "wb").write(png)
print("wrote", len(png), "bytes")
EOF`;

// The Python packages the app ships: XlsxWriter writes an .xlsx that pandas reads (with openpyxl, loaded with pandas);
// openpyxl writes one that pandas reads back; python-docx writes a .docx (lxml from Pyodide's CDN); pypdf reads the text of
// a PDF the standard library wrote; seaborn draws a PNG
const XLSX = `python3 - <<'EOF'
import xlsxwriter
book = xlsxwriter.Workbook("scores.xlsx")
sheet = book.add_worksheet()
for i, row in enumerate([["name", "score"], ["a", 3], ["b", 5]]):
    sheet.write_row(i, 0, row)
book.close()
print("written")
EOF`;
const OPENPYXL = `python3 - <<'EOF'
import openpyxl, pandas as pd
wb = openpyxl.Workbook()
wb.active.append(["item", "n"])
wb.active.append(["x", 4])
wb.save("report.xlsx")
print(pd.read_excel("report.xlsx").to_dict("records"))
EOF`;
const DOCX = `python3 - <<'EOF'
import docx
d = docx.Document()
d.add_heading("Report", 0)
d.add_paragraph("total 18")
d.save("report.docx")
print([p.text for p in docx.Document("report.docx").paragraphs])
EOF`;
const PDF = String.raw`python3 - <<'EOF'
content = b"BT /F1 12 Tf 10 50 Td (Hello PDF) Tj ET"
objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
out, at = b"%PDF-1.4\n", []
for i, o in enumerate(objs):
    at.append(len(out))
    out += b"%d 0 obj\n" % (i + 1) + o + b"\nendobj\n"
xref = len(out)
out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1) + b"".join(b"%010d 00000 n \n" % a for a in at)
out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
open("hello.pdf", "wb").write(out)
import pypdf
print(pypdf.PdfReader("hello.pdf").pages[0].extract_text())
EOF`;
const SEABORN = `python3 - <<'EOF'
import seaborn as sns, matplotlib.pyplot as plt
sns.barplot(x=["a", "b"], y=[3, 5])
plt.savefig("bars.png")
print(open("bars.png", "rb").read()[1:4].decode())
EOF`;

/** bpy's Boolean modifier, on the Manifold the app hands the Python worker: a cube with a corner cut out, saved as a .blend file */
const BOOLEAN = `python3 - <<'EOF'
import bpy
cube = bpy.data.objects["Cube"]
bpy.ops.mesh.primitive_cube_add(size=1, location=(1, 1, 1))
m = cube.modifiers.new("B", "BOOLEAN")
m.object = bpy.context.object
bpy.context.view_layer.objects.active = cube
bpy.ops.object.modifier_apply(modifier="B")
bpy.ops.wm.save_as_mainfile(filepath="cut.blend")
print("vertices", len(cube.data.vertices))
EOF`;
/** Whether this Python was begun from the memory of one started when the app was built (scripts/python-ahead.ts) */
const AHEAD = `python3 -c 'import sys; print("ahead", "_bpy_ahead" in sys.modules)'`;
const OPEN_BLEND = `blender -b cut.blend --python-expr 'import bpy; print("opened", len(bpy.data.objects["Cube"].data.vertices))'`;

/** Python's synchronous request (pyodide.http.open_url; requests goes the same way), printing what it got or why not */
const OPEN_URL = `python3 - <<'EOF'
from pyodide.http import open_url
try:
    print("got", open_url("https://api.example/data.json").read())
except Exception as e:
    print("failed:", e)
EOF`;

/** An address of a site allowed by default, which a line's code requests to tell the flow that it runs */
const RUNNING = 'https://cdn.jsdelivr.net/e2e/running';

/** urllib, and pandas reading an address (with urllib), which pyodide-http's patch sends; and a file saved by it */
const URLLIB = `python3 - <<'EOF'
import urllib.request, pandas as pd
try:
    print("got", urllib.request.urlopen("https://api.example/data.json").read(), pd.read_json("https://api.example/data.json")[0].sum())
    urllib.request.urlretrieve("https://api.example/data.json", "got.json")
except Exception as e:
    print("failed:", e)
EOF`;

/**
 * The steps every Python flow starts with: the chat set up, Pyodide's CDN (served from the sha256-checked cache) and
 * Pyodide's packages the page fetched from it. With `installed`, Python installed by a first line that runs code always
 */
async function pythonChat(page: Page, url: string, { installed = true } = {}) {
  const fetched: string[] = [];
  await page.context().route(`${PYODIDE_CDN}**`, async (route) => {
    fetched.push(route.request().url());
    const body = await pyodidePackage(route.request().url());
    if (!body) return route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
    return route.fulfill({ status: 200, body, headers: { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*' } });
  });
  await page.goto(url);
  await addVenice(page);
  await send(page, `#call write_file ${JSON.stringify({ path: '/user/py/data.csv', content: 'name,score\na,3\nb,5\nc,10\n' })}`);
  await settled(page);
  if (installed) {
    await send(page, bash("python3 -c 'print(6 * 7)'"));
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Always allow' }).click();
    await latest(page).getByText(/^結果: 42$/).waitFor();
    await settled(page);
  }
  return fetched;
}

/** The question that installs Python, on a line's card */
const installQuestion = (page: Page) =>
  page.getByRole('group', { name: 'Confirm tool run' }).getByText(/^Python is not installed yet\. Running this first installs Python \(Pyodide 314\.0\.8, [\d.]+ MB\) in this browser\.$/);
const settingsOf = (page: Page) => page.getByRole('dialog', { name: 'Settings' });

/** Turns the sandbox's network to None or Ask in Settings */
async function setNetwork(page: Page, to: 'None' | 'Ask') {
  await openSettings(page, 'Running code');
  await page.getByRole('tablist', { name: 'Network' }).getByRole('tab', { name: to }).click();
  await settingsOf(page).getByRole('button', { name: 'Close' }).click();
}

export const python: Flow = {
  name: 'python',
  label:
    "Settings shows Python not installed → a bash line running python3 -c asks first, its card showing the code and that it installs Python → once run, it is installed and what it printed comes back → a script given args, allowed always, reads the working folder's CSV and its file is saved → a heredoc writes a PNG → stdin piped in is read → an exit code and a traceback come back as Python gives them → with the network off, numpy fails at once, fetching nothing",
  async run({ page, url, a11y, shot }) {
    const fetched = await pythonChat(page, url, { installed: false });

    // Not installed yet: Settings says so, and what installing it takes
    const settings = settingsOf(page);
    await openSettings(page, 'Running code');
    await settings.getByText(/^Pyodide 314\.0\.8 · [\d.]+ MB · not downloaded$/).scrollIntoViewIfNeeded();
    await a11y('python settings not installed');
    await shot('python settings not installed');
    await settings.getByRole('button', { name: 'Close' }).click();

    // -c asks first, with the code on the card, and installs Python first
    await send(page, bash("python3 -c 'print(6 * 7)'"));
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    const installs = installQuestion(page);
    await installs.waitFor();
    await approval.getByText('Code it runs').waitFor();
    await approval.getByText('print(6 * 7)', { exact: true }).waitFor();
    await a11y('python approval');
    await shot('python approval');
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await latest(page).getByText(/^結果: 42$/).waitFor();
    await settled(page);

    // A file with args, allowed always: the card shows the script; what it writes is saved in the working folder
    await send(page, `#call write_file ${JSON.stringify({ path: 'analyze.py', content: ANALYZE })}`);
    await settled(page);
    await send(page, bash('python3 analyze.py data.csv sum'));
    await approval.getByText('/user/py/analyze.py').waitFor();
    await approval.getByText('rows = list(csv.DictReader(open(sys.argv[1])))').waitFor();
    if (await installs.count()) throw new Error('The second Python line asked to install Python again');
    await shot('python script approval', { phone: false });
    await approval.getByRole('button', { name: 'Always allow' }).click();
    await latest(page).getByText(/^結果: sum 18\s*\[saved: 1 file made\]$/).waitFor();
    await settled(page);
    await send(page, bash('cat summary.txt'));
    await latest(page).getByText(/^結果: total 18$/).waitFor();
    await settled(page);

    // A heredoc writes bytes: a PNG
    await send(page, bash(PNG));
    await latest(page).getByText(/^結果: wrote \d+ bytes\s*\[saved: 1 file made\]$/).waitFor();
    await settled(page);
    await send(page, bash("od -An -c -N4 chart.png | tr -d ' '"));
    await latest(page).getByText(/^結果: 211PNG$/).waitFor();
    await settled(page);

    // stdin piped in
    await send(page, bash("tail -n +2 data.csv | cut -d, -f2 | python3 -c 'import sys; print(sum(map(int, sys.stdin)))'"));
    await latest(page).getByText(/^結果: 18$/).waitFor();
    await settled(page);

    // An exit code, and a traceback with none of the app's own frames
    await send(page, bash("python3 -c 'import sys; sys.exit(3)'"));
    await latest(page).getByText(/^結果: \[exit code 3\]$/).waitFor();
    await settled(page);
    await send(page, bash("python3 -c '1 / 0'"));
    const traceback = latest(page).getByText(/^結果: \[stderr\]\s*Traceback \(most recent call last\):\s*File "<string>", line 1, in <module>\s*ZeroDivisionError: division by zero\s*\[exit code 1\]$/);
    await traceback.waitFor();
    await settled(page);

    // The network off, before any package was loaded: a package fails at once, naming the setting, and nothing is
    // fetched
    await openSettings(page, 'Running code');
    if ((await page.getByRole('combobox', { name: 'Let models run code (JavaScript, Python)' }).inputValue()) !== 'allow') throw new Error('Always allow on a Python card did not allow running code');
    await settings.getByRole('button', { name: 'Close' }).click();
    await setNetwork(page, 'None');
    const before = fetched.length;
    await send(page, bash("python3 -c 'import numpy'"));
    await latest(page).getByText(/^python3: numpy is not in Python's standard library .* the sandbox's network is off \(Settings → Running code\)/s).waitFor();
    await settled(page);
    if (fetched.length !== before) throw new Error(`With the network off, Python fetched ${JSON.stringify(fetched.slice(before))}`);
  }
};

export const pythonPackages: Flow = {
  name: 'python-packages',
  label:
    "numpy loads from Pyodide's CDN (served from the sha256-checked cache) → the next python3 finds numpy imported ahead → the packages the app ships come from the app, never the CDN: XlsxWriter writes an .xlsx that pandas reads, openpyxl writes one pandas reads back, python-docx writes a .docx, pypdf reads a PDF, seaborn draws a PNG → with the network off, the packages kept still load: openpyxl, and python-docx with lxml from the CDN → Settings shows Python installed, its packages folded and opened; Remove, and the next line asks to install it again",
  sandboxReach: [new URL(PYODIDE_CDN).origin],
  async run({ page, url, a11y, shot }) {
    const fromApp: string[] = [];
    page.on('request', (r) => {
      if (/\/assets\/[^/]+\.whl$/.test(new URL(r.url()).pathname)) fromApp.push(r.url());
    });
    const fetched = await pythonChat(page, url);

    // A package: numpy, from Pyodide's CDN (its wheel checked against the lock file, here and by Pyodide)
    await send(page, bash("python3 -c 'import numpy as np; print(np.arange(5).sum())'"));
    await latest(page).getByText(/^結果: 10$/).waitFor({ timeout: 90_000 });
    await settled(page);
    if (!fetched.some((u) => /\/numpy-[^/]+\.whl$/.test(u))) throw new Error(`numpy was not fetched from Pyodide's CDN: ${JSON.stringify(fetched)}`);

    // The next Python imported numpy before the line came, as the run before it did
    await send(page, bash("python3 -c 'import sys; print(\"numpy\" in sys.modules)'"));
    await latest(page).getByText(/^結果: True$/).waitFor({ timeout: 90_000 });
    await settled(page);

    // The packages the app ships, from the app (each its wheel at most once), never from Pyodide's CDN
    await send(page, bash(XLSX));
    await latest(page).getByText(/^結果: written\s*\[saved: 1 file made\]$/).waitFor({ timeout: 90_000 });
    await settled(page);
    await send(page, bash(`python3 -c 'import pandas as pd; print(pd.read_excel("scores.xlsx")["score"].sum())'`));
    await latest(page).getByText(/^結果: 8$/).waitFor({ timeout: 90_000 });
    await settled(page);
    await send(page, bash(OPENPYXL));
    await latest(page).getByText(/^結果: \[\{'item': 'x', 'n': 4\}\]\s*\[saved: 1 file made\]$/).waitFor({ timeout: 90_000 });
    await settled(page);
    await send(page, bash(DOCX));
    await latest(page).getByText(/^結果: \['Report', 'total 18'\]\s*\[saved: 1 file made\]$/).waitFor({ timeout: 90_000 });
    await settled(page);
    await send(page, bash(PDF));
    await latest(page).getByText(/^結果: Hello PDF\s*\[saved: 1 file made\]$/).waitFor({ timeout: 90_000 });
    await settled(page);
    await send(page, bash(SEABORN));
    await latest(page).getByText(/^結果: PNG\s*\[saved: 1 file made\]$/).waitFor({ timeout: 90_000 });
    await settled(page);
    const shipped = PYTHON_PACKAGES.map((p) => p.file);
    const wheel = (u: string) => shipped.find((f) => u.slice(u.lastIndexOf('/') + 1).startsWith(f.slice(0, -'.whl'.length)));
    if (fetched.some((u) => shipped.some((f) => u.endsWith(`/${f}`)))) throw new Error(`A package the app ships was fetched from Pyodide's CDN: ${JSON.stringify(fetched)}`);
    const loaded = fromApp.map(wheel);
    const want = shipped.filter((f) => !f.startsWith('python_pptx') && !f.startsWith('tabulate'));
    if (want.some((f) => !loaded.includes(f)) || new Set(loaded).size !== loaded.length) throw new Error(`The app did not hand over each wheel once: ${JSON.stringify(fromApp)}`);
    if (fetched.some((u) => /\/lxml-[^/]+\.whl$/.test(u)) !== true) throw new Error(`python-docx did not load lxml from Pyodide's CDN: ${JSON.stringify(fetched)}`);

    // The network off: the packages kept still load, the app's own (openpyxl) and Pyodide's fetched once (lxml, for
    // python-docx). First the Python started ahead on Ask ends its fetching (of what seaborn needs), which is not this
    // step's
    for (let n = -1; n !== fetched.length; ) {
      n = fetched.length;
      await page.waitForTimeout(3000);
    }
    await setNetwork(page, 'None');
    const offline = fetched.length;
    await send(page, bash(`python3 -c 'import openpyxl; print(openpyxl.load_workbook("report.xlsx").active["A2"].value)'`));
    await latest(page).getByText(/^結果: x$/).waitFor({ timeout: 90_000 });
    await settled(page);
    await send(page, bash(`python3 -c 'import docx; print(docx.Document("report.docx").paragraphs[0].text)'`));
    await latest(page).getByText(/^結果: Report$/).waitFor({ timeout: 90_000 });
    await settled(page);
    if (fetched.length !== offline) throw new Error(`With the network off, Python fetched ${JSON.stringify(fetched.slice(offline))}`);
    await setNetwork(page, 'Ask');

    // Settings: Python installed, with the packages kept (folded at first); removed, the next line asks to install it
    // again, and a denied card leaves it so
    const settings = settingsOf(page);
    await openSettings(page, 'Running code');
    await settings.getByText(/^Pyodide 314\.0\.8 · [\d.]+ MB · downloaded$/).scrollIntoViewIfNeeded();
    const packages = settings.getByRole('list', { name: /^Packages/ });
    if (await packages.count()) throw new Error('The packages are not folded at first');
    await settings.getByRole('button', { name: /^Packages \(\d+\)$/ }).click();
    for (const name of ['numpy', 'lxml', 'xlsxwriter', 'openpyxl']) await packages.getByText(new RegExp(`^${name} `)).waitFor();
    await a11y('python settings installed');
    await shot('python settings installed');
    await settings.getByRole('button', { name: 'Remove Python', exact: true }).click();
    await settings.getByText(/^Pyodide 314\.0\.8 · [\d.]+ MB · not downloaded$/).waitFor();
    await settings.getByRole('button', { name: 'Close' }).click();
    await send(page, bash("python3 -c 'print(1)'"));
    await installQuestion(page).waitFor();
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Deny', exact: true }).click();
    await settled(page);
    await openSettings(page, 'Running code');
    await settings.getByText(/^Pyodide 314\.0\.8 · [\d.]+ MB · not downloaded$/).waitFor();
    await settings.getByRole('button', { name: 'Close' }).click();
  }
};

export const pythonStop: Flow = {
  name: 'python-stop',
  label: 'a run stopped by the user gives what it printed until then and changes nothing, in python3 and in node; one that hangs is stopped at its time limit, a script where it is',
  // A script's URL that stops loading tells python3 that the time is nearly up, and WebKit logs that
  expected: ['Not allowed to load local resource: blob:null/', 'Cannot load blob:null/'],
  sandboxReach: [new URL(PYODIDE_CDN).origin],
  async run({ page, url }) {
    let running = 0;
    await page.context().route(RUNNING, (route) => {
      running++;
      return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
    });
    await pythonChat(page, url);

    // Stopped by the user while its code runs: what it printed until then comes back, what it wrote is not made; the
    // same in node
    await send(page, bash(`python3 -c 'print("started"); open("late.txt", "w").write("x"); from pyodide.http import open_url; open_url("${RUNNING}"); import time; time.sleep(30)'`));
    await until('the Python code to run', () => running === 1, 90_000);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await settled(page);
    await latest(page).getByText('started', { exact: true }).waitFor();
    await send(page, bash('ls late.txt'));
    await latest(page).getByText(/^結果: .*No such file or directory/).waitFor();
    await settled(page);
    await send(page, bash(`node -e "console.log('begun'); fetch('${RUNNING}'); setInterval(() => {}, 1000)"`));
    await until('the node code to run', () => running === 2);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await settled(page);
    await latest(page).getByText('begun', { exact: true }).waitFor();
    // One that would never end is stopped at the limit it was given
    await send(page, `#call bash ${JSON.stringify({ command: `node -e "console.log('hung'); for (;;);"`, timeout: 2 })}`);
    await latest(page).getByText(/hung\s*\[Stopped after 2 s, its time limit/).first().waitFor();
    // Python says where it was, shortly before that
    await send(page, `#call bash ${JSON.stringify({ command: "python3 -c '\nprint(6 * 7)\nwhile True: pass\n'", timeout: 4 })}`);
    await latest(page).getByText(/42\s*Traceback[\s\S]*line 3, in <module>\s*KeyboardInterrupt/).first().waitFor();
  }
};

export const pythonNetwork: Flow = {
  name: 'python-network',
  label: "a python3 request to a site not allowed fails saying why, and the line's card asks about the site: Allow once, and the next line reaches it; the same with urllib and pandas reading the address",
  // The sandbox's CSP refuses a site not allowed, and the browser says so
  expected: ['api.example'],
  sandboxReach: [new URL(PYODIDE_CDN).origin, 'https://api.example'],
  async run({ page, url }) {
    await page.context().route('https://api.example/**', (route) => route.fulfill({ status: 200, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, body: '[1, 2]' }));
    await pythonChat(page, url);

    // A request to a site not allowed fails saying why, and the line's card asks about the site; allowed once, the
    // next line reaches it
    await send(page, bash(OPEN_URL));
    const ask = latest(page).getByRole('group', { name: 'Allow a site' });
    await ask.getByText('Blocked a request to api.example: not among the allowed sites.').waitFor();
    await ask.getByRole('button', { name: 'Allow once' }).click();
    await latest(page).getByText(/^結果: failed: .*Failed to load https:\/\/api\.example\/data\.json: api\.example is not among the sites/s).waitFor();
    await settled(page);
    await send(page, bash(OPEN_URL));
    await latest(page).getByText(/^結果: \[This output comes from the web: .*\]\s*got \[1, 2\]$/).waitFor();
    await settled(page);
    await send(page, bash(URLLIB));
    await latest(page).getByRole('group', { name: 'Allow a site' }).getByRole('button', { name: 'Allow once' }).click({ timeout: 90_000 });
    await latest(page).getByText(/^結果: failed: .*api\.example is not among the sites/s).waitFor();
    await settled(page);
    await send(page, bash(URLLIB));
    await latest(page).getByText(/^結果: \[This output comes from the web: .*\]\s*got b'\[1, 2\]' 3\s*\[saved: 1 file made\]$/).waitFor({ timeout: 90_000 });
    await settled(page);
    // A file that holds the answer as it came is one from outside, as its next reader is told
    await send(page, `#call read_file ${JSON.stringify({ path: '/user/py/got.json' })}`);
    await latest(page).getByText(/This file comes from outside the conversation/).first().waitFor();
    await settled(page);
  }
};

const HELLO_PY = `print("hello", open("squares.txt").read().strip())
open("out.txt", "w").write("done\\n")
`;

const SUM_TEST = `const test = require('node:test');
const assert = require('node:assert');
const sum = (a, b) => a + b;
test('adds', () => assert.strictEqual(sum(1, 2), 3));
test('adds wrong', () => {
  assert.strictEqual(sum(2, 2), 5);
});
`;

export const bpyBoolean: Flow = {
  name: 'bpy',
  label: "a python3 line importing bpy, once Python is installed, applies a Boolean modifier on the Manifold the app hands the Python worker: a cube with a corner cut out has 14 vertices, and still has them when blender -b opens the .blend file the line saved it to; the Python after that begins from the memory of one started when the app was built; bpy's files are kept only once such a line has run, and then a file that imports bpy runs offline",
  // What WebKit logs of a request made while offline
  expected: ['WebKit encountered an internal error'],
  async run({ page, url }) {
    await page.goto(url);
    await addVenice(page);
    await swReady(page);
    const bpyKept = async () => (await cachedAssets(page)).filter((f) => f.includes('/bpy')).length;
    if (await bpyKept()) throw new Error('bpy is kept at install, by those who never use it too');
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/bpy/again.py', content: 'import bpy\nprint("offline", [o.name for o in bpy.data.objects])\n' })}`);
    await settled(page);
    await send(page, bash(BOOLEAN));
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Run', exact: true }).click();
    await latest(page).getByText(/^結果: vertices 14\b/).waitFor({ timeout: 90_000 });
    await settled(page);
    await send(page, bash(OPEN_BLEND));
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Run', exact: true }).click();
    await latest(page).getByText(/opened 14/).first().waitFor({ timeout: 90_000 });
    await settled(page);
    await send(page, bash(AHEAD));
    await page.getByRole('group', { name: 'Confirm tool run' }).getByRole('button', { name: 'Run', exact: true }).click();
    await latest(page).getByText(/^結果: ahead True\b/).waitFor({ timeout: 90_000 });
    await settled(page);

    // The Service Worker has kept what those loaded
    if (!(await bpyKept())) throw new Error('bpy is not kept once used');
    await openFilesTab(page);
    await page.getByText('bpy', { exact: true }).first().click();
    await page.getByRole('main').getByText('again.py', { exact: true }).click();
    await page.context().setOffline(true);
    const layer = previewLayer(page);
    await layer.getByRole('button', { name: 'Run', exact: true }).click();
    await layer.getByRole('region', { name: 'Result' }).getByText(/^offline \['Camera', 'Cube', 'Light'\]/).waitFor({ timeout: 90_000 });
  }
};

export const codeRun: Flow = {
  name: 'code-run',
  label:
    "a chat whose working folder holds scripts: Run on its answer's js block prints what node prints, with no card → Run on its python block asks only to install Python, then prints, and the file it wrote is saved and listed under it → in the Files tab, Run on the folder's .py file saves an edit first, runs it with python3 in its folder and shows what it printed and the file it made in a panel → a .js file there runs with node, its stderr and exit code shown; a model's node --check on a file with a syntax error tells it as Node does, with no card, and its node --test asks with the test file on the card, then reports a passing and a failing test → Settings → Running code shows JavaScript and Python on; Python turned off, it stays installed → the .py file and the python block keep Run, as the js ones do → the model's python3 line says Python is turned off and points to node → JavaScript turned off too sets running code to Don't use: the switches are gone, Python stays in its row, installed, and Run on the .py file still runs it → set back to Ask, both are on",
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/run/hello.py', content: HELLO_PY })}`);
    await settled(page);
    await send(page, `#call write_file ${JSON.stringify({ path: 'fail.js', content: "console.log('started');\nconsole.error('no input');\nprocess.exit(2);\n" })}`);
    await settled(page);

    // A model's node --check: the write already tells of the syntax error; node --check tells it as Node does, running
    // nothing, so with no card
    await send(page, `#call write_file ${JSON.stringify({ path: 'broken.js', content: 'function total(a, b) {\n  return a +;\n}\n' })}`);
    await latest(page).getByText(/Syntax error at \/user\/run\/broken\.js:2(:\d+)?: /).first().waitFor();
    await settled(page);
    await send(page, bash('node --check broken.js'));
    // The tool card's output
    const output = (re: RegExp) => page.locator('pre').filter({ hasText: re }).last();
    await output(/^\/user\/run\/broken\.js:2\s+return a \+;\s+(\^\s+)?SyntaxError: \S/).waitFor();
    await page.getByText('Exit code 1', { exact: true }).last().waitFor();
    if (await page.getByRole('group', { name: 'Confirm tool run' }).count()) throw new Error('node --check asked first');
    await settled(page);

    // node --test runs code, so it asks, the test file on the card; then the spec reporter's tree, counts and failure
    // (a time of 0 is not shown, as Node shows none: WebKit's clock counts whole milliseconds; WebKit places a call at
    // its parenthesis)
    await send(page, `#call write_file ${JSON.stringify({ path: 'sum.test.js', content: SUM_TEST })}`);
    await settled(page);
    await send(page, bash('node --test'));
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    await approval.getByText('/user/run/sum.test.js').waitFor();
    await a11y('node test approval');
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await output(
      /^✔ adds( \([\d.]+ms\))?\s+✖ adds wrong( \([\d.]+ms\))?\s+ℹ tests 2\s+ℹ suites 0\s+ℹ pass 1\s+ℹ fail 1[^]*✖ failing tests:\s+test at sum\.test\.js:5:\d+[^]*AssertionError \[ERR_ASSERTION\]: Expected values to be strictly equal:\s+4 !== 5/
    ).waitFor();
    await shot('node test output');
    await settled(page);

    // A code block's Run: the code runs at once, as the user's own run, in the chat's working folder
    await send(page, '実行できる例');
    const answer = latest(page);
    await answer.getByText('実行できる例です。').waitFor();
    await settled(page);
    const runs = answer.getByRole('button', { name: 'Run', exact: true });
    await runs.nth(0).click();
    await answer.getByText(/358\s+\[ 1, 4, 9 \]/).waitFor();
    if (await page.getByRole('group', { name: 'Confirm tool run' }).count()) throw new Error("The user's own run asked first");
    await runs.nth(1).click();
    await answer.getByText(/^Python is not installed yet\. To run this, Python \(Pyodide 314\.0\.8, [\d.]+ MB\) is installed in this browser\.$/).waitFor();
    await a11y('python install question');
    await shot('python install question');
    await answer.getByRole('button', { name: 'Install and run' }).click();
    await answer.getByText('[0, 1, 4, 9, 16]', { exact: true }).waitFor();
    await answer.getByRole('button', { name: 'Changed files (1)' }).waitFor();
    await answer.getByText('/user/run/squares.txt').waitFor();
    await a11y('code block output');
    await shot('code block output');

    // A .py file in the Files tab: Run saves the edit, then runs it in its folder
    await openFilesTab(page);
    await page.getByText('run', { exact: true }).first().click();
    await page.getByRole('main').getByText('hello.py', { exact: true }).click();
    const layer = previewLayer(page);
    const code = layer.getByRole('textbox', { name: 'File contents' });
    await code.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('print("edited")\n');
    await layer.getByRole('button', { name: 'Run', exact: true }).click();
    const panel = layer.getByRole('region', { name: 'Result' });
    await panel.getByText(/hello 0 1 4 9 16\s+edited/).waitFor();
    await panel.getByRole('button', { name: 'Changed files (1)' }).waitFor();
    await panel.getByText('/user/run/out.txt').waitFor();
    // Run saved the edit first
    await layer.getByRole('button', { name: 'Save' }).waitFor({ state: 'detached' });
    await a11y('file run panel');
    await shot('file run panel');
    await panel.getByRole('button', { name: 'Close the result' }).click();
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });

    // A .js file runs with node: what it printed on stderr, and its exit code
    await page.getByRole('main').getByText('fail.js', { exact: true }).click();
    await layer.getByRole('button', { name: 'Run', exact: true }).click();
    await panel.getByText('no input', { exact: true }).waitFor();
    await panel.getByText('Exit code 2', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });

    // Python turned off, for models: it stays installed, in what this browser keeps
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const installed = settings.getByText(/^Pyodide 314\.0\.8 · [\d.]+ MB · downloaded$/);
    await openSettings(page, 'Running code');
    const js = settings.getByRole('switch', { name: /^JavaScript/ });
    const py = settings.getByRole('switch', { name: /^Python/ });
    await py.waitFor();
    if (!(await js.isChecked()) || !(await py.isChecked())) throw new Error('JavaScript and Python are not both on');
    await a11y('running code languages');
    await shot('running code languages');
    await py.click();
    await until('Python turned off', async () => !(await py.isChecked()));
    if (!(await js.isChecked())) throw new Error('Turning Python off turned JavaScript off');
    await installed.waitFor();
    await a11y('running code python off');
    await shot('running code python off');
    await settings.getByRole('button', { name: 'Close' }).click();

    // Run is the user's own: the .py file and the python block keep it
    await page.getByRole('main').getByText('hello.py', { exact: true }).click();
    await layer.getByRole('button', { name: 'Run', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: 'Chats', exact: true }).click();
    await answer.getByText('実行できる例です。').waitFor();
    const runOn = (lang: string) => answer.locator('.code-block').filter({ has: page.locator('.code-lang', { hasText: new RegExp(`^${lang}$`) }) }).getByRole('button', { name: 'Run', exact: true });
    await runOn('python').waitFor();
    await runOn('js').waitFor();

    // The model's python3 line says Python is off, and points to node
    await send(page, bash("python3 -c 'print(1)'"));
    await output(/python3: not in this shell \(`help` lists what is\)\. The user turned off Python \(Settings → Running code\)\. For code, use node/s).waitFor();
    await settled(page);

    // JavaScript, the last one on, turned off: running code is "Don't use", the switches are gone and Python stays
    // installed, in what this browser keeps
    await openSettings(page, 'Running code');
    const permission = settings.getByRole('combobox', { name: 'Let models run code (JavaScript, Python)' });
    await js.click();
    await until('running code set to Don\'t use', async () => (await permission.inputValue()) === 'deny');
    await js.waitFor({ state: 'detached' });
    await py.waitFor({ state: 'detached' });
    await installed.waitFor();
    await settings.getByRole('button', { name: 'Remove Python', exact: true }).waitFor();
    await permission.scrollIntoViewIfNeeded();
    await a11y('running code both off');
    await shot('running code both off');
    await settings.getByRole('button', { name: 'Close' }).click();

    // Run still runs Python while models may not run code
    await openFilesTab(page);
    await page.getByRole('main').getByText('hello.py', { exact: true }).click();
    await layer.getByRole('button', { name: 'Run', exact: true }).click();
    await panel.getByText(/hello 0 1 4 9 16\s+edited/).waitFor();
    await panel.getByRole('button', { name: 'Close the result' }).click();
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });

    // Set back to Ask: both are on
    await openSettings(page, 'Running code');
    await permission.selectOption('ask');
    await until('both languages back on', async () => (await js.isChecked()) && (await py.isChecked()));
    await settings.getByRole('button', { name: 'Close' }).click();
  }
};
