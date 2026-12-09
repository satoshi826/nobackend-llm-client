// The shell's python3: Pyodide in the sandbox, run on copies of the files a line reaches, giving back what it changed
import { pyodidePackage, PYODIDE_CDN } from '../../pyodide-packages.ts';
import { addVenice, type Flow, openSettings, send, settled } from './helpers.ts';

const latest = (page: Parameters<Flow['run']>[0]['page']) => page.locator('[data-message-id]').last();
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

export const python: Flow = {
  name: 'python',
  label:
    "a bash line running python3 -c asks first, its card showing the code → once run, what it printed comes back → a script given args, allowed always, reads the working folder's CSV and its file is saved → a heredoc writes a PNG → stdin piped in is read → an exit code and a traceback come back as Python gives them → with the network off, numpy fails at once, fetching nothing → numpy loads from Pyodide's CDN (served from the sha256-checked cache) → the next python3 finds numpy imported ahead → a run stopped by the user changes nothing",
  sandboxReach: [new URL(PYODIDE_CDN).origin],
  async run({ page, url, a11y, shot }) {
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

    // -c asks as run_javascript does, with the code on the card
    await send(page, bash("python3 -c 'print(6 * 7)'"));
    const approval = page.getByRole('group', { name: 'Confirm tool run' });
    await approval.getByText('Python it runs').waitFor();
    await approval.getByText('print(6 * 7)', { exact: true }).waitFor();
    await a11y('python approval');
    await shot('python approval');
    await approval.getByRole('button', { name: 'Run', exact: true }).click();
    await latest(page).getByText(/^結果: 42$/).waitFor({ timeout: 30_000 });
    await settled(page);

    // A file with args, allowed always: the card shows the script; what it writes is saved in the working folder
    await send(page, `#call write_file ${JSON.stringify({ path: 'analyze.py', content: ANALYZE })}`);
    await settled(page);
    await send(page, bash('python3 analyze.py data.csv sum'));
    await approval.getByText('/user/py/analyze.py').waitFor();
    await approval.getByText('rows = list(csv.DictReader(open(sys.argv[1])))').waitFor();
    await shot('python script approval', { phone: false });
    await approval.getByRole('button', { name: 'Always allow' }).click();
    await latest(page).getByText(/^結果: sum 18\s*\[saved: 1 file made\]$/).waitFor({ timeout: 30_000 });
    await settled(page);
    await send(page, bash('cat summary.txt'));
    await latest(page).getByText(/^結果: total 18$/).waitFor();
    await settled(page);

    // A heredoc writes bytes: a PNG
    await send(page, bash(PNG));
    await latest(page).getByText(/^結果: wrote \d+ bytes\s*\[saved: 1 file made\]$/).waitFor({ timeout: 30_000 });
    await settled(page);
    await send(page, bash("od -An -c -N4 chart.png | tr -d ' '"));
    await latest(page).getByText(/^結果: 211PNG$/).waitFor();
    await settled(page);

    // stdin piped in
    await send(page, bash("tail -n +2 data.csv | cut -d, -f2 | python3 -c 'import sys; print(sum(map(int, sys.stdin)))'"));
    await latest(page).getByText(/^結果: 18$/).waitFor({ timeout: 30_000 });
    await settled(page);

    // An exit code, and a traceback with none of the app's own frames
    await send(page, bash("python3 -c 'import sys; sys.exit(3)'"));
    await latest(page).getByText(/^結果: \[exit code 3\]$/).waitFor({ timeout: 30_000 });
    await settled(page);
    await send(page, bash("python3 -c '1 / 0'"));
    const traceback = latest(page).getByText(/^結果: \[stderr\]\s*Traceback \(most recent call last\):\s*File "<string>", line 1, in <module>\s*ZeroDivisionError: division by zero\s*\[exit code 1\]$/);
    await traceback.waitFor({ timeout: 30_000 });
    await settled(page);

    // The network off, before any package was loaded: a package fails at once, naming the setting, and nothing is
    // fetched; then back on
    await openSettings(page, 'Running code');
    if ((await page.getByRole('combobox', { name: 'Let models run code (JavaScript, Python)' }).inputValue()) !== 'allow') throw new Error('Always allow on a Python card did not allow running code');
    await page.getByRole('tablist', { name: 'Network' }).getByRole('tab', { name: 'None' }).click();
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();
    const before = fetched.length;
    await send(page, bash("python3 -c 'import numpy'"));
    await latest(page).getByText(/^python3: numpy is not in Python's standard library .* the sandbox's network is off \(Settings → Running code\)/s).waitFor({ timeout: 30_000 });
    await settled(page);
    if (fetched.length !== before) throw new Error(`With the network off, Python fetched ${JSON.stringify(fetched.slice(before))}`);
    await openSettings(page, 'Running code');
    await page.getByRole('tablist', { name: 'Network' }).getByRole('tab', { name: 'Ask' }).click();
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();

    // A package: numpy, from Pyodide's CDN (its wheel checked against the lock file, here and by Pyodide)
    await send(page, bash("python3 -c 'import numpy as np; print(np.arange(5).sum())'"));
    await latest(page).getByText(/^結果: 10$/).waitFor({ timeout: 90_000 });
    await settled(page);
    if (!fetched.some((u) => /\/numpy-[^/]+\.whl$/.test(u))) throw new Error(`numpy was not fetched from Pyodide's CDN: ${JSON.stringify(fetched)}`);

    // The next Python imported numpy before the line came, as the run before it did
    await send(page, bash("python3 -c 'import sys; print(\"numpy\" in sys.modules)'"));
    await latest(page).getByText(/^結果: True$/).waitFor({ timeout: 90_000 });
    await settled(page);

    // Stopped by the user: what it wrote is not made
    await send(page, bash("python3 -c 'open(\"late.txt\", \"w\").write(\"x\"); import time; time.sleep(30)'"));
    await page.waitForTimeout(3000);
    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await settled(page);
    await send(page, bash('ls late.txt'));
    await latest(page).getByText(/^結果: .*No such file or directory/).waitFor();
    await settled(page);
  }
};
