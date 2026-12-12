# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1087 | 159 | 208 | 1454 |
| [working-folder](working-folder.md) | 2124 | 159 | 195 | 2478 |
| [network-off](network-off.md) | 2045 | 159 | 195 | 2399 |
| [python-off](python-off.md) | 2067 | 159 | 195 | 2421 |
| [skill-loaded](skill-loaded.md) | 1594 | 159 | 371 | 2124 |
| [attachment](attachment.md) | 2124 | 159 | 272 | 2555 |
| [images](images.md) | 2499 | 159 | 215 | 2873 |
| [images-text-only](images-text-only.md) | 2397 | 159 | 215 | 2771 |
| [made-image](made-image.md) | 1703 | 159 | 448 | 2310 |
| [changed-outside](changed-outside.md) | 2124 | 159 | 409 | 2692 |
| [garden-site](garden-site.md) | 2124 | 159 | 253 | 2536 |
| [long-session](long-session.md) | 2124 | 159 | 3108 | 5391 |
| [weekly-notes](weekly-notes.md) | 2124 | 159 | 221 | 2504 |
| [small-model](small-model.md) | 2123 | 159 | 170 | 2452 |
| [page-api](page-api.md) | 1115 | 159 | 257 | 1531 |
| [page-api-site](page-api-site.md) | 2275 | 159 | 217 | 2651 |
| [all-tools](all-tools.md) | 2598 | 159 | 195 | 2952 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
