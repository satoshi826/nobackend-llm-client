// The shell's own commands in the sandbox: sqlite3 on SQLite's WebAssembly (a file of the app's), functions and date, and
// an output too long for the model, cut in its middle
import { addVenice, type Flow, send, sentMessages, settled } from './helpers.ts';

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
