# User guide

**English** | [日本語](guide.ja.md) | [简体中文](guide.zh-CN.md)

The [README](../README.md) covers getting started and what the app can do. This page covers what needs some setup or care.

- [API keys per provider](#api-keys-per-provider)
- [A server on your own device](#a-server-on-your-own-device)
- [Pages and files from the web](#pages-and-files-from-the-web)
- [In the terminal (nbl)](#in-the-terminal-nbl)
- [For developers: pages that use files and the model](#for-developers-pages-that-use-files-and-the-model)

## API keys per provider

You create a key on the provider's site. Where the provider offers a spending limit, set it before you save the key in the app.

| Provider | Spending limit | Notes |
|---|---|---|
| Venice | A daily limit on the key | Choose the INFERENCE type and set an expiry too. `modelPrivacy: PRIVATE_ONLY` blocks models relayed to outside companies |
| OpenRouter | A credit limit on the key | Don't save a provisioning key |
| Anthropic | A workspace limit in the Console | |
| OpenAI | Check on OpenAI's site | Don't save an admin key |
| Gemini | Check on Google's site | On the free tier, Google may use what you send to improve its services. On the paid tier it doesn't |
| DeepSeek | Prepaid: your balance is the limit | What you send is processed on servers of a company in China |
| Groq | Set a limit if you move to a paid plan | The free tier limits requests and tokens |
| NanoGPT | A daily, weekly or monthly limit on the key | |
| DeepInfra | A monthly limit on the key | |
| Cerebras | Prepaid: your balance is the limit | |
| Novita | A budget on the key | |
| Chutes | No per-key limit confirmed | Top up small amounts |
| Together | Prepaid, with no per-key limit | Top up small amounts |
| Tavily (web search) | A usage limit | |

## A server on your own device

You can use any server with an OpenAI-compatible API, such as Ollama, LM Studio, llama.cpp or vLLM.

This works in Chrome, Edge and Firefox on Mac, Windows and Linux. Safari blocks connections from an https page to a server on your device, and no browser on an iPhone or iPad can connect to one.

### Set up the server

The server must allow connections from the app's site (CORS). Replace `https://<your-site>` with the address you open the app at. If you run the app with `npm run dev`, that is `http://localhost:5173`.

- **Ollama**: start it with the environment variable `OLLAMA_ORIGINS=https://<your-site>`.
- **LM Studio**: turn on Enable CORS in the server settings.
- **vLLM**: start it with `--allowed-origins '["https://<your-site>"]'`.
- **llama.cpp**: nothing to set, unless you start it with a limit on who may connect.

### Connect the app

1. In Settings → Connections and keys, press **Add provider** and choose **Local**.
2. Enter the server's address. **Look for a server** checks the default ports of the four servers above.
3. Press **Connect**. If the browser asks, allow the connection.

The address can only be `localhost` or `127.0.0.1`, on any port. If the server needs a key, save it in Connections and keys once you are connected.

### What is off at first

- **Tools** are off for models with a context length under 8,000 tokens, and for models whose server has refused tools. You can turn them on for a chat in **Tools & output**.
- **Reply suggestions** are off because they run the model once more after every answer. You can turn them on in the Local settings in Connections and keys.

Models that Ollama marks as **Cloud** run on Ollama's servers, so your conversation leaves your device.

## Pages and files from the web

When a model wants to read a page or save a file, the **fetch page** shows you the address and asks first. The fetch page is a separate page, apart from the app itself, that does nothing but fetch from the web.

When it asks, you can choose not to be asked again for that site, or for any site. **For those sites, whatever the model puts in an address is sent without asking, even text from your conversation.** Reading pages, saving files and fetches made by code are remembered separately. To take a choice back, open Settings → Web → Fetch page settings.

To keep models off the web, turn off **Let models use the web** in Settings → Web. This stops search, fetching, and connections from code that models run. What pages you open and code you run yourself can connect to is set under Network in Settings → Running code.

### Reading a page

Models can read HTML, text and PDF pages. A separate model call takes out only what is needed and passes that to the model in your conversation, so instructions hidden in a page have less effect. This call costs money too. You can choose its model under **Model that reads pages** in Settings → Web.

Pages that can't be fetched directly, or that hold almost no text, are read through Jina Reader, an outside service. The page's address is sent to it. It works without a key for up to 20 requests a minute per IP address. To raise the limit, save a Jina Reader API key in Fetch page settings. That key is not included in backups.

### Saving a file

Files of any type up to 20 MB are saved unchanged in Files. Models can read text, CSV, HTML, code and PDFs. To have a model work on a page's HTML, ask it to save the page as a file.

### Sites that can't be fetched

Files can't be saved from sites that don't allow fetching from a browser. That includes most ordinary web pages. Most sites that distribute files and images do allow it.

If you host the app yourself, you can add a [relay server](self-hosting.md#relay-server) to fetch from these sites. When a site refuses a request from a model's code or from a page you open, the relay fetches that too, after asking you. This covers GET requests to https addresses, but not Python code.

## In the terminal (nbl)

`nbl` is a command that lets a model read and write the files of the folder you run it in. It works on macOS and Linux.

It needs Google Chrome, Chromium, Microsoft Edge or Brave. To use a browser installed somewhere else, set the environment variable `NBL_CLI_BROWSER` to its path.

Follow [Getting started](../README.md#getting-started) in the README up to `npm install`, then run these in this repository's folder:

```bash
npm run build:cli          # once, and again after each update
alias nbl="$PWD/cli/main.ts"
nbl keys                   # opens a window to set API keys
```

The `alias` lasts only in the terminal you ran it in. To keep it, replace `$PWD` with the path of this repository and add the line to your shell's settings file, such as `~/.zshrc`.

Then go to the folder you want to work in:

```bash
cd ~/my-project
nbl "What does this project do?"
nbl -c                     # continues this folder's last conversation
git diff | nbl "Review this change"   # piped input is added after the message
nbl allowed                # lists what is always allowed in this folder, and takes it back
nbl --help                 # shows the other options
```

- **Changing files**: `nbl` shows each change and asks before making it. For code a model wrote, it shows you the code and asks before running it. **Which files that code changes is known only after it has run.** If you always allow running code, that code can change files without asking.
- **Deleting files**: deleted files are moved to the trash of `nbl`, and it shows you where.
- **What models can't see**: links, folders whose names start with `.`, `node_modules`, and files that often hold passwords or keys, such as `.env`.
- **What is kept**: conversations, settings and what you always allow are kept per folder. API keys and conversations are separate from those of the app in your browser.

## For developers: pages that use files and the model

Turn on **Let pages use their files and the model** in Settings → Running code, and HTML pages in a folder can use `window.nbl`.

**While it is on, a page can change its site's files, and its model calls cost money.** Turn it on only for pages you wrote or trust.

| API | What it does |
|---|---|
| `nbl.files.list()` | Lists the site's files |
| `nbl.files.read(path)` | Reads a file |
| `nbl.files.write(path, text)` | Writes a text file |
| `nbl.models()` | Lists the models you can use, as `{ id, name, context_length?, pricing? }`, where `id` is `<provider>/<model>` |
| `nbl.chat.completions.create(params, { signal })` | Calls a model, in the shape of OpenAI's Chat Completions |

- Paths start from the site's top folder.
- Code written for the `openai` package works once you replace `client` with `nbl`. No key is needed.
- If you leave out `model`, the model of a new chat is used.
- Text messages, `tools`, `tool_choice`, `response_format` (JSON), `temperature`, `max_tokens` and `stream` are supported. Anything else, images included, throws a `TypeError`.
- The page runs the tools and sends their results in its next call.
- A page can make 20 calls a minute.
- A page that a model opens to try it can't call models.

While the setting is on, the built-in skill `page-api` tells models how to write such pages.
