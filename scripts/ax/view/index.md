# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1310 | 159 | 303 | 1772 |
| [working-folder](working-folder.md) | 2479 | 159 | 257 | 2895 |
| [network-off](network-off.md) | 2479 | 159 | 257 | 2895 |
| [web-off](web-off.md) | 2114 | 159 | 257 | 2530 |
| [python-off](python-off.md) | 2479 | 159 | 257 | 2895 |
| [skill-loaded](skill-loaded.md) | 1310 | 159 | 466 | 1935 |
| [attachment](attachment.md) | 2479 | 159 | 334 | 2972 |
| [images](images.md) | 2838 | 159 | 329 | 3326 |
| [images-text-only](images-text-only.md) | 2838 | 159 | 322 | 3319 |
| [made-image](made-image.md) | 1669 | 159 | 595 | 2423 |
| [changed-outside](changed-outside.md) | 2479 | 159 | 471 | 3109 |
| [garden-site](garden-site.md) | 2479 | 159 | 315 | 2953 |
| [long-session](long-session.md) | 2479 | 159 | 3232 | 5870 |
| [weekly-notes](weekly-notes.md) | 2479 | 159 | 283 | 2921 |
| [small-model](small-model.md) | 2479 | 159 | 232 | 2870 |
| [page-api](page-api.md) | 1310 | 159 | 352 | 1821 |
| [page-api-site](page-api-site.md) | 2838 | 159 | 279 | 3276 |
| [mug-shot](mug-shot.md) | 2479 | 159 | 341 | 2979 |
| [all-tools](all-tools.md) | 2953 | 159 | 257 | 3369 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
