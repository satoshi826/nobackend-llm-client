# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1387 | 159 | 303 | 1849 |
| [working-folder](working-folder.md) | 2556 | 159 | 258 | 2973 |
| [network-off](network-off.md) | 2556 | 159 | 258 | 2973 |
| [web-off](web-off.md) | 2191 | 159 | 258 | 2608 |
| [python-off](python-off.md) | 2556 | 159 | 258 | 2973 |
| [skill-loaded](skill-loaded.md) | 1387 | 159 | 467 | 2013 |
| [tasks-ended](tasks-ended.md) | 2556 | 159 | 505 | 3220 |
| [attachment](attachment.md) | 2556 | 159 | 334 | 3049 |
| [images](images.md) | 2915 | 159 | 329 | 3403 |
| [images-text-only](images-text-only.md) | 2915 | 159 | 322 | 3396 |
| [made-image](made-image.md) | 1746 | 159 | 596 | 2501 |
| [changed-outside](changed-outside.md) | 2556 | 159 | 471 | 3186 |
| [garden-site](garden-site.md) | 2556 | 159 | 315 | 3030 |
| [long-session](long-session.md) | 2556 | 159 | 3232 | 5947 |
| [weekly-notes](weekly-notes.md) | 2556 | 159 | 284 | 2999 |
| [small-model](small-model.md) | 2556 | 159 | 232 | 2947 |
| [page-api](page-api.md) | 1387 | 159 | 352 | 1898 |
| [page-api-site](page-api-site.md) | 2915 | 159 | 280 | 3354 |
| [photo-album](photo-album.md) | 2556 | 159 | 233 | 2948 |
| [mug-shot](mug-shot.md) | 2556 | 159 | 341 | 3056 |
| [all-tools](all-tools.md) | 3030 | 159 | 258 | 3447 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
