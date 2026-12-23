# nobackend-llm-client

**English** | [日本語](README.ja.md) | [简体中文](README.zh-CN.md)

> Bring your own API key. No backend — runs entirely in your browser.

A chat client for LLM APIs that doesn't need a server and doesn't keep logs. It's for people who want to use less-censored or open-weight models without leaving their conversations in a SaaS product, and without hosting their own server or running a model locally.

- **No backend**: static files only. Your browser talks directly to the provider's API with your key. No account, no analytics, no third-party scripts.
- **Your data stays local**: conversations and settings are stored in your browser (IndexedDB).
- **The browser is the sandbox**: code and pages a model writes run in an isolated frame, with no access to your keys, your conversations or your computer. Nothing is installed, and what they may reach on the web is your choice (Settings → Running code).

The UI is available in Japanese, English and Simplified Chinese (automatic, or chosen in Settings → Appearance). Principles and rules: [docs/principles.md](docs/principles.md).

What the security design protects, and where it stops: [docs/security.md](docs/security.md).

## Features

- **Providers**: Venice, OpenRouter, Anthropic, Google Gemini, OpenAI, DeepSeek, Groq, NanoGPT, DeepInfra, Cerebras, Novita, Chutes, Together, plus a server on your own machine, such as Ollama or LM Studio, set in Settings, and OpenAI-compatible endpoints added at build time. No provider is privileged; you choose which to use on first launch.
- **Model list**: bookmarks (starred models across providers), sort (recommended / newest / name / price / context length) and filter (private / reasoning / images / search / free), with pricing, capabilities, release date and the end of a sale price shown, and each model's details (knowledge cutoff, the provider's description).
- **Chat**: streaming, visible reasoning, Markdown and code highlighting, a conversation tree (regenerate, edit, regenerate with another model), temporary chats that are never saved (toggle in the chat header before the first message), instructions for every chat (Settings → Chat), and a working folder's `AGENTS.md` sent after them (a model's change to one is asked every time). A failed answer says what went wrong and what to do, with a button where the app can do it (open connections and keys, add credit, compact the conversation, regenerate, regenerate with another model). A message sent while an answer is being written changes its direction without stopping it: it goes at the answer's next pause (when the tools it called are done, or at its end), can be taken back until then, or sent at once; when the answer is stopped or fails it stays in the input box, not sent. An answer cut off while the app was in the background (a phone pausing the browser) says so and goes on from its last finished step with Continue; on Android, an opt-in setting (Settings → Chat) plays near-silent audio while an answer runs so the browser does not pause the app. While the app is in the background, an answer that ends or a tool waiting for approval counts on the installed app's badge, and shows as a notification once you turn them on (Settings → Chat); only while the app is open, as there is no server to push them.
- **Sandbox**: HTML and SVG files open as a page, html / svg / js / python code blocks and .js / .py files in a folder get a Run button (code runs in the shell below, on the chat's or the file's folder, and what it changes is saved), and chat models run code in their shell for exact calculations, on the chat's files, and to run skills' scripts, asking first: JavaScript as Node runs it (`node`, its built-in modules, `node --test` and `node --check`) and Python (`python3`: Pyodide, installed in the browser when its first run asks you (about 13 MB, removable in Settings → Running code), with packages such as numpy, pandas and matplotlib loaded from its CDN the first time they are imported, and openpyxl, xlsxwriter, python-docx, python-pptx, pypdf, seaborn and tabulate shipped with the app, each kept with it from then on), with the files it writes saved in the working folder; `curl` sends requests over the same network and asks as `fetch_file` does (only about a site not on the list). Either language can be turned off for models in Settings → Running code; Run buttons still run both. All of it runs in an isolated frame with no access to the app; pages and code reach the web (by default the library CDNs, and any other site once you allow it when asked, or every site from then on; all https addresses without asking, or nothing, in Settings → Running code).
- **Files**: ask for a report, notes or a translation and the model saves it as a file (Markdown, CSV, …) in the Files tab, writing long documents in parts; each file keeps its latest versions (three unless you choose another number in Settings → Files), so changes can be undone. A chat's files go in its working folder, made with its first file and named by the model; the model reads and writes only there (and the chat's other files at `/attachments/`: those attached from elsewhere read-only, those made or uploaded in it also moved into the folder or deleted; and the skills' folders at `/skills/<name>/`), naming files by absolute paths (`/user/<folder>/…`) or paths relative to the folder, with tools shaped like a coding agent's (list by pattern, search lines, read with line numbers, write, edit, append, move, and delete, which asks you until you choose Always allow or turn it off in Settings → Files), and it can open a page it made to see its errors and what it shows, and fix them (preview_page, in a desktop or a phone-sized view; a model that sees can also look at a screenshot of it, drawn in the sandbox from the page's elements); the preview shows the same errors to you. A chat with no working folder can be given one from its header (a folder that already exists, or a new one); a chat keeps its folder, and a folder in the Files tab lists the chats working in it, with a new chat there first. A file name may include folders (`site/css/style.css`), and an HTML page previews with the files of its site it refers to (CSS, JavaScript modules, images; the site is the nearest folder above it with an index.html), and keeps its localStorage in localStorage.json in the site (delete it to reset the page's data). The Files tab is a file manager, by folder, by type or by chat (new folders, renaming, moving by menu or by dragging onto a folder, deleting a folder with what it holds, a menu on every item and a right click, cards or list, sorting, search inside files, views by type and by conversation, multi-select, drag-and-drop upload); a deleted file, yours or the model's, stays in Recently deleted for 30 days, where you can restore it. Files of any type are kept as they are (a PDF, an archive, a document of another app), listed under "Other files" to download; a PDF shows its pages (drawn by pdf.js) or its text, and an SVG opens as a page. Attach files from your device or from saved files, or drop or paste them into the input box: text, CSV and code go as text; images go as images to a model that sees (scaled to at most 1568 px), and so does what read_file reads of an image; PDFs go as documents where the provider reads them (Anthropic, Gemini, OpenAI, OpenRouter), else as images of their pages to a model that sees, else as their text (extracted in the browser); other files go by path, type and size, for the model's tools. Images sent once go again with the conversation, until it is compacted. View, edit, download or print to PDF. In Chrome and Edge the files can be kept in a folder you pick instead of the browser (Settings → Files): they stay there as they are, for other apps too, and remain when the browser deletes its data; a copy of the conversations, skills and settings is kept in that folder too, so everything can come back from it.
- **Image generation** (Venice, OpenAI, Gemini, OpenRouter, NanoGPT, DeepInfra, Together; editing from instructions on Gemini, NanoGPT, OpenAI, OpenRouter and Venice; upscale and background removal on Venice): image mode in the input box, shown once one of them has a key (model, aspect ratio, resolution, 1–4 images, style, negative prompt, seed), "Again with the same seed", and in an image's preview: edit, upscale, background removal and "Make a video". For models prompted with Danbooru tags (anime models, marked in the model lists with their family, such as Illustrious or Pony): tag suggestions while you type (from a tag list bundled with the app; the image options can show them for every model, or turn them off), the model family's recommended quality tags (editable per family) and negative prompt, and the model's prompt length limit. An optional tool lets chat models create images, with the image model you set or another they name; image models can be bookmarked with a note ("high quality, photos"), which chat models choose by. Images are stored locally and listed with the videos in the Files tab ("Images & videos").
- **Video generation** (Venice, OpenRouter, Gemini): video mode in the input box, shown once one of them has a key (model, length, resolution, aspect ratio, sound, and a first frame to start from an image; "Make a video" on any image), with the price before sending. A job keeps running at the provider for minutes: waiting goes on after a reload (Venice, OpenRouter) and can be stopped and started again. Videos are stored with the images.
- **Reply suggestions**: short follow-ups under the latest reply; tap one to put it in the input box. Count, how many recent exchanges to use, and the model are configurable.
- **Web**: search with the provider's built-in search (Anthropic, Gemini, Groq, OpenRouter, Venice) or the Tavily tool; models read pages (HTML, text, PDF) with `fetch_url`, where a separate call takes out only what was asked before the model sees it (like Claude Code's WebFetch); and bring files in with `fetch_file`. Every fetch is confirmed in the fetch page, which can remember sites you allow. One switch in Settings → Web turns off models' use of the web: search, fetching, `curl` and the network of the code they run; pages you open and your own Run keep the sandbox's network.
- **Skills**: SKILL.md-compatible instructions, with the files in their folder (scripts, references), imported from a SKILL.md, a zip or a folder after you have looked through every file. The model loads a skill's body only when it needs it, or you can attach one with `/name`; its file tools reach every skill as the folder `/skills/<name>/` (its SKILL.md and files), and each write there asks you, with no "always allow"; the model runs its scripts in its shell (`node <path>`, `python3 <path>`, asked before each run unless you allow it in settings), and what a script writes in the working folder is saved there. Ask it to "turn this into a skill" and it writes one, saved as you approve each write.
- **Long conversations**: compaction (manual or automatic), prompt caching, and a context-length safeguard.
- **Usage**: cost and tokens over time, by model, provider, use and conversation, recorded only in this browser. The balance of DeepSeek, NanoGPT, OpenRouter (the key's limit left) and Venice.
- **Data**: full-text search, backup/import (JSON, or zip with files other than text), storage use and its breakdown, persistent storage (asked of the browser once there is something to keep), the ways to keep the data (install the app, or keep the files with a copy of the rest in a folder; on Android, back them up to a folder with a press) with a note while it is not kept, wipe everything. Conversations restored from a backup can be read before any key is entered; a key is asked for only when you send. One tab uses the data at a time: another tab waits until you choose to use the app there.
- **App**: a PWA that starts offline after one visit; installed, it takes what other apps share (text, links and files, into a new chat's input box, not sent; Chromium browsers) and has New chat and Files shortcuts, and opening it again brings back the open window; a dark theme, a mobile layout where Back closes what is open and returns to the chat list, and an update check that tells you before a new version applies (on reload).
- **For developers**: each reply can show the requests (JSON) sent to the provider (Settings → About → "Show the requests sent"), and Settings → About copies diagnostics for a bug report (no keys, conversation text, file names or URLs).

## Quick start

```bash
npm install
npm run dev         # http://localhost:5173
npm test            # unit tests (Vitest)
npm run test:changed # only the unit tests a change since main reaches
npm run typecheck   # TypeScript
npm run lint        # oxlint
npm run lint:deps   # imports between layers point one way (docs/principles.md §5)
npm run shell-diff  # the shell against bash and GNU coreutils, in an Ubuntu 24.04 container (needs Docker; not in npm test)
npm run e2e         # user flows on the production build with the mock (first: npx playwright install chromium)
npm run perf        # compares the UI performance of two versions (scripts/perf/README.md)
npm run tags:update # rebuilds the bundled Danbooru tag list from the archive's newest list (by hand, not in the build)
```

`npm run e2e` fails on any CSP violation, console error or request to an origin other than the app's and the mock's, and on new serious accessibility findings (axe-core, WCAG 2.1 AA; checked in Chromium only). `npm run e2e -- --flows chat,backup` runs some of the flows, `npm run e2e -- --changed` those that load what a change since main touches (saying which it leaves out), and `npm run e2e -- --browser webkit` runs them in WebKit, Safari's engine (first: npx playwright install webkit); CI runs them all, in both.

### Try it without real APIs (mock server)

```bash
npm run mock      # Venice / Anthropic / Gemini / OpenRouter / OpenAI / Together / Tavily / Jina Reader / models.dev-compatible mock on :8787
VITE_VENICE_BASE_URL=http://localhost:8787/api/v1 \
VITE_ANTHROPIC_BASE_URL=http://localhost:8787/anthropic/v1 \
VITE_TAVILY_BASE_URL=http://localhost:8787/tavily \
VITE_JINA_BASE_URL=http://localhost:8787/jina \
VITE_MODELS_DEV_BASE_URL=http://localhost:8787/models-dev \
npm run dev
```

**Mock keys**: Venice `mock-key`, Anthropic `mock-ant`, Tavily `tvly-mock`. Anthropic's Claude Mock 5 thinks as Claude 5 models do: its thinking has text only when the request asks for a summary (`display: "summarized"`), and a message containing `思考を省略` leaves it out. It refuses (400) thinking sent back changed, and a turn continued after a tool call without the thinking that led to it; `道具` makes it list the working folder first (bash), and every answer tells how many thinking blocks came back. Claude Mock 4.6 thinks only when asked; the Claude mocks list their effort levels and thinking types as the real model list does, refuse a level or type their model does not take, and every answer tells the thinking type and effort it was asked for. Gemini (`mock-gem`), OpenRouter (`mock-or`; model list, balance, images, videos, and chat with a short answer whose usage reports what a prompt cache read and wrote: Mock Claude caches only what a request marks, as Claude does) and OpenAI (`mock-oai`) are used with `VITE_GEMINI_BASE_URL=http://localhost:8787/gemini/v1beta`, `VITE_OPENROUTER_BASE_URL=http://localhost:8787/openrouter/api/v1` and `VITE_OPENAI_BASE_URL=http://localhost:8787/openai/v1`; Together (`mock-tg`) with `VITE_TOGETHER_BASE_URL=http://localhost:8787/together/v1`. OpenAI's lists GPT-6 models (gpt-6-sol takes effort `none`, gpt-6.2-sol refuses it) and GPT Image 2 and 2.6, and answers chat on the Responses API: it refuses (400) a request that would be stored, reasoning sent back with encrypted content it did not give, and a turn continued after its calls without the reasoning that led to them; it gives a reasoning summary only when asked, `未認証` refuses the summary as for an organization not verified, `道具` makes two calls in one response, and every answer tells the effort and summary asked for and how many reasoning items came back; Together's a hybrid chat model and two FLUX image models. Each refuses (400) what its model does not take: a quality, size or image option, and an OpenRouter video's last frame, seed or Veo negative prompt (and any video with zero data retention). The mock also serves the image models of Venice, OpenAI, Gemini and OpenRouter and generates PNGs, and answers video jobs of all three video APIs (after a few asks) with a short clip; an image or video prompt containing `違反` is rejected for content policy (Venice with a suggested prompt), a Venice video prompt containing `#hold` is never answered, an image prompt containing `ぼかし` gives a blurred result, and asking a chat model "絵を描いて" (with the image tool on) calls `generate_image` with `path: assets/cat.png`, and then (in a chat without a working folder) "絵をページに入れて" moves that image in with bash's `mv` and writes a page that shows it; "この写真をイラストにして" with an image attached calls `generate_image` with that image in `reference_images` (for an image model that takes references, such as Mock Image Edit, chosen in image mode with an image attached); "スクリプトを書いて" writes a script with a syntax error and "スクリプトを直して" fixes it with `edit_file` (with the file tools on).

**Local servers**: the mock is also an Ollama at `http://localhost:8787/ollama/v1`, an LM Studio at `/lmstudio/v1` (its models are loaded with a short context, and longer input ends in its error) and a vLLM that refuses tools at `/local/v1`, for the address of the **Local** connection. The key, if any, is `mock-local`.

**Keywords** in a message change the mock's behaviour:

- General: `思考` / `think`, `コード`, `長文`, `エラー`, `残高`, `画像`, `xss`, `盗用`. `#call <tool> <JSON>` calls any tool offered with those arguments, and answers with the start of its result.
- Failures (Venice, Anthropic, Gemini and OpenAI mocks, each in its API's own shape): `#err:auth`, `#err:balance`, `#err:rate`, `#err:daily` (a rate limit with no wait given), `#err:model`, `#err:context`, `#err:policy`, `#err:overloaded`, `#err:server`, `#err:timeout`, `#err:network` (the connection is dropped), `#err:stream` (an error after the answer started). The same words in a Venice image-mode prompt fail the image request.
- Tool-based web search: `検索`, `読んで` (after a search). Reading a page directly: `ページを読んで`.
- Built-in search (the Anthropic and Gemini mocks): `検索` / `天気`; with `一時停止` too, the Anthropic mock pauses the turn after the search (`pause_turn`). Claude Mock 4.6 and 5 search from code execution (`web_search_20260209`) as Claude 4.6 and later do, pause inside the code run, and go on only in the container it ran in; Claude Mock refuses that version.
- Skills: `スキル` loads the first skill; `<name> のスクリプトを実行して` loads the skill named and runs its `scripts/hello.js` with `node` in `bash` (`scripts/loop.js` when the message has `止まらない`).
- Skill creator: `作って` / `直して` writes `/skills/mock-notes/SKILL.md` with `write_file` in a skill-creator conversation; `スクリプト付きのスキルを作って` writes `/skills/form-filler/SKILL.md` and its `scripts/fill.js`, and runs that with `node` in `bash`.
- Files: `レポートにまとめて` calls `write_file`; with a file in the conversation, `追記して` / `結論を直して` / `全部読んで` call `bash` (`>>`) / `edit_file` / `read_file`.
- Sandbox: `実行できる例` answers with runnable JS, Python and HTML code blocks, `計算して` runs `node -e` in `bash`, `ページを作って` creates an HTML page and the script it loads, `ゲームを作って` writes a page that counts its animation frames and tries it with `preview_page`; with Mock Anonymized Frontier (sees images), `ページの見た目を確かめて` tries a page with a screenshot and answers with the image's size.

### In the terminal (nbl)

```bash
npm run build:cli          # the CLI's pages, into cli/web/ (once, and again after an update)
alias nbl="$PWD/cli/main.ts"
nbl keys                   # opens a window to set API keys in the key vault
cd ~/my-project && nbl "What does this project do?"
nbl -c                     # goes on with the folder's last conversation, message after message
git diff | nbl "Review this change"   # piped input is added after the message
nbl allowed                # lists what is always allowed in the folder, and takes it back
```

`nbl` runs the app without its screen, in Google Chrome with a profile of its own (macOS and Linux). Models read and write the files of the folder it runs in: `nbl` shows each change and asks before it is made, and moves deleted files to its own trash. Models see no links, no folders whose names start with `.`, no `node_modules` and no files that usually hold passwords or keys, such as `.env`. Conversations, settings and what you always allow are kept per folder. `npm run e2e:cli` runs it whole against the mock.

### Check with production headers

```bash
npm run build
npm run preview:csp                              # serves dist/ on :4173 with dist/_headers applied
npx wrangler dev --local                         # or: Cloudflare's local runtime
```

## Deploy (Cloudflare Workers via GitHub)

The app is deployed as a Worker that only serves static files (`wrangler.jsonc`, no Worker code). The key vault (`/vault/`) and the fetch page (`/fetch/`) are served from the same site.

1. Push this repository to GitHub.
2. In Cloudflare: Workers & Pages → Create → **Import a repository**, then select it.
3. Set up the project:
   - **Project name**: the same as `name` in `wrangler.jsonc` (`nobackend-llm-client`).
   - **Build command**: leave it empty. `wrangler.jsonc` builds the app (`vite build`) when it deploys; the checks and tests of `npm run build` are run by CI.
   - **Deploy command**: `npx wrangler deploy` (the default).
   - **Environment variables**: none. Node 22 comes from `.node-version`. Do **not** set any `VITE_*_BASE_URL`; those are for the mock only.
4. Every push to `main` deploys to `https://<name>.<account>.workers.dev`.

**Turn these Cloudflare features off.** They inject scripts, which the CSP blocks, and they break the no-third-party-scripts rule: Web Analytics, Rocket Loader, Email Address Obfuscation, Zaraz.

**Verify**: each document should get exactly one CSP, and the vault page should get the vault's CSP, whose `connect-src` lists the LLM APIs.

```bash
curl -sI https://<your-site>/ | grep -i content-security-policy
curl -sI https://<your-site>/vault/ | grep -i content-security-policy
```

Then open the site, check the developer console for CSP errors, and try a spend-limited key: save the key and chat.

Cloudflare Pages also works (build command `npm run build`, output directory `dist`); `_headers` applies the same way.

**Data is per origin.** Conversations and keys belong to the URL you use. When moving (from a local trial build, from `workers.dev` to a custom domain, and so on), export a backup in Settings → Privacy and data first, then import it on the new site. Keys must be entered again.

### Check a build against its source

The build is reproducible: one commit, built with the same `VITE_*` variables and the Node version in `.node-version`, gives the same files byte for byte (the date in Settings → About is the commit's, not the build's). To check a deployment or someone else's build against source you have read:

```bash
git checkout <commit>                  # Settings → About shows it
npm ci
npm run -s build:verify > mine.txt     # builds dist/ and prints the SHA-256 of every file in it
diff mine.txt theirs.txt               # their list, made the same way
curl -s https://<your-site>/sw.js | shasum -a 256   # a deployed file against its line (sw.js lists every script and stylesheet)
```

For the strict setup, hash the other two builds as well: `node scripts/hashes.mjs dist-vault dist-fetch`.

**Releases.** Each version tag gets a GitHub release made by `.github/workflows/release.yml`: the build as a zip, `SHA256SUMS` (what `npm run -s build:verify` prints for that tag, so `diff mine.txt SHA256SUMS` compares it with your own build), and a build provenance attestation for the zip and for every file in it. To check a release, and a site that serves it unchanged (built with no `VITE_*` variables):

```bash
R=satoshi826/nobackend-llm-client; W=$R/.github/workflows/release.yml
gh release download <tag> -R $R
gh attestation verify nobackend-llm-client-<tag>.zip -R $R --signer-workflow $W --source-ref refs/tags/<tag>   # built from <tag> by this repository's release workflow
unzip -q nobackend-llm-client-<tag>.zip && shasum -a 256 -c SHA256SUMS   # every file in dist/ matches the list
curl -s https://<your-site>/sw.js -o sw.js && gh attestation verify sw.js -R $R --signer-workflow $W   # a served file is one of a release's
```

### Strict setup: the vault and the fetch page on their own origins

By default the key vault (`/vault/`) and the fetch page (`/fetch/`) are served from the app's own origin, which works on any host. Their limit: if a script ever ran inside the app (XSS), it could reach them, ask the vault for the keys, and use the fetch page to send data to any address. With both on origins of their own, such a script can do neither.

```bash
# vault site (deploy dist-vault/) and fetch page site (deploy dist-fetch/)
VITE_APP_ORIGIN=https://app.example.com npm run build:vault
VITE_APP_ORIGIN=https://app.example.com npm run build:fetch
# app site: both origins go into frame-src, and /vault/ and /fetch/ are no longer built
VITE_VAULT_URL=https://vault.example.com/ VITE_FETCH_URL=https://fetch.example.com/ npm run build
```

Use subdomains of one custom domain (three Workers or Pages sites, free). Two different `*.workers.dev` / `*.pages.dev` sites count as different sites, so the vault's storage may be partitioned, and `*.github.io` pages share one origin. The app's preview deployments can't embed a separate vault. Keys are entered again in the new vault.

### Other static hosts (GitHub Pages and the like)

`npm run build` puts each page's CSP in its HTML as well as in `_headers`, so a host that ignores `_headers` (GitHub Pages) still enforces it. What a `<meta>` CSP cannot carry is lost there: `frame-ancestors` (other sites may embed the pages), the other headers (`nosniff`, `Referrer-Policy`, COOP), and the PDF worker's CSP (a `<meta>` CSP does not reach workers). Prefer Cloudflare for daily use.

By default the app is served from the root of a domain (a repository named `<user>.github.io`, or a custom domain). To serve it under a path such as `<user>.github.io/<repository>/`, build with that path:

```bash
VITE_BASE_PATH=/<repository>/ npm run build
```

The pages (`fetch/`, `vault/`, `sandbox/`), the Service Worker and the assets are then all under that path. Every project site under `<user>.github.io` shares one origin: scripts on your other project sites can read what the app stores (conversations, keys in the vault). Prefer a domain of its own.

### Reading pages and fetching files from the web

Models reach the web in two ways, both through a separate fetch page (`/fetch/`, its own CSP) that shows the address and asks you first; you can have it stop asking for a site or for every site, for reading pages and for fetching files apart (kept in the fetch page's storage; forget it under Settings → Web → "Fetch page settings"). Any address on such a site is then fetched without asking, with whatever the model put in it, text of the conversation included (docs/security.md §4); a redirect to another site is asked about again. The app itself never reaches arbitrary addresses, nor Jina Reader. Code and pages in the sandbox are not the app: with its network on (Settings → Running code) they reach the web directly, without the fetch page, which they go through only for a site that refuses them, with a relay (below). The fetch page tries the site directly, then your relay (when there is one), then Jina Reader (for reading only).

- **Read** (`fetch_url`, with what the model wants from the page): the page (HTML, text or PDF) becomes text in the app, and a separate call with no tools answers the request from it. Only that answer reaches the conversation's model, so instructions planted in the page have little hold. The reading model is the conversation's unless you pick one in Settings → Web ("Model that reads pages"). Pages that refuse direct fetching go through your relay (below); pages that still can't be fetched, and pages whose HTML holds almost no text (under about 400 visible characters, drawn by scripts), are read through Jina Reader (`r.jina.ai`).
- **Save** (`fetch_file`): a file of any type is kept in the Files tab as it is (up to 20 MB). Text, CSV, HTML, code and PDFs are files the model can read; images are shown to you; other files are kept for you. To work with a page's markup (a scraper, say), save it and have the model read it, or try code on it in the shell (`python3`, `node`).

Jina Reader works without a key (up to 20 requests a minute per IP address). To raise the limit, enter an API key in the fetch page's settings (optional). The key is kept in the fetch page's storage, sent only with requests to Jina Reader, and not included in backups.

A browser can only fetch from sites that allow it (CORS): file and image hosts often do (GitHub raw files, Wikimedia, many CDNs), ordinary web pages often don't. For those, you can deploy your own relay (optional); it serves pages and code in the sandbox too:

```bash
# relay (relay/worker.js) on your Cloudflare account; set ALLOWED_ORIGINS in relay/wrangler.jsonc to the fetch page's origin (the app's, when they share a site)
cd relay && npx wrangler deploy
# app: tell the fetch page where the relay is
VITE_FETCH_RELAY_URL=https://nobackend-fetch-relay.<account>.workers.dev npm run build
# with the fetch page on its own origin, pass the same value to build:fetch and to the app build (Settings → Web shows it)
```

The relay only takes public https addresses, passes on none of your headers or cookies, keeps nothing, answers only to the allowed origins, follows no redirect itself (it tells the fetch page where one leads, and the fetch page asks you if it leaves the site), and asks Cloudflare to cap each IP at 30 requests a minute (the allowed origin is a header any script can fake, and the relay's address is readable in the app). Cloudflare applies this cap loosely: in a test it let every request through. Addresses you fetch through it are seen by it (your own Worker).

### Pages and code that reach sites refusing browsers

With a relay in the build (above), a GET to an https address that a page, node's fetch or curl in the sandbox makes (not Python, which cannot wait for the fetch page), which the site refuses (CORS), is fetched again through the fetch page, on a site the sandbox's network reaches (Settings → Running code). The fetch page asks first, or not again for a site or for every site you choose (kept apart from reading and saving), and the page or code gets what came back. Other requests (not GET, not https, or to a site the network does not reach) fail as they would. Whatever the page or code put in the address goes to the site and the relay.

### For developers: pages that use their files and the model

Settings → Running code → "Let pages use their files and the model" (off by default). While it is on, an HTML page in a folder that you show from the Files tab (not one a model tries) gets:

- `nbl.files.list()`, `nbl.files.read(path)`, `nbl.files.write(path, text)`: the files of its site (paths from the site's top; text only for writing).
- `nbl.models()`: the models of the providers in use, as `{ id, name, context_length?, pricing? }`, where `id` is `<provider>/<model>`.
- `nbl.chat.completions.create(params, { signal })`: OpenAI's Chat Completions, so code written for the `openai` package works with `client` swapped for `nbl` (no key). `model` is an id from `nbl.models()`, or left out for the model a new chat would use. Text messages, tools (the page runs them and sends their results back), `tool_choice`, `response_format` (JSON, through each provider's structured output where it has one), `temperature`, `max_tokens` and `stream` are supported; anything else, images included, is refused with a TypeError that names it. At most 20 calls a minute; the cost counts like any other.

With the setting on, the built-in skill `page-api` tells a model how to write such pages. Such a page can change its site's files, and its model calls cost money: turn it on only for pages you wrote or trust.

### A server on your own machine

Add **Local** and set its address (`http://localhost:11434/v1` at first; only `localhost` or `127.0.0.1`, any port); **Look for a server** asks the default ports of Ollama, LM Studio, llama.cpp and vLLM for their model list, without a key. The server must allow CORS from your site: start Ollama with `OLLAMA_ORIGINS=https://<your-site>`; in LM Studio, turn on Enable CORS in the server settings; start vLLM with `--allowed-origins '["https://<your-site>"]'`. Safari lets no https page reach a server on your machine: use Chrome, Edge or Firefox, which ask for permission. A key is optional; the vault sends it only to that address's chat and model-list paths on this machine. What Ollama (`/api/tags`, `/api/ps`), LM Studio (`/api/v1/models`, or `/api/v0/models` before 0.4) and llama.cpp's server (`/props`) say of their models beside those paths (which are for chat, take tools or images or think, their size, and the context length they are loaded with) is read without the key; where it cannot be read, the app uses the OpenAI-compatible list and offers every model tools. With a context under 8,000 tokens, or once the server has refused them, tools are off until you turn them on in the chat's options. Reply suggestions are off until you turn them on in the connection's settings.

### Adding providers at build time

`VITE_CUSTOM_PROVIDERS` takes a JSON array of OpenAI-compatible endpoints. They're added to the provider list, the vault's allowed hosts, and the CSP.

```bash
VITE_CUSTOM_PROVIDERS='[{"id":"ollama","label":"Ollama","baseUrl":"http://localhost:11434/v1","keyOptional":true}]' npm run build
```

| Field | Meaning |
|---|---|
| `id` | lowercase letters, digits, hyphens |
| `label` | the name shown (`id` when left out) |
| `baseUrl` | https; plain http is allowed for localhost only |
| `keyOptional` | usable without a key |
| `publicModels` | the model list can be fetched without a key |

An invalid value fails the build. The endpoint must allow CORS from your site; for Ollama, start it with `OLLAMA_ORIGINS=https://<your-site>`. Other providers cannot be added from the UI at runtime, because key destinations are fixed at build time.

## API key safety

Always use **spend-limited keys**: set a spending limit at the provider where it offers one (below). If a key ever leaks, the damage stops at the limit.

Store only **keys for normal use**, never admin, management or provisioning keys (such as OpenRouter provisioning keys or OpenAI admin keys). The vault attaches a key only to its provider's API, but a script that ever ran in the app could still use whatever that key is allowed to do there.

- **Venice**: create an **INFERENCE** key with a daily consumption limit and an expiry. `modelPrivacy: PRIVATE_ONLY` blocks models relayed to third parties.
- **OpenRouter**: set a credit limit on the key.
- **Anthropic**: set a workspace spend limit in the Console.
- **Gemini**: on the free tier, Google may use your prompts to improve its products. The paid tier doesn't.
- **DeepSeek**: prepaid, so your balance is the limit. Data is processed by a company in China.
- **Groq**: the free tier has rate and token limits; set a spend limit if you upgrade.
- **NanoGPT**: set a daily, weekly or monthly spending limit on the key.
- **DeepInfra**: set a monthly spending limit on the key.
- **Cerebras**: prepaid credits, so your balance is the limit.
- **Novita**: set a budget on the key.
- **Chutes**: a per-key spending limit could not be confirmed; top up small amounts.
- **Together**: prepaid with no per-key limit; top up small amounts.
- **Tavily** (tool-based web search): set a usage limit.

## Privacy

The app has no server of its own: your browser sends your requests straight to the provider. What each party can see:

- **The site you open the app from, and its host** (Cloudflare with the deploy above): what any static site sees. Its request logs may hold your IP address, your browser's user agent, and which of the app's files were requested (pages, scripts, and the update check at start and then every hour). Nothing you send to providers goes through it, and a conversation's address comes after `#`, which browsers do not send.
- **The relay and its host**, if the site has a relay for reading pages and fetching files: the addresses fetched through it.
- **Providers**, Tavily, Jina Reader and the sites a model reads: what is sent to them, your IP address, and the site's address (the `Origin` header). What they keep and how they use it is up to their own policies (see "API key safety").
- **models.dev**, a public list of models' prices, read when you press Refresh list in the model picker with Anthropic, OpenAI, Gemini, DeepSeek or Groq connected (their model lists give no prices): your IP address, your browser's user agent and the site's address. The request is the same for everyone and carries nothing of yours.
- **Sites that pages and code in the sandbox reach** (the library CDNs and the sites you allow by default; Settings → Running code): what the page or code sends them and your IP address, without asking.
- **People you give a downloaded image.** An image made in the app downloads with its prompt (quality tags included), negative prompt, steps and CFG scale (when changed from the model's default), seed, size, model and provider written into the file, as AUTOMATIC1111's web UI writes them (a PNG text chunk; EXIF in JPEG and WebP), so anyone with the file can read them. Turn this off in Settings → Images; the image stored in the app stays as it is.
- **No analytics and no cookies.** The app has no analytics or tracking, loads no third-party scripts or fonts, sets no cookies, and sends its requests without cookies. Its CSP lets it connect only to the site itself, the providers and models.dev; other sites are reached only by the fetch page, after it asks you, and by pages and code in the sandbox as Settings → Running code allows. The diagnostics in Settings → About are only copied, for you to paste where you choose.

Details: [docs/security.md](docs/security.md) §3.1, §3.5 and §4.

## Reporting a vulnerability

Report it privately with GitHub's private vulnerability reporting, not in a public issue. How, and what to include: [SECURITY.md](SECURITY.md).

## Disclaimer

The software is provided "as is", without warranty of any kind, under the MIT License ([LICENSE](LICENSE)). You are responsible for your API keys, the costs of your requests, and what you send to providers. This project is not affiliated with or endorsed by any of the providers or services it works with.

## License

MIT ([LICENSE](LICENSE)). A build also writes `licenses.md` with the licenses of the packages it bundles (CodeMirror, Dexie, pdf.js, DOMPurify, highlight.js, marked, Preact and others) and serves it next to the app, with the font's license (Inter, SIL OFL) as `licenses-fonts.txt`, Pyodide's (MPL-2.0, with the Python standard library's PSF license) as `licenses-pyodide.txt`, and those of the Python packages it ships for `python3` (MIT, BSD and PSF) as `licenses-python-packages.txt`. Those packages are wheels from PyPI that a build takes once (kept in `tmp/python-packages/`, so the first build needs the network) and checks against the versions and sha256 pinned in `src/lib/sandbox/python-packages.ts`. The Danbooru tag list is built from DraconicDragon/dbr-e621-lists-archive (Unlicense).
