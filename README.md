# nobackend-llm-client

**English** | [日本語](README.ja.md) | [简体中文](README.zh-CN.md)

> An LLM chat app with no backend. Bring your own API key and run it in your browser.

This app is for people who want to use less-censored or open-weight models without leaving their conversations in a SaaS product. You don't need to run a server or set up an LLM on your own device.

- **No backend**: the app is static files only. Your browser sends messages straight to the LLM provider, such as Venice, OpenRouter or Anthropic. You pay the provider for what you use; subscriptions such as ChatGPT Plus don't work here.
- **Your conversations stay with you**: conversations, files, settings and API keys are stored in your browser. In Chrome and Edge, you can keep your files in a folder you choose, with a copy of your conversations beside them. Whether a provider stores what you send is up to the provider.
- **Models' code runs in isolation**: code and pages that a model writes run in an isolated area of the browser (a sandbox). They can't read your API keys or conversations.

The app is available in English, Japanese and Simplified Chinese. It is tested automatically in Chromium (the engine of Chrome and Edge) and WebKit (the engine of Safari), but not in Firefox.

## Getting started

You need [Node.js](https://nodejs.org/) 22 and an account with an LLM provider.

```bash
git clone https://github.com/satoshi826/nobackend-llm-client
cd nobackend-llm-client
npm install
npm run dev
```

1. Open `http://localhost:5173` in your browser.
2. Choose a provider.
3. On the provider's site, create an API key, and set a [spending limit](docs/guide.md#api-keys-per-provider).
4. Paste the key and save it. The chat screen opens.

Keep `npm run dev` running while you use the app.

There are 13 providers, and you can add more of them later.

| To use | Providers |
|---|---|
| Models from many companies with one key | OpenRouter, NanoGPT, Venice |
| One company's models | Anthropic (Claude), OpenAI (GPT), Google Gemini, DeepSeek |
| Open-weight models | Groq, Cerebras, DeepInfra, Novita, Chutes, Together |

To use the app on your phone too, [host it on your own site](docs/self-hosting.md), for example on Cloudflare. You can also [connect to Ollama or LM Studio](docs/guide.md#a-server-on-your-own-device) running on your own device.

## What it can do

- **Chat**: regenerate answers, edit messages, or regenerate with another model. Earlier answers are kept. Temporary chats are not saved in your browser.
- **Compare models**: browse models side by side, with their prices and context lengths (how much text a model can handle at once). `private` marks models whose provider states that it doesn't store prompts (the text you send).
- **Files**: models write documents, tables and web pages, and save them in a folder for each conversation. You can go back to an earlier version. You can also attach images, PDFs, CSV files and more.
- **Run code**: models use JavaScript and Python to calculate and process data. The app shows you the code and asks before running it. The first time you use Python, about 13 MB is downloaded to your browser.
- **3D**: make 3D models and scenes by chatting, edit them on screen, and export them as images or videos. Images can be path traced, which works out how light reflects and refracts. Python scripts for Blender run in the browser, and you can open and save `.blend` files (Blender 5.0 and later).
- **Make images and videos**: from text or from an image. Venice, OpenRouter and Gemini make both; OpenAI, NanoGPT and DeepInfra make images only.
- **Web**: models search, read pages and save files. The app shows you the address and asks before fetching a page.
- **Skills**: add instructions for a task (`SKILL.md`), and models read them when they need to.
- **Tasks**: keep chatting while long work, such as making a video, goes on.
- **Usage**: see cost and tokens by model and by conversation.
- **Install it as an app**: on your own site, the app starts offline once you have opened it, and you can read your conversations.
- **Terminal**: with the [`nbl` command](docs/guide.md#in-the-terminal-nbl), a model reads and writes the files in a folder. It works on macOS and Linux.

## Where your data is kept

| Data | Where |
|---|---|
| Conversations, settings, skills, usage | In your browser |
| Files | In your browser. In Chrome and Edge, you can switch to a folder you choose, which also gets a copy of your conversations, settings, skills and usage |
| API keys | In your browser, in a key vault kept apart from the app itself. They are not in the folder's copy or in backups |

Data is separate for each site (such as `localhost:5173` and your own site) and for each browser. It doesn't sync with your other devices.

**Your browser may delete stored data, for example when space runs low.** In Settings → Privacy and data, you can make that less likely and export a backup. Backups don't include API keys, earlier versions of files, recently deleted items or usage.

Safari on iPhone and iPad deletes a site's data after 7 days without a visit. It is kept when you open the app from the Home Screen (Share → Add to Home Screen).

## What is sent, and to whom

- **Providers**: your conversation, attachments and API key. How long they keep it and how they use it is up to their policies. For models marked "Relayed" in the model list, the provider passes your conversation on to another company.
- **Search services, and the sites of pages that models read**: search queries and addresses. Pages that can't be fetched directly are read through Jina Reader, an outside service.
- **Sites that models' code connects to**: whatever the code sends. By default, the app asks before code connects to anything other than sites that distribute libraries.
- **The site that hosts the app**: your IP address and the type of your browser. It never receives your conversations.

There are no analytics and no cookies. When you download an image made in the app, the file contains its prompt. You can turn this off in Settings → Images.

What is protected, and what is not, is described in [Security](docs/security.md).

## Using API keys safely

- **Use a key with a spending limit.** If the key leaks, you can't lose more than the limit.
- Don't save keys that create or manage other keys, such as OpenRouter provisioning keys or OpenAI admin keys.
- On Gemini's free tier, Google may use what you send to improve its services.
- What you send to DeepSeek is processed on servers of a company in China.

How to set a limit is described [for each provider](docs/guide.md#api-keys-per-provider).

## Documentation

| To | Read |
|---|---|
| Use the terminal, a local LLM, web fetching, or models from your own pages | [User guide](docs/guide.md) |
| Host the app on your own site, or check a site's files against the source | [Self-hosting](docs/self-hosting.md) |
| Learn what is protected and what is not | [Security](docs/security.md) |
| Contribute | [Development](docs/development.md), [Principles](docs/principles.md) |

## Reporting a vulnerability

Don't open a public issue. Use GitHub's private vulnerability reporting instead. The steps are in [SECURITY.md](SECURITY.md).

## License and disclaimer

[MIT License](LICENSE). The licenses of the bundled software are in the files whose names start with `licenses`, which a build writes to `dist/`.

The `bpy` that runs Blender scripts here is written for this project and holds none of Blender's GPL-licensed source code. It is made by running the same scripts in Blender 5.3 and comparing the results. Subagents that take no part in writing the code compared it with Blender's source and confirmed that no code is left that is alike without need. [How it is made](docs/bpy.md#how-it-is-made) has the details. This project is not affiliated with the Blender Foundation. Thanks to everyone who makes [Blender](https://www.blender.org/).

This software is provided as is, without warranty. You are responsible for API costs and for what you send to providers. This project is not affiliated with any of the providers it supports.
