# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1087 | 159 | 208 | 1454 |
| [working-folder](working-folder.md) | 2125 | 159 | 195 | 2479 |
| [network-off](network-off.md) | 2046 | 159 | 195 | 2400 |
| [python-off](python-off.md) | 2067 | 159 | 195 | 2421 |
| [skill-loaded](skill-loaded.md) | 1594 | 159 | 371 | 2124 |
| [attachment](attachment.md) | 2125 | 159 | 272 | 2556 |
| [images](images.md) | 2500 | 159 | 215 | 2874 |
| [images-text-only](images-text-only.md) | 2398 | 159 | 215 | 2772 |
| [made-image](made-image.md) | 1703 | 159 | 448 | 2310 |
| [changed-outside](changed-outside.md) | 2125 | 159 | 409 | 2693 |
| [garden-site](garden-site.md) | 2125 | 159 | 253 | 2537 |
| [long-session](long-session.md) | 2125 | 159 | 3108 | 5392 |
| [weekly-notes](weekly-notes.md) | 2125 | 159 | 221 | 2505 |
| [small-model](small-model.md) | 2124 | 159 | 170 | 2453 |
| [page-api](page-api.md) | 1115 | 159 | 257 | 1531 |
| [page-api-site](page-api-site.md) | 2276 | 159 | 217 | 2652 |
| [all-tools](all-tools.md) | 2599 | 159 | 195 | 2953 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
