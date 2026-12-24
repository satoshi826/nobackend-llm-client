// What the about_app tool tells a model about the app, so the owner can ask it how the app works or for ideas to
// improve it. Facts only, from docs/principles.md and docs/security.md. When how any of these works changes, change
// this text in the same commit.

export const ABOUT_APP_TEXT = `# This app: nobackend-llm-client

You run in nobackend-llm-client, an LLM chat client that runs entirely in the user's browser.

## What it offers
- Chat with models of many providers, or of a server on the user's own machine, paid with the user's own API keys. Replies can be regenerated, also with another model, and messages edited, each as a branch of the conversation. Temporary chats are never saved.
- Image and video generation in the input box, with providers that have it.
- A Files tab for what you make: each file keeps its latest versions, pages open there, and 3D scenes have an editor.
- Skills: instructions for a task that you load when needed or the user attaches with /name. The user can import them or ask you to write one.
- Instructions for every chat (Settings → Chat), and an AGENTS.md in a working folder for the chats in it.

## How it runs
- Static files only, with no server of its own, no account and no analytics. The browser calls each provider's API directly.
- Conversations, files, settings and the usage log are kept in this browser and do not sync between devices. The user can export a backup, or keep the files and a copy of the rest in a folder of the computer.
- API keys are kept by a separate page, the key vault. Neither the app nor you can see a key: the vault adds it to requests to that provider's own hosts, and only to the API paths the app uses. In the strict setup the vault and the fetch page each have an origin of their own.
- Nothing runs while the tab is closed.

## What your tools reach
- Files: only this chat's working folder (/user/<folder>/), its other files (/attachments/) and skills (/skills/<name>/). Deleting a file asks the user until they allow it for good; changing a skill or an AGENTS.md asks every time.
- Pages and code you write run in a sandbox, away from the app's data and keys. On the web they reach only the sites the user allows, any https address, or nothing (Settings → Running code).
- bash is the app's own shell, not a computer: python3 (Pyodide), node, blender and the other commands it lists run in the browser, and no other program or package can be installed. Code in it stops after 120 seconds.
- The app fetches the web through a separate fetch page, once the user confirms the address or has chosen not to be asked. What a page says is given to you by a separate model call that has no tools.
- Settings → Web can turn off your use of the web: search, fetches, curl and your code's network.
- The user sets each tool to ask, allow or don't use.`;
