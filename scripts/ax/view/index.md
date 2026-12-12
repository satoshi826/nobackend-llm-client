# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 968 | 159 | 208 | 1335 |
| [working-folder](working-folder.md) | 1919 | 159 | 195 | 2273 |
| [network-off](network-off.md) | 1932 | 159 | 195 | 2286 |
| [skill-loaded](skill-loaded.md) | 1476 | 159 | 371 | 2006 |
| [attachment](attachment.md) | 1919 | 159 | 272 | 2350 |
| [images](images.md) | 2294 | 159 | 215 | 2668 |
| [images-text-only](images-text-only.md) | 2192 | 159 | 215 | 2566 |
| [made-image](made-image.md) | 1584 | 159 | 448 | 2191 |
| [changed-outside](changed-outside.md) | 1919 | 159 | 409 | 2487 |
| [garden-site](garden-site.md) | 1919 | 159 | 231 | 2309 |
| [long-session](long-session.md) | 1919 | 159 | 3108 | 5186 |
| [weekly-notes](weekly-notes.md) | 1919 | 159 | 221 | 2299 |
| [small-model](small-model.md) | 1919 | 159 | 170 | 2248 |
| [page-api](page-api.md) | 996 | 159 | 257 | 1412 |
| [page-api-site](page-api-site.md) | 2070 | 159 | 217 | 2446 |
| [all-tools](all-tools.md) | 2393 | 159 | 195 | 2747 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
