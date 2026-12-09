# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1274 | 159 | 208 | 1641 |
| [working-folder](working-folder.md) | 2179 | 159 | 195 | 2533 |
| [network-off](network-off.md) | 2122 | 159 | 195 | 2476 |
| [skill-loaded](skill-loaded.md) | 1782 | 159 | 365 | 2306 |
| [attachment](attachment.md) | 2179 | 159 | 272 | 2610 |
| [images](images.md) | 2554 | 159 | 215 | 2928 |
| [images-text-only](images-text-only.md) | 2452 | 159 | 215 | 2826 |
| [made-image](made-image.md) | 1890 | 159 | 448 | 2497 |
| [changed-outside](changed-outside.md) | 2179 | 159 | 409 | 2747 |
| [garden-site](garden-site.md) | 2179 | 159 | 224 | 2562 |
| [long-session](long-session.md) | 2179 | 159 | 3095 | 5433 |
| [weekly-notes](weekly-notes.md) | 2179 | 159 | 221 | 2559 |
| [small-model](small-model.md) | 2179 | 159 | 170 | 2508 |
| [page-api](page-api.md) | 1302 | 159 | 257 | 1718 |
| [all-tools](all-tools.md) | 2653 | 159 | 195 | 3007 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
