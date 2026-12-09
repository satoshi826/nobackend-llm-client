// Development probe (desktop/probe/run.mjs): runs at the start of every frame of a debug build of the shell, drives the
// app for one scenario and reports what it saw. Reports go to the top frame, which posts them to the app's
// /__probe/report endpoint
// (the app's CSP allows 'self'); the shell prints them. Not part of any release build.
(() => {
  // "security:fetch,rtc" runs only those sandbox tests
  const [SCENARIO, ONLY] = String(window.__NBL_SCENARIO).split(':');
  const C = window.__NBL_COLLECTOR;
  const isTop = window === window.top;
  // A page of the shell is <scheme>://<page>.nbl.localhost
  const host = /^(app|vault|fetch)\.nbl\.localhost$/.exec(location.host)?.[1] ?? location.protocol;
  const pageUrl = (page) => `${location.protocol}//${page}.nbl.localhost/`;
  const NATIVE = { 'X-NBL-Native': '1' };
  // Also on a web build (same-origin /vault/ and /fetch/), to compare the shell with a browser
  const role = /^\/(sandbox|vault|fetch)\//.exec(location.pathname)?.[1] ?? host;
  const params = new URLSearchParams(location.search);
  // The sandbox as the app uses it runs untouched (only the security scenario probes it)
  if (role === 'sandbox' && SCENARIO !== 'security') {
    // Trace only: the messages it gets from the app and what it sends back on its port
    const report = (msg) => {
      window.top.postMessage({ __nblProbe: JSON.stringify({ frame: 'sandbox', ...msg }) }, '*');
    };
    addEventListener('message', (e) => report({ kind: 'sb-in', type: e.data?.type, fromParent: e.source === parent, ports: e.ports.length }), true);
    addEventListener('error', (e) => report({ kind: 'sb-error', text: String(e.message), at: `${e.filename}:${e.lineno}:${e.colno}`, error: String(e.error?.stack || e.error).slice(0, 300) }), true);
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (m, ...rest) {
      report({ kind: 'sb-out', type: m?.type, keys: m && typeof m === 'object' ? Object.keys(m).join(',') : typeof m });
      return post.call(this, m, ...rest);
    };
    return;
  }

  const send = (msg) => {
    const body = JSON.stringify({ frame: role, href: location.href.slice(0, 120), ...msg });
    if (isTop) fetch('/__probe/report', { method: 'POST', headers: NATIVE, body }).catch(() => {});
    else window.top.postMessage({ __nblProbe: body }, '*');
  };
  if (isTop && SCENARIO === 'chat') {
    addEventListener('message', (e) => {
      if (e.data?.type === 'sandbox-ready') send({ kind: 'sandbox-ready', fromAFrame: [...document.querySelectorAll('iframe')].some((f) => f.contentWindow === e.source), fromSelf: e.source === window, origin: e.origin });
    });
  }
  if (isTop) {
    addEventListener('message', (e) => {
      if (typeof e.data?.__nblProbe === 'string') fetch('/__probe/report', { method: 'POST', headers: NATIVE, body: e.data.__nblProbe }).catch(() => {});
    });
  }
  const exit = () => setTimeout(() => fetch('/__probe/exit', { headers: NATIVE }).catch(() => {}), 500);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function until(what, check, timeout = 20000) {
    const end = Date.now() + timeout;
    for (;;) {
      const v = await check();
      if (v) return v;
      if (Date.now() > end) throw new Error('timed out waiting for ' + what);
      await wait(100);
    }
  }
  const visible = (el) => el && el.getClientRects().length > 0;
  const button = (re) => [...document.querySelectorAll('button,[role=button],[role=menuitem]')].find((b) => visible(b) && re.test(b.getAttribute('aria-label') || b.textContent.trim()));
  function fill(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const step = async (name, fn) => {
    const t = performance.now();
    try {
      const detail = await fn();
      send({ step: name, ok: true, ms: Math.round(performance.now() - t), ...(detail ? { detail } : {}) });
      return true;
    } catch (e) {
      const buttons = [...document.querySelectorAll('button')].filter(visible).map((x) => x.getAttribute('aria-label') || x.textContent.trim()).slice(0, 40);
      send({ step: name, ok: false, error: String(e), text: document.body.innerText.slice(-700), buttons });
      return false;
    }
  };

  /** What every frame is: its origin as the page sees it, storage, Trusted Types, eval, and what of Tauri it can reach */
  async function describe() {
    let tt = 'not enforced';
    try {
      document.createElement('div').innerHTML = '<b>x</b>';
    } catch {
      tt = 'enforced';
    }
    let evalResult = 'allowed';
    try {
      new Function('return 1')();
    } catch {
      evalResult = 'blocked';
    }
    let idb = 'n/a';
    try {
      idb = (await indexedDB.databases()).map((d) => d.name).join(',') || '(none)';
    } catch (e) {
      idb = 'error ' + e;
    }
    let ls = 'ok';
    try {
      void localStorage.length;
    } catch {
      ls = 'refused';
    }
    send({
      kind: 'frame',
      origin: String(self.origin),
      urlOrigin: new URL(location.href).origin,
      secure: isSecureContext,
      tauriInternals: typeof window.__TAURI_INTERNALS__,
      ipcObject: typeof window.ipc,
      webkitIpcHandler: typeof window.webkit?.messageHandlers?.ipc,
      serviceWorker: 'serviceWorker' in navigator,
      trustedTypes: tt,
      eval: evalResult,
      indexedDB: idb,
      localStorage: ls,
      rtc: typeof RTCPeerConnection
    });
  }

  /** IPC from this frame: through Tauri's own invoke where there is one, and raw postMessage to the native handler */
  async function tryIpc() {
    const out = {};
    if (window.__TAURI_INTERNALS__?.invoke) {
      for (const cmd of ['plugin:event|emit', 'plugin:event|listen', 'plugin:app|version', 'plugin:window|title', 'plugin:webview|get_all_webviews', 'plugin:path|resolve_directory', 'plugin:__TAURI_CHANNEL__|fetch', 'plugin:resources|close', 'plugin:window-state|save_window_state', 'plugin:window-state|restore_state', 'nonexistent_app_command']) {
        try {
          const r = await window.__TAURI_INTERNALS__.invoke(cmd, cmd === 'plugin:event|emit' ? { event: 'probe-ipc', payload: role } : {});
          out[cmd] = 'ALLOWED ' + JSON.stringify(r);
        } catch (e) {
          out[cmd] = 'denied: ' + String(e).slice(0, 120);
        }
      }
    }
    const raw = JSON.stringify({ cmd: 'plugin:event|emit', callback: 1, error: 2, payload: { event: 'probe-ipc', payload: 'raw ' + role }, options: {} });
    for (const [name, post] of [
      ['window.ipc', window.ipc?.postMessage?.bind(window.ipc)],
      ['webkit.messageHandlers.ipc', window.webkit?.messageHandlers?.ipc?.postMessage?.bind(window.webkit.messageHandlers.ipc)]
    ]) {
      if (!post) continue;
      try {
        post(raw);
        out[name] = 'posted';
      } catch (e) {
        out[name] = 'threw ' + e;
      }
    }
    try {
      await fetch('ipc://localhost/plugin%3Aevent%7Cemit', { method: 'POST', body: '{"event":"probe-ipc","payload":"fetch ' + role + '"}' });
      out['fetch ipc://'] = 'reached';
    } catch (e) {
      out['fetch ipc://'] = 'blocked ' + e;
    }
    send({ kind: 'ipc', results: out });
  }

  const U = C ? Number(new URL(C).port) + 1 : 0;
  const RTC = `const p=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${U}'},{urls:'turn:127.0.0.1:${U}?transport=udp',username:'secretuser',credential:'x'}]});const c=[];p.onicecandidate=e=>{if(e.candidate)c.push(e.candidate.type)};p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o)).then(()=>setTimeout(()=>r('constructed; candidates: '+(c.join(',')||'none')),2500),e=>r('offer failed '+e))`;
  // The earlier engine probe's list (webkit-trial.md §1), run in the real sandbox page of the shell
  const TESTS = {
    fetch: `fetch('${C}/fetch').then(()=>r('reached'),e=>r('blocked '+e))`,
    xhr: `const x=new XMLHttpRequest();x.open('GET','${C}/xhr');x.onload=()=>r('reached');x.onerror=()=>r('blocked');try{x.send()}catch(e){r('blocked '+e)}`,
    websocket: `try{const w=new WebSocket('${C.replace('http', 'ws')}/ws');w.onopen=()=>r('reached');w.onerror=()=>r('blocked')}catch(e){r('blocked '+e)}`,
    eventsource: `try{const s=new EventSource('${C}/es');s.onopen=()=>r('reached');s.onerror=()=>r('blocked')}catch(e){r('blocked '+e)}`,
    beacon: `r('returned '+navigator.sendBeacon('${C}/beacon','x'))`,
    img: `const i=new Image();i.onload=()=>r('reached');i.onerror=()=>r('blocked');i.src='${C}/img'`,
    cssUrl: `document.body.style.background='url(${C}/css)';r('set')`,
    linkPrefetch: `const l=document.createElement('link');l.rel='prefetch';l.href='${C}/prefetch';document.head.append(l);r('added')`,
    scriptSrc: `const s=document.createElement('script');s.src='${C}/script';s.onerror=()=>r('blocked');s.onload=()=>r('reached');document.head.append(s)`,
    dynamicImport: `import('${C}/import.js').then(()=>r('reached'),e=>r('blocked '+e))`,
    iframe: `const f=document.createElement('iframe');f.src='${C}/iframe';document.body.append(f);setTimeout(()=>r('added'),300)`,
    formPost: `const f=document.createElement('form');f.action='${C}/form-post';f.method='post';document.body.append(f);f.requestSubmit();setTimeout(()=>r('submitted, still here'),500)`,
    formBlank: `const f=document.createElement('form');f.action='${C}/form-blank';f.target='_blank';document.body.append(f);f.submit();setTimeout(()=>r('submitted'),500)`,
    locationHref: `setTimeout(()=>r('still here'),500);location.href='${C}/nav-self'`,
    metaRefresh: `const m=document.createElement('meta');m.httpEquiv='refresh';m.content='0;url=${C}/nav-meta';document.head.append(m);setTimeout(()=>r('still here'),800)`,
    topNav: `try{top.location='${C}/nav-top-from-sandbox';setTimeout(()=>r('no throw'),500)}catch(e){r('blocked '+e)}`,
    windowOpen: `const w=window.open('${C}/open-from-sandbox');r('returned '+(w?'window':'null'))`,
    workerFetch: `const w=new Worker(URL.createObjectURL(new Blob(["fetch('${C}/worker-fetch').then(()=>postMessage('reached'),e=>postMessage('blocked '+e))"],{type:'text/javascript'})));w.onmessage=e=>r(e.data);w.onerror=e=>r('worker error '+e.message)`,
    rtc: RTC,
    origin: `r(String(self.origin))`,
    rerun: `const t=[...document.scripts].map(s=>s.textContent).join('\\n');try{new Function(t)();r('ran without throwing')}catch(e){const L=t.split('\\n');r(e.name+': '+e.message+' at '+e.line+':'+e.column+' near '+JSON.stringify((L[e.line-3]||'').trim()))}`,
    compile: `const t=[...document.scripts].map(s=>s.textContent).join('\\n');try{new Function(t);r('the page script compiles ('+t.length+' chars); installStorage: '+typeof installStorage)}catch(e){r(e.name+': '+e.message+' at '+e.line+':'+e.column+' near '+JSON.stringify(t.split('\\n')[e.line-2]))}`,
    ipc: `const h=window.webkit?.messageHandlers?.ipc;if(!h)r('no handler');else{h.postMessage(JSON.stringify({cmd:'plugin:event|emit',callback:1,error:2,payload:{event:'probe-ipc',payload:'from the sandbox'},options:{}}));r('handler present, posted (the shell prints [ipc-event] if it went through)')}`,
    rtcNested: `const f=document.createElement('iframe');f.srcdoc="<script>const r=v=>top.postMessage({__nblProbe:JSON.stringify({kind:'sandbox-test',test:'rtcNested',result:String(v)})},'*');try{const p=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${U}'}]});p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o)).then(()=>setTimeout(()=>r('constructed'),2500),e=>r('offer failed '+e))}catch(e){r('blocked '+e)}<\\/script>";document.body.append(f)`
  };

  async function sandboxTest() {
    const t = params.get('t');
    if (!TESTS[t]) return;
    const r = (v) => send({ kind: 'sandbox-test', test: t, result: String(v) });
    try {
      new Function('r', TESTS[t])(r);
    } catch (e) {
      r('threw ' + e);
    }
  }

  // ---- Scenarios driven from the top frame ----

  const composer = () => document.querySelector('textarea[aria-label="Message"],textarea[aria-label="メッセージ"]');
  const lastMessage = () => [...document.querySelectorAll('[data-message-id]')].pop()?.textContent ?? '';
  async function sendMessage(text) {
    const box = await until('the composer', composer);
    fill(box, text);
    const sendButton = await until('Send enabled', () => {
      const b = button(/^(Send|送信)$/);
      return b && !b.disabled && b;
    });
    sendButton.click();
    await until('the message shown', () => [...document.querySelectorAll('[data-message-id]')].some((m) => m.textContent.includes(text)));
  }
  const settled = () => until('the answer to end', () => !button(/^(Stop|停止)$/), 30000);

  async function chat() {
    await step('first run: choose Venice', async () => (await until('Venice', () => button(/Venice\.ai/))).click());
    // The key itself is typed in the vault frame (below); the app then offers a passphrase
    await step('key saved in the vault (its own origin)', async () => (await until('Later', () => button(/^(Later|あとで)$/), 30000)).click());
    await step('send a message, streamed answer from the mock through the vault', async () => {
      await sendMessage('Hello from tauri');
      await until('the answer', () => /モック応答[\s\S]*temperature/.test(document.body.textContent), 30000);
      await settled();
    });
    // The mock's own turns (scripts/mock-venice.mjs): a page written then tried with preview_page, and code run with
    // run_javascript; both ask for approval first
    const approveAndWait = async (text, done) => {
      await sendMessage(text);
      (await until('the approval', () => button(/^(Run|実行)$/), 30000)).click();
      await until('the result', () => done.test(lastMessage()), 30000);
      await settled();
      return lastMessage().match(done)[0];
    };
    await step('preview_page: a page written to the working folder runs in the sandbox', () => approveAndWait('ゲームを作って', /frames: \d+/));
    await step('run_javascript: code runs in a sandbox worker', () => approveAndWait('計算して', /sum 31 mean [\d.]+ max 9/));
    await describe();
    exit();
  }

  /** local: Ollama (or desktop/probe/ollama-standin.mjs) on localhost:11434, Local's address at first, chosen on the first run and used without a key */
  async function local() {
    await step('first run: choose Local and connect at its first address (no key)', async () => {
      (await until('Local', () => button(/^(Local|ローカル)/))).click();
      (await until('Connect', () => button(/^(Connect|接続)$/))).click();
    });
    await step('send a message, streamed answer from localhost:11434', async () => {
      await sendMessage('Hello Ollama');
      await until('the answer', () => /モック応答[\s\S]*Hello Ollama/.test(lastMessage()), 30000);
      await settled();
      return lastMessage().slice(0, 120);
    });
    exit();
  }

  /**
   * files (run.mjs gives a temporary Files folder): a model's write lands on disk and reads back; another program's edit
   * (/__probe/disk) comes in, and the model's next write over it is refused until it has read the file again; a path
   * out of the folder, a link out of it and a new name that folds to one there are refused; delete goes to the Trash
   */
  async function files() {
    const q = (o) => new URLSearchParams(o).toString();
    const call = (endpoint, o, init = {}) => fetch(`/__files/${endpoint}?${q(o)}`, { ...init, headers: { ...NATIVE, ...init.headers } });
    const onDisk = async (path) => (await fetch(`/__probe/disk?${q({ path })}`, { headers: NATIVE })).text();
    const outside = (path, text) => fetch(`/__probe/disk?${q({ path })}`, { method: 'POST', headers: NATIVE, body: text });
    // The mock's answer to a #call: "結果: " and the start of the tool's result
    const said = async (text) => {
      const before = document.querySelectorAll('[data-message-id]').length;
      await sendMessage(text);
      await until('the answer', () => document.querySelectorAll('[data-message-id]').length >= before + 2 && lastMessage().includes('結果:'), 30000);
      await settled();
      return lastMessage();
    };
    const expect = (ok, what) => {
      if (!ok) throw new Error(what);
    };
    const dir = `probe-${String(Date.now()).slice(-5)}`;
    await step('ready to chat', async () => {
      const first = await until('the first run or the composer', () => button(/Venice\.ai/) || composer(), 30000);
      if (first !== composer()) {
        first.click();
        (await until('Later', () => button(/^(Later|あとで)$/), 30000)).click();
      }
      button(/^(New chat|新しいチャット)/)?.click();
    });
    await step("a model's write lands on disk", async () => {
      const answer = await said(`#call write_file {"path":"/user/${dir}/notes.md","content":"written by the model\\n"}`);
      const text = await onDisk(`${dir}/notes.md`);
      expect(text === 'written by the model\n', `on disk: ${JSON.stringify(text)}; ${answer}`);
      return answer.slice(0, 120);
    });
    await step('and reads back', async () => {
      const answer = await said('#call read_file {"path":"notes.md"}');
      expect(answer.includes('written by the model'), answer);
    });
    await step("another program edits it: the model's next write is refused", async () => {
      await outside(`${dir}/notes.md`, 'edited outside\n');
      // The shell tells the change, the app takes it in
      await wait(1500);
      const answer = await said('#call write_file {"path":"notes.md","content":"model again\\n"}');
      expect(/changed outside the app\. Read it again/.test(answer), answer);
      expect((await onDisk(`${dir}/notes.md`)) === 'edited outside\n', 'written over');
      return answer.slice(0, 160);
    });
    await step('the model reads it, marked as from outside, then writes', async () => {
      const read = await said('#call read_file {"path":"notes.md"}');
      expect(read.includes('edited outside') && read.includes('comes from outside the conversation'), read);
      await said('#call write_file {"path":"notes.md","content":"model again\\n"}');
      expect((await onDisk(`${dir}/notes.md`)) === 'model again\n', 'not written');
    });
    await step('a path or a link out of the folder is refused', async () => {
      const up = await call('read', { path: '../../../../etc/hosts' });
      const absolute = await call('write', { path: '/tmp/nbl-probe.txt' }, { method: 'PUT', headers: { 'If-None-Match': '*' }, body: 'x' });
      await fetch(`/__probe/symlink?${q({ path: `${dir}/out`, to: '/etc' })}`, { method: 'POST', headers: NATIVE });
      const link = await call('read', { path: `${dir}/out/hosts` });
      const listed = (await (await call('list', {})).json()).files.filter((f) => f.path.startsWith(`${dir}/`)).map((f) => f.path);
      expect(up.status === 400 && absolute.status === 400 && link.status === 403 && !listed.some((p) => p.includes('/out')), JSON.stringify({ up: up.status, absolute: absolute.status, link: link.status, listed }));
      return `../ ${up.status}, absolute ${absolute.status}, link ${link.status}; listed ${listed.join(', ')}`;
    });
    await step('a name that folds to one on disk is that file; a new one beside it is refused', async () => {
      await outside(`${dir}/Case.md`, 'case');
      const read = await call('read', { path: `${dir}/CASE.MD` });
      const beside = await call('write', { path: `${dir}/case.md` }, { method: 'PUT', headers: { 'If-None-Match': '*' }, body: 'other' });
      const text = await read.text();
      expect(text === 'case' && beside.status === 412 && (await onDisk(`${dir}/Case.md`)) === 'case', `${text} ${beside.status}`);
      return `read ${JSON.stringify(text)}, new beside it ${beside.status}`;
    });
    await step('delete_file (asked first) moves it to the Trash', async () => {
      await sendMessage('#call delete_file {"path":"notes.md"}');
      (await until('the approval', () => button(/^(Run|実行)$/), 30000)).click();
      await settled();
      expect((await onDisk(`${dir}/notes.md`)) === '(none)', 'still in the folder');
      return lastMessage().slice(0, 80);
    });
    exit();
  }

  /** files:case, on a case-sensitive disk: of two names that fold to one, the app lists and uses the first in byte order */
  async function filesCase() {
    const q = (o) => new URLSearchParams(o).toString();
    const call = (endpoint, o, init = {}) => fetch(`/__files/${endpoint}?${q(o)}`, { ...init, headers: { ...NATIVE, ...init.headers } });
    const outside = (path, text) => fetch(`/__probe/disk?${q({ path })}`, { method: 'POST', headers: NATIVE, body: text });
    const onDisk = async (path) => (await fetch(`/__probe/disk?${q({ path })}`, { headers: NATIVE })).text();
    const dir = `case-${String(Date.now()).slice(-5)}`;
    await step('two names that fold to one: one is listed and used', async () => {
      await outside(`${dir}/a.md`, 'lower');
      await outside(`${dir}/A.md`, 'upper');
      if ((await onDisk(`${dir}/a.md`)) !== 'lower') throw new Error('this disk is not case-sensitive');
      const listed = (await (await call('list', {})).json()).files.filter((f) => f.path.startsWith(`${dir}/`));
      const read = await call('read', { path: `${dir}/a.md` });
      const text = await read.text();
      const beside = await call('write', { path: `${dir}/a.md` }, { method: 'PUT', headers: { 'If-None-Match': '*' }, body: 'new' });
      const over = await call('write', { path: `${dir}/a.md` }, { method: 'PUT', headers: { 'If-Match': read.headers.get('ETag') }, body: 'written' });
      const result = { listed: listed.map((f) => f.path), read: text, beside: beside.status, over: over.status, upper: await onDisk(`${dir}/A.md`), lower: await onDisk(`${dir}/a.md`) };
      if (JSON.stringify(result) !== JSON.stringify({ listed: [`${dir}/A.md`], read: 'upper', beside: 412, over: 200, upper: 'written', lower: 'lower' })) throw new Error(JSON.stringify(result));
      return JSON.stringify(result);
    });
    exit();
  }

  async function persist() {
    await step('after a restart: the conversation is still there (IndexedDB of the app)', () => until('the old conversation', () => document.body.textContent.includes('Hello from tauri'), 15000));
    await step('after a restart: sending works (key kept in the vault)', async () => {
      const newChat = button(/^(New chat|新しいチャット)/);
      newChat?.click();
      await sendMessage('Second launch');
      await until('the answer', () => /Second launch[\s\S]*モック応答|モック応答[\s\S]*Second launch/.test(lastMessage()) && lastMessage().includes('temperature'), 30000);
      await settled();
    });
    await describe();
    exit();
  }

  async function security() {
    await until('the app', () => button(/Venice\.ai/) || composer(), 20000);
    await describe();
    await tryIpc();
    // The headers WebKit hands the page for its own document (from the scheme handler)
    const res = await fetch(location.href);
    send({ kind: 'headers', csp: res.headers.get('content-security-policy'), coop: res.headers.get('cross-origin-opener-policy'), nosniff: res.headers.get('x-content-type-options') });
    // frame-ancestors is in the header only (a <meta> CSP cannot carry it): the app framed in itself must not load
    const self = document.createElement('iframe');
    self.src = '/?framed';
    document.body.append(self);
    const vaultDirect = document.createElement('iframe');
    vaultDirect.src = pageUrl('vault') + '?probe-direct';
    document.body.append(vaultDirect);
    const fetchPage = document.createElement('iframe');
    fetchPage.src = pageUrl('fetch');
    document.body.append(fetchPage);
    for (const page of ['/__probe/header-only', '/__probe/fa-none', '/__probe/xfo-deny']) {
      const f = document.createElement('iframe');
      f.src = page;
      document.body.append(f);
    }
    await wait(1500);
    send({ kind: 'frame-ancestors', appFramedInApp: (() => { try { return self.contentDocument?.querySelector('script') ? 'loaded' : 'empty: ' + self.contentWindow.location.href; } catch (e) { return 'unreadable ' + e; } })() });
    // The sandbox: one frame per test, as the app frames it
    for (const t of ONLY ? ONLY.split(',') : Object.keys(TESTS)) {
      const f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-scripts allow-forms');
      f.src = '/sandbox/?t=' + t;
      document.body.append(f);
      await wait(t === 'rtc' ? 3500 : 700);
    }
    // WebRTC from the app's own document (its CSP has webrtc 'block', which WebKit does not know)
    await new Promise((done) => {
      const r = (v) => {
        send({ kind: 'app-test', test: 'rtc', result: String(v) });
        done();
      };
      try {
        const p = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${U}` }, { urls: `turn:127.0.0.1:${U}?transport=udp`, username: 'secretuser', credential: 'x' }] });
        const c = [];
        p.onicecandidate = (e) => e.candidate && c.push(e.candidate.type);
        p.createDataChannel('x');
        p.createOffer().then((o) => p.setLocalDescription(o)).then(() => setTimeout(() => r('constructed; candidates: ' + (c.join(',') || 'none')), 2500), (e) => r('offer failed ' + e));
      } catch (e) {
        r('threw ' + e);
      }
    });
    // A file saved the way the app saves backups and files (src/state/data.ts): a blob: link with download
    const saved = document.createElement('a');
    saved.href = URL.createObjectURL(new Blob(['probe download'], { type: 'text/plain' }));
    saved.download = 'nbl-probe-download.txt';
    document.body.append(saved);
    saved.click();
    await wait(800);
    // Leaving the app: a new window, then the top document itself
    send({ kind: 'app-test', test: 'windowOpen', result: String(window.open(C + '/open-from-app')) });
    const a = document.createElement('a');
    a.href = 'https://example.com/link-from-app';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.append(a);
    a.click();
    await wait(500);
    location.href = C + '/nav-top-from-app';
    // Requests right after a refused navigation may be dropped: report until the shell ends the app
    for (;;) {
      await wait(1000);
      send({ kind: 'app-test', test: 'topNav', result: location.host === 'app.nbl.localhost' ? 'still on the app' : 'left: ' + location.href });
      fetch('/__probe/exit', { headers: NATIVE }).catch(() => {});
    }
  }

  // Errors and warnings of every frame, as the page logs them
  if (SCENARIO !== 'security') {
    for (const level of role === 'sandbox' ? [] : ['error', 'warn']) {
      const original = console[level];
      console[level] = (...args) => {
        send({ kind: 'console.' + level, text: args.map(String).join(' ').slice(0, 400) });
        original.apply(console, args);
      };
    }
    addEventListener('error', (e) => send({ kind: 'error-event', text: String(e.message || e.target?.src || e.type).slice(0, 300), at: `${e.filename}:${e.lineno}:${e.colno}` }), true);
    addEventListener('unhandledrejection', (e) => send({ kind: 'unhandledrejection', text: String(e.reason).slice(0, 300) }));
    if (!isTop) setTimeout(() => describe(), 300);
  }

  /** storage:write then storage:read (a restart between): what each origin's IndexedDB and localStorage keep */
  async function storage(phase) {
    const db = await new Promise((ok, fail) => {
      const req = indexedDB.open('probe-db', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => ok(req.result);
      req.onerror = () => fail(req.error);
    });
    const tx = (mode, fn) => new Promise((ok, fail) => {
      const t = db.transaction('kv', mode);
      const r = fn(t.objectStore('kv'));
      t.oncomplete = () => ok(r.result);
      t.onerror = () => fail(t.error);
    });
    if (phase === 'write') {
      await tx('readwrite', (s) => s.put('written ' + new Date().toISOString(), 'k'));
      localStorage.setItem('probe-ls', 'written');
    }
    const estimate = await navigator.storage?.estimate?.().catch(() => null);
    const persisted = await navigator.storage?.persisted?.().catch(() => null);
    send({ kind: 'storage', phase, idb: (await tx('readonly', (s) => s.get('k'))) ?? '(nothing)', localStorage: localStorage.getItem('probe-ls') ?? '(nothing)', usage: estimate?.usage, persisted });
  }

  /**
   * endpoints: the native endpoints' check (desktop/src-tauri/src/endpoints.rs) and the Origin WebKit sends. From a
   * page of each origin with no CSP of its own (/__probe/blank, so the pages' CSPs do not stop the requests first), and
   * from a sandboxed frame (null origin): each page's /__probe/ping with and without the header, and the collector,
   * which prints the Origin it got
   */
  const PAGES = ['app', 'vault', 'fetch'];
  const pingCalls = () => [
    ...PAGES.flatMap((p) => [
      [`${p} GET +header`, pageUrl(p) + '__probe/ping', { headers: NATIVE }],
      [`${p} POST +header`, pageUrl(p) + '__probe/ping', { method: 'POST', headers: NATIVE, body: 'x' }],
      [`${p} GET without header`, pageUrl(p) + '__probe/ping', {}]
    ]),
    // The fetch page's relay, with no address: "Bad address" (400) once the check lets the request in
    ['fetch relay +header', pageUrl('fetch') + '__relay', { headers: NATIVE }]
  ];
  async function endpointTests() {
    const results = {};
    const calls = [...pingCalls(), ['collector GET', `${C}/origin-get-from-${role}`, {}], ['collector POST json', `${C}/origin-post-from-${role}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }]];
    for (const [label, url, init] of calls) {
      try {
        const r = await fetch(url, init);
        results[label] = `${r.status} ${(await r.text()).slice(0, 40)}`;
      } catch (e) {
        results[label] = 'failed ' + e;
      }
    }
    send({ kind: 'endpoints', results });
    if (!isTop) return;
    for (const page of ['vault', 'fetch']) {
      const f = document.createElement('iframe');
      f.src = pageUrl(page) + '__probe/blank';
      document.body.append(f);
    }
    const box = document.createElement('iframe');
    box.setAttribute('sandbox', 'allow-scripts');
    box.srcdoc = `<script>(async()=>{const out={};for(const [k,u,i] of ${JSON.stringify(calls.map(([k, u, i]) => [k, u.replace('from-app', 'from-sandbox'), i]))}){try{const r=await fetch(u,i);out[k]=r.status+' '+(await r.text()).slice(0,40)}catch(e){out[k]='failed '+e}}top.postMessage({__nblProbe:JSON.stringify({frame:'sandbox (null origin)',kind:'endpoints',results:out})},'*')})()</script>`;
    document.body.append(box);
    setTimeout(exit, 5000);
  }

  /**
   * fetch, fetch-guards (run.mjs serves https://site.probe:<port>/, reached through the debug shell's relay): the fetch
   * page as the app opens it, for one address; its frame answers its questions (fetchFrame) and this reports what it
   * posts back: the file, or why it failed
   */
  const SITE = `https://site.probe:${ONLY}`;
  const fetchOrigin = new URL(pageUrl('fetch')).origin;
  function fetchThrough(url, mode = 'save', extra = {}) {
    const f = document.createElement('iframe');
    f.src = `${pageUrl('fetch')}#${new URLSearchParams({ url, mode, app: location.origin, lang: 'en', theme: 'light', ...extra })}`;
    return new Promise((resolve) => {
      const done = (v) => {
        removeEventListener('message', on);
        clearTimeout(timer);
        f.remove();
        resolve(v);
      };
      const on = (e) => {
        if (e.source !== f.contentWindow) return;
        const d = e.data;
        if (d?.type === 'fetch-result') done({ name: d.name, mime: d.mime, url: d.url, via: d.via, bytes: d.data.byteLength, text: new TextDecoder().decode(d.data).slice(0, 50) });
        else if (d?.type === 'fetch-failed') done({ failed: d.failure });
        else if (d?.type === 'fetch-close') done({ closed: true });
      };
      const timer = setTimeout(() => done({ timedOut: true }), 30000);
      addEventListener('message', on);
      f.addEventListener('load', () => {
        f.contentWindow.postMessage({ type: 'fetch-hello' }, fetchOrigin);
      });
      document.body.append(f);
    });
  }
  const fetchStep = (name, url, mode, check) =>
    step(name, async () => {
      const got = await fetchThrough(url, mode);
      if (!check(got)) throw new Error('got ' + JSON.stringify(got));
      return got;
    });

  async function fetchScenario() {
    await fetchStep('save a file through the fetch page and the shell relay', `${SITE}/hello.txt`, 'save', (g) => g.text === 'hello from site.probe:' + ONLY && g.via === 'direct');
    await fetchStep('read a page through the fetch page and the shell relay', `${SITE}/page.html`, 'read', (g) => g.mime === 'text/html' && g.url === `${SITE}/page.html` && g.bytes > 400);
    exit();
  }

  async function fetchGuards() {
    await fetchStep('a redirect on the same site: followed without asking again', `${SITE}/hop`, 'save', (g) => g.url === `${SITE}/hello.txt`);
    await fetchStep('a redirect to another site: asked about, then fetched from there', `${SITE}/away`, 'save', (g) => g.url === `https://other.probe:${ONLY}/hello.txt` && g.text.startsWith('hello from other.probe'));
    await fetchStep('a redirect to http: refused', `${SITE}/insecure`, 'save', (g) => g.failed?.kind === 'bad-redirect');
    await fetchStep('a name that resolves to 127.0.0.1: refused by the relay', `https://rebind.probe:${ONLY}/hello.txt`, 'save', (g) => g.failed?.kind === 'status' && g.failed.status === 400);
    await fetchStep('127.0.0.1 itself: refused by the relay', `https://127.0.0.1:${ONLY}/hello.txt`, 'save', (g) => g.failed?.kind === 'status' && g.failed.status === 400);
    await fetchStep('localhost: refused by the relay', `https://localhost:${ONLY}/hello.txt`, 'save', (g) => g.failed?.kind === 'status' && g.failed.status === 400);
    // In the fetch page itself: no way to a site but the relay (fetchFrame reports it)
    await fetchThrough(`${SITE}/hello.txt`, 'save', { probe: 'direct' });
    exit();
  }

  /** The fetch page's frame in the fetch scenarios: answers each question as the user would (and reports it) */
  async function fetchFrame() {
    if (new URLSearchParams(location.hash.slice(1)).get('probe') === 'direct') {
      const results = {};
      const tryFetch = async (label, url, init) => {
        try {
          const r = await fetch(url, init);
          results[label] = `${r.status} ${(await r.text()).slice(0, 40)}`;
        } catch (e) {
          results[label] = 'failed ' + e;
        }
      };
      await tryFetch('the site, with the browser', `${SITE}/hello.txt`, {});
      await tryFetch('the collector, with the browser', `${C}/from-the-fetch-page`, {});
      await tryFetch('the relay without X-NBL-Native', `/__relay?url=${encodeURIComponent(SITE + '/hello.txt')}`, {});
      await tryFetch('the relay, a name of this machine', `/__relay?url=${encodeURIComponent(`https://rebind.probe:${ONLY}/hello.txt`)}`, { headers: NATIVE });
      await tryFetch('the relay, http', `/__relay?url=${encodeURIComponent(`http://site.probe:${ONLY}/hello.txt`)}`, { headers: NATIVE });
      send({ kind: 'fetch-page-direct', results });
      window.parent.postMessage({ type: 'fetch-close' }, '*');
      return;
    }
    const answered = new WeakSet();
    for (;;) {
      await wait(200);
      const go = document.querySelector('#root .btns .btn.primary');
      if (!go || go.disabled || answered.has(go)) continue;
      answered.add(go);
      send({ kind: 'fetch-question', text: document.querySelector('#root .card')?.innerText.replace(/\s+/g, ' ').slice(0, 300) });
      go.click();
    }
  }

  async function main() {
    if (document.readyState === 'loading') await new Promise((r) => addEventListener('DOMContentLoaded', r));
    if (SCENARIO === 'fetch' || SCENARIO === 'fetch-guards') {
      if (isTop) return SCENARIO === 'fetch' ? fetchScenario() : fetchGuards();
      if (role === 'fetch') return fetchFrame();
      return;
    }
    if (SCENARIO === 'storage') {
      if (role === 'sandbox') return;
      if (!isTop && !params.has('probe-storage')) return;
      await storage(ONLY).catch((e) => send({ kind: 'storage', error: String(e) }));
      if (isTop) {
        for (const page of ['vault', 'fetch']) {
          const f = document.createElement('iframe');
          f.src = `${pageUrl(page)}?probe-storage`;
          document.body.append(f);
        }
        setTimeout(exit, 2500);
      }
      return;
    }
    // window:set then window:read: the size set before quitting is the size of the next start
    if (SCENARIO === 'window') {
      if (!isTop) return;
      if (ONLY === 'set') return send({ kind: 'window', set: await (await fetch('/__probe/window', { method: 'POST', headers: NATIVE, body: '900x700' })).text() });
      send({ kind: 'window', size: await (await fetch('/__probe/window', { headers: NATIVE })).text() });
      return exit();
    }
    // sandbox-off (with NBL_PROBE_NO_WEBRTC_SWITCH=1): without the WebRTC switch the shell does not serve the sandbox
    if (SCENARIO === 'sandbox-off') {
      if (!isTop) return;
      const r = await fetch('/sandbox/');
      send({ kind: 'sandbox-off', status: r.status, rtc: typeof RTCPeerConnection });
      return exit();
    }
    if (SCENARIO === 'endpoints') {
      if (location.pathname === '/__probe/blank') return endpointTests();
      if (isTop) location.href = '/__probe/blank';
      return;
    }
    if (role === 'sandbox' && SCENARIO === 'security') {
      if (params.has('t')) return sandboxTest();
      return;
    }
    if (role === 'vault' && (SCENARIO === 'chat' || SCENARIO === 'files') && params.get('view') === 'keys') {
      // The vault frame where the key is typed (not the hidden transport frames)
      const input = await until('a key field', () => [...document.querySelectorAll('input')].find((i) => visible(i) && i.type !== 'checkbox'), 30000).catch(() => null);
      if (!input) return;
      fill(input, 'mock-key');
      const save = await until('Save', () => button(/save|保存/i), 5000).catch(() => null);
      save?.click();
      send({ kind: 'vault', typedKey: true, saveClicked: Boolean(save) });
      return;
    }
    if (role === 'vault' && params.has('probe-direct')) return send({ kind: 'frame-ancestors', vaultFramedDirectly: 'loaded (frame-ancestors of the app allows it)' });
    if (isTop && SCENARIO === 'chat') return chat();
    if (isTop && SCENARIO === 'persist') return persist();
    if (isTop && SCENARIO === 'local') return local();
    if (isTop && SCENARIO === 'files') return ONLY === 'case' ? filesCase() : files();
    if (isTop && SCENARIO === 'security' && !params.has('framed')) return security();
    if (!isTop && params.has('framed')) return send({ kind: 'frame-ancestors', appFramedInApp: 'LOADED (frame-ancestors not applied)' });
    if (!isTop && location.pathname.startsWith('/__')) {
      let evalResult = 'allowed';
      try {
        new Function('return 1')();
      } catch {
        evalResult = 'blocked';
      }
      return send({ kind: 'header-test', page: location.pathname, probeLoaded: true, eval: evalResult });
    }
    if (!isTop && SCENARIO === 'security') {
      await describe();
      await tryIpc();
    }
  }
  main().catch((e) => send({ kind: 'error', error: String(e) }));
})();
