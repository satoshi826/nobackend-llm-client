# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1275 | 159 | 303 | 1737 |
| [working-folder](working-folder.md) | 2444 | 159 | 257 | 2860 |
| [network-off](network-off.md) | 2444 | 159 | 257 | 2860 |
| [web-off](web-off.md) | 2079 | 159 | 257 | 2495 |
| [python-off](python-off.md) | 2444 | 159 | 257 | 2860 |
| [skill-loaded](skill-loaded.md) | 1275 | 159 | 466 | 1900 |
| [attachment](attachment.md) | 2444 | 159 | 334 | 2937 |
| [images](images.md) | 2803 | 159 | 329 | 3291 |
| [images-text-only](images-text-only.md) | 2803 | 159 | 322 | 3284 |
| [made-image](made-image.md) | 1634 | 159 | 595 | 2388 |
| [changed-outside](changed-outside.md) | 2444 | 159 | 471 | 3074 |
| [garden-site](garden-site.md) | 2444 | 159 | 315 | 2918 |
| [long-session](long-session.md) | 2444 | 159 | 3232 | 5835 |
| [weekly-notes](weekly-notes.md) | 2444 | 159 | 283 | 2886 |
| [small-model](small-model.md) | 2444 | 159 | 232 | 2835 |
| [page-api](page-api.md) | 1275 | 159 | 352 | 1786 |
| [page-api-site](page-api-site.md) | 2444 | 159 | 279 | 2882 |
| [mug-shot](mug-shot.md) | 2444 | 159 | 341 | 2944 |
| [all-tools](all-tools.md) | 2918 | 159 | 257 | 3334 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
