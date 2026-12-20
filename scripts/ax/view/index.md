# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1341 | 159 | 303 | 1803 |
| [working-folder](working-folder.md) | 2510 | 159 | 257 | 2926 |
| [network-off](network-off.md) | 2510 | 159 | 257 | 2926 |
| [web-off](web-off.md) | 2145 | 159 | 257 | 2561 |
| [python-off](python-off.md) | 2510 | 159 | 257 | 2926 |
| [skill-loaded](skill-loaded.md) | 1341 | 159 | 466 | 1966 |
| [attachment](attachment.md) | 2510 | 159 | 334 | 3003 |
| [images](images.md) | 2869 | 159 | 329 | 3357 |
| [images-text-only](images-text-only.md) | 2869 | 159 | 322 | 3350 |
| [made-image](made-image.md) | 1700 | 159 | 595 | 2454 |
| [changed-outside](changed-outside.md) | 2510 | 159 | 471 | 3140 |
| [garden-site](garden-site.md) | 2510 | 159 | 315 | 2984 |
| [long-session](long-session.md) | 2510 | 159 | 3232 | 5901 |
| [weekly-notes](weekly-notes.md) | 2510 | 159 | 283 | 2952 |
| [small-model](small-model.md) | 2510 | 159 | 232 | 2901 |
| [page-api](page-api.md) | 1341 | 159 | 352 | 1852 |
| [page-api-site](page-api-site.md) | 2869 | 159 | 279 | 3307 |
| [mug-shot](mug-shot.md) | 2510 | 159 | 341 | 3010 |
| [all-tools](all-tools.md) | 2984 | 159 | 257 | 3400 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
