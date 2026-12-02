# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1283 | 106 | 208 | 1597 |
| [working-folder](working-folder.md) | 2335 | 106 | 195 | 2636 |
| [skill-loaded](skill-loaded.md) | 1904 | 106 | 365 | 2375 |
| [attachment](attachment.md) | 2335 | 106 | 272 | 2713 |
| [images](images.md) | 2710 | 106 | 215 | 3031 |
| [images-text-only](images-text-only.md) | 2608 | 106 | 215 | 2929 |
| [made-image](made-image.md) | 1899 | 106 | 448 | 2453 |
| [changed-outside](changed-outside.md) | 2335 | 106 | 409 | 2850 |
| [garden-site](garden-site.md) | 2335 | 106 | 224 | 2665 |
| [long-session](long-session.md) | 2335 | 106 | 3095 | 5536 |
| [weekly-notes](weekly-notes.md) | 2335 | 106 | 221 | 2662 |
| [small-model](small-model.md) | 2335 | 106 | 170 | 2611 |
| [all-tools](all-tools.md) | 2635 | 106 | 195 | 2936 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
