# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1076 | 159 | 208 | 1443 |
| [working-folder](working-folder.md) | 2087 | 159 | 195 | 2441 |
| [network-off](network-off.md) | 2008 | 159 | 195 | 2362 |
| [skill-loaded](skill-loaded.md) | 1583 | 159 | 371 | 2113 |
| [attachment](attachment.md) | 2087 | 159 | 272 | 2518 |
| [images](images.md) | 2462 | 159 | 215 | 2836 |
| [images-text-only](images-text-only.md) | 2360 | 159 | 215 | 2734 |
| [made-image](made-image.md) | 1692 | 159 | 448 | 2299 |
| [changed-outside](changed-outside.md) | 2087 | 159 | 409 | 2655 |
| [garden-site](garden-site.md) | 2087 | 159 | 253 | 2499 |
| [long-session](long-session.md) | 2087 | 159 | 3108 | 5354 |
| [weekly-notes](weekly-notes.md) | 2087 | 159 | 221 | 2467 |
| [small-model](small-model.md) | 2087 | 159 | 170 | 2416 |
| [page-api](page-api.md) | 1104 | 159 | 257 | 1520 |
| [page-api-site](page-api-site.md) | 2238 | 159 | 217 | 2614 |
| [all-tools](all-tools.md) | 2561 | 159 | 195 | 2915 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
