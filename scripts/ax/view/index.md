# What a chat model is sent

Each scene’s request as the app makes it: the tool definitions, the system prompt and the messages (the scenario’s request stands as `[REQUEST]`). Written by `scripts/ax/view.test.ts`; `npm run ax:view` writes these files again, and a change to what a model sees commits their diff. Tokens are estimated as the app estimates them (about 4 characters of ASCII per token).

| Scene | Tools | System prompt | Messages | Total |
| --- | --- | --- | --- | --- |
| [no-folder](no-folder.md) | 1362 | 159 | 303 | 1824 |
| [working-folder](working-folder.md) | 2531 | 159 | 258 | 2948 |
| [network-off](network-off.md) | 2531 | 159 | 258 | 2948 |
| [web-off](web-off.md) | 2166 | 159 | 258 | 2583 |
| [python-off](python-off.md) | 2531 | 159 | 258 | 2948 |
| [skill-loaded](skill-loaded.md) | 1362 | 159 | 467 | 1988 |
| [attachment](attachment.md) | 2531 | 159 | 334 | 3024 |
| [images](images.md) | 2890 | 159 | 329 | 3378 |
| [images-text-only](images-text-only.md) | 2890 | 159 | 322 | 3371 |
| [made-image](made-image.md) | 1721 | 159 | 596 | 2476 |
| [changed-outside](changed-outside.md) | 2531 | 159 | 471 | 3161 |
| [garden-site](garden-site.md) | 2531 | 159 | 315 | 3005 |
| [long-session](long-session.md) | 2531 | 159 | 3232 | 5922 |
| [weekly-notes](weekly-notes.md) | 2531 | 159 | 284 | 2974 |
| [small-model](small-model.md) | 2531 | 159 | 232 | 2922 |
| [page-api](page-api.md) | 1362 | 159 | 352 | 1873 |
| [page-api-site](page-api-site.md) | 2890 | 159 | 280 | 3329 |
| [mug-shot](mug-shot.md) | 2531 | 159 | 341 | 3031 |
| [all-tools](all-tools.md) | 3005 | 159 | 258 | 3422 |

Over many turns: [session](session.md), a long editing conversation, each request and how much of it starts as the one before it did (what a prompt cache can serve).
