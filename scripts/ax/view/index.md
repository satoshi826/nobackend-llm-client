# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1387 | 159 | 307 | 1853 |
| [working-folder](working-folder.md) | 2556 | 159 | 262 | 2977 |
| [network-off](network-off.md) | 2556 | 159 | 262 | 2977 |
| [web-off](web-off.md) | 2191 | 159 | 262 | 2612 |
| [python-off](python-off.md) | 2556 | 159 | 262 | 2977 |
| [skill-loaded](skill-loaded.md) | 1387 | 159 | 471 | 2017 |
| [attachment](attachment.md) | 2556 | 159 | 338 | 3053 |
| [images](images.md) | 2915 | 159 | 333 | 3407 |
| [images-text-only](images-text-only.md) | 2915 | 159 | 326 | 3400 |
| [made-image](made-image.md) | 1746 | 159 | 600 | 2505 |
| [changed-outside](changed-outside.md) | 2556 | 159 | 475 | 3190 |
| [garden-site](garden-site.md) | 2556 | 159 | 319 | 3034 |
| [long-session](long-session.md) | 2556 | 159 | 3240 | 5955 |
| [weekly-notes](weekly-notes.md) | 2556 | 159 | 288 | 3003 |
| [small-model](small-model.md) | 2556 | 159 | 236 | 2951 |
| [page-api](page-api.md) | 1387 | 159 | 356 | 1902 |
| [page-api-site](page-api-site.md) | 2915 | 159 | 284 | 3358 |
| [photo-album](photo-album.md) | 2556 | 159 | 237 | 2952 |
| [mug-shot](mug-shot.md) | 2556 | 159 | 345 | 3060 |
| [driving-game](driving-game.md) | 2556 | 159 | 281 | 2996 |
| [all-tools](all-tools.md) | 3030 | 159 | 262 | 3451 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
