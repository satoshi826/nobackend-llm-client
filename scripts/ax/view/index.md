# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1271 | 106 | 208 | 1585 |
| [working-folder](working-folder.md) | 2220 | 106 | 195 | 2521 |
| [skill-loaded](skill-loaded.md) | 1778 | 106 | 365 | 2249 |
| [attachment](attachment.md) | 2220 | 106 | 272 | 2598 |
| [images](images.md) | 2595 | 106 | 215 | 2916 |
| [images-text-only](images-text-only.md) | 2493 | 106 | 215 | 2814 |
| [made-image](made-image.md) | 1887 | 106 | 448 | 2441 |
| [changed-outside](changed-outside.md) | 2220 | 106 | 409 | 2735 |
| [garden-site](garden-site.md) | 2220 | 106 | 224 | 2550 |
| [long-session](long-session.md) | 2220 | 106 | 3095 | 5421 |
| [weekly-notes](weekly-notes.md) | 2220 | 106 | 221 | 2547 |
| [small-model](small-model.md) | 2220 | 106 | 170 | 2496 |
| [all-tools](all-tools.md) | 2520 | 106 | 195 | 2821 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
