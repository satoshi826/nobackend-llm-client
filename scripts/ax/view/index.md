# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1283 | 106 | 208 | 1597 |
| [working-folder](working-folder.md) | 2233 | 106 | 195 | 2534 |
| [skill-loaded](skill-loaded.md) | 1791 | 106 | 365 | 2262 |
| [attachment](attachment.md) | 2233 | 106 | 272 | 2611 |
| [images](images.md) | 2608 | 106 | 215 | 2929 |
| [images-text-only](images-text-only.md) | 2506 | 106 | 215 | 2827 |
| [made-image](made-image.md) | 1899 | 106 | 448 | 2453 |
| [changed-outside](changed-outside.md) | 2233 | 106 | 409 | 2748 |
| [garden-site](garden-site.md) | 2233 | 106 | 224 | 2563 |
| [long-session](long-session.md) | 2233 | 106 | 3095 | 5434 |
| [weekly-notes](weekly-notes.md) | 2233 | 106 | 221 | 2560 |
| [small-model](small-model.md) | 2233 | 106 | 170 | 2509 |
| [all-tools](all-tools.md) | 2533 | 106 | 195 | 2834 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
