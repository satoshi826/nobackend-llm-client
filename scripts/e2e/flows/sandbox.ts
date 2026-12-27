// Flows of the sandbox's network (Settings → Running code): what pages and code reach, and the question about a site
// not on the list
import type { Page } from 'playwright';
import { addVenice, type Flow, found, moved, openFilesTab, openSettings, previewLayer, send, sentMessages, settled } from './helpers.ts';

/** This code run by node in a bash line, approved on its card; the mock then answers with the start of its result */
async function runCode(page: Page, code: string) {
  await send(page, `#call bash ${JSON.stringify({ command: `node - <<'EOF'\n${code}\nEOF` })}`);
  const approval = page.getByRole('group', { name: 'Confirm tool run' });
  await approval.getByRole('button', { name: 'Run', exact: true }).click();
  await approval.waitFor({ state: 'detached' });
}
/** The latest message, with what the code printed as the mock's answer quotes it */
const latest = (page: Page) => page.locator('[data-message-id]').last();
const printed = (page: Page, text: string | RegExp) => latest(page).getByText(text).first().waitFor();
const fetchCode = (url: string) => `try { const r = await fetch('${url}'); const items = await r.json(); console.log('got', items.length, 'items from', r.url); } catch (e) { console.log('failed:', e.message); }`;

async function setNetwork(page: Page, label: string) {
  await openSettings(page, 'Running code');
  await page.getByRole('tablist', { name: 'Network' }).getByRole('tab', { name: label }).click();
}
const closeSettings = (page: Page) => page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();

/** A page whose script comes from third.example and says so */
const PAGE = '<!doctype html><meta charset="utf-8"><title>Sites</title><h1>Sites</h1><p id="from">nothing loaded</p><script src="https://third.example/lib.js"></script>';

export const sandboxNetwork: Flow = {
  name: 'sandbox-network',
  label:
    "Settings → Running code is on Ask by default: the list starts with the library sites, a site is added and one removed → a listed site is reached; one not listed is blocked and the run's card asks: Allow once → the next run reaches it; the run after asks again: Always allow → the site is in the list → a page shown from the Files tab loads a script from a site not listed: asked under the page, Allow once loads the page again with the script → a run asks again: Allow all sites → the network is on Allow all and the next run reaches the site; a site that does not let the sandbox read its answer (CORS) and one that does not answer fail, each saying why → None: the fetch fails, saying the network is off, and nothing is asked",
  // The sandbox's CSP refuses what is not allowed, and the browser says so (WebKit names no address for a CORS refusal)
  expected: ['other.example/', 'third.example/', 'api.example/off.json', 'net::ERR_', 'not allowed by Access-Control-Allow-Origin'],
  sandboxReach: ['https://api.example', 'https://other.example', 'https://third.example'],
  async run({ page, url, a11y, shot }) {
    const requested: string[] = [];
    await page.context().route(/^https:\/\/(api|other|third)\.example\//, (route) => {
      const u = new URL(route.request().url());
      // A HEAD is the sandbox checking whether a site that failed a request answers at all
      if (route.request().method() !== 'HEAD') requested.push(u.host + u.pathname);
      if (u.pathname === '/down.json') return route.abort('connectionrefused');
      // Not for the sandbox, which has no origin (Playwright adds one that lets it in to a response that has none)
      if (u.pathname === '/nocors.json') return route.fulfill({ status: 200, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://third.example' }, body: '[1, 2]' });
      if (u.pathname === '/lib.js') return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/javascript' }, body: "document.getElementById('from').textContent = 'loaded from third.example';" });
      return route.fulfill({ status: 200, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, body: '[1, 2]' });
    });
    await page.goto(url);
    await addVenice(page);

    // Ask (the default): the list, with a site added and one removed
    await openSettings(page, 'Running code');
    await page.getByRole('tablist', { name: 'Network' }).getByRole('tab', { name: 'Ask', selected: true }).waitFor();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByText('cdn.jsdelivr.net', { exact: true }).waitFor();
    await settings.getByRole('textbox', { name: 'Site to allow' }).fill('https://API.example/data');
    await settings.getByRole('button', { name: 'Add', exact: true }).click();
    await settings.getByText('api.example', { exact: true }).waitFor();
    await settings.getByRole('button', { name: 'Remove unpkg.com from the list' }).click();
    await settings.getByText('unpkg.com', { exact: true }).waitFor({ state: 'detached' });
    await settings.getByRole('textbox', { name: 'Site to allow' }).fill('not a site');
    await settings.getByRole('button', { name: 'Add', exact: true }).click();
    await settings.getByText('Enter the name of a site, such as cdn.example.com.').waitFor();
    await settings.getByRole('textbox', { name: 'Site to allow' }).fill('');
    await a11y('sandbox network settings');
    await shot('sandbox network settings');
    await closeSettings(page);

    await runCode(page, fetchCode('https://api.example/listed.json'));
    await printed(page, 'got 2 items from https://api.example/listed.json');
    await settled(page);

    // A site not on the list: blocked, and asked on the run's card
    await runCode(page, fetchCode('https://other.example/blocked.json'));
    const ask = latest(page).getByRole('group', { name: 'Allow a site' });
    await ask.getByText('Blocked a request to other.example: not among the allowed sites.').waitFor();
    await a11y('site question on a run');
    await shot('site question on a run');
    await ask.getByRole('button', { name: 'Allow once' }).click();
    await latest(page).getByText('Allowed other.example for the next run.').waitFor();
    await printed(page, 'failed: fetch failed: https://other.example/blocked.json: other.example is not among the sites the sandbox may reach (Settings → Running code): the user is asked whether to allow it, and a site allowed is reached when this runs again');
    await settled(page);
    await runCode(page, fetchCode('https://other.example/once.json'));
    await printed(page, 'got 2 items from https://other.example/once.json');
    await settled(page);
    // Once used, it is asked about again
    await runCode(page, fetchCode('https://other.example/again.json'));
    await latest(page).getByRole('group', { name: 'Allow a site' }).getByRole('button', { name: 'Always allow' }).click();
    await latest(page).getByText('Added other.example to the allowed sites.').waitFor();
    await settled(page);
    await runCode(page, fetchCode('https://other.example/always.json'));
    await printed(page, 'got 2 items from https://other.example/always.json');
    await settled(page);
    await openSettings(page, 'Running code');
    await page.getByRole('dialog', { name: 'Settings' }).getByText('other.example', { exact: true }).waitFor();
    await closeSettings(page);

    // A page shown from the Files tab: asked under the page; allowed once, it is loaded again with the script
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/sites/sites.html', content: PAGE })}`);
    await settled(page);
    await openFilesTab(page);
    await page.getByRole('main').getByText('sites', { exact: true }).click();
    await page.getByRole('main').getByText('sites.html').click();
    const preview = previewLayer(page).frameLocator('iframe[src*="/sandbox/"]');
    await preview.getByText('nothing loaded').waitFor();
    const pageAsk = previewLayer(page).getByRole('group', { name: 'Allow a site' });
    await pageAsk.getByText('Blocked a request to third.example: not among the allowed sites.').waitFor();
    await a11y('site question on a page');
    await shot('site question on a page');
    await pageAsk.getByRole('button', { name: 'Allow once' }).click();
    await preview.getByText('loaded from third.example').waitFor();
    await pageAsk.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');

    // Allow all sites: no more asking, any https site
    await page.getByRole('tab', { name: 'Chats' }).click();
    await runCode(page, fetchCode('https://third.example/asked.json'));
    await latest(page).getByRole('group', { name: 'Allow a site' }).getByRole('button', { name: 'Allow all sites' }).click();
    await latest(page).getByText('Allowed all sites from now on.').waitFor();
    await settled(page);
    await runCode(page, fetchCode('https://third.example/web.json'));
    await printed(page, /^結果: \[This output comes from the web: .*\]\s*got 2 items from https:\/\/third\.example\/web\.json$/);
    await settled(page);
    // A file that holds the answer as it came is one from outside, as its next reader is told
    await runCode(page, "import { writeFileSync } from 'node:fs'; const r = await fetch('https://third.example/web.json'); writeFileSync('items.json', Buffer.from(await r.arrayBuffer()));");
    await printed(page, /1 file made/);
    await settled(page);
    await send(page, `#call read_file ${JSON.stringify({ path: '/user/sites/items.json' })}`);
    await printed(page, /This file comes from outside the conversation/);
    await settled(page);
    // Why a request failed, in its error: the site does not let the sandbox read its answer (CORS), or does not answer
    await runCode(page, fetchCode('https://third.example/nocors.json'));
    await printed(page, 'failed: fetch failed: https://third.example/nocors.json: third.example answered, but does not let pages and code with no origin read its answer (CORS)');
    await settled(page);
    await runCode(page, fetchCode('https://third.example/down.json'));
    await printed(page, /^failed: fetch failed: https:\/\/third\.example\/down\.json: third\.example could not be reached/);
    await settled(page);
    await openSettings(page, 'Running code');
    await page.getByRole('tablist', { name: 'Network' }).getByRole('tab', { name: 'Allow all', selected: true }).waitFor();
    await closeSettings(page);

    // None: nothing is reached, and nothing is asked
    await setNetwork(page, 'None');
    await closeSettings(page);
    await runCode(page, fetchCode('https://api.example/off.json'));
    await printed(page, "failed: fetch failed: https://api.example/off.json: the sandbox's network is off in Settings → Running code");
    await settled(page);
    if (await latest(page).getByRole('group', { name: 'Allow a site' }).count()) throw new Error('With no network, a site was asked about');

    // Each address once (WebKit may fetch the page's script twice: its preload scanner's request is not reused)
    const want = ['api.example/listed.json', 'other.example/once.json', 'other.example/always.json', 'third.example/lib.js', 'third.example/web.json', 'third.example/nocors.json', 'third.example/down.json'];
    if (JSON.stringify([...new Set(requested)]) !== JSON.stringify(want)) throw new Error(`Requested: ${JSON.stringify(requested)}`);
  }
};

/** Pages that try to leave the sandbox, and a part of what the browser says when it refuses: a form sent to another site, a frame sent there and to a blob: URL */
const leave = (to: string) => `<!doctype html><meta charset="utf-8"><title>Leave</title><p>leaving</p><script>setTimeout(() => { location.href = ${to}; }, 100);</script>`;
const ESCAPES: Record<string, { page: string; refused: string }> = {
  'form.html': {
    page: `<!doctype html><meta charset="utf-8"><title>Form</title><form id="f" action="https://api.example/form" method="post"><input name="d" value="kept"></form><script>setTimeout(() => document.getElementById('f').submit(), 100);</script>`,
    refused: 'api.example/form'
  },
  // The app's frame-src refuses them, and its own listener says so
  'nav.html': { page: leave("'https://api.example/nav'"), refused: 'CSP violation: frame-src blocked https://api.example' },
  'blob.html': { page: leave("URL.createObjectURL(new Blob(['<p>left</p>'], { type: 'text/html' }))"), refused: 'CSP violation: frame-src blocked' }
};

export const sandboxEscape: Flow = {
  name: 'sandbox-escape',
  label: 'with the network on Ask, Allow all and None, pages shown from the Files tab send a form to another site, and send their frame to another site and to a blob: URL → each is refused: the frame is not where it was sent, and nothing is requested',
  // The CSPs refuse them (the sandbox's form-action, the app's frame-src), and the browser says so
  expected: ['https://api.example', 'CSP violation: frame-src blocked', "Framing ''", 'blob:'],
  sandboxReach: ['https://api.example'],
  async run({ page, url }) {
    const requested: string[] = [];
    await page.context().route('https://api.example/**', (route) => {
      requested.push(new URL(route.request().url()).pathname);
      return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/html' }, body: '<p>left</p>' });
    });
    await page.goto(url);
    await addVenice(page);
    for (const [name, { page: content }] of Object.entries(ESCAPES)) {
      await send(page, `#call write_file ${JSON.stringify({ path: `/user/escape/${name}`, content })}`);
      await settled(page);
    }
    await openFilesTab(page);
    await page.getByRole('main').getByText('escape', { exact: true }).click();
    for (const mode of ['Ask', 'Allow all', 'None']) {
      await setNetwork(page, mode);
      await closeSettings(page);
      for (const [name, { refused }] of Object.entries(ESCAPES)) {
        const said = page.context().waitForEvent('console', (m) => m.text().includes(refused));
        await page.getByRole('main').getByText(name, { exact: true }).click();
        await said;
        const frame = found(await (await previewLayer(page).locator('iframe').elementHandle()).contentFrame(), "preview's frame");
        if (/^(https:\/\/api\.example|blob:)/.test(frame.url())) throw new Error(`${mode}, ${name}: the frame went to ${frame.url()}`);
        await page.keyboard.press('Escape');
        await previewLayer(page).waitFor({ state: 'detached' });
      }
    }
    if (requested.length) throw new Error(`Requested from api.example: ${JSON.stringify(requested)}`);
  }
};

/** The relay of the build sandboxRefetch runs on: answered by its route */
const RELAY = 'https://relay.example/';
/** A page whose script fetches from a site that refuses browsers, and shows what it got */
const REFUSED_PAGE = `<!doctype html><meta charset="utf-8"><title>Refused</title><p id="out">waiting</p><script>fetch('https://nocors.example/page.json').then((r) => r.json().then((items) => { document.getElementById('out').textContent = 'got ' + items.length + ' items from ' + r.url; })).catch((e) => { document.getElementById('out').textContent = 'failed: ' + e.message; });</script>`;

export const sandboxRefetch: Flow = {
  name: 'sandbox-refetch',
  label:
    'in a build with a relay, on Allow all: node in bash fetches from a site that refuses browsers (CORS) → the fetch page asks whether a page or code may fetch it → Fetch: the run gets it through the relay → curl in bash, with no card of its own, gets it the same way → a page shown from the Files tab fetches from that site → asked the same way → Fetch: the page shows what it got',
  env: { VITE_FETCH_RELAY_URL: RELAY },
  // The site refuses the sandbox and the fetch page (CORS), and the browser says so
  expected: ['nocors.example', 'Access-Control-Allow-Origin', 'net::ERR_FAILED'],
  reach: ['https://nocors.example', 'https://relay.example'],
  sandboxReach: ['https://nocors.example'],
  async run({ page, url, a11y, shot }) {
    const relayed: string[] = [];
    // Allowed only for its own site's pages (Playwright adds an Access-Control-Allow-Origin that lets the page in to a
    // response that has none)
    await page.context().route('https://nocors.example/**', (route) => route.fulfill({ status: 200, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://nocors.example' }, body: '[1, 2, 3]' }));
    await page.context().route(`${RELAY}**`, (route) => {
      relayed.push(new URL(route.request().url()).searchParams.get('url') ?? '');
      return route.fulfill({ status: 200, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, body: '[1, 2, 3]' });
    });
    await page.goto(url);
    await addVenice(page);
    await setNetwork(page, 'Allow all');
    await closeSettings(page);

    // Code: refused by the site, asked about in the fetch page, fetched through the relay
    const fetchPage = page.frameLocator('iframe[src*="mode=page"]');
    await runCode(page, fetchCode('https://nocors.example/data.json'));
    await fetchPage.getByText('A page or code wants to fetch from the web').waitFor();
    await fetchPage.getByText('https://nocors.example/data.json').waitFor();
    await a11y('fetch page question for code');
    await shot('fetch page question for code');
    await fetchPage.getByRole('button', { name: 'Fetch' }).click();
    await printed(page, 'got 3 items from https://nocors.example/data.json');
    await settled(page);

    // curl: the same, with no card of its own (as fetch_file)
    await send(page, `#call bash ${JSON.stringify({ command: 'curl -sS https://nocors.example/curl.json' })}`);
    await fetchPage.getByText('https://nocors.example/curl.json').waitFor();
    await fetchPage.getByRole('button', { name: 'Fetch' }).click();
    await printed(page, /^結果: \[This output comes from the web: .*\]\s*\[1, 2, 3\]$/);
    await settled(page);

    // A page shown from the Files tab: the same
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/refused/refused.html', content: REFUSED_PAGE })}`);
    await settled(page);
    await openFilesTab(page);
    await page.getByRole('main').getByText('refused', { exact: true }).click();
    await page.getByRole('main').getByText('refused.html').click();
    const preview = previewLayer(page).frameLocator('iframe[src*="/sandbox/"]');
    await fetchPage.getByText('https://nocors.example/page.json').waitFor();
    // Asked as the preview moves in
    await moved(page);
    await fetchPage.getByRole('button', { name: 'Fetch' }).click();
    await preview.getByText('got 3 items from https://nocors.example/page.json').waitFor();
    if (JSON.stringify(relayed) !== JSON.stringify(['https://nocors.example/data.json', 'https://nocors.example/curl.json', 'https://nocors.example/page.json'])) throw new Error(`Relayed: ${JSON.stringify(relayed)}`);
  }
};

/**
 * A page that uses the page API when it has it, each result on a line of its own: writes a file of its site, then lists
 * and reads them; lists the models; asks the model without and with streaming, for a tool call and with the tool's
 * result; sends a parameter that is not supported; and, refused a temperature by the provider, reads why from the error
 * and asks again without it
 */
const API_PAGE = `<!doctype html><meta charset="utf-8"><title>API</title><div id="out">waiting</div><script>
const out = document.getElementById('out');
const say = (text) => { const p = document.createElement('p'); p.textContent = text; out.append(p); };
(async () => {
  if (!window.nbl) { out.textContent = 'no page API'; return; }
  out.textContent = '';
  await nbl.files.write('data/note.txt', 'written by the page');
  say((await nbl.files.list()).join(', ') + ' / ' + (await nbl.files.read('data/note.txt')));
  const models = await nbl.models();
  say('models: ' + (models.length > 0 && models.every((m) => m.id.startsWith('venice/') && m.name)));
  const hi = [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'hello from the page' }];
  const plain = await nbl.chat.completions.create({ messages: hi });
  say('plain: ' + plain.object + ' ' + plain.choices[0].finish_reason + ' ' + plain.choices[0].message.content.includes('hello from the page'));
  let text = '', chunks = 0, finish = '', usage = 0;
  for await (const c of await nbl.chat.completions.create({ model: models[0].id, messages: hi, stream: true, stream_options: { include_usage: true } })) {
    chunks++;
    text += c.choices[0]?.delta?.content ?? '';
    finish = c.choices[0]?.finish_reason ?? finish;
    usage = c.usage?.total_tokens ?? usage;
  }
  say('streamed: ' + (chunks > 2) + ' ' + finish + ' ' + text.includes('hello from the page') + ' ' + (usage > 0));
  const tools = [{ type: 'function', function: { name: 'give_item', description: 'Give an item', parameters: { type: 'object', properties: { item: { type: 'string' } } } } }];
  const ask = [{ role: 'user', content: '#call give_item {"item":"apple"}' }];
  const called = await nbl.chat.completions.create({ messages: ask, tools });
  const call = called.choices[0].message.tool_calls[0];
  say('tool: ' + called.choices[0].finish_reason + ' ' + call.function.name + ' ' + call.function.arguments);
  const after = await nbl.chat.completions.create({ messages: [...ask, called.choices[0].message, { role: 'tool', tool_call_id: call.id, content: 'given' }], tools });
  say('after: ' + after.choices[0].message.content);
  await nbl.chat.completions.create({ messages: hi, top_p: 0.5 }).catch((e) => say('refused: ' + e.name + ' ' + e.message));
  say('cost: ' + typeof plain.usage.cost_usd + ' / default: ' + models.filter((m) => m.default).length + ' ' + typeof models[0].capabilities);
  const warm = [{ role: 'user', content: '#notemp warm' }];
  const answer = await nbl.chat.completions.create({ messages: warm, temperature: 0.7 }).catch((e) => {
    say('provider: ' + [e.name, e.status, e.code, e.param, e.providerMessage.includes('temperature'), e.message.startsWith('The model call failed (bad_request, HTTP 400): ')].join(' '));
    return e.param === 'temperature' ? nbl.chat.completions.create({ messages: warm }) : Promise.reject(e);
  });
  say('fallback: ' + answer.choices[0].finish_reason);
})().catch((e) => say('failed: ' + e.message));
</script>`;

export const pageApi: Flow = {
  name: 'page-api',
  label:
    "a page shown from the Files tab has no window.nbl → Settings → Running code, for developers: the page API is turned on → shown again, the page writes, lists and reads the files of its site, lists the models (one the default, with what each can do), gets answers without and with streaming (with their cost), a tool call and the answer to its result, a TypeError for a parameter not supported, and the provider's refusal of temperature with its status, code and param, after which it asks again without it → a model tries the page with preview_page and replies for its stand-in nbl: the page runs the same, with no model called and no cost, and the result tells each call and the reply it got, a reply for a call the page did not make left unused and named",
  // The provider's refusal of temperature
  expected: ['status of 400 (Bad Request)'],
  async run({ page, url, a11y, shot }) {
    await page.goto(url);
    await addVenice(page);
    await send(page, `#call write_file ${JSON.stringify({ path: '/user/tool/index.html', content: API_PAGE })}`);
    await settled(page);
    await openFilesTab(page);
    await page.getByRole('main').getByText('tool', { exact: true }).click();
    const show = () => page.getByRole('main').getByText('index.html', { exact: true }).click();
    const preview = previewLayer(page).frameLocator('iframe[src*="/sandbox/"]');
    await show();
    await preview.getByText('no page API').waitFor();
    await page.keyboard.press('Escape');
    await previewLayer(page).waitFor({ state: 'detached' });

    await openSettings(page, 'Running code');
    const toggle = page.getByRole('dialog', { name: 'Settings' }).getByRole('switch', { name: /^Let pages use their files and the model/ });
    if (await toggle.isChecked()) throw new Error('The page API is on by default');
    await toggle.check();
    await toggle.scrollIntoViewIfNeeded();
    await a11y('page API setting');
    await shot('page API setting');
    await closeSettings(page);

    await show();
    await preview.getByText('data/note.txt, index.html / written by the page').waitFor();
    for (const line of [
      'models: true',
      'plain: chat.completion stop true',
      'streamed: true stop true true',
      'tool: tool_calls give_item {"item":"apple"}',
      'after: 結果: given',
      'refused: TypeError nbl.chat.completions.create: top_p is not supported.',
      'cost: number / default: 1 object',
      'provider: Error 400 bad_request temperature true true',
      'fallback: stop'
    ])
      await preview.getByText(line, { exact: true }).waitFor();
    if (await preview.getByText(/^failed: /).count()) throw new Error(`The page failed: ${await preview.getByText(/^failed: /).textContent()}`);
    await page.keyboard.press('Escape');
    await previewLayer(page).waitFor({ state: 'detached' });

    // Tried by a model: a stand-in nbl answers with the replies it gives, in order, each call skipping one for a call of
    // another kind (top_p is refused before any reply)
    // What the page would send the provider, were it reached
    let reached = false;
    page.on('request', (r) => {
      const messages = r.method() === 'POST' && /chat\/completions/.test(r.url()) ? sentMessages(r) : [];
      if (messages.some((m) => m.content === 'hello from the page' || m.content === '#notemp warm')) reached = true;
    });
    const refused = "Unsupported parameter: 'temperature' is not supported with this model.";
    const replies = [
      // For a call asking for JSON by that schema, which the page never makes: no call takes it
      { for: 'greeting', content: '{"mood":"glad"}' },
      'Hi, hello from the page.',
      'Streamed: hello from the page.',
      { content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'give_item', arguments: '{"item":"apple"}' } }] },
      '結果: given',
      { error: { code: 'bad_request', status: 400, param: 'temperature', providerMessage: refused } },
      'Warm.'
    ];
    await page.getByRole('tab', { name: 'Chats' }).click();
    await send(page, `#call preview_page ${JSON.stringify({ path: '/user/tool/index.html', nbl_replies: replies })}`);
    const sent = page.waitForRequest((r) => r.method() === 'POST' && !!r.postData()?.includes('What the page did with its stand-in nbl'));
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    const messages = sentMessages(await sent);
    const result = String(messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '');
    await settled(page);
    for (const line of [
      'data/note.txt, index.html / written by the page',
      'plain: chat.completion stop true',
      'streamed: true stop true false',
      'tool: tool_calls give_item {"item":"apple"}',
      'after: 結果: given',
      'refused: TypeError nbl.chat.completions.create: top_p is not supported.',
      'cost: undefined / default: 1 object',
      'provider: Error 400 bad_request temperature true true',
      'fallback: stop',
      'What the page did with its stand-in nbl (no model was called):\nfiles.write data/note.txt (19 characters, kept for this preview only)\nchat.completions.create 1 (2 messages): answered with nbl_replies[1]',
      'chat.completions.create 5: nbl.chat.completions.create: top_p is not supported.\nchat.completions.create 6 (1 message, temperature 0.7): threw nbl_replies[5] (bad_request)\nchat.completions.create 7 (1 message): answered with nbl_replies[6]',
      'No call took nbl_replies[0] (for "greeting").'
    ])
      if (!result.includes(line)) throw new Error(`The tried page's result did not say ${JSON.stringify(line)}: ${result}`);
    if (reached) throw new Error('The tried page reached the provider');
  }
};
