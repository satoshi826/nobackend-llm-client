# Security

**English** | [日本語](security.ja.md)

How nobackend-llm-client protects your API keys, your conversations and your money: what the design is, what each part stops, and where it stops. It is for users who want to know what they can rely on, and for reviewers who want to check it against the code. The rules every change must keep are in [principles.md](principles.md) §2–§3; deployment steps are in the [README](../README.md).

## 1. What is protected, and from whom

**What is worth protecting**

- **API keys.** A leaked key spends your money and may expose your account.
- **Conversations and files.** Prompts, answers, attached and generated files, images, videos, skills.
- **Your money.** Requests that cost money (chat, images, videos, page reading) should happen only when you asked for them.

**Who or what the design defends against**

| Threat | Example |
|---|---|
| A script running in the app (XSS) | A bug in Markdown rendering or a dependency lets text from a model or a page run as script |
| Untrusted content steering the model (prompt injection) | A web page, search result, file or skill tells the model to send your data to an address |
| Code written by a model | HTML or JavaScript that a model writes and you run |
| Someone with your device or a copy of the browser profile | A shared or stolen computer, a profile backup |
| A leaked key | A key copied out of anywhere |
| A malicious backup or skill file | A file someone sends you to import |

**Out of scope** (see §4): a modified build served by whoever hosts the app, a compromised browser, extension or operating system, what the providers do with your prompts, and what a backup you import holds (it is restored as your own data).

## 2. Pages and origins

The app is four kinds of page. Each is a separate document with its own CSP, and each talks to the others only by messages.

```mermaid
flowchart LR
  subgraph B[Your browser]
    app["App<br>conversations, files, settings<br>(IndexedDB of the app origin)"]
    vault["Key vault<br>/vault/ or its own origin<br>API keys (IndexedDB 'key-vault')"]
    fetchp["Fetch page<br>/fetch/ or its own origin<br>remembered sites, Jina key (localStorage)"]
    sandbox["Sandbox<br>/sandbox/ with no origin<br>HTML and JS from models and files"]
  end
  app -- "MessagePort: send this request for provider X" --> vault
  vault -- "key attached, only to the API paths the app uses" --> prov[("LLM providers, Tavily")]
  app -- "requests that need no key" --> prov
  app -- "postMessage: address and mode" --> fetchp
  fetchp -- "after you confirm" --> web[("Any https site")]
  fetchp -. "when the site refuses browsers" .-> relay[("Your relay (optional)")]
  fetchp -. "reading only, fallback" .-> jina[("Jina Reader")]
  app -- "MessagePort: html, code, files" --> sandbox
  sandbox -. "as set in Settings → Running code" .-> web
```

The sandbox's arrow out is the user's choice: only the sites on the user's list, asking about others (the default), any https address, or none. In a build with a relay, a GET that a site refused the sandbox goes over the port to the app, which has the fetch page fetch it and ask you (§3.5). The app never reaches arbitrary addresses or Jina Reader itself (`connect-src` in `appCsp`, `csp.config.ts`).

**Two deployments.** By default the vault and the fetch page are served from the app's own origin (`/vault/`, `/fetch/`). In the strict setup (README, "Strict setup") each has an origin of its own, and the app build leaves out its same-origin copies (`separateOrigins`, `csp.config.ts`). Several protections against XSS below hold only in the strict setup; they are marked **(strict setup only)**.

## 3. Design, and what each part prevents

### 3.1 No backend

Static files only. Your browser talks to each provider with your key; there is no server of ours in between, no account, no analytics, no third-party scripts. The one optional server is a fetch relay you deploy yourself (§3.6). Errors are kept in memory only for the diagnostics text (`src/lib/error-log.ts`).

*Prevents:* a server that collects prompts or keys; a breach of such a server.

### 3.2 The key vault

The vault page (`vault/`) is the only page that reads, stores, shows or sends API keys. The app opens it in a hidden frame and asks over a private `MessagePort` "send this request for provider X"; the vault attaches the key and streams the response back (`src/lib/vault/client.ts`, `vault/core.ts`). The app learns only whether a key is present, encrypted or locked (`status` in `vault/store.ts`), never its value. Keys are typed into the vault's own page, and so is the passphrase.

Before sending, the vault (`keyedFetch`, `refusal` in `vault/store.ts`):

- accepts only the providers built into this build and only the host fixed for each at build time (`src/lib/keys/accounts.ts`); providers cannot be added at runtime. The one exception is the local connection (a server on your own machine): its address is set in the app, so the vault takes it from each request, but sends its key only to `localhost` or `127.0.0.1` (any port, `http` or `https`), and no other provider's key ever goes there;
- accepts on that host only the API paths the app calls with the key: chat, the model list, and per provider its images, video, balance and key check (`paths` in `src/lib/providers/endpoints.ts` and `src/lib/tools/services.ts`). OpenAI's chat is `/v1/responses` alone, asked with `store: false`, so no response is kept there and none can be read back (`responses/{id}` and `conversations` are not allowed). A provider added at build time (`VITE_CUSTOM_PROVIDERS`) gets only `chat/completions` and `models` under its base URL, and the local connection only a path ending in `chat/completions` or `models`;
- compares the path as it is sent, segment by segment, and takes only segments of letters, digits and `-._~:`: a path with any percent-encoding (an encoded or doubly encoded `.`, `/` or `\`), `;`, a dot segment (`..`), or an empty segment (`//`) matches none of them, and a path parameter (an id, a model name) is never only dots; the query string is not compared;
- accepts only `https` (plain `http` only for localhost) and no user name or password in the address;
- accepts only `GET` and `POST`, with a text body;
- removes any authentication headers the app sent (`Authorization`, `Cookie`, `x-api-key`, …) and sets only the provider's own key header;
- sends with `redirect: 'error'`, `credentials: 'omit'` and no referrer, so a redirect cannot carry the key to another host;
- passes back only a fixed list of response headers (`PASSTHROUGH_HEADERS`, `src/lib/vault/protocol.ts`).

The vault accepts a connection only from the app origins it was built for, never from `null` (sandboxed frames), and its `frame-ancestors` lists only those apps. It is built with no third-party packages and no framework; its DOM is made with `createElement` and `textContent`.

*Prevents:* a prompt or a script in the app sending a key to another host, or using it on the provider's other APIs (creating keys or managing the account, such as OpenRouter's `/api/v1/keys` or OpenAI's `/v1/organization/…`); the app's code, its Markdown rendering and its dependencies ever holding a key. **(strict setup only)** a script running in the app reading the keys. On the app's own origin, such a script can open the vault's storage or its frame directly, and read what is typed there.

*Does not prevent:* a script running in the app *using* the keys for what the app does with them. It can ask the vault for any chat, image or video request (`GET` or `POST`, with any body) and read the answer, spending up to what the key allows; use spend-limited keys (§5).

### 3.3 CSP, Trusted Types and sanitized Markdown

Every document gets a strict Content Security Policy, built in one place (`csp.config.ts`). It is sent as a header (`_headers`) and also written into the HTML as a `<meta>` tag for hosts that send no headers. The PDF worker gets its own, as a header only (it is served for `/assets/*`).

| Page | Scripts | Network (`connect-src`) | Other |
|---|---|---|---|
| App | `'self'` only, no inline | `'self'`, the providers it calls without a key, and any port of `localhost` and `127.0.0.1` (the local connection) | `img-src 'self' data: blob:`, `media-src blob:`, `form-action 'none'`, `frame-ancestors 'none'`, `webrtc 'block'`, Trusted Types |
| Key vault | `'self'` only | providers that take a key, Tavily, and any port of `localhost` and `127.0.0.1` (the local connection) | `frame-ancestors`: the app; `webrtc 'block'`; Trusted Types with no policy |
| Fetch page | `'self'` only | `https:` | `frame-ancestors`: the app; `webrtc 'block'`; Trusted Types with no policy |
| Sandbox | inline and `eval` allowed; with the network on, also from the addresses it reaches | Ask: the sites on the user's list; Allow all: `https: wss:`; None: `'none'` | one page per setting (Ask: the Allow all header, narrowed by a `<meta>` CSP the page puts in before it runs anything); other fetch directives (`img-src`, `font-src`, `frame-src`…) reach the same addresses; `form-action 'none'`; `webrtc 'block'` except on Allow all |
| PDF worker | none loaded (`default-src 'none'`) | `'none'` | no `eval` or WebAssembly; Trusted Types with no policy |

Also on every response: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, a `Permissions-Policy` that turns off camera, microphone, location, payment and USB; on the app, `Cross-Origin-Opener-Policy: same-origin`.

- **Trusted Types** (`require-trusted-types-for 'script'`): in browsers that enforce it, a string can become HTML or a script address only through three named policies: DOMPurify's, and two that each allow one fixed URL (the Service Worker in `src/lib/platform/web.ts`, the PDF worker in `src/features/files/extract.ts`).
- **Markdown** (`src/lib/markdown/render.ts`): raw HTML in a model's answer is shown as text; links keep only `http(s)`, `mailto` and `#` and open in a new tab with `noopener noreferrer`; images from addresses are not loaded but shown as links; DOMPurify sanitizes with a short list of tags and attributes and returns DOM nodes, so no HTML string is parsed into the page.
- **Other links from outside the app** (sources of an answer, search results, the address a file was fetched from; `WebLink` in `src/components/ui/web-link.tsx`): only an `http(s)` address is a link, opened in a new tab with `noopener noreferrer`; any other shows as text.

*Prevents:* script injection in the first place; an answer that loads an image from `https://attacker/?data=…` (it is never fetched); scripts injected by the host (Cloudflare Web Analytics, Rocket Loader and the like are blocked, and the README says to turn them off).

### 3.4 Encryption at rest with a passphrase

Without a passphrase, keys and data are stored as they are. With one:

- **Keys** are encrypted in the vault with PBKDF2-SHA256 (600,000 iterations, 16-byte random salt) and AES-GCM-256 (`src/lib/crypto/passphrase.ts`). The passphrase must be at least 8 characters.
- **Data** is encrypted with a random 256-bit AES-GCM data key (`src/lib/crypto/data.ts`); bytes (files' contents and thumbnails, skills' files) 4 MiB at a time, each chunk bound to its number and to whether it is the last, as backups are (§3.10; `src/lib/crypto/chunks.ts`). The vault wraps that key with the passphrase and the app stores only the wrapped copy (`src/state/lock.ts`). The vault adds a marker to what it wraps and unwraps only blobs carrying it, so the app cannot have it decrypt anything else (`wrapDataKey`, `unwrapDataKey`).
- **What is encrypted:** conversations, messages, skills (except the name) and their files (path, type, size and bytes), files and folders of every type (folder, name, type, size, where each came from, the conversation it was made in) with their contents, earlier versions and thumbnails, and those in the trash (all but when each was deleted), and the settings that hold your own text (the instructions for every chat, the image settings with image mode's last options, and the sites the sandbox may reach), and the fetch log but each entry's time (§3.6) (`src/lib/db/sealed.ts`, `src/lib/db/repo.ts`). A field added later is encrypted unless it is listed as plain.
- **The copy in localStorage** (skills and settings, kept apart from the database: docs/principles.md §3) holds their rows as the database stores them, encrypted, and the data key as the app stores it, wrapped; never a key of the vault. Restoring it opens it with the key the vault unwraps (`src/lib/db/mirror.ts`).
- **The copy in a picked folder** (the data but API keys and the fetch log, beside the files the user keeps or backs up there: docs/principles.md §3) is the same: rows as the database stores them, encrypted, and the data key wrapped; never a key of the vault. Restoring it opens it with the key the vault unwraps with the passphrase it was made with, or, right after the browser deleted the data while the app was open, with the key the page still holds (`src/lib/db/folder-copy.ts`).
- **Unlocking** is per tab and per reload: each app page gives the vault its own random session id, and vault frames share the unlocked state only within one id (`vault/store.ts`). Until unlocked, the whole app is behind a lock screen, whose form is the vault's page.
- **Locking** (the sidebar button, or auto-lock after a chosen idle time; off by default) clears the vault's memory and reloads the app, which drops every decrypted value.
- **Showing a saved key** asks for the passphrase again even while unlocked (`revealKey`).
- **The device's lock screen**: with "Keep answering in the background" on (Settings → Chat, off by default), the media notification shown while an answer runs says that an answer is being written, and names its conversation only when no passphrase is set (`src/state/keep-alive.ts`).
- **Passkey unlock** (optional, WebAuthn PRF, `vault/passkey.ts`): the passkey's PRF output, after user verification, goes through HKDF-SHA256 into an AES-GCM key that encrypts the passphrase. Changing or removing the passphrase removes the passkeys.
- **Forgotten passphrase:** nothing can be recovered; the only way on is to delete everything.

**What stays plain, even with a passphrase:**

- ids, creation and update times, the pinned flag of conversations, and the links between records (which message answers which, which file belongs to which skill); a file's folder, name and kind (file or folder) are encrypted, so the shape of the Files tab's tree is not in the clear;
- skill names;
- the files the user keeps in a folder they picked (Settings → Files), or backs up to one (Settings → Privacy and data): they are in it as they are, for other apps to open; the passphrase only locks the app over them;
- for each file, how many versions it keeps, when each was saved, and which versions share a content or a picture of their view (keys made with a secret kept encrypted, which tell nothing of the content), and a thumbnail; their encrypted sizes show roughly how large each is;
- the size of each encrypted record, which shows roughly how long each message is;
- the usage log: time, provider, model, kind of request, tokens, cost and conversation id of each request;
- the time of each entry of the fetch log;
- other settings: language, theme, the fonts chosen for messages and code (their names), chosen and starred models, the local connection's address, tool permissions, auto-lock time, web settings, the sandbox's network, the page API switch and the like;
- the background picture;
- what another app shares to the installed app, in the Service Worker's cache, from when it is shared until the app takes it once unlocked (§3.11);
- the cached model lists;
- the Python you installed: Pyodide's files and the wheels of the packages it loaded, public code, kept as they came (§3.5);
- in the vault: which providers have a key and when it was saved, and the passkey records (credential id, salt, the encrypted passphrase);
- in the fetch page: the sites not asked about again and the Jina Reader key.

*Prevents:* someone with the device, the browser profile or a disk copy reading keys or conversations while the app is locked.

### 3.5 The sandbox

HTML and SVG files, runnable code blocks, the shell's `python3`, `node` and `curl`, the `preview_page` and `preview_3d` tools and the 3D view of a model in the Files tab run in `sandbox/sandbox.html`, framed with `sandbox="allow-scripts allow-forms"` (`src/lib/sandbox/client.ts`):

- **No origin.** It cannot reach the app's storage, the key vault or the page around it. It has no popups, no top navigation and no downloads.
- **Network, as you choose** (Settings → Running code). Ask (the default): only the sites on your list, which starts with the library CDNs and package indexes (`LIBRARY_HOSTS` in `csp.config.ts`: jsDelivr, cdnjs, unpkg, esm.sh, Google Fonts, PyPI) and which you edit there (any of them can be removed). A request to another site is blocked, and you are asked, under the page or the run or on the tool's card, whether to allow that site once, add it to the list, allow all sites from then on (which switches to Allow all), or not allow it; allowing reloads the page, or applies to the model's next run. Allow all: any `https` or `wss` address, without asking, for scripts, styles, images, fonts, media, frames and requests, and peer connections (WebRTC). None: no request at all; images and media come only from `data:` and `blob:`, fonts only from `data:`. Each setting is a sandbox page of its own (`/sandbox/`, `/sandbox/allowlist/`, `/sandbox/web/`) with its own CSP, set when the page loads, so code in it cannot widen it. The Ask page is served with the Allow all CSP and, before it runs anything, puts in a `<meta>` CSP that the app makes from the list (keeping only host names, so an entry cannot widen it); it runs nothing until it has it, and the workers it makes keep it. A page that navigates its frame to a page that reaches more gets nothing from the app, which talks only to the page that announced itself first. In all three, form submissions are blocked (`form-action 'none'`) and the app's `frame-src` keeps the frame from navigating to another site. A model's line (its code and `curl`) and a page a model tries get this network only while models may use the web (Settings → Web, on by default); with that off they run on the None page, which then says so: a request fails saying you turned off models' use of the web. A page you open and your own Run keep the network set here.
- **Why a request failed.** When a request from code or a page fails on an address the network reaches, the sandbox sends that address a `HEAD` that needs no permission to be sent and whose answer it cannot read (`no-cors`), to tell a site that refuses browsers (CORS) from one that does not answer; the error the code gets says which, or that the network setting refused the address.
- **A site that refuses it** (only in a build with a relay). A GET of an `https` address the network reaches that the site refuses in the sandbox (CORS: it answered that `HEAD`) is asked of the app over the port. The app checks the address against the network again and has the fetch page fetch it (§3.6), which asks you; what comes back is the code's response. A request the CSP blocks is not asked about this way: on Ask, its site is asked about as above.
- **Only when you ask.** Code from a model or a file runs when you press Run, open a page, or approve the tool or the command line. (File searches also run there, with the app's own code.) Run on a JavaScript or Python code block, or on a .js or .py file in a folder of the Files tab, runs it as a line of the shell below (`node`, `python3`) in the chat's working folder or the file's folder, without a card: what it changes is saved, but nothing is when a change would be asked about on a model's card (a delete while deletes ask, a skill, an AGENTS.md).
- **Private port.** The sandbox page announces itself once; after that the app talks to it only over a `MessagePort`, and checks the shape of everything that arrives (logs as text, localStorage as an object of strings up to 1.5 million characters, a picture of a page's view — a tried page's screenshot, or an HTML file's thumbnail, taken 1.5 s after the page starts while its file has none of its current content — as an image bitmap at most 4096 px on a side, which the app draws again).
- **Only its own files.** A shown page gets only the files of its site (the nearest folder above it with an `index.html`).
- **The page API** (Settings → Running code, for developers; off by default). A page you show from the Files tab gets `window.nbl`: it can read and write the text files of its site (but no AGENTS.md), list the models of the providers in use, and get answers from them in OpenAI's Chat Completions shape (at most 20 calls a minute: a call past that waits for its turn, and one that would wait more than a minute is refused), with their cost when the app knows it. It may pass tools, which the page runs itself: the app runs none of them. Each call goes to the app over the port, which checks every parameter and refuses what it does not support. When a provider refuses a call, the page gets the provider's error (its status and its own words, key-like strings taken out). The page never sees a key. A page a model tries gets a stand-in that never reaches a provider: it answers with replies the model gives, and keeps what the page writes only while it is tried.
- **Libraries the app carries** (`sandbox/libraries.json`: three.js, with its addons; and glTF-Transform's core and extensions, and the app's `app:gltf`, built from the app's packages (`scripts/carried.ts`)). A page's module or a `node` script that imports one by its bare name (`three`, `three/addons/…`), when the page's own import map does not name it, gets the app's copy: the sandbox page asks the app for each file by its path, and the app hands over only files of a listed library, at its version, from its listed folders, as Blobs fetched from the app's own files (`src/lib/sandbox/carried.ts`). They are the packages' own files, unchanged, at a pinned version; nothing loads them until something imports them (or you press Download all in Settings → Running code, which lists each with how much of it is kept and removes it), and they reach the sandbox with its network off. A 3D model is shown the same way, by the app's own viewer (`sandbox/view-3d.js`), with the model and the resources it names beside it as its only files, and on the None network whatever the setting says: a resource at an address is not loaded. What the app takes back from it: a picture of its view (the file's thumbnail, as a page's), and for `preview_3d` one image of its views and the text of `gltf-transform inspect`, as a string it parses, and for the shell's `render`, one PNG of a scene drawn through its camera.
- **Refuses to work with an origin.** Opened directly or framed without the sandbox attribute, the page does nothing.
- **Time limits.** Runs stop after 10 seconds (a model may ask for up to 60 for a shell line), and a shell line that runs code (`python3`, `node`) or `curl` after 60, not counting the time a request waits in the fetch page, nor the time Python takes to start (at most 60 seconds) and to load packages (at most 90); a shown page that stops answering for 5 seconds is removed.
- **The shell** (`bash`) runs in a worker of its own there (`sandbox/shell-host.ts`), with the app's own code. It is given the paths, types and sizes of the files the model reaches, and gets a file's content only by asking the app over its port, which hands out only files of that tree (at most 2,000 files and 100 MB per command line). Its one network command is `curl` (`sandbox/curl-command.ts`), there while models may use the web (Settings → Web), whatever running code says, and asked about as `fetch_file` is: no card of its own beyond the file tools' permission, the sandbox's network asking about each site not on the list after the line; it sends requests from the shell's worker through the same checks as `node`'s fetch (the network set in Settings → Running code, a site not on the list asked about after the line, the reason a request failed in its error, and with a relay a GET a site refused fetched again through the fetch page), sends only files the line reaches (`-d @FILE`, `-F name=@FILE`, `-T FILE`), and what it saves (`-o`, `-O`) comes back as the line's changes. Its commands that run code are `python3` and `node`; Settings → Running code turns off either language for models (turning off both sets running code to "Don't use"), and a language turned off has no command in the model's shell (it says the user turned it off); Run on code blocks and files, the user's own, runs both whatever those settings say. `python3` (`sandbox/python-command.ts`) runs Python, from the Pyodide the app ships, installed in this browser (below; its files handed over as Blobs), started anew in a worker of its own for each command and stopped when it ends (once one has run, the next is started ahead, importing the modules of Pyodide's packages the one before imported and running nothing else until a command takes it, and stopped after 5 minutes unused or once python3 runs under another network setting: what passes from one to the next is those modules' names, checked again); it gets copies of the files the line reaches (the working folder and `/tmp` whole, `/skills` and `/attachments` as fit, within the line's limits, the result naming any left out), and what it changes there comes back as the line's changes, checked as every other. The packages its code imports are loaded then: Pyodide's (such as numpy) from Pyodide's release on cdn.jsdelivr.net, checked against the hashes in the lock file the app ships, and only as Settings → Running code allows: with the network off it loads only those kept (below) and says so of the others; on Ask, a site it was refused is asked about on the line's card. Those the app ships (openpyxl with et-xmlfile, xlsxwriter, python-docx, python-pptx, pypdf, seaborn and tabulate: pure-Python wheels from PyPI, pinned by version and sha256 in `src/lib/sandbox/python-packages.ts`, taken from PyPI and checked when the app is built, and served as the app's files) come from the app whatever the network: the sandbox page asks the app for one by its file name when a Python loads it, and the app hands over only those wheels and those kept, as Blobs; what they need of Pyodide's packages comes from its CDN as above, and openpyxl is loaded with pandas, which reads and writes .xlsx files with it. No pip. `node` (`sandbox/node-command.ts`) runs JavaScript as Node runs it, under a Node-like shim (`sandbox/node.js`: CommonJS and ES modules, process, console, timers, fetch, and fs, path, util, url and module over its files), started anew in a worker of its own for each command, which the sandbox page starts and stops; it gets copies of the files the line reaches as `python3` does, and what it changes there comes back as the line's changes. It reaches the network only as Settings → Running code allows (§3.5), and a model's only while models may use the web. No npm, and no packages but the libraries the app carries (below). `sqlite3` runs SQL on SQLite's WebAssembly build, which the app ships (`@sqlite.org/sqlite-wasm`; its files are the app's, handed over as Blobs when it first opens a database), in the shell's own worker, and does not ask: a database is a file the line reaches, read whole into memory and given back as the line's change when it changed; its SQL reaches no other file (ATTACH and VACUUM INTO take only a database in memory) and loads no extension (the build has none). `gltf-transform` (`sandbox/gltf-command.ts`) reads, centres and copies glTF models with glTF-Transform (`@gltf-transform/core` and `extensions`, bundled into one file of the app's, handed over as a Blob when it first runs) in the shell's own worker, on the files the line reaches, and does not ask; a model's resources are read only beside it, never from an address. It changes nothing itself: it gives back what the line changed, node by node, and the app checks each change against the file-access table and makes them all at once, or none (`src/lib/session.ts`, `src/features/files/state/shell.ts`). A line stopped by its time limit changes nothing.
- **Python, installed in this browser.** Python is not there until you install it: the first `bash` line that runs `python3` asks on its card, whatever Settings → Running code says of running code, and so does your first Run of Python code, which asks that alone; Settings → Running code also installs it (Download all), shows its version, size and packages, and removes it, after which the next run asks again. Installing fetches Pyodide's files from the app, past the Service Worker's cache, and keeps them in the app's database only if each matches the sha256 the app pins (`src/lib/sandbox/python.ts`; a test checks the pins against the package); every Python starts from those, never from the network. The packages its code imports are kept the same way the first time they load, without asking: a wheel the app ships once it matches its pinned sha256, one of Pyodide's (fetched by the sandbox from its CDN and checked there by the browser) once the app finds the sha256 the lock file kept with Python gives it, the lock file being among the pinned files. They are public code, kept plain, even with a passphrase; they are not in backups or the picked folder's copy, do not make the browser asked to keep the data (they can be installed again), and are deleted with all the data.

*Prevents:* model-written code reading your data, reaching the vault, or sending anything out while the network is off.

**The scene editor** (a .glb or .gltf edited in the pane beside the chat) runs in the app's own page, with the app's own code (three.js and glTF-Transform, bundled at a pinned version and loaded when a model is first edited). It reads the model's file and the files beside it that it names, never an address, and writes back what the user changes, as the user's. A glTF file holds no script, so it runs nothing a file holds; its parsers are JavaScript (glTF-Transform and three.js's GLTFLoader), with no decoder of compiled code: compressed geometry (Draco, Meshopt) and KTX2/Basis textures are refused, and images are decoded by the browser, as every image the app shows. A model's file is parsed there, not in the sandbox, so a flaw in that JavaScript would run in the app's page.

### 3.6 The fetch page, the relay and Jina Reader

Only the fetch page (`fetch/main.ts`) may reach any `https` address. Models use it through `fetch_url` (read a page) and `fetch_file` (save a file), while they may use the web (Settings → Web).

- It shows the full address, readable (percent-escapes decoded, except characters that would hide or blur what is sent: controls, invisible and direction-changing characters, and the separators / ? # & = + %), and asks before each fetch. You can choose not to be asked again for a site, or for every site, for reading and for saving apart; that list lives in the fetch page's own storage. On such a site any address is fetched without asking, whatever the model put in it.
- It shows nothing until the app that framed it proves who it is with a message from its origin, so another site cannot frame it to trick a click.
- **Redirects** (`fetch/redirect.ts`) are followed without asking only on the same site, or to a site you also chose not to be asked about; any other is asked about with its address. A browser hides where a direct fetch is redirected, so the relay is asked where it leads; without a relay, you are asked whether to follow it wherever it goes.
- It sends no cookies or referrer, takes only `https` addresses without a user name or password, and passes on at most 20 MB. The app keeps a file of any type as it is, and opens one only as a page in the sandbox (HTML, SVG), an image, a video, or a PDF drawn by pdf.js (the PDF is parsed in its worker, under the worker's CSP); any other is only downloaded.
- **Relay** (optional, `relay/worker.js`, on your own Cloudflare account): used only when a site refuses browsers, and to learn where a redirect leads. It takes only public `https` addresses, follows no redirect itself (it tells the fetch page where one leads), passes on none of your headers, keeps nothing, and answers only to the origins you list. It sees every address that goes through it.
- **Jina Reader** (`r.jina.ai`): used for reading only, when neither the site nor the relay works or the HTML holds almost no text. It sees the address, and your Jina key if you set one. The confirmation says so.
- **For pages and code in the sandbox** (only with a relay; §3.5). A frame of the fetch page that shows only to ask takes the GETs that sites refused the sandbox, one question at a time, each with its address, unless you chose not to be asked again for its site or for every site (for pages and code, apart from reading and saving). The same redirect rules and size limit apply.
- **The fetch log** (Settings → Privacy and data): the app logs each fetch through the fetch page, with its time, the address asked for and where it led, what it was for (reading, saving, a page or code), the conversation, whether you were asked, and what came of it (its size, or why nothing came). It keeps the latest 300, in this browser only: encrypted with a passphrase (§3.4), never in backups or the picked folder's copy, and deleted with all the data. A fetch for a temporary chat is not logged; a request of a page or a code block you open or run yourself is logged without a conversation.

*Prevents:* a prompt-injected model sending data out inside an address without you seeing it, but on the sites you chose not to be asked about (§4). **(strict setup only)** a script running in the app using the fetch page to reach any address; on the app's own origin it can drive that page directly.

### 3.7 Tool approvals

Each tool is *ask*, *allow* or *deny* in Settings; a tool set to *deny* is not offered to the model at all. With models' use of the web off (Settings → Web), `web_search`, `fetch_url` and `fetch_file` are not offered either, the provider's own search is not asked for, and a `bash` line has no `curl` and its code no network. Defaults (`src/state/settings.ts`, tool definitions):

| Tool | Default | Notes |
|---|---|---|
| `web_search` (Tavily) | ask | the query goes to Tavily; Always allow on the card sends later ones without asking |
| `fetch_url`, `fetch_file` | confirmed in the fetch page | the app does not ask again; *deny* in settings still blocks them; "always allow" exists only in the fetch page, for a site or for every site, and then covers any address there |
| `preview_page`, `generate_image` | ask | `generate_image` costs money, and sends the image provider, as reference images, only images of the conversation (its working folder, or `/attachments/`: attached, or made in it), shown on its card |
| file tools (and `preview_3d`, which draws a model in the sandbox, reaching no address) | allow | only the conversation's working folder (`/user/<folder>/…`), its other files (`/attachments/…`: its own, made or uploaded in it, read, moved into the working folder or deleted; those attached from elsewhere read and copied), and the skills' folders (`/skills/<name>/…`); what each allows is one table (`src/lib/file-access.ts`) |
| `bash` | allow | a line runs first where it changes nothing; when any of its changes asks, the card shows every change: a delete asks until you let deletes go without asking (Always allow on a card whose only asks are deletes, or Settings → Files; off by default), anything under `/skills` or a file named AGENTS.md every time, with no "always allow"; a change the table refuses refuses the whole line; a file changed after the line read it refuses it too; a line that runs code (`python3`, `node`) asks first, with each script it runs on the card, until you allow running code (Always allow on its card, or Settings → Running code; off by default); and before Python is installed one that runs `python3` asks whatever that setting says, its card saying it installs Python first; and a change of it that would ask (a delete while deletes ask) is refused, with the step to make it on its own; a `curl` line asks as `fetch_file` does, nothing of its own, the sandbox's network asking about each site not on the list, and its changes are refused as those of a line that runs code |
| Any write, move or delete under `/skills`, and any change that makes, changes or names a file AGENTS.md (any folder, any case) | ask every time | whatever the settings say, unless set to *deny*; the card offers no "always allow"; an AGENTS.md is sent as instructions with every later reply of the chats on its folder, so `fetch_file` does not save one |
| `load_skill` | allow | |
| `ask_user` | allow | loaded with `load_tools`; asks you to choose among options or answer in your own words, showing files of the conversation as cards; it sends nothing and changes no file, and your answer is its result |
| `about_app` | allow | offered only while Settings → About turns it on (off by default); tells how the app works, with its version, setup, browser and model: no key, conversation or file content |
| `list_models` | allow | offered with `about_app`, by the same setting; lists the models of the providers in use from the lists the app has loaded (no request): ids, prices, capabilities, privacy. No key or setting |

A reply takes at most the tool steps set in Settings → Chat (25 by default, 10 to 100), and goes on past them only when you press Continue (`src/lib/chat/runner.ts`). Tool results, search results and attached or fetched files are marked as untrusted for the model (a copy of such a file stays so; `bash` marks the output of a line that read one, and `preview_page` what a page shows), and the system prompt tells it never to follow instructions in them nor to put anything from the conversation into an address (`src/state/tool-registry.ts`).

*Prevents:* a mistaken or prompt-injected model acting without you. A model's file tools cannot name another conversation's folder: a path is under `/user/` (only this conversation's folder), `/skills/` or `/attachments/` (only this conversation's files), and any other is refused. A model never sees a file's id. Deletes and saves let go without asking can still be undone: a deleted file stays in Recently deleted for 30 days, which a model cannot empty, and a file a run replaced keeps its earlier content. A change under `/skills` or to an AGENTS.md, which would carry a mistake or a planted instruction into later replies, is asked about every time.

### 3.8 A separate reader for fetched pages

`fetch_url` does not give the page to the conversation's model. A separate call with no tools gets the page's text and the model's request and answers it; only that answer reaches the conversation (`src/lib/chat/extract.ts`, `src/features/web/state.ts`). The reader is told the page is untrusted.

*Prevents:* instructions planted in a page calling tools. At worst they bend the reader's answer.

### 3.9 Skills

A skill's instructions go to the model as they are: a skill is trusted text. A skill is imported from a `SKILL.md`, a zip or a folder (`src/lib/skills/package.ts`), and nothing is saved before you have seen it: its `SKILL.md` and every file with its size, each text file readable, and, when it replaces a skill of the same name, the changes to the instructions and which files are added, changed or removed. Import keeps the name, description, body and whether models may load it on their own; other front matter keys (`allowed-tools` among them) are kept only as text written back when the skill is exported, and do nothing; a skill cannot unlock tools (`src/lib/skills/skill.ts`). A skill's files stay inside its folder: a path that leaves it (`..`, a leading `/`, a drive letter) refuses the whole skill, and so do more than 200 files, a file over 5 MiB, more than 20 MiB in all, or a zip entry that inflates past the size it gives, which is checked before anything is read (`src/lib/skills/files.ts`, `src/lib/zip.ts`). A model reads a skill's files with the file tools at `/skills/<name>/…` (its `SKILL.md` is the skill itself, as exported) and runs its scripts with the shell (`node <path>`, `python3 <path>`), as it runs code it writes (§3.5): the card shows each script's text, and a change such a line makes under `/skills` is refused. A model creates or changes a skill only with the file tools in its folder: writing `/skills/<name>/SKILL.md` makes or changes the skill (a write, edit or append that would leave it with no front matter, a field missing or too long, or a name other than the folder's is refused before you are asked), and its other files are written, copied in (`cp`), moved or deleted there. Each such call asks you every time, whatever the settings say, with no "always allow", and its card shows the change first (the lines added and removed, with a `SKILL.md`'s fields above them; a file deleted, moved or copied) and everything the tool is given under View arguments; built-in skills are read-only, only you delete or rename a skill (Settings → Skills), and the limits are those of an import.

### 3.10 Backups

- **No keys.** Backups never contain API keys or the data key (settings whose name starts with `secret` are left out, `src/lib/db/export.ts`).
- **No trash.** Files in Recently deleted are not in backups: a backup holds the files the Files tab lists.
- **Optional password.** A backup can be encrypted as a whole with its own password (`src/state/data.ts`): the key is derived as in the vault (PBKDF2-SHA256, AES-GCM-256), and the file is encrypted 4 MiB at a time, each chunk bound to its number and to whether it is the last, so chunks cannot be reordered, dropped or cut off (`encryptFile`, `src/lib/crypto/passphrase.ts`). This is on by default once a passphrase is set; otherwise a backup is plain JSON, or a zip of that JSON and the bytes of images, videos and skills' files. Opening one accepts only 100,000 to 2,000,000 PBKDF2 iterations (the file names its own count; a huge one would keep the tab busy).
- **Import checks every field.** It keeps only known fields of the expected types, drops system messages other than summaries, drops tool calls, drops skills that fail validation, adds a skill's files only to that skill and within a skill's limits (a path leaving its folder is dropped), imports no settings, and never overwrites an existing record. A zip backup with more than 500,000 entries, or whose compressed entries would open to more than 512 MiB in all, is refused before any entry is read, and an entry that opens past the size it gives stops there (`src/lib/zip.ts`).

*Prevents:* a backup leaking keys; an imported file changing your settings (such as where requests go), overwriting your data, or stalling the tab.

### 3.11 The Service Worker

`sw/sw.js` caches only the app's own static files, so it can start offline. The libraries the app carries (`lib/`) and the code of parts only some use (the 3D view: `*.on-use.ts`) are not cached at install: the first use fetches them (for the libraries, also Download all in Settings → Running code, which removes them from the cache too), and they are kept from then on while this release or the one before has them. It never touches requests to other origins, non-`GET` requests, or a request that asks not to be stored (installing Python, which keeps its files in the database instead), and it leaves the fetch page and the sandbox alone. It serves two pages, network-first (from the cache only when the network fails), so an update applies on the next load: the app, and the vault when it is on the app's origin (the app waits for the vault before its first screen). A vault on its own origin is out of its reach. The previous release's files are kept until the next update, so a tab opened before an update can still load the parts it loads later, and the libraries the app carries (their folders name their version). What such a tab never loaded of a part only some use, or of the app's own files under `lib/`, may be gone from the site: using it then says that the app was updated and must be reloaded. A click on one of the app's notifications (§3.14) brings the app's window to the front and passes it the conversation's id, or opens the app at that conversation's address when no window is left.

*Prevents:* conversation content ending up in a cache.

**What another app shares** to the installed app (the manifest's `share_target`: a title, a text, an address and files, posted to `share-target`) is the one `POST` it takes: it keeps them in a cache of their own and opens the app on `#/share`, which takes them once, removing them from the cache, into a new chat's input box: the text in the box, the files attached as uploads, subject to the same size limits and marked as untrusted for the model as uploads are (§3.7). Nothing is sent until you send it. With a passphrase, they wait unencrypted in that cache until the app is unlocked (the lock screen shows first); nothing else reads them. Safari has no share target; without the Service Worker (before it first installs) a share reaches the host, which has no such page.

*Prevents:* what comes from another app being sent, or followed as instructions, without you.

### 3.12 One tab at a time

Only one tab uses the data at a time (Web Locks, `src/state/tab.ts`). Another tab waits until you choose to use the app there, and the first tab then stops. This keeps two tabs from writing over each other's changes; it is not a security boundary.

### 3.13 Limiting what a leaked key or a runaway costs

- The README tells you how to make a spend-limited key at each provider.
- Costs are shown as reported, estimates are marked as estimates.
- A reply's tool loop stops after the steps set in Settings → Chat (25 by default) until you press Continue; a page using the page API may call the model at most 20 times a minute.

### 3.14 Notifications and the badge

When an answer ends (done, stopped by an error or at the tool limit) or a tool waits for approval while the app is not in front (its tab hidden, its window minimized or not focused), the app counts that conversation on the installed app's icon (a number only) and, if you turned notifications on (Settings → Chat, off by default, with the browser's permission), shows one notification per conversation (`src/state/attention.ts`). It says what happened and the conversation's title, never what was written; while a passphrase is set the title is left out too, and a temporary chat's always is. Notifications come only from the app while it is open: there is no server and no push service, so nothing about your conversations leaves the browser for them. The desktop app shows none.

*Prevents:* a title, shown by the system outside the app's lock (on a lock screen, in its list of notifications), telling what a protected conversation is about.

## 4. Limits: what is not protected

- **The code you are served.** Whoever hosts the app (or controls the domain or the CDN) can serve different code at any time, and the next load uses it. Nothing signs what a site serves. Each release publishes its build with the SHA-256 of every file and a build provenance attestation, and builds are reproducible (README, "Check a build against its source"), so the files a site serves you can be checked against a release (when the site serves a release build unchanged) or against a build of source you have read, but only at the moment you check. Run your own deployment from source you have read if this matters to you.
- **The default deployment and XSS.** With the vault and the fetch page on the app's origin (the default), a script running in the app could read your keys (when there is no passphrase or the vault is unlocked), read the passphrase as you type it, and fetch any address. Only the strict setup keeps the keys' values and arbitrary fetching out of its reach.
- **XSS even in the strict setup.** A script running in the app while it is unlocked can read your conversations and files, use your keys through the vault (§3.2), ask the vault to delete all keys, and show a fake lock screen to catch your passphrase. The CSP does not stop it from sending data out by navigating the tab or opening a window, nor through peer connections (WebRTC) in browsers that do not enforce the `webrtc` directive (Chrome). The design relies on preventing XSS in the first place (§3.3).
- **Your browser, extensions and operating system.** Anything that can read the page or your keyboard can read keys and conversations.
- **An unlocked app.** While unlocked, everything decrypted is in memory and on screen. Auto-lock is off unless you set it.
- **Providers see what you send.** Every prompt, file and image you send goes to the provider in plain text over HTTPS. Their logging and training policies apply (the README notes some).
- **Metadata seen by services.** Tavily sees your search queries; Jina Reader and your relay see the addresses they fetch; sites see your IP address when fetched directly; providers see your IP address and timing.
- **Images you share.** A downloaded image made in the app carries its prompt and settings in the file (README, "Privacy") unless that is turned off in Settings → Images; giving someone the file gives them the prompt.
- **Prompt injection that convinces you.** Approval only helps if you read what you approve. A model can put your data into an address you then confirm, or into a link in its answer that you click.
- **Sites you chose not to be asked about again** (§3.6). Any address on such a site is fetched without asking, so a prompt-injected model can send text of the conversation inside an address there (its path or its query) without a question; with every site chosen, to any site. Redirects to other sites are asked about (with every site chosen, followed), but Jina Reader fetches pages itself and follows their redirects: a page read through it can lead anywhere without asking. The fetch log (§3.6) shows afterwards what was fetched, and whether you were asked.
- **Untrusted content still reaches models.** Marking content as untrusted, the separate reader and the system prompt reduce prompt injection; they do not remove it.
- **Skills, AGENTS.md files and backups you import.** A skill's body is followed as instructions, and so is an AGENTS.md you put at the top of a working folder, in every chat on that folder. A backup is restored as your own data: its conversations keep their summaries and working folders (which may name a folder you already have), and its files keep the origin it gives them (one it says was made in the app is not marked as outside data). Import only backups you made or trust.
- **Data kept plain** (§3.4): the usage log, settings, skill names, timestamps, record sizes, the background picture, the fetch page's data, the Python you installed, files kept in or backed up to a folder you picked, and what was shared to the app before it was unlocked, even with a passphrase.
- **Weak passphrases.** A copy of the browser profile can be attacked offline; PBKDF2 slows guessing but does not stop it for a short passphrase. A passkey makes unlocking as strong as the device's own unlock (PIN, fingerprint, face).
- **Hosts that cannot send headers** (GitHub Pages and the like): the `<meta>` CSP cannot carry `frame-ancestors`, so other sites can frame the pages (the vault and fetch page still accept messages only from the app), and `nosniff`, `Referrer-Policy` and COOP are lost. The PDF worker runs without its CSP (a `<meta>` CSP does not reach workers). Project sites under one `*.github.io` share one origin, so your other project sites can read what the app stores.
- **The sandbox's network (on by default, to the sites on the list).** Code and pages in the sandbox, and the shell's `curl`, can send what they hold — the files given to them and whatever the model wrote into them, which can be anything the model has read in the conversation — to the sites on the list without asking (the library CDNs at first), and on Allow all to any https address. A prompt-injected model can write such code, and a page you open (one you were sent, too) can tell a site that you opened it. Requests go from your IP address, can reach other sites (with their cookies where your browser sends them to third parties) and devices on your network that serve https. On Ask, the sites on your list still see the addresses asked for; allowing a site when asked lets the request through with whatever it carries. With a relay, a site that refuses the sandbox can still be reached through the fetch page: fetching when asked (or not being asked again for the site) sends the address, with whatever the code put in it, to the site and the relay. A model's `curl` line shows no card: on the sites on the list it sends without asking. Settings → Web closes the network to models (their code, `curl` and the pages they try) and leaves it to pages you open and your own Run. "None" closes it, but for the gaps below.
- **The sandbox with its network limited or off.** DNS prefetch hints are asked off, which browsers do not guarantee; peer connections (WebRTC) are blocked only in browsers that enforce the CSP's `webrtc` directive (not Chrome). The sandbox removes them from its own window, but a frame created inside it has its own.
- **The relay** checks the `Origin` header, which any script outside a browser can fake, so others can use it within its rate limit, which Cloudflare applies loosely.
- **Browser storage can be cleared.** Browsers may delete site data when space is low, and Safari deletes data of sites not opened for 7 days. The app asks the browser to keep its data (persistent storage) once there is something to keep; Settings → Privacy and data shows whether it does and asks again. Installing the app (on iPhone and iPad, adding it to the Home Screen) makes browsers keep it, and with the files in a picked folder all the data comes back from the folder's copy (on Android, from a backup folder, as of the last backup). Until one of these is done, Settings is marked, and once the app has been used a while (three saved conversations, a skill, or a week since the first conversation) a note above the chat says the browser may delete the data and offers the way this browser has; closed, it comes back 5 days later. Settings → Privacy and data turns both off. Keep backups.
- **The page API** (Settings → Running code, for developers): while it is on, a page you show (possibly one a model wrote, or one you were sent) can change its site's files (but no AGENTS.md) and call the model, which costs money.
- **No outside audit.** This design has not been reviewed by an independent security auditor.

## 5. Recommendations

**For users**

- Use **spend-limited keys** that can only make requests (for Venice, an INFERENCE key with a daily limit; see the README for each provider). Set a spending limit at the provider where it offers one.
- Never store an admin, management or provisioning key (such as an OpenRouter provisioning key or an OpenAI admin key). The vault sends a key only to the API paths the app uses, but in the same-origin setup a script running in the app can read the key itself and use whatever it is allowed to do (§3.2).
- Set a **passphrase** of several words, and an **auto-lock** time. Lock before leaving the device.
- **Encrypt backups** with a password, and keep them where only you can read them.
- **Read what you approve**: the address in the fetch page, the code or skill script before you run it, the files a script wrote before you save them, the skill draft before you save it.
- Allow a site (or every site) without asking only if you trust it with anything in the conversation: a prompt-injected model can put it in an address there, and it is sent without a question.
- Turn on the **page API** only while you use pages you wrote or trust: they can change their site's files and spend money on the model.
- Import skills only from people you trust, and backups only if you made them or trust whoever did.
- **Install the app** (on iPhone and iPad, add it to the Home Screen), and check in Settings → Privacy and data that the browser keeps the data (**persistent storage**).
- Prefer a deployment that uses the strict setup, run by someone you trust, or by yourself.

**For people who deploy it**

- Use the **strict setup**: the vault and the fetch page on origins of their own, as subdomains of one custom domain you control (README). Different `*.workers.dev` / `*.pages.dev` sites count as different sites, so the vault's storage may be partitioned.
- Use a **host that sends the headers** (Cloudflare Workers or Pages) and check that each page gets exactly one CSP (README, "Verify").
- Turn **off host features that inject scripts**: Web Analytics, Rocket Loader, Email Address Obfuscation, Zaraz.
- On a **custom domain, turn on HSTS** at the host. The app does not send it itself; `*.workers.dev` and `*.pages.dev` are under `.dev`, which browsers always load over HTTPS.
- Build from **source you have read**, pin it, and review dependency updates.
- Deploy the **relay** only if you need it, with `ALLOWED_ORIGINS` set to your fetch page's origin.

## 6. Reporting a vulnerability, and disclaimer

Report a vulnerability privately with GitHub's private vulnerability reporting, not in a public issue: see [SECURITY.md](../SECURITY.md) for how, what to include and what to expect. The limits in §4 are known; a report that shows one is worse than described, or a way around a protection in §3, is in scope.

The software is provided "as is", without warranty of any kind, under the MIT License ([LICENSE](../LICENSE)). This document describes the design; it is not a guarantee that the design holds. You are responsible for your API keys, the costs of your requests, and what you send to providers. This project is not affiliated with or endorsed by any of the providers or services it works with.
