# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1076 | 159 | 208 | 1443 |
| [working-folder](working-folder.md) | 2113 | 159 | 195 | 2467 |
| [network-off](network-off.md) | 2034 | 159 | 195 | 2388 |
| [skill-loaded](skill-loaded.md) | 1583 | 159 | 371 | 2113 |
| [attachment](attachment.md) | 2113 | 159 | 272 | 2544 |
| [images](images.md) | 2488 | 159 | 215 | 2862 |
| [images-text-only](images-text-only.md) | 2386 | 159 | 215 | 2760 |
| [made-image](made-image.md) | 1692 | 159 | 448 | 2299 |
| [changed-outside](changed-outside.md) | 2113 | 159 | 409 | 2681 |
| [garden-site](garden-site.md) | 2113 | 159 | 253 | 2525 |
| [long-session](long-session.md) | 2113 | 159 | 3108 | 5380 |
| [weekly-notes](weekly-notes.md) | 2113 | 159 | 221 | 2493 |
| [small-model](small-model.md) | 2112 | 159 | 170 | 2441 |
| [page-api](page-api.md) | 1104 | 159 | 257 | 1520 |
| [page-api-site](page-api-site.md) | 2264 | 159 | 217 | 2640 |
| [all-tools](all-tools.md) | 2587 | 159 | 195 | 2941 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
