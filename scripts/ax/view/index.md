# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 968 | 159 | 208 | 1335 |
| [working-folder](working-folder.md) | 1968 | 159 | 195 | 2322 |
| [network-off](network-off.md) | 1981 | 159 | 195 | 2335 |
| [skill-loaded](skill-loaded.md) | 1476 | 159 | 371 | 2006 |
| [attachment](attachment.md) | 1968 | 159 | 272 | 2399 |
| [images](images.md) | 2343 | 159 | 215 | 2717 |
| [images-text-only](images-text-only.md) | 2241 | 159 | 215 | 2615 |
| [made-image](made-image.md) | 1584 | 159 | 448 | 2191 |
| [changed-outside](changed-outside.md) | 1968 | 159 | 409 | 2536 |
| [garden-site](garden-site.md) | 1968 | 159 | 238 | 2365 |
| [long-session](long-session.md) | 1968 | 159 | 3108 | 5235 |
| [weekly-notes](weekly-notes.md) | 1968 | 159 | 221 | 2348 |
| [small-model](small-model.md) | 1968 | 159 | 170 | 2297 |
| [page-api](page-api.md) | 996 | 159 | 257 | 1412 |
| [page-api-site](page-api-site.md) | 2120 | 159 | 217 | 2496 |
| [all-tools](all-tools.md) | 2442 | 159 | 195 | 2796 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
