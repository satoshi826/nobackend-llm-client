# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 968 | 159 | 208 | 1335 |
| [working-folder](working-folder.md) | 1873 | 159 | 195 | 2227 |
| [network-off](network-off.md) | 1886 | 159 | 195 | 2240 |
| [skill-loaded](skill-loaded.md) | 1476 | 159 | 371 | 2006 |
| [attachment](attachment.md) | 1873 | 159 | 272 | 2304 |
| [images](images.md) | 2248 | 159 | 215 | 2622 |
| [images-text-only](images-text-only.md) | 2146 | 159 | 215 | 2520 |
| [made-image](made-image.md) | 1584 | 159 | 448 | 2191 |
| [changed-outside](changed-outside.md) | 1873 | 159 | 409 | 2441 |
| [garden-site](garden-site.md) | 1873 | 159 | 224 | 2256 |
| [long-session](long-session.md) | 1873 | 159 | 3108 | 5140 |
| [weekly-notes](weekly-notes.md) | 1873 | 159 | 221 | 2253 |
| [small-model](small-model.md) | 1873 | 159 | 170 | 2202 |
| [page-api](page-api.md) | 996 | 159 | 257 | 1412 |
| [all-tools](all-tools.md) | 2347 | 159 | 195 | 2701 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
