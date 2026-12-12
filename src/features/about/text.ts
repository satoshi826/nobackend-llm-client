// What the about_app tool tells a model about the app, so the owner can ask it how the app works or for ideas to
// improve it. Facts only, from docs/principles.md and docs/security.md. When how any of these works changes, change
// this text in the same commit.

export const ABOUT_APP_TEXT = `# This app: nobackend-llm-client

You run in nobackend-llm-client, an LLM chat client that runs entirely in the user's browser. Facts of how it works:

## How it runs
- A single-page app of static files, with no backend: no server, account or analytics. The browser calls each provider's API directly with the user's key.
- All data (conversations, files, settings, usage log) is in this browser's IndexedDB, encrypted at rest when the user sets a passphrase. Nothing syncs between devices; backups are files the user exports.
- API keys are kept by a separate key vault page. Neither the app nor you see a key: the vault attaches it only for that provider's fixed hosts and the API paths the app uses. In the strict setup the vault and the fetch page each have an origin of their own.

## What your tools reach
- File tools: only this chat's working folder (/user/<folder>/), its other files (/attachments/), skills (/skills/<name>/). Deletes ask until allowed; skill edits always ask.
- Pages and scripts you write run in a sandbox iframe with no origin, away from the app's data and keys; they reach any https address, only sites the user allows, or nothing (Settings → Running code). A page loads its site's files (the nearest folder above it with an index.html) by relative path; its localStorage is kept in localStorage.json at the top of the site. Code run in bash stops after 60 seconds.
- The app fetches the web only through a separate fetch page, after the user confirms the address, unless the user chose not to be asked for that site or for every site. A page you read is answered by a separate model call with no tools.
- Settings → Web can turn off your use of the web: search, fetches, curl and your code's network.
- The user sets each tool to ask, allow or don't use.
- Images are shown to models that accept them; a PDF goes as a document, page images or text, as the model allows.

## What it cannot do
- Server-side work: nothing runs while the tab is closed.
- External programs, npm or pip: bash has its own commands, python3 (Pyodide) and node (no npm packages).`;
