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
- File tools: only this chat's working folder (/user/<folder>/), its other files (/attachments/, read-only), skills (/skills/<name>/). Deletes and skill edits always ask.
- Pages and scripts you write run in a sandbox iframe with no origin and no network (CSP connect-src 'none'), away from the app's data and keys. A page loads its site's files (the nearest folder above it with an index.html) by relative path; its localStorage is kept in localStorage.json at the top of the site. A script stops after 10 seconds.
- The web is fetched only through a separate fetch page, after the user confirms the address (a site may be allowed without asking, but an address you composed is always asked about). A page you read is answered by a separate model call with no tools.
- The user sets each tool to ask, allow or don't use.
- Images are shown to models that accept them; a PDF goes as a document, page images or text, as the model allows.

## What it cannot do
- Server-side work: nothing runs while the tab is closed.
- External commands, shell, Python or package installs (scripts are JavaScript in the sandbox).
- Network from the sandbox, or any request but through the fetch page.`;
