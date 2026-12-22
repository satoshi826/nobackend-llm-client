# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1387 | 159 | 302 | 1848 |
| [working-folder](working-folder.md) | 2556 | 159 | 256 | 2971 |
| [network-off](network-off.md) | 2556 | 159 | 256 | 2971 |
| [web-off](web-off.md) | 2191 | 159 | 256 | 2606 |
| [python-off](python-off.md) | 2556 | 159 | 256 | 2971 |
| [skill-loaded](skill-loaded.md) | 1387 | 159 | 465 | 2011 |
| [attachment](attachment.md) | 2556 | 159 | 332 | 3047 |
| [images](images.md) | 2915 | 159 | 328 | 3402 |
| [images-text-only](images-text-only.md) | 2915 | 159 | 321 | 3395 |
| [made-image](made-image.md) | 1746 | 159 | 594 | 2499 |
| [changed-outside](changed-outside.md) | 2556 | 159 | 470 | 3185 |
| [garden-site](garden-site.md) | 2556 | 159 | 313 | 3028 |
| [long-session](long-session.md) | 2556 | 159 | 3230 | 5945 |
| [weekly-notes](weekly-notes.md) | 2556 | 159 | 282 | 2997 |
| [small-model](small-model.md) | 2556 | 159 | 231 | 2946 |
| [page-api](page-api.md) | 1387 | 159 | 351 | 1897 |
| [page-api-site](page-api-site.md) | 2915 | 159 | 278 | 3352 |
| [photo-album](photo-album.md) | 2556 | 159 | 231 | 2946 |
| [mug-shot](mug-shot.md) | 2556 | 159 | 339 | 3054 |
| [all-tools](all-tools.md) | 3030 | 159 | 256 | 3445 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
