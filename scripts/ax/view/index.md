# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1270 | 159 | 208 | 1637 |
| [working-folder](working-folder.md) | 2176 | 159 | 195 | 2530 |
| [network-off](network-off.md) | 2119 | 159 | 195 | 2473 |
| [skill-loaded](skill-loaded.md) | 1778 | 159 | 365 | 2302 |
| [attachment](attachment.md) | 2176 | 159 | 272 | 2607 |
| [images](images.md) | 2551 | 159 | 215 | 2925 |
| [images-text-only](images-text-only.md) | 2449 | 159 | 215 | 2823 |
| [made-image](made-image.md) | 1886 | 159 | 448 | 2493 |
| [changed-outside](changed-outside.md) | 2176 | 159 | 409 | 2744 |
| [garden-site](garden-site.md) | 2176 | 159 | 224 | 2559 |
| [long-session](long-session.md) | 2176 | 159 | 3095 | 5430 |
| [weekly-notes](weekly-notes.md) | 2176 | 159 | 221 | 2556 |
| [small-model](small-model.md) | 2176 | 159 | 170 | 2505 |
| [page-api](page-api.md) | 1298 | 159 | 257 | 1714 |
| [all-tools](all-tools.md) | 2476 | 159 | 195 | 2830 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
